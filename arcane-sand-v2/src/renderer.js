/**
 * Decoupled Pixel Renderer for Arcane Sand v2.
 * Reads visual styling strictly from `data/palette.json`.
 * - Dynamic follow camera with tense calm close-up & loose combat zoom-out
 * - Smooth Acid -> Contaminated Water gradient tinting (from world.mixAcid)
 * - Live conductive arc bolts (world.arcs) & electrified cell shimmer
 * - Temporal pan-stable tile lighting (LIGHT_TILE = 8)
 * - Diegetic HP bar + thin Mana sliver above each Wizard avatar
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

    // Dynamic follow + combat zoom camera (in sim coordinates)
    this.camX = world.width * 0.5;
    this.camY = world.height * 0.5;
    this.camZoom = 1.55;
    this.minZoom = 1.0;
    this.maxZoom = 1.85;
    this.viewX = 0;
    this.viewY = 0;
    this.viewW = world.width;
    this.viewH = world.height;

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
    this.acidMixRgb = hexToRgb(palette.mixTints?.acidWater || '#53d68b');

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

  /**
   * Updates dynamic follow + combat-zoom camera.
   * Calm moments: close & tense (zoom ~1.65x following player + aim look-ahead).
   * Combat: smoothly zooms out loosely to keep both fighters comfortably in frame.
   */
  updateCamera(dt, player, rival = null, inCombat = false) {
    const W = this.world.width;
    const H = this.world.height;

    let targetX = player ? player.x + Math.cos(player.aimAngle) * 20 : W * 0.5;
    let targetY = player ? (player.y - player.h * 0.6) + Math.sin(player.aimAngle) * 12 : H * 0.5;
    let targetZoom = 1.62; // Tense close-up during calm moments

    if (player && rival && !rival.dead && !player.dead) {
      const dx = Math.abs(rival.x - player.x);
      const dy = Math.abs((rival.y - rival.h * 0.6) - (player.y - player.h * 0.6));
      const dist = Math.hypot(dx, dy);

      if (inCombat || dist < 240) {
        // Blend softly toward midpoint so both fighters stay loosely in frame
        const fightBlend = inCombat ? 0.42 : Math.max(0, (240 - dist) / 240) * 0.34;
        targetX = player.x + (rival.x - player.x) * fightBlend;
        targetY = (player.y - player.h * 0.6) + ((rival.y - rival.h * 0.6) - (player.y - player.h * 0.6)) * fightBlend;

        const padX = dx + 120;
        const padY = dy + 92;
        const fitZoom = Math.min(W / Math.max(1, padX), H / Math.max(1, padY));
        targetZoom = Math.max(this.minZoom, Math.min(inCombat ? 1.38 : 1.56, fitZoom));
      }
    }

    // Zoom out briskly when fights heat up; ease in gently when calm returns
    const zoomRate = targetZoom < this.camZoom ? 3.2 : 1.35;
    this.camZoom += (targetZoom - this.camZoom) * Math.min(1, dt * zoomRate);
    this.camZoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.camZoom));

    const vw = W / this.camZoom;
    const vh = H / this.camZoom;
    this.camX += (targetX - this.camX) * Math.min(1, dt * 6.0);
    this.camY += (targetY - this.camY) * Math.min(1, dt * 6.0);

    // Clamp viewport strictly inside world bounds (zero black gutters)
    const minX = vw * 0.5;
    const maxX = Math.max(minX, W - vw * 0.5);
    const minY = vh * 0.5;
    const maxY = Math.max(minY, H - vh * 0.5);
    this.camX = Math.max(minX, Math.min(maxX, this.camX));
    this.camY = Math.max(minY, Math.min(maxY, this.camY));

    this.viewW = vw;
    this.viewH = vh;
    this.viewX = this.camX - vw * 0.5;
    this.viewY = this.camY - vh * 0.5;
  }

  /** Converts canvas backing-buffer pixel coordinates into sim world coordinates. */
  canvasToWorld(cx, cy) {
    return {
      x: this.viewX + (cx / Math.max(1, this.canvas.width)) * this.viewW,
      y: this.viewY + (cy / Math.max(1, this.canvas.height)) * this.viewH,
    };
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
    const charge = w.charge;
    const hotT = this.hotThresh;
    const fireId = w.registry.slugToId.fire ?? -1;
    const acidId = w.registry.slugToId.acid ?? -1;
    const elecId = w.registry.slugToId.electricity ?? -1;

    // Base ambient cavern light (cool slight dim so warm flames, acid, & sparks pop)
    rawR.fill(0.76);
    rawG.fill(0.79);
    rawB.fill(0.84);

    for (let y = 0; y < H; y += 2) {
      const tyRow = (y >> 3) * lw;
      const row = y * W;
      for (let x = 0; x < W; x += 2) {
        const i = row + x;
        const t = temp[i];
        const m = mat[i];
        const q = charge ? charge[i] : 0;
        if (t > hotT || m === fireId) {
          const li = tyRow + (x >> 3);
          const boost = m === fireId ? 0.38 : Math.min(0.45, (t - hotT) / 900);
          rawR[li] = Math.min(1.65, rawR[li] + boost * 1.15);
          rawG[li] = Math.min(1.45, rawG[li] + boost * 0.72);
          rawB[li] = Math.min(1.2, rawB[li] + boost * 0.25);
        } else if (m === acidId) {
          const li = tyRow + (x >> 3);
          rawR[li] = Math.min(1.3, rawR[li] + 0.06);
          rawG[li] = Math.min(1.45, rawG[li] + 0.16);
          rawB[li] = Math.min(1.2, rawB[li] + 0.04);
        } else if (m === elecId || q >= 40) {
          const li = tyRow + (x >> 3);
          rawR[li] = Math.min(1.55, rawR[li] + 0.24);
          rawG[li] = Math.min(1.55, rawG[li] + 0.26);
          rawB[li] = Math.min(1.65, rawB[li] + 0.32);
        }
      }
    }

    for (let wi = 0; wi < wandList.length; wi++) {
      const sys = wandList[wi];
      if (!sys || !sys.particles) continue;
      for (let k = 0; k < sys.particles.length; k++) {
        const p = sys.particles[k];
        if (p.matId !== fireId && p.matId !== elecId && p.matId !== acidId) continue;
        const tx = p.x >> 3;
        const ty = p.y >> 3;
        if (tx < 0 || tx >= lw || ty < 0 || ty >= lh) continue;
        const li = ty * lw + tx;
        if (p.matId === fireId) {
          rawR[li] = Math.min(1.65, rawR[li] + 0.35);
          rawG[li] = Math.min(1.45, rawG[li] + 0.22);
          rawB[li] = Math.min(1.2, rawB[li] + 0.08);
        } else if (p.matId === elecId) {
          rawR[li] = Math.min(1.6, rawR[li] + 0.32);
          rawG[li] = Math.min(1.6, rawG[li] + 0.32);
          rawB[li] = Math.min(1.7, rawB[li] + 0.38);
        } else {
          rawG[li] = Math.min(1.45, rawG[li] + 0.14);
        }
      }
    }

    // Separable 5-tap blur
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
    const charge = w.charge;
    const mixAcid = w.mixAcid;
    const waterId = w.registry.slugToId.water ?? -1;
    const out = this.pixels32;

    const [tr, tg, tb] = this.bgTop;
    const [br, bg, bb] = this.bgBot;
    const [hr, hg, hb] = this.hotRgb;
    const [fr, fg, fb] = this.coldRgb;
    const [ar, ag, ab] = this.acidMixRgb;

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

        const jitter = (cvar[i] * this.variance[m]) >> 4;
        r = Math.max(0, Math.min(255, r + jitter));
        g = Math.max(0, Math.min(255, g + jitter));
        b = Math.max(0, Math.min(255, b + jitter));

        // Smooth Acid -> Contaminated Water gradient tinting
        if (m === waterId && mixAcid[i] > 0) {
          const frac = mixAcid[i] / 255;
          r = (r + (ar - r) * frac) | 0;
          g = (g + (ag - g) * frac) | 0;
          b = (b + (ab - b) * frac) | 0;
        }

        if (this.hasSurf[m] && y > 0 && mat[i - W] === 0 && !(m === waterId && mixAcid[i] > 80)) {
          r = this.surfR[m];
          g = this.surfG[m];
          b = this.surfB[m];
        }

        // Electrified cell bright shimmer
        if (charge[i] >= 36) {
          const qf = Math.min(0.85, charge[i] / 255);
          r = (r + (255 - r) * qf) | 0;
          g = (g + (248 - g) * qf) | 0;
          b = (b + (140 - b) * qf) | 0;
        } else if (this.hasCore[m] && t > this.hotThresh) {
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
          if (m === 0) {
            out[py * W + px] = 0xffeef2f6;
            continue;
          }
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

    // Draw zoomed camera sub-rect cleanly with pixelated crispness
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this.bufCanvas,
      this.viewX,
      this.viewY,
      this.viewW,
      this.viewH,
      0,
      0,
      this.canvas.width,
      this.canvas.height,
    );

    const sx = this.canvas.width / this.viewW;
    const sy = this.canvas.height / this.viewH;
    const vx = this.viewX;
    const vy = this.viewY;

    // Render live conductive arc discharge bolts
    if (!this.showThermal && w.arcs && w.arcs.length > 0) {
      ctx.save();
      for (let i = 0; i < w.arcs.length; i++) {
        const a = w.arcs[i];
        const alpha = Math.max(0, Math.min(1, a.life / Math.max(0.01, a.maxLife)));
        const x0 = (a.x0 - vx) * sx;
        const y0 = (a.y0 - vy) * sy;
        const x1 = (a.x1 - vx) * sx;
        const y1 = (a.y1 - vy) * sy;
        const mx = (x0 + x1) * 0.5 + (Math.random() - 0.5) * 6 * sx;
        const my = (y0 + y1) * 0.5 + (Math.random() - 0.5) * 6 * sy;

        ctx.strokeStyle = `rgba(253, 224, 71, ${alpha.toFixed(2)})`;
        ctx.lineWidth = Math.max(1.2, sx * 0.75);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(mx, my);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        ctx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.85).toFixed(2)})`;
        ctx.lineWidth = Math.max(0.8, sx * 0.35);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Draw player & AI Wizard avatars with coating tints, diegetic HP bar + thin Mana sliver
    const wizList = Array.isArray(wizard) ? wizard : (wizard ? [wizard] : []);
    for (let i = 0; i < wizList.length; i++) {
      const wz = wizList[i];
      if (!wz || wz.dead) continue;
      const wx = (wz.x - vx) * sx;
      const wy = (wz.y - vy) * sy;
      const isAI = wz.isAI;
      const wand = wandList[i] || null;
      ctx.save();
      // Robe body tinted by dominant active coating
      if (wz.hitFlash > 0) {
        ctx.fillStyle = '#ffffff';
      } else if (wz.shock > 20) {
        ctx.fillStyle = '#fef08a';
      } else if (wz.acid > 20) {
        ctx.fillStyle = '#4ade80';
      } else if (wz.burn > 20) {
        ctx.fillStyle = '#fb923c';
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
      ctx.fillStyle = wz.shock > 20 ? '#a5f3fc' : (isAI ? '#ffae99' : '#ffe082');
      ctx.fillRect(wx + wz.facing * 1.2 * sx, wy - 7.5 * sy, 1.2 * sx, 1.2 * sy);

      // Subtle coating aura crackle for shock / burn
      if (wz.shock > 20) {
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.9)';
        ctx.lineWidth = Math.max(1, sx * 0.4);
        ctx.beginPath();
        ctx.moveTo(wx - 4 * sx, wy - 10 * sy);
        ctx.lineTo(wx + 2 * sx, wy - 6 * sy);
        ctx.lineTo(wx - 2 * sx, wy - 2 * sy);
        ctx.stroke();
      } else if (wz.burn > 20) {
        ctx.fillStyle = 'rgba(255, 132, 32, 0.85)';
        ctx.fillRect(wx - 3.5 * sx, wy - 12 * sy, 2 * sx, 3 * sy);
        ctx.fillRect(wx + 1.5 * sx, wy - 11 * sy, 2 * sx, 3 * sy);
      }

      // Subtle aim wand line
      const mz = wz.getMuzzle();
      ctx.strokeStyle = isAI ? 'rgba(255, 118, 92, 0.85)' : 'rgba(224, 169, 68, 0.85)';
      ctx.lineWidth = Math.max(1.5, sx * 0.55);
      ctx.beginPath();
      ctx.moveTo(wx, wy - wz.h * 0.6 * sy);
      ctx.lineTo((mz.x - vx) * sx + Math.cos(wz.aimAngle) * 10, (mz.y - vy) * sy + Math.sin(wz.aimAngle) * 10);
      ctx.stroke();

      // Diegetic HP bar + thin Mana sliver above avatar
      const barW = 11 * sx;
      const hpH = Math.max(2, 1.5 * sy);
      const mpH = Math.max(1.5, 0.85 * sy);
      const bx = wx - barW * 0.5;
      const by = wy - 17.5 * sy;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
      ctx.fillRect(bx, by, barW, hpH + mpH + 1);
      const hpFrac = Math.max(0, Math.min(1, wz.hp / Math.max(1, wz.maxHp)));
      ctx.fillStyle = isAI ? '#ff5f56' : '#4ade80';
      ctx.fillRect(bx, by, barW * hpFrac, hpH);
      if (wand) {
        const mpFrac = Math.max(0, Math.min(1, wand.mana / Math.max(1, wand.manaMax)));
        ctx.fillStyle = wand.recharging ? '#64748b' : '#38bdf8';
        ctx.fillRect(bx, by + hpH + 1, barW * mpFrac, mpH);
      }
      ctx.restore();
    }

    if (this.showChunks) {
      ctx.strokeStyle = 'rgba(255, 210, 90, 0.35)';
      ctx.lineWidth = 1;
      for (let cy = 0; cy < w.chunksY; cy++) {
        for (let cx = 0; cx < w.chunksX; cx++) {
          if (!w.curActive[cy * w.chunksX + cx]) continue;
          ctx.strokeRect((cx * 32 - vx) * sx, (cy * 32 - vy) * sy, 32 * sx, 32 * sy);
        }
      }
    }
  }
}
