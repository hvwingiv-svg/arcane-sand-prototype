/**
 * Decoupled Pixel Renderer for Arcane Sand v2.
 * Reads visual styling strictly from `data/palette.json`.
 * - Muted cavern background for high figure-ground contrast
 * - Temperature cues only: glow above hotThresholdC (480°C), frost below coldThresholdC (-45°C)
 * - Zero fake sprite clutter
 */

function hexToRgb(hex) {
  const m = String(hex || '#888888').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return [136, 136, 136];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export class PaletteRenderer {
  constructor(canvas, world, palette) {
    this.canvas = canvas;
    this.world = world;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.palette = palette;
    this.showThermal = false;
    this.showChunks = false;
    this.showLighting = true;

    // Temporal pan-stable tile lighting (LIGHT_TILE = 8)
    this.lightTile = 8;
    this.lightW = Math.ceil(world.width / this.lightTile);
    this.lightH = Math.ceil(world.height / this.lightTile);
    const lSize = this.lightW * this.lightH;
    this.lightRawR = new Float32Array(lSize);
    this.lightRawG = new Float32Array(lSize);
    this.lightRawB = new Float32Array(lSize);
    this.lightTmpR = new Float32Array(lSize);
    this.lightTmpG = new Float32Array(lSize);
    this.lightTmpB = new Float32Array(lSize);
    this.lightR = new Float32Array(lSize);
    this.lightG = new Float32Array(lSize);
    this.lightB = new Float32Array(lSize);
    this.lightR.fill(0.8);
    this.lightG.fill(0.82);
    this.lightB.fill(0.86);

    this.bufCanvas = document.createElement('canvas');
    this.bufCanvas.width = world.width;
    this.bufCanvas.height = world.height;
    this.bufCtx = this.bufCanvas.getContext('2d', { alpha: false });
    this.imageData = this.bufCtx.createImageData(world.width, world.height);
    this.pixels32 = new Uint32Array(this.imageData.data.buffer);

    this.compilePalette(palette, world.registry);
  }

  compilePalette(palette, registry) {
    this.palette = palette;
    const n = registry.count;
    this.baseR = new Uint8Array(n);
    this.baseG = new Uint8Array(n);
    this.baseB = new Uint8Array(n);
    this.variance = new Uint8Array(n);
    this.opacity = new Float32Array(n);
    this.coreR = new Uint8Array(n);
    this.coreG = new Uint8Array(n);
    this.coreB = new Uint8Array(n);
    this.surfR = new Uint8Array(n);
    this.surfG = new Uint8Array(n);
    this.surfB = new Uint8Array(n);
    this.hasCore = new Uint8Array(n);
    this.hasSurf = new Uint8Array(n);

    this.bgTop = hexToRgb(palette.background?.top || '#0b0f16');
    this.bgBot = hexToRgb(palette.background?.bottom || '#131924');
    this.hotThresh = palette.temperatureCues?.hotThresholdC ?? 480;
    this.coldThresh = palette.temperatureCues?.coldThresholdC ?? -45;
    this.hotRgb = hexToRgb(palette.temperatureCues?.hotGlowColor || '#ffe082');
    this.coldRgb = hexToRgb(palette.temperatureCues?.coldFrostColor || '#a8e6ff');

    for (let id = 0; id < n; id++) {
      const slug = registry.idToSlug[id];
      const spec = palette.elements?.[slug] || { color: '#7fa8c8', variance: 0.08, opacity: 1 };
      const [r, g, b] = hexToRgb(spec.color);
      this.baseR[id] = r;
      this.baseG[id] = g;
      this.baseB[id] = b;
      this.variance[id] = Math.round((spec.variance ?? 0.08) * 140);
      this.opacity[id] = spec.opacity ?? 1;
      if (spec.coreColor) {
        const [cr, cg, cb] = hexToRgb(spec.coreColor);
        this.coreR[id] = cr;
        this.coreG[id] = cg;
        this.coreB[id] = cb;
        this.hasCore[id] = 1;
      }
      if (spec.surfaceHighlight) {
        const [sr, sg, sb] = hexToRgb(spec.surfaceHighlight);
        this.surfR[id] = sr;
        this.surfG[id] = sg;
        this.surfB[id] = sb;
        this.hasSurf[id] = 1;
      }
    }
  }

  _updateLightmap(wandList) {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const lw = this.lightW;
    const lh = this.lightH;
    const rawR = this.lightRawR;
    const rawG = this.lightRawG;
    const rawB = this.lightRawB;
    const tmpR = this.lightTmpR;
    const tmpG = this.lightTmpG;
    const tmpB = this.lightTmpB;
    const outR = this.lightR;
    const outG = this.lightG;
    const outB = this.lightB;
    const temp = w.temp;
    const mat = w.mat;
    const hotT = this.hotThresh;
    const fireId = w.registry.slugToId.fire ?? -1;

    // 1. Base ambient cavern light (high readability, slight cool dim so warm emissives pop)
    rawR.fill(0.76);
    rawG.fill(0.79);
    rawB.fill(0.84);

    // 2. Gather emissive warmth from hot cells (> hotThresholdC) sampled at stride 2
    for (let y = 0; y < H; y += 2) {
      const tyRow = (y >> 3) * lw;
      const row = y * W;
      for (let x = 0; x < W; x += 2) {
        const i = row + x;
        const t = temp[i];
        const m = mat[i];
        if (t > hotT || m === fireId) {
          const li = tyRow + (x >> 3);
          const boost = m === fireId ? 0.38 : Math.min(0.45, (t - hotT) / 900);
          rawR[li] = Math.min(1.65, rawR[li] + boost * 1.15);
          rawG[li] = Math.min(1.45, rawG[li] + boost * 0.72);
          rawB[li] = Math.min(1.2, rawB[li] + boost * 0.25);
        }
      }
    }

    // Also include in-flight fire spell droplets
    for (let wi = 0; wi < wandList.length; wi++) {
      const sys = wandList[wi];
      if (!sys || !sys.particles) continue;
      for (let k = 0; k < sys.particles.length; k++) {
        const p = sys.particles[k];
        if (p.matId !== fireId) continue;
        const tx = p.x >> 3;
        const ty = p.y >> 3;
        if (tx < 0 || tx >= lw || ty < 0 || ty >= lh) continue;
        const li = ty * lw + tx;
        rawR[li] = Math.min(1.65, rawR[li] + 0.35);
        rawG[li] = Math.min(1.45, rawG[li] + 0.22);
        rawB[li] = Math.min(1.2, rawB[li] + 0.08);
      }
    }

    // 3. Separable 5-tap horizontal + vertical blur for soft warm falloff
    for (let y = 0; y < lh; y++) {
      const row = y * lw;
      for (let x = 0; x < lw; x++) {
        let sr = 0, sg = 0, sb = 0, wt = 0;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= lw) continue;
          const k = dx === 0 ? 3 : (Math.abs(dx) === 1 ? 2 : 1);
          const ni = row + nx;
          sr += rawR[ni] * k;
          sg += rawG[ni] * k;
          sb += rawB[ni] * k;
          wt += k;
        }
        tmpR[row + x] = sr / wt;
        tmpG[row + x] = sg / wt;
        tmpB[row + x] = sb / wt;
      }
    }

    for (let y = 0; y < lh; y++) {
      const row = y * lw;
      for (let x = 0; x < lw; x++) {
        let sr = 0, sg = 0, sb = 0, wt = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= lh) continue;
          const k = dy === 0 ? 3 : (Math.abs(dy) === 1 ? 2 : 1);
          const ni = ny * lw + x;
          sr += tmpR[ni] * k;
          sg += tmpG[ni] * k;
          sb += tmpB[ni] * k;
          wt += k;
        }
        const i = row + x;
        // Temporal smoothing (pan-stable, zero flicker strobe)
        outR[i] += (sr / wt - outR[i]) * 0.28;
        outG[i] += (sg / wt - outG[i]) * 0.28;
        outB[i] += (sb / wt - outB[i]) * 0.28;
      }
    }
  }

  render(spellSystem = null, showCastReticle = false, wizard = null) {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const mat = w.mat;
    const temp = w.temp;
    const cvar = w.cvar;
    const out = this.pixels32;

    const [tr, tg, tb] = this.bgTop;
    const [br, bg, bb] = this.bgBot;
    const [hr, hg, hb] = this.hotRgb;
    const [fr, fg, fb] = this.coldRgb;

    for (let y = 0; y < H; y++) {
      const gy = y / H;
      const bgr = (tr + (br - tr) * gy) | 0;
      const bgg = (tg + (bg - tg) * gy) | 0;
      const bgb = (tb + (bb - tb) * gy) | 0;
      const row = y * W;

      for (let x = 0; x < W; x++) {
        const i = row + x;
        const m = mat[i];
        const t = temp[i];

        if (this.showThermal) {
          const tn = Math.max(0, Math.min(1, (t + 50) / 700));
          const r = (20 + tn * 235) | 0;
          const g = (30 + Math.sin(tn * Math.PI) * 180) | 0;
          const b = (210 - tn * 190) | 0;
          out[i] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
          continue;
        }

        if (m === 0) {
          if (t > this.hotThresh) {
            const glow = Math.min(0.32, (t - this.hotThresh) / 600);
            const r = Math.min(255, (bgr + (hr - bgr) * glow) | 0);
            const g = Math.min(255, (bgg + (hg - bgg) * glow) | 0);
            const b = Math.min(255, (bgb + (hb - bgb) * glow) | 0);
            out[i] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
          } else {
            out[i] = (0xff000000 | (bgb << 16) | (bgg << 8) | bgr) >>> 0;
          }
          continue;
        }

        let r = this.baseR[m];
        let g = this.baseG[m];
        let b = this.baseB[m];

        const jitter = ((cvar[i] * this.variance[m]) >> 4);
        r = Math.max(0, Math.min(255, r + jitter));
        g = Math.max(0, Math.min(255, g + jitter));
        b = Math.max(0, Math.min(255, b + jitter));

        if (this.hasSurf[m] && y > 0 && mat[i - W] === 0) {
          r = this.surfR[m];
          g = this.surfG[m];
          b = this.surfB[m];
        }

        if (this.hasCore[m] && t > this.hotThresh) {
          const hot = Math.min(1, (t - this.hotThresh) / 280);
          r = (r + (this.coreR[m] - r) * hot) | 0;
          g = (g + (this.coreG[m] - g) * hot) | 0;
          b = (b + (this.coreB[m] - b) * hot) | 0;
        } else if (t < this.coldThresh) {
          const cold = Math.min(0.65, (this.coldThresh - t) / 100);
          r = (r + (fr - r) * cold) | 0;
          g = (g + (fg - g) * cold) | 0;
          b = (b + (fb - b) * cold) | 0;
        }

        const op = this.opacity[m];
        if (op < 0.99) {
          r = (bgr + (r - bgr) * op) | 0;
          g = (bgg + (g - bgg) * op) | 0;
          b = (bgb + (b - bgb) * op) | 0;
        }

        out[i] = (0xff000000 | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
      }
    }

    // Plot in-flight spell stream droplets as pure simulation pixels (zero fake sprites)
    const wandList = Array.isArray(spellSystem) ? spellSystem : (spellSystem ? [spellSystem] : []);
    if (!this.showThermal) {
      for (let wi = 0; wi < wandList.length; wi++) {
        const sys = wandList[wi];
        if (!sys || !sys.particles || sys.particles.length === 0) continue;
        for (let k = 0; k < sys.particles.length; k++) {
          const p = sys.particles[k];
          const px = p.x | 0;
          const py = p.y | 0;
          if (px < 0 || px >= W || py < 0 || py >= H) continue;
          const m = p.matId;
          const r = this.hasSurf[m] ? this.surfR[m] : (this.hasCore[m] ? this.coreR[m] : this.baseR[m]);
          const g = this.hasSurf[m] ? this.surfG[m] : (this.hasCore[m] ? this.coreG[m] : this.baseG[m]);
          const b = this.hasSurf[m] ? this.surfB[m] : (this.hasCore[m] ? this.coreB[m] : this.baseB[m]);
          out[py * W + px] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
        }
      }

      if (this.showLighting) {
        this._updateLightmap(wandList);
        const lw = this.lightW;
        const lr = this.lightR;
        const lg = this.lightG;
        const lb = this.lightB;
        for (let y = 0; y < H; y++) {
          const tyRow = (y >> 3) * lw;
          const row = y * W;
          for (let x = 0; x < W; x++) {
            const li = tyRow + (x >> 3);
            const i = row + x;
            const px = out[i];
            const r = Math.min(255, ((px & 255) * lr[li]) | 0);
            const g = Math.min(255, (((px >> 8) & 255) * lg[li]) | 0);
            const b = Math.min(255, (((px >> 16) & 255) * lb[li]) | 0);
            out[i] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
          }
        }
      }
    }

    this.bufCtx.putImageData(this.imageData, 0, 0);

    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.bufCanvas, 0, 0, this.canvas.width, this.canvas.height);

    const sx = this.canvas.width / W;
    const sy = this.canvas.height / H;

    // Draw player & AI Wizard avatars with distinct colors, hit flash & mini HP bars
    const wizList = Array.isArray(wizard) ? wizard : (wizard ? [wizard] : []);
    for (let i = 0; i < wizList.length; i++) {
      const wz = wizList[i];
      if (!wz || wz.dead) continue;
      const wx = wz.x * sx;
      const wy = wz.y * sy;
      const isAI = wz.isAI;
      ctx.save();
      // Robe body
      if (wz.hitFlash > 0) {
        ctx.fillStyle = '#ffffff';
      } else if (wz.oiled > 20) {
        ctx.fillStyle = isAI ? '#4f2419' : '#5c4128';
      } else if (wz.wet > 20) {
        ctx.fillStyle = isAI ? '#7b3c72' : '#2b6fa8';
      } else {
        ctx.fillStyle = isAI ? '#8c2d3e' : '#2d4b73';
      }
      ctx.fillRect(wx - 3 * sx, wy - 9 * sy, 6 * sx, 9 * sy);
      // Hat brim + cone
      ctx.fillStyle = isAI ? '#ff7a59' : '#e0a944';
      ctx.fillRect(wx - 4 * sx, wy - 10 * sy, 8 * sx, 1.5 * sy);
      ctx.fillStyle = isAI ? '#5e1a28' : '#243a5a';
      ctx.fillRect(wx - 2.5 * sx, wy - 13 * sy, 5 * sx, 3 * sy);
      // Glowing eye
      ctx.fillStyle = isAI ? '#ffae99' : '#ffe082';
      ctx.fillRect(wx + wz.facing * 1.2 * sx, wy - 7.5 * sy, 1.2 * sx, 1.2 * sy);
      // Subtle aim wand line
      const mz = wz.getMuzzle();
      ctx.strokeStyle = isAI ? 'rgba(255, 118, 92, 0.85)' : 'rgba(224, 169, 68, 0.85)';
      ctx.lineWidth = Math.max(1.5, sx * 0.6);
      ctx.beginPath();
      ctx.moveTo(wx, wy - wz.h * 0.6 * sy);
      ctx.lineTo(mz.x * sx + Math.cos(wz.aimAngle) * 10, mz.y * sy + Math.sin(wz.aimAngle) * 10);
      ctx.stroke();

      // Compact HP bar above avatar
      const barW = 11 * sx;
      const barH = Math.max(2, 1.6 * sy);
      const bx = wx - barW * 0.5;
      const by = wy - 16.5 * sy;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.fillRect(bx, by, barW, barH);
      const hpFrac = Math.max(0, Math.min(1, wz.hp / Math.max(1, wz.maxHp)));
      ctx.fillStyle = isAI ? '#ff5f56' : '#4ade80';
      ctx.fillRect(bx, by, barW * hpFrac, barH);
      ctx.restore();
    }

    if (this.showChunks) {
      const sx = this.canvas.width / W;
      const sy = this.canvas.height / H;
      ctx.strokeStyle = 'rgba(255, 210, 90, 0.35)';
      ctx.lineWidth = 1;
      for (let cy = 0; cy < w.chunksY; cy++) {
        for (let cx = 0; cx < w.chunksX; cx++) {
          if (!w.curActive[cy * w.chunksX + cx]) continue;
          ctx.strokeRect(cx * 32 * sx, cy * 32 * sy, 32 * sx, 32 * sy);
        }
      }
    }
  }
}
