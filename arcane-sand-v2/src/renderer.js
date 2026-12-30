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

  render(spellSystem = null, showCastReticle = false) {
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
          // Subtle muted thermal halo in air only when air itself is hot (> 480°C)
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

        // Top-surface highlight for liquids (high readability)
        if (this.hasSurf[m] && y > 0 && mat[i - W] === 0) {
          r = this.surfR[m];
          g = this.surfG[m];
          b = this.surfB[m];
        }

        // Core heat cue for plasma/hot pixels (> 480°C)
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

        // Blend translucent gases/liquids cleanly against muted background
        const op = this.opacity[m];
        if (op < 0.99) {
          r = (bgr + (r - bgr) * op) | 0;
          g = (bgg + (g - bgg) * op) | 0;
          b = (bgb + (b - bgb) * op) | 0;
        }

        out[i] = (0xff000000 | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
      }
    }

    // Plot in-flight Phase 3 spell stream droplets as pure simulation pixels (zero fake sprites)
    if (spellSystem && spellSystem.particles.length > 0 && !this.showThermal) {
      for (let k = 0; k < spellSystem.particles.length; k++) {
        const p = spellSystem.particles[k];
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

    this.bufCtx.putImageData(this.imageData, 0, 0);

    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.bufCanvas, 0, 0, this.canvas.width, this.canvas.height);

    // Subtle crisp emitter indicator in Cast mode
    if (showCastReticle && spellSystem) {
      const sx = this.canvas.width / W;
      const sy = this.canvas.height / H;
      const ex = spellSystem.originX * sx;
      const ey = spellSystem.originY * sy;
      ctx.save();
      ctx.strokeStyle = 'rgba(224, 169, 68, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ex, ey, 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex + Math.cos(spellSystem.aimAngle) * 18, ey + Math.sin(spellSystem.aimAngle) * 18);
      ctx.stroke();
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
