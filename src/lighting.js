/**
 * Real-Time 2D Dynamic Lighting, Soft Shadows (Umbra/Penumbra) & Fake GI Engine.
 *
 * Modular, DOM-independent lighting solver designed for easy port to Rust/C++:
 * 1. Samples a downsampled lightmap grid (4x4 world pixels/tile) over the active viewport + margin.
 * 2. Collects emissive light strictly from emissive materials (Lava, Fire, Electric Spark / live
 *    charge, Acid, Crystal, Ember, Slime, glowing Custom Elements) + spells/player wand.
 *    Non-emissive solids (Wood, Stone, Brick, Copper, Steel, Sand, Glass) emit ZERO light.
 * 3. Casts real-time area-light shadows with smooth Umbra (full occlusion core) & Penumbra
 *    (soft grazing-edge transition) and translucent transmission through Glass/Crystal/Water.
 * 4. Runs multi-pass Fake GI (diffuse radiance bounce & surface color bleeding) so light bounces
 *    off illuminated walls around corners into shadowed caverns!
 */

import {
  MAT,
  MAT_EMISSIVE,
  MAT_OPACITY,
  MAT_LIGHT_R,
  MAT_LIGHT_G,
  MAT_LIGHT_B,
  MAT_COLOR_R,
  MAT_COLOR_G,
  MAT_COLOR_B,
} from './materials.js';

export const LIGHT_TILE = 5; // 5x5 world pixels per lightmap cell (higher FPS + smoother upsampling)

export class LightingEngine {
  constructor() {
    this.enabled = true;
    this.giStrength = 0.78;       // 0..1.2 fake GI light bounce multiplier
    this.ambientDarkness = 0.86;  // 0..0.96 cavern darkness (dark until lit by placed lights / emissives!)
    this.includeEmissives = true; // Fire / Electric / Lava / Crystal emit light (Wood never does)
    this.playerLantern = false;   // Off by default: world stays dark unless lit by placed lights!

    // User-placed lights: { id, type: 'point' | 'area', x, y, r, g, b, radius, intensity, area }
    this.placedLights = [];
    this._nextLightId = 1;

    this.gw = 0;
    this.gh = 0;
    this.pad = 4; // margin in light tiles around viewport
    this.originX = 0;
    this.originY = 0;
    this.camX = 0;
    this.camY = 0;

    // Temporal denoising state (world-space reprojected EMA)
    this.prevOriginX = 0;
    this.prevOriginY = 0;
    this.hasPrev = false;
    this._snapNextFrame = true;

    // Flat typed buffers (reallocated only when viewport resizes)
    this.opacity = new Float32Array(0);
    this.albR = new Float32Array(0);
    this.albG = new Float32Array(0);
    this.albB = new Float32Array(0);
    this.emR = new Float32Array(0);
    this.emG = new Float32Array(0);
    this.emB = new Float32Array(0);
    this.dirR = new Float32Array(0);
    this.dirG = new Float32Array(0);
    this.dirB = new Float32Array(0);
    this.giR = new Float32Array(0);
    this.giG = new Float32Array(0);
    this.giB = new Float32Array(0);
    this.tmpR = new Float32Array(0);
    this.tmpG = new Float32Array(0);
    this.tmpB = new Float32Array(0);
    this.denR = new Float32Array(0);
    this.denG = new Float32Array(0);
    this.denB = new Float32Array(0);
    this.prevR = new Float32Array(0);
    this.prevG = new Float32Array(0);
    this.prevB = new Float32Array(0);
    this.finalR = new Uint8ClampedArray(0);
    this.finalG = new Uint8ClampedArray(0);
    this.finalB = new Uint8ClampedArray(0);

    // Offscreen lightmap canvas for silky bilinear upsampling (browser only)
    this.lightCanvas = null;
    this.lightCtx = null;
    this.lightImage = null;
    this.lightPixels32 = null;

    this.bloomCanvas = null;
    this.bloomCtx = null;
    this.bloomImage = null;
    this.bloomPixels32 = null;

    this._emitters = [];
    this._macroBuckets = new Map();
  }

  resetTemporal() {
    this.hasPrev = false;
    this._snapNextFrame = true;
  }

  addLight({ type = 'point', x, y, color = '#ffdfa0', radius = 140, intensity = 1.4, area = 2.6 }) {
    const hex = String(color || '#ffdfa0').replace('#', '');
    const r = (parseInt(hex.slice(0, 2), 16) || 255) / 255;
    const g = (parseInt(hex.slice(2, 4), 16) || 223) / 255;
    const b = (parseInt(hex.slice(4, 6), 16) || 160) / 255;
    const light = {
      id: this._nextLightId++,
      type: type === 'area' ? 'area' : 'point',
      x,
      y,
      color: '#' + hex.padStart(6, '0').slice(0, 6),
      r,
      g,
      b,
      radius: Math.max(24, Math.min(360, Number(radius) || 140)),
      intensity: Math.max(0.2, Math.min(3.0, Number(intensity) || 1.4)),
      area: type === 'area' ? Math.max(1.2, Math.min(6.0, Number(area) || 2.6)) : 0.35,
    };
    this.placedLights.push(light);
    this._snapNextFrame = true;
    return light;
  }

  removeLightNear(wx, wy, maxDist = 20) {
    let bestIdx = -1;
    let bestD2 = maxDist * maxDist;
    for (let i = 0; i < this.placedLights.length; i++) {
      const l = this.placedLights[i];
      const d2 = (l.x - wx) * (l.x - wx) + (l.y - wy) * (l.y - wy);
      if (d2 <= bestD2) { bestD2 = d2; bestIdx = i; }
    }
    if (bestIdx >= 0) {
      this._snapNextFrame = true;
      return this.placedLights.splice(bestIdx, 1)[0];
    }
    return null;
  }

  clearLights() {
    this.placedLights.length = 0;
    this._snapNextFrame = true;
  }

  _ensureSize(vw, vh) {
    // +1 extra tile guarantees fractional sub-tile crop never exceeds buffer bounds
    const gw = Math.ceil(vw / LIGHT_TILE) + this.pad * 2 + 1;
    const gh = Math.ceil(vh / LIGHT_TILE) + this.pad * 2 + 1;
    if (gw === this.gw && gh === this.gh) return;
    this.gw = gw;
    this.gh = gh;
    const n = gw * gh;
    this.opacity = new Float32Array(n);
    this.albR = new Float32Array(n);
    this.albG = new Float32Array(n);
    this.albB = new Float32Array(n);
    this.emR = new Float32Array(n);
    this.emG = new Float32Array(n);
    this.emB = new Float32Array(n);
    this.dirR = new Float32Array(n);
    this.dirG = new Float32Array(n);
    this.dirB = new Float32Array(n);
    this.giR = new Float32Array(n);
    this.giG = new Float32Array(n);
    this.giB = new Float32Array(n);
    this.tmpR = new Float32Array(n);
    this.tmpG = new Float32Array(n);
    this.tmpB = new Float32Array(n);
    this.denR = new Float32Array(n);
    this.denG = new Float32Array(n);
    this.denB = new Float32Array(n);
    this.prevR = new Float32Array(n);
    this.prevG = new Float32Array(n);
    this.prevB = new Float32Array(n);
    this.finalR = new Uint8ClampedArray(n);
    this.finalG = new Uint8ClampedArray(n);
    this.finalB = new Uint8ClampedArray(n);
    this.hasPrev = false;
    this._snapNextFrame = true;

    if (typeof document !== 'undefined') {
      this.lightCanvas = document.createElement('canvas');
      this.lightCanvas.width = gw;
      this.lightCanvas.height = gh;
      this.lightCtx = this.lightCanvas.getContext('2d');
      this.lightImage = this.lightCtx.createImageData(gw, gh);
      this.lightPixels32 = new Uint32Array(this.lightImage.data.buffer);

      this.bloomCanvas = document.createElement('canvas');
      this.bloomCanvas.width = gw;
      this.bloomCanvas.height = gh;
      this.bloomCtx = this.bloomCanvas.getContext('2d');
      this.bloomImage = this.bloomCtx.createImageData(gw, gh);
      this.bloomPixels32 = new Uint32Array(this.bloomImage.data.buffer);
    }
  }

  /**
   * Solve full lighting field (direct shadowed radiance + umbra/penumbra + multi-bounce fake GI
   * + wall-aware spatial denoise + world-reprojected temporal EMA stabilization).
   */
  compute(world, sim, camX, camY, vw, vh) {
    this._ensureSize(vw, vh);
    const gw = this.gw;
    const gh = this.gh;
    const W = world.width;
    const H = world.height;
    const mat = world.mat;
    const charge = world.charge;
    const tick = world.tick || 0;

    // World-space grid snapping: eliminates 1-pixel camera-pan shimmer completely!
    this.camX = camX;
    this.camY = camY;
    this.originX = Math.floor(camX / LIGHT_TILE) * LIGHT_TILE - this.pad * LIGHT_TILE;
    this.originY = Math.floor(camY / LIGHT_TILE) * LIGHT_TILE - this.pad * LIGHT_TILE;

    const opacity = this.opacity;
    const albR = this.albR;
    const albG = this.albG;
    const albB = this.albB;
    const emR = this.emR;
    const emG = this.emG;
    const emB = this.emB;
    const dirR = this.dirR;
    const dirG = this.dirG;
    const dirB = this.dirB;

    const emitters = this._emitters;
    emitters.length = 0;
    const macroBuckets = this._macroBuckets;
    macroBuckets.clear();

    // -----------------------------------------------------------------------
    // PASS 1: World-locked 2x2 symmetric sampling + deterministic macro-buckets
    // -----------------------------------------------------------------------
    // Zero rapid flicker: placed lights, crystals, lava & electric are rock-steady;
    // only active Fire has a gentle 1.5% slow breathing warmth.
    const fireBreath = 0.985 + 0.015 * Math.sin(tick * 0.08);
    const MACRO_PX = 30; // fixed 30x30 world-pixel macro-cells so emitter centroids never jump

    for (let gy = 0; gy < gh; gy++) {
      const wy0 = this.originY + gy * LIGHT_TILE;
      const gRow = gy * gw;
      for (let gx = 0; gx < gw; gx++) {
        const wx0 = this.originX + gx * LIGHT_TILE;
        const gi = gRow + gx;

        if (wx0 < 0 || wx0 >= W - 4 || wy0 < 0 || wy0 >= H - 4) {
          opacity[gi] = 1.0;
          albR[gi] = 0.15; albG[gi] = 0.17; albB[gi] = 0.22;
          emR[gi] = 0; emG[gi] = 0; emB[gi] = 0;
          continue;
        }

        let opSum = 0;
        let aR = 0, aG = 0, aB = 0, aCnt = 0;
        let eR = 0, eG = 0, eB = 0, eMax = 0;

        // Fixed symmetric 2x2 taps inside each world-snapped 5x5 tile: (1,1),(3,1),(1,3),(3,3)
        for (let sy = 1; sy <= 3; sy += 2) {
          const rOff = (wy0 + sy) * W;
          for (let sx = 1; sx <= 3; sx += 2) {
            const wi = rOff + wx0 + sx;
            const m = mat[wi];
            const op = MAT_OPACITY[m];
            opSum += op === 2 ? 1.0 : (op === 1 ? 0.18 : 0.0);

            if (m !== MAT.AIR) {
              aR += MAT_COLOR_R[m];
              aG += MAT_COLOR_G[m];
              aB += MAT_COLOR_B[m];
              aCnt++;
            }

            if (this.includeEmissives) {
              if (charge[wi] >= 8) {
                eR += 135;
                eG += 245;
                eB += 255;
                eMax = Math.max(eMax, 3);
              } else {
                const em = MAT_EMISSIVE[m];
                if (em > 0) {
                  const breath = m === MAT.FIRE ? fireBreath : 1.0;
                  const scale = (em === 3 ? 1.02 : (em === 2 ? 0.68 : 0.38)) * breath;
                  eR += MAT_LIGHT_R[m] * scale;
                  eG += MAT_LIGHT_G[m] * scale;
                  eB += MAT_LIGHT_B[m] * scale;
                  if (em > eMax) eMax = em;
                }
              }
            }
          }
        }

        opacity[gi] = opSum * 0.25;
        if (aCnt > 0) {
          const inv = 1 / (aCnt * 255);
          albR[gi] = aR * inv;
          albG[gi] = aG * inv;
          albB[gi] = aB * inv;
        } else {
          albR[gi] = 0; albG[gi] = 0; albB[gi] = 0;
        }

        const erN = Math.min(2.2, eR / (255 * 2.0));
        const egN = Math.min(2.2, eG / (255 * 2.0));
        const ebN = Math.min(2.2, eB / (255 * 2.0));
        emR[gi] = erN;
        emG[gi] = egN;
        emB[gi] = ebN;

        // World-space macro-cell bucketing for emissive lights (100% invariant to camera scrolling!)
        if (this.includeEmissives && (eMax >= 2 || erN + egN + ebN > 0.55)) {
          const bx = Math.floor((wx0 + 2) / MACRO_PX);
          const by = Math.floor((wy0 + 2) / MACRO_PX);
          const key = (by << 16) ^ bx;
          const w2 = erN + egN + ebN;
          let bucket = macroBuckets.get(key);
          if (!bucket) {
            bucket = {
              sumWX: (wx0 + 2.5) * w2,
              sumWY: (wy0 + 2.5) * w2,
              r: Math.min(1.8, erN * 1.1),
              g: Math.min(1.8, egN * 1.1),
              b: Math.min(1.8, ebN * 1.1),
              eMax,
              count: 1,
              weight: w2,
            };
            macroBuckets.set(key, bucket);
          } else {
            bucket.sumWX += (wx0 + 2.5) * w2;
            bucket.sumWY += (wy0 + 2.5) * w2;
            bucket.r = Math.min(2.3, Math.max(bucket.r, erN) + erN * 0.06);
            bucket.g = Math.min(2.3, Math.max(bucket.g, egN) + egN * 0.06);
            bucket.b = Math.min(2.3, Math.max(bucket.b, ebN) + ebN * 0.06);
            if (eMax > bucket.eMax) bucket.eMax = eMax;
            bucket.count++;
            bucket.weight += w2;
          }
        }
      }
    }

    // Materialize top deterministic macro-cell emissive lights
    if (macroBuckets.size > 0) {
      const sorted = Array.from(macroBuckets.values());
      if (sorted.length > 20) sorted.sort((a, b) => b.weight - a.weight);
      const limit = Math.min(20, sorted.length);
      for (let i = 0; i < limit; i++) {
        const b = sorted[i];
        const wx = b.sumWX / Math.max(0.001, b.weight);
        const wy = b.sumWY / Math.max(0.001, b.weight);
        emitters.push({
          x: (wx - this.originX) / LIGHT_TILE,
          y: (wy - this.originY) / LIGHT_TILE,
          r: b.r,
          g: b.g,
          b: b.b,
          radius: Math.min(38, (b.eMax >= 3 ? 23 : 16) + Math.min(14, b.count * 0.55)),
          area: Math.min(2.6, 1.0 + Math.min(1.6, b.count * 0.1)),
          weight: b.weight,
        });
      }
    }

    // User-placed Point Lights & Area Lights (primary illumination sources!)
    for (let k = 0; k < this.placedLights.length; k++) {
      const pl = this.placedLights[k];
      const lx = (pl.x - this.originX) / LIGHT_TILE;
      const ly = (pl.y - this.originY) / LIGHT_TILE;
      const radTiles = pl.radius / LIGHT_TILE;
      if (lx < -radTiles || lx > gw + radTiles || ly < -radTiles || ly > gh + radTiles) continue;
      emitters.push({
        x: lx,
        y: ly,
        r: pl.r * pl.intensity,
        g: pl.g * pl.intensity,
        b: pl.b * pl.intensity,
        radius: Math.min(76, radTiles),
        area: pl.type === 'area' ? pl.area : 0.25,
        isArea: pl.type === 'area',
        weight: 4,
      });
      const gx = Math.round(lx), gy = Math.round(ly);
      if (gx >= 0 && gx < gw && gy >= 0 && gy < gh) {
        const gi = gy * gw + gx;
        emR[gi] = Math.min(2.4, emR[gi] + pl.r * pl.intensity * 0.85);
        emG[gi] = Math.min(2.4, emG[gi] + pl.g * pl.intensity * 0.85);
        emB[gi] = Math.min(2.4, emB[gi] + pl.b * pl.intensity * 0.85);
      }
    }

    // Optional dynamic entity lights (player lantern OFF by default so placed lights are required!)
    if (sim) {
      if (this.playerLantern && sim.player && sim.player.alive) {
        const px = (sim.player.x - this.originX) / LIGHT_TILE;
        const py = (sim.player.y - 3 - this.originY) / LIGHT_TILE;
        if (px >= -8 && px < gw + 8 && py >= -8 && py < gh + 8) {
          emitters.push({ x: px, y: py, r: 0.96, g: 0.90, b: 0.78, radius: 26, area: 1.5, weight: 3 });
        }
      }
      if (this.includeEmissives && sim.projectiles) {
        for (let k = 0; k < sim.projectiles.length && emitters.length < 36; k++) {
          const pr = sim.projectiles[k];
          const px = (pr.x - this.originX) / LIGHT_TILE;
          const py = (pr.y - this.originY) / LIGHT_TILE;
          if (px < -4 || px >= gw + 4 || py < -4 || py >= gh + 4) continue;
          const c = pr.color || '#ffd080';
          const cr = parseInt(c.slice(1, 3), 16) / 255 || 1;
          const cg = parseInt(c.slice(3, 5), 16) / 255 || 0.85;
          const cb = parseInt(c.slice(5, 7), 16) / 255 || 0.5;
          emitters.push({ x: px, y: py, r: cr * 1.45, g: cg * 1.45, b: cb * 1.45, radius: 18, area: 1.1, weight: 2 });
        }
      }
    }

    // Seed direct lighting buffer with dark cavern floor (no free ambient sky wash!)
    const dark = Math.max(0, Math.min(0.98, this.ambientDarkness));
    const ambBase = 1.0 - dark;

    for (let gy = 0; gy < gh; gy++) {
      const baseR = ambBase * 0.88;
      const baseG = ambBase * 0.92;
      const baseB = ambBase * 1.02;

      const gRow = gy * gw;
      for (let gx = 0; gx < gw; gx++) {
        const gi = gRow + gx;
        dirR[gi] = baseR + emR[gi] * 1.25;
        dirG[gi] = baseG + emG[gi] * 1.25;
        dirB[gi] = baseB + emB[gi] * 1.25;
      }
    }

    // -----------------------------------------------------------------------
    // PASS 2: Real-Time Soft Shadow Casting (Umbra core + Penumbra edge blend)
    // -----------------------------------------------------------------------
    for (let eIdx = 0; eIdx < emitters.length; eIdx++) {
      const em = emitters[eIdx];
      const lx = em.x;
      const ly = em.y;
      const rad = em.radius;
      const rad2 = rad * rad;
      const area = em.area;

      const minX = Math.max(0, Math.floor(lx - rad));
      const maxX = Math.min(gw - 1, Math.ceil(lx + rad));
      const minY = Math.max(0, Math.floor(ly - rad));
      const maxY = Math.min(gh - 1, Math.ceil(ly + rad));

      for (let ty = minY; ty <= maxY; ty++) {
        const dy = ty - ly;
        const dy2 = dy * dy;
        const gRow = ty * gw;
        for (let tx = minX; tx <= maxX; tx++) {
          const dx = tx - lx;
          const d2 = dx * dx + dy2;
          if (d2 >= rad2) continue;

          const dist = Math.sqrt(d2);
          const normD = dist / rad;
          const atten = (1 - normD) * (1 - normD);
          if (atten <= 0.004) continue;

          let vis = 1.0;
          if (dist > 1.2) {
            const steps = Math.min(24, Math.ceil(dist));
            const invS = 1 / steps;
            const stepX = dx * invS;
            const stepY = dy * invS;
            const perpX = (-dy / dist) * Math.min(1.0, area * 0.45);
            const perpY = (dx / dist) * Math.min(1.0, area * 0.45);

            let occCenter = 0;
            let occLeft = 0;
            let occRight = 0;

            for (let s = 1; s < steps; s++) {
              const rx = lx + stepX * s;
              const ry = ly + stepY * s;
              const cx = rx | 0;
              const cy = ry | 0;
              if (cx < 0 || cx >= gw || cy < 0 || cy >= gh) { occCenter = 1; occLeft = 1; occRight = 1; break; }
              const oc = opacity[cy * gw + cx];
              if (oc > 0.01) occCenter += oc * 0.85;

              const frac = s * invS;
              const lx2 = (rx + perpX * frac) | 0;
              const ly2 = (ry + perpY * frac) | 0;
              if (lx2 >= 0 && lx2 < gw && ly2 >= 0 && ly2 < gh) {
                const ol = opacity[ly2 * gw + lx2];
                if (ol > 0.01) occLeft += ol * 0.85;
              }
              const rx2 = (rx - perpX * frac) | 0;
              const ry2 = (ry - perpY * frac) | 0;
              if (rx2 >= 0 && rx2 < gw && ry2 >= 0 && ry2 < gh) {
                const or2 = opacity[ry2 * gw + rx2];
                if (or2 > 0.01) occRight += or2 * 0.85;
              }

              if (occCenter >= 1.1 && occLeft >= 1.1 && occRight >= 1.1) {
                vis = 0;
                break;
              }
            }

            if (vis > 0) {
              const vC = Math.max(0, 1 - occCenter);
              const vL = Math.max(0, 1 - occLeft);
              const vR = Math.max(0, 1 - occRight);
              vis = vC * 0.50 + vL * 0.25 + vR * 0.25;
            }
          }

          if (vis > 0.005) {
            const gi = gRow + tx;
            const contrib = atten * vis;
            dirR[gi] += em.r * contrib;
            dirG[gi] += em.g * contrib;
            dirB[gi] += em.b * contrib;
          }
        }
      }
    }

    // -----------------------------------------------------------------------
    // PASS 3: Fake GI (Surface Albedo Bounce + Multi-Pass Diffuse Radiance)
    // -----------------------------------------------------------------------
    const giR = this.giR;
    const giG = this.giG;
    const giB = this.giB;
    const tmpR = this.tmpR;
    const tmpG = this.tmpG;
    const tmpB = this.tmpB;
    const giScale = Math.max(0, Math.min(1.2, this.giStrength));
    const total = gw * gh;

    if (giScale > 0.01) {
      for (let i = 0; i < total; i++) {
        const op = opacity[i];
        if (op > 0.25) {
          const excessR = Math.max(0, dirR[i] - ambBase * 0.85);
          const excessG = Math.max(0, dirG[i] - ambBase * 0.90);
          const excessB = Math.max(0, dirB[i] - ambBase * 0.95);
          giR[i] = excessR * (0.35 + albR[i] * 0.85) * giScale;
          giG[i] = excessG * (0.35 + albG[i] * 0.85) * giScale;
          giB[i] = excessB * (0.35 + albB[i] * 0.85) * giScale;
        } else {
          giR[i] = emR[i] * 0.55 * giScale;
          giG[i] = emG[i] * 0.55 * giScale;
          giB[i] = emB[i] * 0.55 * giScale;
        }
      }

      const wasmState = typeof window !== 'undefined' ? window.__arcaneWasm : null;
      const usedWasmGi =
        wasmState &&
        wasmState.active &&
        wasmState.giEnabled &&
        wasmState.core &&
        wasmState.core.runGiBounce(giR, giG, giB, opacity, gw, gh, 4);

      if (!usedWasmGi) for (let pass = 0; pass < 4; pass++) {
        const srcR = (pass & 1) === 0 ? giR : tmpR;
        const srcG = (pass & 1) === 0 ? giG : tmpG;
        const srcB = (pass & 1) === 0 ? giB : tmpB;
        const dstR = (pass & 1) === 0 ? tmpR : giR;
        const dstG = (pass & 1) === 0 ? tmpG : giG;
        const dstB = (pass & 1) === 0 ? tmpB : giB;

        for (let gy = 1; gy < gh - 1; gy++) {
          const row = gy * gw;
          for (let gx = 1; gx < gw - 1; gx++) {
            const i = row + gx;
            const transmit = opacity[i] > 0.7 ? 0.36 : 0.86;
            const avgR = (srcR[i] * 2 + srcR[i - 1] + srcR[i + 1] + srcR[i - gw] + srcR[i + gw]) * 0.1666667;
            const avgG = (srcG[i] * 2 + srcG[i - 1] + srcG[i + 1] + srcG[i - gw] + srcG[i + gw]) * 0.1666667;
            const avgB = (srcB[i] * 2 + srcB[i - 1] + srcB[i + 1] + srcB[i - gw] + srcB[i + gw]) * 0.1666667;
            dstR[i] = avgR * transmit;
            dstG[i] = avgG * transmit;
            dstB[i] = avgB * transmit;
          }
        }
      }
    } else {
      giR.fill(0); giG.fill(0); giB.fill(0);
    }

    // -----------------------------------------------------------------------
    // PASS 4: Wall-Aware Spatial Denoise + World-Reprojected Temporal EMA
    // -----------------------------------------------------------------------
    // Combine raw direct + GI into tmpR/G/B first
    for (let i = 0; i < total; i++) {
      tmpR[i] = dirR[i] + giR[i] * 0.75;
      tmpG[i] = dirG[i] + giG[i] * 0.75;
      tmpB[i] = dirB[i] + giB[i] * 0.75;
    }

    // Edge-preserving 3x3 spatial filter (smooths penumbra/air without leaking across walls)
    const denR = this.denR;
    const denG = this.denG;
    const denB = this.denB;
    for (let gy = 0; gy < gh; gy++) {
      const row = gy * gw;
      const borderY = gy === 0 || gy === gh - 1;
      for (let gx = 0; gx < gw; gx++) {
        const i = row + gx;
        if (borderY || gx === 0 || gx === gw - 1) {
          denR[i] = tmpR[i];
          denG[i] = tmpG[i];
          denB[i] = tmpB[i];
          continue;
        }
        const opC = opacity[i];
        let wSum = 4.0;
        let sR = tmpR[i] * 4.0;
        let sG = tmpG[i] * 4.0;
        let sB = tmpB[i] * 4.0;

        // 4 cardinal neighbors (weight 2 if same side of wall, 0.25 across wall boundary)
        let n = i - 1;
        let w = Math.abs(opacity[n] - opC) < 0.45 ? 1.5 : 0.2;
        wSum += w; sR += tmpR[n] * w; sG += tmpG[n] * w; sB += tmpB[n] * w;

        n = i + 1;
        w = Math.abs(opacity[n] - opC) < 0.45 ? 1.5 : 0.2;
        wSum += w; sR += tmpR[n] * w; sG += tmpG[n] * w; sB += tmpB[n] * w;

        n = i - gw;
        w = Math.abs(opacity[n] - opC) < 0.45 ? 1.5 : 0.2;
        wSum += w; sR += tmpR[n] * w; sG += tmpG[n] * w; sB += tmpB[n] * w;

        n = i + gw;
        w = Math.abs(opacity[n] - opC) < 0.45 ? 1.5 : 0.2;
        wSum += w; sR += tmpR[n] * w; sG += tmpG[n] * w; sB += tmpB[n] * w;

        const invW = 1 / wSum;
        denR[i] = sR * invW;
        denG[i] = sG * invW;
        denB[i] = sB * invW;
      }
    }

    // World-space temporal EMA accumulation (eliminates any micro-flicker from moving particles)
    const prevR = this.prevR;
    const prevG = this.prevG;
    const prevB = this.prevB;
    const shiftX = Math.round((this.originX - this.prevOriginX) / LIGHT_TILE);
    const shiftY = Math.round((this.originY - this.prevOriginY) / LIGHT_TILE);
    const canReproject = this.hasPrev && !this._snapNextFrame && Math.abs(shiftX) <= 16 && Math.abs(shiftY) <= 16;
    const alpha = canReproject ? 0.34 : 1.0;
    const invAlpha = 1.0 - alpha;

    // Write reprojected blended result into tmpR/G/B, then copy to prevR/G/B and pack final textures
    const finalR = this.finalR;
    const finalG = this.finalG;
    const finalB = this.finalB;
    const lp = this.lightPixels32;
    const bp = this.bloomPixels32;

    for (let gy = 0; gy < gh; gy++) {
      const row = gy * gw;
      const pgy = gy + shiftY;
      const validY = canReproject && pgy >= 0 && pgy < gh;
      const pRow = pgy * gw;
      for (let gx = 0; gx < gw; gx++) {
        const i = row + gx;
        let tr = denR[i];
        let tg = denG[i];
        let tb = denB[i];

        if (validY) {
          const pgx = gx + shiftX;
          if (pgx >= 0 && pgx < gw) {
            const pi = pRow + pgx;
            tr = prevR[pi] * invAlpha + tr * alpha;
            tg = prevG[pi] * invAlpha + tg * alpha;
            tb = prevB[pi] * invAlpha + tb * alpha;
          }
        }
        tmpR[i] = tr;
        tmpG[i] = tg;
        tmpB[i] = tb;

        const r8 = Math.min(255, Math.max(14, Math.round((tr / (1 + tr * 0.14)) * 245)));
        const g8 = Math.min(255, Math.max(16, Math.round((tg / (1 + tg * 0.14)) * 245)));
        const b8 = Math.min(255, Math.max(20, Math.round((tb / (1 + tb * 0.14)) * 245)));

        finalR[i] = r8;
        finalG[i] = g8;
        finalB[i] = b8;

        if (lp) {
          lp[i] = (0xff000000 | (b8 << 16) | (g8 << 8) | r8) >>> 0;
        }
        if (bp) {
          const br = Math.min(255, Math.round(Math.max(0, emR[i] * 88 + giR[i] * 34)));
          const bg = Math.min(255, Math.round(Math.max(0, emG[i] * 88 + giG[i] * 34)));
          const bb = Math.min(255, Math.round(Math.max(0, emB[i] * 88 + giB[i] * 34)));
          bp[i] = (0xff000000 | (bb << 16) | (bg << 8) | br) >>> 0;
        }
      }
    }

    prevR.set(tmpR);
    prevG.set(tmpG);
    prevB.set(tmpB);
    this.prevOriginX = this.originX;
    this.prevOriginY = this.originY;
    this.hasPrev = true;
    this._snapNextFrame = false;
  }

  /**
   * Composite the solved smooth lightmap + additive emissive GI bloom onto the screen canvas
   * with sub-tile world-locked fractional cropping so light never shimmers when panning.
   */
  composite(ctx, cw, ch, vw, vh) {
    if (!this.enabled || !this.lightCtx || !this.lightCanvas) return;
    this.lightCtx.putImageData(this.lightImage, 0, 0);
    this.bloomCtx.putImageData(this.bloomImage, 0, 0);

    const sx = (this.camX - this.originX) / LIGHT_TILE;
    const sy = (this.camY - this.originY) / LIGHT_TILE;
    const sw = vw / LIGHT_TILE;
    const sh = vh / LIGHT_TILE;

    ctx.save();
    ctx.imageSmoothingEnabled = true;

    // 1. Real-time shadow & GI modulation pass (multiply)
    ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(this.lightCanvas, sx, sy, sw, sh, 0, 0, cw, ch);

    // 2. Soft emissive + GI bounce bloom pass (screen/lighter at subtle alpha)
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.22;
    ctx.drawImage(this.bloomCanvas, sx, sy, sw, sh, 0, 0, cw, ch);

    ctx.restore();
  }
}
