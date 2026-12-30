/**
 * High-Resolution Procedural-Textured Pixel Blitter (720x432 -> 1440x864):
 * - Precomputed 64x64 tileable pixel-art material texture LUTs (masonry bricks,
 *   sedimentary stone strata, timber planks, riveted steel/copper, fractured obsidian,
 *   crystalline ice, arcane quartz, glittering gold).
 * - Live surface edge bevels, upper-biome mossy rims, overhang shadows, warm abyssal
 *   underglow, glossy liquid meniscus crests, and visible progressive fracture cracks
 *   on damaged solid cover (`life[i] > 0`).
 */

import {
  MAT,
  STATE,
  MAT_STATE,
  MAT_DENSITY,
  MAT_VISCOSITY,
  MAT_CONDUCTIVE,
  MAT_OPACITY,
  MAT_EMISSIVE,
  MAT_HARDNESS,
  MAT_COLOR_R,
  MAT_COLOR_G,
  MAT_COLOR_B,
  MAT_JITTER,
} from './materials.js';
import { CHUNK_SIZE } from './world.js';
import { LightingEngine } from './lighting.js';

export class PixelRenderer {
  constructor(canvas, world, viewW = 720, viewH = 432) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.world = world;
    this.viewW = Math.min(viewW, world.width);
    this.viewH = Math.min(viewH, world.height);

    // Offscreen viewport-resolution buffer for ultra-fast Uint32Array blitting
    this.bufCanvas = document.createElement('canvas');
    this.bufCtx = this.bufCanvas.getContext('2d', { alpha: false });
    this.resize(this.viewW, this.viewH);

    // Cache-friendly 64x64 procedural cavern backdrop + per-material pixel-art texture LUTs
    this.bgTile32 = new Uint32Array(64 * 64);
    this._buildBackgroundTile();
    this.texDelta = this._buildMaterialTextures();

    // Live full-world minimap buffer (aspect-matched to world, e.g. 128x128 for 1792x1792)
    this.mapW = 128;
    this.mapH = Math.max(64, Math.round(128 * (world.height / world.width)));
    this.mapCanvas = document.createElement('canvas');
    this.mapCanvas.width = this.mapW;
    this.mapCanvas.height = this.mapH;
    this.mapCtx = this.mapCanvas.getContext('2d', { alpha: false });
    this.mapImg = this.mapCtx.createImageData(this.mapW, this.mapH);
    this.map32 = new Uint32Array(this.mapImg.data.buffer);
    this._mapTick = 0;

    // Modular real-time shadow (umbra/penumbra) & fake-GI bounce lighting engine
    this.lighting = new LightingEngine();

    this.showChunks = false;
    this.showMinimap = true;
  }

  resize(viewW, viewH) {
    const nextW = Math.max(160, Math.min(this.world.width, Math.round(viewW)));
    const nextH = Math.max(120, Math.min(this.world.height, Math.round(viewH)));
    if (this.bufCanvas.width === nextW && this.bufCanvas.height === nextH && this.pixels32) return;
    this.viewW = nextW;
    this.viewH = nextH;
    this.bufCanvas.width = nextW;
    this.bufCanvas.height = nextH;
    this.imageData = this.bufCtx.createImageData(nextW, nextH);
    this.pixels32 = new Uint32Array(this.imageData.data.buffer);
  }

  _packABGR(r, g, b) {
    return (0xff000000 | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
  }

  _buildMaterialTextures() {
    const luts = {};
    const make = (fn) => {
      const arr = new Int8Array(64 * 64);
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const h = (((x * 374761393 + y * 668265263) ^ (x * 47 + y * 19)) >>> 16) & 255;
          arr[(y << 6) | x] = Math.max(-56, Math.min(56, Math.round(fn(x, y, h))));
        }
      }
      return arr;
    };

    // Sedimentary layered rock with diagonal bedding + micro-fractures
    luts[MAT.STONE] = make((x, y, h) => {
      const band = Math.sin(y * 0.42 + Math.sin(x * 0.19) * 1.8) * 11;
      const crack = ((x + y * 2 + (h & 3)) & 31) === 0 ? -16 : 0;
      return band + crack + ((h & 15) - 7);
    });

    // Deep compressed metamorphic dense rock (tighter dark cleavage)
    luts[MAT.DENSE_ROCK] = make((x, y, h) => {
      const band = Math.sin(y * 0.65 - x * 0.14) * 10;
      const vein = ((x * 3 - y) & 31) === 0 ? 14 : (((x + y * 3) & 31) === 0 ? -18 : 0);
      return band + vein + ((h & 15) - 8);
    });

    // Crisp staggered dungeon ashlar brickwork with dark recessed mortar + top bevel
    luts[MAT.BRICK] = make((x, y, h) => {
      const row = y >> 3;
      const ly = y & 7;
      const lx = (x + (row & 1) * 8) & 15;
      if (ly === 0 || lx === 0) return -34;
      const brickHash = (((x + (row & 1) * 8) >> 4) * 31 + row * 17) & 15;
      const bevel = ly === 1 ? 14 : (lx === 1 ? 8 : (ly === 7 ? -10 : 0));
      return bevel + (brickHash - 7) * 1.4 + ((h & 7) - 3);
    });

    // Warm horizontal wooden planks with grain streaks & iron nails
    luts[MAT.WOOD] = make((x, y, h) => {
      const plankY = y % 6;
      if (plankY === 0) return -28;
      const seamX = (x + ((y / 6) | 0) * 19) & 31;
      if (seamX === 0) return -22;
      if ((seamX === 2 || seamX === 30) && plankY === 3) return -32;
      const grain = Math.sin(x * 0.25 + ((y & 7) * 0.9)) * 7;
      return grain + (plankY === 1 ? 10 : 0) + ((h & 7) - 3);
    });

    // Riveted steel plates with panel joints & metallic sheen
    luts[MAT.METAL] = make((x, y, h) => {
      const lx = x & 15, ly = y & 15;
      if (lx === 0 || ly === 0) return -30;
      if ((lx === 2 || lx === 13) && (ly === 2 || ly === 13)) return 26;
      const sheen = ((x + y) & 15) < 3 ? 11 : 0;
      return sheen + (ly === 1 ? 12 : (ly === 15 ? -10 : 0)) + ((h & 7) - 4);
    });

    // Heavy armored deep Vault Steel bunker plating with diagonal bracing & bolts
    luts[MAT.VAULT_STEEL] = make((x, y, h) => {
      const lx = x & 15, ly = y & 15;
      if (lx === 0 || ly === 0 || lx === 15 || ly === 15) return -34;
      if ((lx === 3 || lx === 12) && (ly === 3 || ly === 12)) return 30;
      const brace = (lx === ly || lx + ly === 15) ? -12 : 0;
      return brace + (ly === 1 ? 14 : 0) + ((h & 7) - 4);
    });

    // Burnished conductive copper conduit & ore veins
    luts[MAT.COPPER] = make((x, y, h) => {
      const lx = x & 7, ly = y & 7;
      const seam = (lx === 0 || ly === 0) ? -18 : 0;
      const shine = Math.sin((x - y) * 0.35) * 15;
      return seam + shine + ((h & 15) - 7);
    });

    // Razor-sharp volcanic obsidian glass striations
    luts[MAT.OBSIDIAN] = make((x, y, h) => {
      const shear = ((x * 2 + y) & 15) === 0 ? 18 : (((x * 2 - y) & 15) === 0 ? -16 : 0);
      return shear + ((h & 15) - 8);
    });

    // Brittle vitrified Glass with bright diagonal specular reflections
    luts[MAT.GLASS] = make((x, y, h) => {
      const glint = ((x + y) & 15) < 2 ? 36 : (((x + y) & 15) === 6 ? 16 : -14);
      const pane = ((x & 15) === 0 || (y & 15) === 0) ? 18 : 0;
      return glint + pane + ((h & 7) - 4);
    });

    // Translucent diagonal frosted ice streaks
    luts[MAT.ICE] = make((x, y, h) => {
      const streak = ((x + y) & 15) < 3 ? 28 : (((x - y) & 15) === 0 ? -12 : 0);
      return streak + ((h & 7) - 3);
    });

    // Stratified anthracite coal seams with dark glints
    luts[MAT.COAL] = make((x, y, h) => {
      const seam = (y & 3) === 0 ? -10 : 4;
      const glint = h > 238 ? 26 : 0;
      return seam + glint + ((h & 7) - 4);
    });

    // Faceted glowing arcane crystal prisms
    luts[MAT.CRYSTAL] = make((x, y, h) => {
      const facet = (((x + y * 2) & 7) < 2) ? 32 : ((((x * 2 - y) & 7) < 2) ? -14 : 6);
      return facet + ((h & 7) - 3);
    });

    // Organic earthy pebble speckle for dirt
    luts[MAT.DIRT] = make((x, y, h) => {
      const clod = Math.sin(x * 0.35) * Math.cos(y * 0.35) * 9;
      return clod + ((h & 15) - 7);
    });

    return luts;
  }

  _buildBackgroundTile() {
    const isLight = typeof document !== 'undefined' && document.documentElement.classList.contains('light');
    const baseR = isLight ? 24 : 15;
    const baseG = isLight ? 28 : 19;
    const baseB = isLight ? 35 : 25;

    for (let y = 0; y < 64; y++) {
      const brickRow = y >> 3;
      const mortarY = (y & 7) === 0;
      const archBand = (y === 16 || y === 48) ? -3 : 0;
      for (let x = 0; x < 64; x++) {
        const bx = (x + (brickRow & 1) * 8) & 15;
        const mortarX = bx === 0;
        const pillarRelief = (x >= 28 && x <= 35) ? 3 : 0;
        const grain = (((x * 374761393 + y * 668265263) ^ (x * 29)) & 7) - 3;
        const brickShade = (mortarX || mortarY) ? -5 : ((((x + (brickRow & 1) * 8) >> 4) + brickRow) & 1 ? 2 : -1);
        const r = Math.max(6, Math.min(54, baseR + grain + brickShade + pillarRelief + archBand));
        const g = Math.max(8, Math.min(58, baseG + grain + brickShade + pillarRelief + archBand));
        const b = Math.max(12, Math.min(68, baseB + grain + brickShade + pillarRelief + archBand + 2));
        this.bgTile32[(y << 6) | x] = this._packABGR(r, g, b);
      }
    }
  }

  syncTheme() {
    this._buildBackgroundTile();
  }

  _refreshMinimap() {
    const world = this.world;
    const mw = this.mapW;
    const mh = this.mapH;
    const sx = world.width / mw;
    const sy = world.height / mh;
    const mat = world.mat;
    const ch = world.charge;
    const out = this.map32;

    for (let my = 0; my < mh; my++) {
      const wy = Math.floor((my + 0.5) * sy);
      const rowOff = wy * world.width;
      const mRow = my * mw;
      for (let mx = 0; mx < mw; mx++) {
        const wx = Math.floor((mx + 0.5) * sx);
        const wi = rowOff + wx;
        const m = mat[wi];
        if (m === MAT.AIR) {
          out[mRow + mx] = 0xff19130f;
        } else if (ch[wi] >= 8) {
          out[mRow + mx] = 0xffffef75;
        } else {
          out[mRow + mx] = this._packABGR(MAT_COLOR_R[m], MAT_COLOR_G[m], MAT_COLOR_B[m]);
        }
      }
    }
    this.mapCtx.putImageData(this.mapImg, 0, 0);
  }

  render(sim, input) {
    const world = this.world;
    const W = world.width;
    const H = world.height;
    const vw = this.viewW;
    const vh = this.viewH;
    const camX = Math.max(0, Math.min(W - vw, Math.floor(sim.camX)));
    const camY = Math.max(0, Math.min(H - vh, Math.floor(sim.camY)));

    const mat = world.mat;
    const life = world.life;
    const wet = world.wet;
    const charge = world.charge;
    const cvar = world.colorVar;
    const velX = world.velX;
    const velY = world.velY;
    const out = this.pixels32;
    const bgTile = this.bgTile32;
    const texDelta = this.texDelta;
    const tick = world.tick;
    const crystalPulse = Math.round(Math.sin(tick * 0.08) * 14);
    const skyCutoff = H * 0.25;
    const abyssStart = H * 0.78;
    const mossMinY = H * 0.20;
    const mossMaxY = H * 0.58;
    const mossMaxX = W * 0.58;

    // 1. Blit visible viewport slice: fast Rust + C++17 WASM ABGR32 kernel when active, JS fallback otherwise
    const wasmState = typeof window !== 'undefined' ? window.__arcaneWasm : null;
    const usedWasm =
      wasmState &&
      wasmState.active &&
      wasmState.renderEnabled &&
      wasmState.core &&
      wasmState.core.renderViewport(out, world, camX, camY, vw, vh, 255);

    if (!usedWasm) for (let sy = 0; sy < vh; sy++) {
      const wy = camY + sy;
      const wRow = wy * W + camX;
      const oRow = sy * vw;
      const bgRow = (wy & 63) << 6;
      const isSky = wy < skyCutoff;
      const isAbyss = wy > abyssStart;
      const isMossRow = wy >= mossMinY && wy <= mossMaxY && camX < mossMaxX;

      for (let sx = 0; sx < vw; sx++) {
        const wi = wRow + sx;
        const m = mat[wi];
        const wx = camX + sx;
        const tIdx = bgRow | (wx & 63);
        const bgVal = bgTile[tIdx];

        if (m === MAT.AIR) {
          let bv = bgVal;
          if (isAbyss) {
            const r = Math.min(255, (bv & 255) + 10);
            const g = (bv >>> 8) & 255;
            const b = Math.max(0, ((bv >>> 16) & 255) - 5);
            bv = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
          } else if (isSky) {
            const r = Math.max(0, (bv & 255) - 2);
            const g = Math.min(255, ((bv >>> 8) & 255) + 4);
            const b = Math.min(255, ((bv >>> 16) & 255) + 12);
            bv = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
          }
          out[oRow + sx] = bv;
          continue;
        }

        const bgR = bgVal & 255;
        const bgG = (bgVal >>> 8) & 255;
        const bgB = (bgVal >>> 16) & 255;
        const v = cvar[wi];
        const st = MAT_STATE[m];
        const ch = charge[wi];

        // Electrified Steam Storm Cloud: dark thunderhead mist crackling with electric cyan-white veins
        if (m === MAT.STEAM && ch >= 8) {
          const arc = ((wx * 5 + wy * 3 + tick * 7) & 7) === 0 || ((wx * 3 - wy * 5 + tick * 5) & 11) === 0;
          const a = Math.min(210, 88 + (life[wi] << 1));
          const ia = 255 - a;
          const cr = arc ? 225 : 74;
          const cg = arc ? 250 : 122;
          const cb = arc ? 255 : 176;
          const r = (cr * a + bgR * ia) >> 8;
          const g = (cg * a + bgG * ia) >> 8;
          const b = (cb * a + bgB * ia) >> 8;
          out[oRow + sx] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
          continue;
        }

        if (m === MAT.SPARK) {
          const core = ((wx + wy + tick * 3) & 1) === 0;
          out[oRow + sx] = core ? 0xffffffff : 0xffffe664;
          continue;
        }

        let r = MAT_COLOR_R[m];
        let g = MAT_COLOR_G[m];
        let b = MAT_COLOR_B[m];

        if (m === MAT.FIRE) {
          // Multi-stage blackbody flame: white-gold core -> orange body -> translucent crimson tips
          const l = life[wi];
          const flick = ((wx * 3 + wy * 5 + tick * 3) & 7) - 3;
          if (l > 34) {
            r = 255; g = Math.min(255, 242 + flick * 3); b = Math.max(120, 178 + flick * 8);
          } else if (l > 16) {
            r = 255; g = Math.max(84, Math.min(210, 146 + flick * 10)); b = Math.max(16, 36 + flick * 4);
          } else {
            const a = Math.max(64, Math.min(230, l * 14));
            const ia = 255 - a;
            r = (224 * a + bgR * ia) >> 8;
            g = (56 * a + bgG * ia) >> 8;
            b = (18 * a + bgB * ia) >> 8;
          }
        } else if (m === MAT.WATER) {
          // Translucent depth-shaded water + velocity-reactive aerated white-cyan seafoam!
          const airUp = wy > 0 && mat[wi - W] === MAT.AIR;
          const airSide = (wx > 0 && mat[wi - 1] === MAT.AIR) || (wx < W - 1 && mat[wi + 1] === MAT.AIR);
          const deep = !airUp && wy > 3 && mat[wi - W * 4] === MAT.WATER;
          const spd = Math.abs(velX[wi]) + Math.abs(velY[wi]);
          const caustic = ((((wx + (tick >> 2)) ^ (wy - (tick >> 3))) & 7) === 0) ? 18 : 0;
          const foam = spd > 220 ? Math.min(145, ((spd - 210) >> 2) + ((wx + wy + tick) & 3) * 14) : 0;
          const crest = airUp ? 72 : (airSide ? 36 : 0);
          const depthDark = deep ? -22 : 12;
          const wr = Math.max(14, Math.min(255, 36 + depthDark + caustic + crest + foam));
          const wg = Math.max(68, Math.min(255, 146 + depthDark + caustic + crest + ((foam * 5) >> 2)));
          const wb = Math.max(140, Math.min(255, 224 + (depthDark >> 1) + (caustic >> 1) + (crest >> 1) + (foam >> 1)));
          // Blend semi-translucently over background (less translucent in deep pools or whitewater foam)
          const alpha = Math.min(248, (deep ? 222 : 178) + (foam >> 1) + (crest >> 1));
          const ia = 255 - alpha;
          r = (wr * alpha + bgR * ia) >> 8;
          g = (wg * alpha + bgG * ia) >> 8;
          b = (wb * alpha + bgB * ia) >> 8;
        } else if (m === MAT.LAVA) {
          // Incandescent convective molten core + cooling charcoal-crimson basaltic crust with glowing cracks!
          const airEdge = (wy > 0 && mat[wi - W] === MAT.AIR)
            || (wx > 0 && mat[wi - 1] === MAT.AIR)
            || (wx < W - 1 && mat[wi + 1] === MAT.AIR);
          const vein = ((wx * 2 + wy * 3 + (tick >> 3)) & 15);
          if (airEdge) {
            // Cooling slag crust split by molten orange-gold fissures
            if (vein <= 2) {
              r = 255; g = 186; b = 52;
            } else {
              r = 104 + (v & 15); g = 26 + (v & 7); b = 18;
            }
          } else {
            const pulse = (((wx >> 1) + (wy >> 1) + (tick >> 4)) & 7);
            const hot = vein <= 2 || pulse === 0;
            r = hot ? 255 : Math.min(255, 224 + (v & 15));
            g = hot ? 214 : Math.max(48, 86 + pulse * 14 + (v & 15));
            b = hot ? 76 : 16 + (pulse << 1);
          }
        } else if (m === MAT.SLIME) {
          // Glossy translucent magenta-violet gel with sticky wall-cling sheen & drifting gel bubbles
          const airUp = wy > 0 && mat[wi - W] === MAT.AIR;
          const stickWall = (wx > 0 && MAT_STATE[mat[wi - 1]] === STATE.SOLID)
            || (wx < W - 1 && MAT_STATE[mat[wi + 1]] === STATE.SOLID)
            || (wy > 0 && MAT_STATE[mat[wi - W]] === STATE.SOLID);
          const bubble = (((wx + (wy >> 1)) & 7) === 1 && ((wy - (tick >> 4)) & 7) === 2) ? 62 : 0;
          const spec = (airUp || stickWall) ? 54 : 0;
          const sr = Math.min(255, 168 + (v >> 1) + spec + bubble);
          const sg = Math.min(238, 68 + (v >> 1) + spec + bubble);
          const sb = Math.min(255, 206 + (v >> 1) + spec + (bubble >> 1));
          const alpha = airUp || stickWall ? 228 : 186;
          const ia = 255 - alpha;
          r = (sr * alpha + bgR * ia) >> 8;
          g = (sg * alpha + bgG * ia) >> 8;
          b = (sb * alpha + bgB * ia) >> 8;
        } else if (m === MAT.OIL) {
          // Deep glossy petrol-black with animated rainbow thin-film iridescence!
          const airUp = wy > 0 && mat[wi - W] === MAT.AIR;
          const phase = (wx + (wy << 1) + (tick >> 2)) & 31;
          let irR = 0, irG = 0, irB = 0;
          if (phase < 6) { irR = 14; irG = 58; irB = 72; }        // peacock cyan
          else if (phase < 12) { irR = 54; irG = 22; irB = 70; }  // petrol magenta-violet
          else if (phase < 17) { irR = 68; irG = 52; irB = 18; }  // slick gold
          const scale = airUp ? 2 : 1;
          r = Math.min(210, 22 + (v & 7) + irR * scale + (airUp ? 18 : 0));
          g = Math.min(210, 20 + (v & 7) + irG * scale + (airUp ? 16 : 0));
          b = Math.min(225, 28 + (v & 7) + irB * scale + (airUp ? 20 : 0));
        } else if (m === MAT.ACID) {
          // Boiling neon chartreuse with rapid rising fizz bubbles & bright caustic froth on contact!
          const airUp = wy > 0 && mat[wi - W] === MAT.AIR;
          const touchCorrode = (wy < H - 1 && MAT_STATE[mat[wi + W]] === STATE.SOLID)
            || (wx > 0 && MAT_STATE[mat[wi - 1]] === STATE.SOLID)
            || (wx < W - 1 && MAT_STATE[mat[wi + 1]] === STATE.SOLID);
          const fizz = (((wx * 5 + (wy + (tick >> 1)) * 3) & 15) === 0) ? 95 : 0;
          const froth = touchCorrode ? (48 + (((wx + tick * 2) & 3) * 18)) : 0;
          const crest = airUp ? 42 : 0;
          r = Math.min(248, 108 + fizz + froth + crest);
          g = Math.min(255, 238 + (fizz >> 1) + (froth >> 2));
          b = Math.min(210, 44 + fizz + froth + (crest >> 1));
        } else if (st === STATE.GAS) {
          // Distinct gas visuals: billowing dark charcoal SMOKE vs bright crisp airy STEAM
          const l = life[wi];
          if (m === MAT.SMOKE) {
            const swirl = Math.sin((wx * 0.12) + (wy * 0.08) + tick * 0.06);
            const billow = Math.round(swirl * 16) + (v >> 1);
            const baseAlpha = 205;
            const alpha = Math.max(48, Math.min(baseAlpha, l * 2 + 40));
            const ia = 255 - alpha;
            const gr = Math.max(14, Math.min(110, 42 + billow + (swirl > 0.55 ? 8 : 0)));
            const gg = Math.max(14, Math.min(110, 44 + billow + (swirl > 0.55 ? 6 : 0)));
            const gb = Math.max(18, Math.min(120, 52 + billow));
            r = (gr * alpha + bgR * ia) >> 8;
            g = (gg * alpha + bgG * ia) >> 8;
            b = (gb * alpha + bgB * ia) >> 8;
          } else if (m === MAT.STEAM) {
            const wisp = (((wx + (wy >> 1) - (tick >> 1)) & 7) < 2) ? 20 : 0;
            const alpha = Math.max(28, Math.min(128, l * 3 + 22));
            const ia = 255 - alpha;
            const gr = Math.min(255, 222 + (v >> 2) + wisp);
            const gg = Math.min(255, 236 + (v >> 2) + wisp);
            const gb = Math.min(255, 250 + (v >> 2) + wisp);
            r = (gr * alpha + bgR * ia) >> 8;
            g = (gg * alpha + bgG * ia) >> 8;
            b = (gb * alpha + bgB * ia) >> 8;
          } else {
            const wisp = (((wx + (wy >> 1) + (tick >> 2)) & 7) === 0) ? 18 : 0;
            const baseAlpha = m === MAT.TOXIC_GAS ? 165 : 152;
            const alpha = Math.max(36, Math.min(baseAlpha, l * 4 + 28));
            const ia = 255 - alpha;
            const gr = Math.min(255, r + (v >> 1) + wisp);
            const gg = Math.min(255, g + (v >> 1) + wisp);
            const gb = Math.min(255, b + (v >> 1) + wisp);
            r = (gr * alpha + bgR * ia) >> 8;
            g = (gg * alpha + bgG * ia) >> 8;
            b = (gb * alpha + bgB * ia) >> 8;
          }
        } else if (st === STATE.LIQUID) {
          // Property-driven Custom Liquid Shader (Mercury -> liquid chrome, viscous -> gel, thin -> translucent)
          const airUp = wy > 0 && mat[wi - W] === MAT.AIR;
          const airDown = wy < H - 1 && mat[wi + W] === MAT.AIR;
          if (MAT_DENSITY[m] >= 500 && MAT_CONDUCTIVE[m] > 0) {
            // Liquid Chrome / Quicksilver specular metallic shading!
            const mirror = (((wx + (tick >> 2)) - (wy << 1)) & 15) < 3 ? 44 : 0;
            const chromeDelta = airUp ? 78 : (airDown ? -52 : ((v & 7) - 4) * 3 + mirror);
            r = Math.max(24, Math.min(255, r + chromeDelta));
            g = Math.max(28, Math.min(255, g + chromeDelta + 4));
            b = Math.max(34, Math.min(255, b + chromeDelta + 10));
          } else if (MAT_VISCOSITY[m] >= 55) {
            const bubble = (((wx + wy) & 7) === 0 && ((wy - (tick >> 3)) & 7) === 0) ? 45 : 0;
            const crest = airUp ? 42 : 0;
            r = Math.min(255, r + (v >> 1) + bubble + crest);
            g = Math.min(255, g + (v >> 1) + bubble + crest);
            b = Math.min(255, b + (v >> 1) + bubble + crest);
          } else {
            const spd = Math.abs(velX[wi]) + Math.abs(velY[wi]);
            const foam = spd > 220 ? Math.min(95, (spd - 210) >> 2) : 0;
            const crest = airUp ? 48 : 0;
            const lr = Math.min(255, r + (v >> 1) + crest + foam);
            const lg = Math.min(255, g + (v >> 1) + crest + foam);
            const lb = Math.min(255, b + (v >> 1) + crest + foam);
            const alpha = MAT_OPACITY[m] <= 1 ? 196 : 240;
            const ia = 255 - alpha;
            r = (lr * alpha + bgR * ia) >> 8;
            g = (lg * alpha + bgG * ia) >> 8;
            b = (lb * alpha + bgB * ia) >> 8;
          }
        } else if (st === STATE.POWDER) {
          // Persistent per-grain powder shading so individual rolling grains are unmistakable!
          const airUp = wy > 0 && mat[wi - W] === MAT.AIR;
          if (m === MAT.SAND) {
            const grain = v * 2;
            const ivory = v > 10 ? 22 : 0;
            r = Math.max(120, Math.min(248, r + grain + ivory + (airUp ? 18 : 0)));
            g = Math.max(95, Math.min(226, g + grain + ivory + (airUp ? 14 : 0)));
            b = Math.max(55, Math.min(182, b + (grain >> 1) + ivory));
          } else if (m === MAT.GUNPOWDER) {
            // Fine matte charcoal dust flecked with crisp pale saltpeter crystals
            const fleck = v > 11 ? 66 : (v < -10 ? -16 : v);
            r = Math.max(24, Math.min(156, r + fleck + (airUp ? 10 : 0)));
            g = Math.max(24, Math.min(156, g + fleck + (airUp ? 10 : 0)));
            b = Math.max(28, Math.min(168, b + fleck + (airUp ? 12 : 0)));
          } else if (m === MAT.MUD) {
            // Heavy wet clods with dark glossy sheen on exposed ridges
            const clod = (v >> 1) * 3;
            const gloss = (airUp && ((wx + wy) & 3) === 0) ? 34 : 0;
            r = Math.max(32, Math.min(150, r + clod + gloss));
            g = Math.max(24, Math.min(126, g + clod + gloss));
            b = Math.max(18, Math.min(110, b + clod + gloss));
          } else if (m === MAT.SULFUR) {
            const chalk = v * 2 + (airUp ? 22 : 0);
            r = Math.max(150, Math.min(255, r + chalk));
            g = Math.max(135, Math.min(252, g + chalk));
            b = Math.max(20, Math.min(120, b + (v >> 1)));
          } else if (m === MAT.GOLD) {
            const glint = ((wx * 7 + wy * 13 + (tick >> 2)) & 31) === 0 ? 58 : 0;
            const j = (v * MAT_JITTER[m]) >> 4;
            r = Math.min(255, r + j + glint + (airUp ? 18 : 0));
            g = Math.min(255, g + j + glint + (airUp ? 14 : 0));
            b = Math.min(230, b + (j >> 1) + (glint >> 1));
          } else if (m === MAT.RUST_FLAKE) {
            const flake = v * 2;
            r = Math.max(40, Math.min(188, r + flake + (v < -6 ? 26 : 0)));
            g = Math.max(64, Math.min(210, g + flake));
            b = Math.max(52, Math.min(185, b + (flake >> 1)));
          } else {
            // Custom powder grains
            const grain = v * 2 + (airUp ? 16 : 0);
            r = Math.max(0, Math.min(255, r + grain));
            g = Math.max(0, Math.min(255, g + grain));
            b = Math.max(0, Math.min(255, b + grain));
          }
        } else {
          const lut = texDelta[m];
          let delta = lut ? lut[tIdx] : ((v * MAT_JITTER[m]) >> 4);
          if (m === MAT.CRYSTAL) delta += crystalPulse;

          // Surface edge rim lighting, mossy upper-biome crests & overhang drop shadows!
          const airUp = wy > 0 && mat[wi - W] === MAT.AIR;
          const airDown = wy < H - 1 && mat[wi + W] === MAT.AIR;
          if (airUp) {
            if (isMossRow && (m === MAT.STONE || m === MAT.DIRT) && wx < mossMaxX) {
              r = 66 + (v & 7); g = 136 + (v & 15); b = 70 + (v & 7);
              delta = 6;
            } else {
              delta += 20;
            }
          } else if (airDown) {
            if (isAbyss && m !== MAT.WOOD) {
              r = Math.min(255, r + 24);
              g = Math.min(255, g + 6);
            } else {
              delta -= 16;
            }
          }

          // Progressive structural fracture cracks on damaged hard solids (`life[wi] > 0`)!
          if (st === STATE.SOLID && m !== MAT.EMBER && life[wi] > 0) {
            const hard = MAT_HARDNESS[m] || 1;
            const dmgFrac = Math.min(1, life[wi] / hard);
            const crackLine = ((wx * 3 + wy * 5 + (v & 3)) & 7) === 0 || ((wx * 5 - wy * 3) & 7) === 0;
            delta -= crackLine ? Math.round(58 * dmgFrac + 18) : Math.round(22 * dmgFrac);
          }

          r = Math.max(0, Math.min(255, r + delta));
          g = Math.max(0, Math.min(255, g + delta));
          b = Math.max(0, Math.min(255, b + delta));
        }

        // Live electric current veins across energized conductors (Copper, Water, Metal, Acid, Mercury)
        if (ch >= 8) {
          const bolt = ((wx * 3 + wy * 5 + tick * 7) & 3) === 0;
          if (bolt) {
            r = 240; g = 252; b = 255;
          } else {
            r = Math.min(255, (r >> 1) + 74);
            g = Math.min(255, (g >> 1) + 148);
            b = Math.min(255, (b >> 1) + 178);
          }
        }

        if (wet && wet[wi]) {
          // Damp surface: darker, slightly blue, with a faint sheen
          const wf = wet[wi] / 255;
          r = Math.max(0, r - ((r * 0.32 * wf) | 0));
          g = Math.max(0, g - ((g * 0.2 * wf) | 0));
          b = Math.min(255, b + ((18 * wf) | 0) + ((((wi + tick) & 31) === 0) ? 20 : 0));
        }

        out[oRow + sx] = (0xff000000 | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
      }
    }

    // 1b. Smoothly animated elemental mixing gradients (works for BOTH WASM & JS renderers; zero cost when no cells are mixed)
    const mixKind = world.mixKind;
    const mixConc = world.mixConc;
    if (mixKind && mixConc && world.hasMixedCells) {
      for (let sy = 0; sy < vh; sy++) {
        const wy = camY + sy;
        const wRow = wy * W + camX;
        const oRow = sy * vw;
        for (let sx = 0; sx < vw; sx++) {
          const wi = wRow + sx;
          const mc = mixConc[wi];
          if (mc === 0 || mat[wi] !== MAT.WATER) continue;
          const mk = mixKind[wi];
          if (mk === 0) continue;

          const wx = camX + sx;
          const wave = Math.sin(wx * 0.16 + wy * 0.11 - tick * 0.08) * 0.07;
          let t = mc / 255 + wave;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;

          const px = out[oRow + sx];
          let r = px & 255;
          let g = (px >>> 8) & 255;
          let b = (px >>> 16) & 255;

          if (mk === 1) {
            // Acid absorbed in Water: blue -> murky teal-lime -> toxic contaminated green -> bright acid
            let tr, tg, tb;
            if (t < 0.5) {
              const u = t * 2;
              tr = 62 + (108 - 62) * u;
              tg = 182 + (218 - 182) * u;
              tb = 148 + (86 - 148) * u;
            } else {
              const u = (t - 0.5) * 2;
              tr = 108 + (142 - 108) * u;
              tg = 218 + (255 - 218) * u;
              tb = 86 + (62 - 86) * u;
            }
            const blend = Math.min(1, t * 1.15);
            r = (r + (tr - r) * blend) | 0;
            g = (g + (tg - g) * blend) | 0;
            b = (b + (tb - b) * blend) | 0;
            if (t > 0.45 && ((wx * 7 + wy * 13 + tick * 3) & 31) === 0) {
              r = Math.min(255, r + 42);
              g = Math.min(255, g + 55);
            }
          } else if (mk === 2) {
            // Dirt absorbed in Water: clear blue -> murky silty water -> brown slurry -> thick mud
            let tr, tg, tb;
            if (t < 0.5) {
              const u = t * 2;
              tr = 98 + (110 - 98) * u;
              tg = 114 + (86 - 114) * u;
              tb = 102 + (62 - 102) * u;
            } else {
              const u = (t - 0.5) * 2;
              tr = 110 + (78 - 110) * u;
              tg = 86 + (60 - 86) * u;
              tb = 62 + (44 - 62) * u;
            }
            const blend = Math.min(1, t * 1.2);
            r = (r + (tr - r) * blend) | 0;
            g = (g + (tg - g) * blend) | 0;
            b = (b + (tb - b) * blend) | 0;
          } else if (mk === 3) {
            // Slime diluted in Water: translucent purple-magenta sheen
            const blend = Math.min(0.85, t * 0.9);
            r = (r + (168 - r) * blend) | 0;
            g = (g + (82 - g) * blend) | 0;
            b = (b + (206 - b) * blend) | 0;
          }

          out[oRow + sx] = (0xff000000 | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
        }
      }
    }

    this.bufCtx.putImageData(this.imageData, 0, 0);

    // 2. Scale viewport cleanly onto crisp full-device canvas
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    ctx.imageSmoothingEnabled = false;

    ctx.save();
    if (sim.screenShake > 0.2) {
      const sx = (Math.random() - 0.5) * sim.screenShake * 2;
      const sy = (Math.random() - 0.5) * sim.screenShake * 2;
      ctx.translate(sx, sy);
    }

    ctx.drawImage(this.bufCanvas, 0, 0, cw, ch);

    // 2B. Real-time dynamic shadow casting (umbra/penumbra), emissive glows & fake GI bounce
    if (this.lighting && this.lighting.enabled) {
      const camMoved = this._lastLightCamX !== camX || this._lastLightCamY !== camY || this._lastLightVw !== vw || this._lastLightVh !== vh;
      if (camMoved || ((world.tick & 1) === 0)) {
        this.lighting.compute(world, sim, camX, camY, vw, vh);
        this._lastLightCamX = camX;
        this._lastLightCamY = camY;
        this._lastLightVw = vw;
        this._lastLightVh = vh;
      }
      this.lighting.composite(ctx, cw, ch, vw, vh);
    }

    const scaleX = cw / vw;
    const scaleY = ch / vh;
    ctx.save();
    ctx.scale(scaleX, scaleY);
    ctx.translate(-camX, -camY);

    // 3. Optional Active Chunk Dirty-Rect Debugger Overlay
    if (this.showChunks) {
      ctx.lineWidth = 0.9;
      const cMinX = Math.max(0, camX >> 5);
      const cMaxX = Math.min(world.chunksX - 1, (camX + vw) >> 5);
      const cMinY = Math.max(0, camY >> 5);
      const cMaxY = Math.min(world.chunksY - 1, (camY + vh) >> 5);

      for (let cy = cMinY; cy <= cMaxY; cy++) {
        for (let cx = cMinX; cx <= cMaxX; cx++) {
          const ci = cy * world.chunksX + cx;
          if (world.curActive[ci]) {
            ctx.strokeStyle = 'rgba(102, 232, 130, 0.6)';
            ctx.strokeRect(
              world.curMinX[ci],
              world.curMinY[ci],
              world.curMaxX[ci] - world.curMinX[ci] + 1,
              world.curMaxY[ci] - world.curMinY[ci] + 1
            );
          } else {
            ctx.strokeStyle = 'rgba(130, 150, 175, 0.16)';
            ctx.strokeRect(cx * CHUNK_SIZE, cy * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE);
          }
        }
      }
    }

    // 3B. Draw Placed Point Lights & Area Lights
    if (this.lighting && this.lighting.placedLights.length > 0) {
      for (const pl of this.lighting.placedLights) {
        if (pl.x < camX - 24 || pl.x > camX + vw + 24 || pl.y < camY - 24 || pl.y > camY + vh + 24) continue;
        ctx.save();
        ctx.fillStyle = pl.color;
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 0.7;
        if (pl.type === 'area') {
          const halfW = Math.max(4, pl.area * 3.2);
          ctx.fillRect(pl.x - halfW, pl.y - 1.5, halfW * 2, 3);
          ctx.strokeRect(pl.x - halfW, pl.y - 1.5, halfW * 2, 3);
        } else {
          ctx.beginPath();
          ctx.arc(pl.x, pl.y, 2.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 4. Draw Visible Collectible Procedural Wand Shrines
    const nearest = sim.getNearestPickup();
    for (const p of sim.pickups) {
      if (p.x < camX - 24 || p.x > camX + vw + 24 || p.y < camY - 24 || p.y > camY + vh + 24) continue;
      const bob = Math.sin(p.bobPhase) * 2.2;
      const px = p.x;
      const py = p.y + bob;

      const glow = ctx.createRadialGradient(px, py, 1, px, py, 13);
      glow.addColorStop(0, p.wand.palette.gem + '66');
      glow.addColorStop(1, p.wand.palette.gem + '00');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(px, py, 13, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(-0.55);
      ctx.fillStyle = p.wand.palette.body;
      ctx.fillRect(-7.5, -1.5, 13, 3);
      ctx.fillStyle = p.wand.palette.trim;
      ctx.fillRect(2.5, -2.2, 3, 4.4);
      ctx.fillStyle = p.wand.palette.gem;
      ctx.fillRect(5.2, -1.8, 3.2, 3.6);
      ctx.restore();

      if (p === nearest) {
        ctx.fillStyle = 'rgba(15, 20, 28, 0.9)';
        ctx.fillRect(px - 42, py - 24, 84, 12);
        ctx.fillStyle = '#f5d27a';
        ctx.font = 'bold 7.5px monospace';
        ctx.textAlign = 'center';
        ctx.fillText('[E] ' + p.wand.name.slice(0, 14), px, py - 15.5);
      }
    }

    // 5. Draw Registered Wizards & Elastic Sticky Spider-Web Strands
    for (const wiz of sim.wizards || [sim.wizard]) {
      if (!wiz || wiz.dead) continue;
      if (wiz.x < camX - 36 || wiz.x > camX + vw + 36 || wiz.y < camY - 40 || wiz.y > camY + vh + 36) continue;
      this._drawWizard(ctx, wiz, sim.time);
      if (wiz.stickyStrands && wiz.stickyStrands.length > 0) {
        this._drawStickyStrands(ctx, wiz, sim.time);
      }
    }

    // 6. Draw Active Projectiles (Pure Pixel-Native — ZERO 2D vector circular balls!)
    // Elemental streams & jets render directly through the live pixel simulation;
    // only electric bolts draw jagged lightning arcs, Force Pulse draws subtle wind streaks,
    // and physical Crater Charges draw a tiny 3x3 pixel-art iron canister with a spark fuse.
    for (const p of sim.projectiles) {
      if (p.x < camX - 24 || p.x > camX + vw + 24 || p.y < camY - 24 || p.y > camY + vh + 24) continue;
      const isElectricProj = p.spellId === 'LIGHTNING' || p.spellId === 'SPARK_BOLT' || p.spellId === 'SPARK_TRIGGER' || p.mods?.electricArc ||
        (p.customSpec && (p.customSpec.coreMat === MAT.SPARK || p.customSpec.trailMat === MAT.SPARK || p.customSpec.impactMod === 'electrify'));
      if (isElectricProj) {
        const tailX = p.x - (p.vx || 0) * 0.032;
        const tailY = p.y - (p.vy || 0) * 0.032;
        this._drawLightningBolt(ctx, tailX, tailY, p.x, p.y, 1.0, p.spellId === 'LIGHTNING' ? 1.15 : 0.85, ((p.x * 31) ^ (p.y * 17) ^ (world.tick >> 1)) >>> 0, 0);
      } else if (p.spellId === 'FORCE_PULSE') {
        const spd = Math.hypot(p.vx || 1, p.vy || 0) || 1;
        const dx = (p.vx || 1) / spd;
        const dy = (p.vy || 0) / spd;
        const nx = -dy, ny = dx;
        ctx.strokeStyle = 'rgba(230, 224, 195, 0.58)';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        for (let k = -1; k <= 1; k++) {
          const ox = p.x + nx * k * 2.8 - dx * Math.abs(k) * 1.6;
          const oy = p.y + ny * k * 2.8 - dy * Math.abs(k) * 1.6;
          ctx.moveTo(ox, oy);
          ctx.lineTo(ox - dx * 6.5, oy - dy * 6.5);
        }
        ctx.stroke();
      } else if (p.spellId === 'BOMB') {
        ctx.fillStyle = '#383e48';
        ctx.fillRect(Math.round(p.x - 1.5), Math.round(p.y - 1.5), 3, 3);
        ctx.fillStyle = (world.tick & 2) ? '#ffaa38' : '#fff0a6';
        ctx.fillRect(Math.round(p.x - 0.5), Math.round(p.y - 2.5), 1, 1);
      }
      // All elemental spells (Water, Fire, Acid, Steam, Smoke, Oil, Lava, Slime, Custom)
      // stream real simulated pixels in PixelWorld — zero 2D vector circles drawn!
    }

    // 6B. Multi-Pass Branching Lightning Bolts & Conductive Arcing Discharges
    if (world.arcs && world.arcs.length > 0) {
      const flick = world.tick >> 1;
      for (const a of world.arcs) {
        const minX = Math.min(a.x0, a.x1);
        const maxX = Math.max(a.x0, a.x1);
        const minY = Math.min(a.y0, a.y1);
        const maxY = Math.max(a.y0, a.y1);
        if (maxX < camX - 24 || minX > camX + vw + 24 || maxY < camY - 24 || minY > camY + vh + 24) continue;
        const alpha = Math.max(0.15, Math.min(1, a.life / Math.max(1, a.maxLife)));
        this._drawLightningBolt(ctx, a.x0, a.y0, a.x1, a.y1, alpha, a.intensity || 1.0, (a.seed + flick * 2654435761) >>> 0, 0);
      }
    }

    // Frustum culling bounds for particles, flashes & ripples (never draw off-screen effects)
    let culled = 0;
    const cullL = camX - 8;
    const cullR = camX + vw + 8;
    const cullT = camY - 8;
    const cullB = camY + vh + 8;

    for (const pt of sim.particles) {
      const pad = pt.size * 0.5;
      if (pt.x + pad < cullL || pt.x - pad > cullR || pt.y + pad < cullT || pt.y - pad > cullB) {
        culled++;
        continue;
      }
      ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
      ctx.fillStyle = pt.color;
      ctx.fillRect(pt.x - pad, pt.y - pad, pt.size, pt.size);
    }
    ctx.globalAlpha = 1;

    for (const f of sim.flashes) {
      const t = Math.max(0, f.life / f.maxLife);
      const rad = Math.max(2, f.r * (1.15 - t * 0.3));
      if (f.x + rad < camX || f.x - rad > camX + vw || f.y + rad < camY || f.y - rad > camY + vh) {
        culled++;
        continue;
      }
      const grad = ctx.createRadialGradient(f.x, f.y, 0.5, f.x, f.y, rad);
      grad.addColorStop(0, f.color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = t * 0.38;
      ctx.fillStyle = grad;
      ctx.fillRect(f.x - rad, f.y - rad, rad * 2, rad * 2);
    }
    if (sim.ripples && sim.ripples.length > 0) {
      ctx.lineWidth = 1.0;
      for (const rp of sim.ripples) {
        if (rp.x + rp.r < camX || rp.x - rp.r > camX + vw || rp.y + rp.r < camY || rp.y - rp.r > camY + vh) {
          culled++;
          continue;
        }
        const t = Math.max(0, rp.life / rp.maxLife);
        ctx.globalAlpha = t * 0.85;
        ctx.strokeStyle = rp.color;
        ctx.beginPath();
        ctx.ellipse(rp.x, rp.y, rp.r, Math.max(1.2, rp.r * 0.32), 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    this.lastCulledCount = culled;
    ctx.globalAlpha = 1;

    // 7. World-space Brush Ring or Crosshair Reticle
    const aimX = input.mouseWorldX ?? input.mouseX;
    const aimY = input.mouseWorldY ?? input.mouseY;
    if (input.mode === 'brush') {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(aimX, aimY, input.brushSize, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      const aw = sim.wizard?.activeWand;
      const cdFrac = aw && aw.castDelay > 0 ? Math.min(1, Math.max(0, aw.cooldown / Math.max(0.08, aw.castDelay))) : 0;
      const ready = cdFrac <= 0.02;
      const gap = 2.4 + cdFrac * 3.8;
      const len = 4.2;
      ctx.strokeStyle = aw?.palette?.gem || 'rgba(245, 210, 122, 0.9)';
      ctx.globalAlpha = ready ? 0.92 : 0.48;
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(aimX - gap - len, aimY); ctx.lineTo(aimX - gap, aimY);
      ctx.moveTo(aimX + gap, aimY); ctx.lineTo(aimX + gap + len, aimY);
      ctx.moveTo(aimX, aimY - gap - len); ctx.lineTo(aimX, aimY - gap);
      ctx.moveTo(aimX, aimY + gap); ctx.lineTo(aimX, aimY + gap + len);
      ctx.stroke();
      if (ready) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(aimX - 0.6, aimY - 0.6, 1.2, 1.2);
      }
      ctx.globalAlpha = 1;
    }

    ctx.restore();

    // 8. Screen-space Live Full-World Minimap (aspect-aware for landscape & portrait)
    if (this.showMinimap) {
      this._mapTick++;
      if ((this._mapTick % 6) === 1) this._refreshMinimap();

      const maxDim = Math.round(Math.min(cw * 0.16, ch * 0.22));
      const drawW = Math.max(76, maxDim);
      const drawH = Math.round(drawW * (world.height / world.width));
      const dprScale = cw / Math.max(1, this.canvas.clientWidth || cw);
      const pad = Math.round(14 * dprScale);
      const mx = cw - drawW - pad;
      const my = input.touchVisible
        ? Math.round(58 * dprScale)
        : (ch - drawH - Math.round(62 * dprScale));

      ctx.fillStyle = 'rgba(12, 16, 22, 0.86)';
      ctx.fillRect(mx - 3, my - 3, drawW + 6, drawH + 6);
      ctx.drawImage(this.mapCanvas, mx, my, drawW, drawH);

      const sx = drawW / world.width;
      const sy = drawH / world.height;
      ctx.fillStyle = '#f2c96b';
      for (const p of sim.pickups) {
        ctx.fillRect(mx + p.x * sx - 1.5, my + p.y * sy - 1.5, 3, 3);
      }

      ctx.strokeStyle = 'rgba(245, 210, 122, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(mx + camX * sx, my + camY * sy, vw * sx, vh * sy);

      for (const wiz of sim.wizards || [sim.wizard]) {
        if (!wiz || wiz.dead) continue;
        ctx.fillStyle = wiz.isPlayer ? '#ffffff' : (wiz.palette.blip || '#ff5c4d');
        ctx.fillRect(mx + wiz.x * sx - 2.5, my + (wiz.y - 8) * sy - 2.5, 5, 5);
      }

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(mx - 3, my - 3, drawW + 6, drawH + 6);
    }

    ctx.restore();
  }

  _drawWizard(ctx, w, time) {
    const x = Math.round(w.x);
    const y = Math.round(w.y);
    const c = w.coatings;
    const pal = w.palette || { dark: '#1d4254', main: '#2c6078', trim: '#d9a441', eye: '#ffd26a' };

    const grad = ctx.createRadialGradient(x, y - 10, 2, x, y - 10, w.isPlayer ? 44 : 26);
    grad.addColorStop(0, w.isPlayer ? 'rgba(255, 214, 138, 0.16)' : 'rgba(255, 115, 92, 0.12)');
    grad.addColorStop(1, 'rgba(255, 214, 138, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x - 44, y - 54, 88, 88);

    let robeDark = pal.dark;
    let robeMain = pal.main;
    let robeTrim = pal.trim;
    if (w.hurtFlash > 0) {
      robeDark = '#a8362a'; robeMain = '#f06250';
    } else if (c.oil > 20) {
      robeDark = '#291f17'; robeMain = '#423225'; robeTrim = '#b3834a';
    } else if (c.water > 20) {
      robeDark = '#1f5075'; robeMain = '#2f78ad';
    } else if (c.acid > 15) {
      robeDark = '#376127'; robeMain = '#528f3a';
    }

    const stride = Math.sin(w.walkPhase) * 2.2;
    ctx.fillStyle = '#181c24';
    ctx.fillRect(x - 3.5 + stride * 0.5, y - 3, 3, 3);
    ctx.fillRect(x + 1.0 - stride * 0.5, y - 3, 3, 3);

    ctx.fillStyle = robeDark;
    ctx.fillRect(x - 5, y - 13, 10, 10);
    ctx.fillStyle = robeMain;
    ctx.fillRect(x - 4, y - 13, 8, 9);
    ctx.fillStyle = robeTrim;
    ctx.fillRect(x - 5, y - 4.5, 10, 1.5);
    ctx.fillRect(x - 4, y - 12.5, 8, 1.5);

    ctx.fillStyle = '#141821';
    ctx.fillRect(x - 3.5, y - 18, 7, 5);
    ctx.fillStyle = c.shock > 15 ? '#84f7ff' : (pal.eye || '#ffd26a');
    const eyeX = w.facing > 0 ? x + 0.5 : x - 2.5;
    ctx.fillRect(eyeX, y - 16, 2.2, 1.6);

    ctx.fillStyle = robeDark;
    ctx.fillRect(x - 6.5, y - 19.5, 13, 2);
    ctx.fillStyle = robeMain;
    ctx.fillRect(x - 4.5, y - 23.5, 9, 4);
    ctx.fillRect(x - 3 - w.facing * 0.8, y - 26.5, 5.5, 3);
    ctx.fillRect(x - 1.5 - w.facing * 2.2, y - 28.5, 3, 2);
    ctx.fillStyle = robeTrim;
    ctx.fillRect(x - 4.5, y - 20.5, 9, 1);

    if (c.oil > 20) {
      ctx.fillStyle = 'rgba(224, 180, 114, 0.75)';
      ctx.fillRect(x - 3, y - 11, 1.5, 5);
      ctx.fillRect(x + 2, y - 10, 1.2, 3.5);
      if (c.shedTimer > 0) {
        ctx.strokeStyle = 'rgba(110, 206, 255, 0.85)';
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.arc(x, y - 10, 11, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    if (c.fire > 10) {
      ctx.fillStyle = Math.sin(time * 40) > 0 ? '#ff9d2e' : '#ff551c';
      ctx.fillRect(x - 5, y - 21, 3, 5);
      ctx.fillRect(x + 2, y - 20, 3, 6);
    }
    if (c.shock > 10) {
      ctx.strokeStyle = '#8ef5ff';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x - 8, y - 18);
      ctx.lineTo(x - 2, y - 12);
      ctx.lineTo(x + 6, y - 14);
      ctx.lineTo(x + 3, y - 3);
      ctx.stroke();
    }

    const wand = w.activeWand;
    if (wand) {
      ctx.save();
      ctx.translate(x, y - 10);
      ctx.rotate(w.aimAngle);
      ctx.fillStyle = wand.palette.body;
      ctx.fillRect(2, -1.4, 10.5, 2.8);
      ctx.fillStyle = wand.palette.trim;
      ctx.fillRect(10, -2.0, 2.6, 4.0);
      ctx.fillStyle = wand.recharging ? '#525b68' : wand.palette.gem;
      ctx.fillRect(12.2, -1.7, 2.8, 3.4);
      ctx.restore();
    }

    if (!w.isPlayer) {
      const pct = Math.max(0, w.hp / w.maxHp);
      ctx.fillStyle = 'rgba(12, 16, 22, 0.84)';
      ctx.fillRect(x - 16, y - 39, 32, 9);
      ctx.fillStyle = pal.blip || '#ff5c4d';
      ctx.font = 'bold 6.5px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(w.name.toUpperCase(), x, y - 32.5);

      ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
      ctx.fillRect(x - 12, y - 29.5, 24, 2.6);
      ctx.fillStyle = pal.blip || '#e85d4a';
      ctx.fillRect(x - 12, y - 29.5, 24 * pct, 2.6);
    }
  }

  /**
   * Multi-pass procedural branching jagged lightning bolt renderer.
   * Renders electric-blue outer plasma halo, vivid cyan arc, blazing white core,
   * midpoint-displaced jagged kinks, 1-2 forked sub-branches, and glowing strike nodes.
   */
  _drawLightningBolt(ctx, x0, y0, x1, y1, alpha = 1, intensity = 1, seed = 1, depth = 0) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 1.2) return;

    let s = (seed | 1) >>> 0;
    const nextRand = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return (s >>> 8) / 16777216;
    };

    const segs = Math.max(3, Math.min(9, Math.round(dist / 5.5)));
    const nx = -dy / dist;
    const ny = dx / dist;
    const jitter = Math.min(6.5, dist * (depth === 0 ? 0.21 : 0.16));

    const pts = [{ x: x0, y: y0 }];
    for (let k = 1; k < segs; k++) {
      const t = k / segs;
      const env = Math.sin(t * Math.PI); // pin endpoints, widest kink near middle
      const off = (nextRand() - 0.5) * 2 * jitter * (0.45 + 0.55 * env);
      pts.push({
        x: x0 + dx * t + nx * off,
        y: y0 + dy * t + ny * off,
      });
    }
    pts.push({ x: x1, y: y1 });

    // Spawn 1-2 jagged forked side-branches off intermediate vertices
    if (depth === 0 && dist >= 8.5) {
      const branchCount = dist >= 18 ? 2 : 1;
      for (let b = 0; b < branchCount; b++) {
        const idx = 1 + Math.floor(nextRand() * Math.max(1, pts.length - 2));
        const origin = pts[idx];
        const baseAng = Math.atan2(dy, dx);
        const side = (nextRand() < 0.5 ? -1 : 1);
        const forkAng = baseAng + side * (0.45 + nextRand() * 0.55);
        const forkLen = dist * (0.32 + nextRand() * 0.26);
        this._drawLightningBolt(
          ctx,
          origin.x,
          origin.y,
          origin.x + Math.cos(forkAng) * forkLen,
          origin.y + Math.sin(forkAng) * forkLen,
          alpha * 0.72,
          intensity * 0.62,
          (s ^ ((b + 1) * 2654435761)) >>> 0,
          1
        );
      }
    }

    const strokePath = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
      ctx.stroke();
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Pass 1: Wide electric-blue corona glow
    ctx.strokeStyle = `rgba(46, 168, 255, ${(0.34 * alpha).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.2, (depth === 0 ? 3.2 : 2.0) * intensity);
    strokePath();

    // Pass 2: Bright cyan plasma channel
    ctx.strokeStyle = `rgba(120, 242, 255, ${(0.88 * alpha).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.7, (depth === 0 ? 1.35 : 0.85) * intensity);
    strokePath();

    // Pass 3: White-hot discharge filament
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.96 * alpha).toFixed(3)})`;
    ctx.lineWidth = depth === 0 ? 0.58 : 0.36;
    strokePath();

    // Glowing strike nodes at anchor endpoints
    if (depth === 0) {
      ctx.fillStyle = `rgba(210, 252, 255, ${(0.85 * alpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x0, y0, 1.35 * intensity, 0, Math.PI * 2);
      ctx.arc(x1, y1, 1.55 * intensity, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /**
   * Renders elastic spider-web / gooey sticky strands tethered between the wizard and
   * selective sticky elements, complete with tension-thinned threads, catenary droop,
   * pre-snap taut quiver, glistening specular highlights, and spider-web cross-filaments.
   */
  _drawStickyStrands(ctx, wiz, time) {
    const strands = wiz.stickyStrands;
    if (!strands || strands.length === 0) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const geom = [];
    for (let i = 0; i < strands.length; i++) {
      const s = strands[i];
      const bx = wiz.x + s.ox;
      const by = wiz.y + s.oy;
      const dx = s.ax - bx;
      const dy = s.ay - by;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.8) continue;

      const r = MAT_COLOR_R[s.mat] || 162;
      const g = MAT_COLOR_G[s.mat] || 78;
      const b = MAT_COLOR_B[s.mat] || 186;
      const hr = Math.min(255, r + 95);
      const hg = Math.min(255, g + 95);
      const hb = Math.min(255, b + 95);

      const t = s.tension || 0;
      const width = Math.max(0.42, s.thickness * (1.18 - t * 0.72));
      const sag = (1 - t) * (2.2 + dist * 0.14);
      const quiver = t > 0.68 ? Math.sin(time * 58 + (s.seed & 31)) * (t - 0.65) * 2.2 : 0;
      const mx = (bx + s.ax) * 0.5 + quiver;
      const my = (by + s.ay) * 0.5 + sag;

      // Soft translucent adhesive sheath
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.36 - t * 0.12).toFixed(3)})`;
      ctx.lineWidth = width * 2.05;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(mx, my, s.ax, s.ay);
      ctx.stroke();

      // Main elastic strand body
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.90 - t * 0.16).toFixed(3)})`;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(mx, my, s.ax, s.ay);
      ctx.stroke();

      // Wet glossy specular highlight down the thread
      ctx.strokeStyle = `rgba(${hr}, ${hg}, ${hb}, ${(0.68 - t * 0.12).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.32, width * 0.42);
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(mx, my - 0.3, s.ax, s.ay);
      ctx.stroke();

      // Tapered sticky meniscus attachment beads at both ends + tiny mid-strand dewdrop
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.85)`;
      ctx.beginPath();
      ctx.arc(s.ax, s.ay, Math.max(0.9, width * 1.15), 0, Math.PI * 2);
      ctx.arc(bx, by, Math.max(0.8, width * 0.95), 0, Math.PI * 2);
      ctx.fill();

      // Point on quadratic bezier at u=0.38 and u=0.68 for spider-web cross-filaments
      const p1x = 0.3844 * bx + 0.4712 * mx + 0.1444 * s.ax;
      const p1y = 0.3844 * by + 0.4712 * my + 0.1444 * s.ay;
      const p2x = 0.1024 * bx + 0.4352 * mx + 0.4624 * s.ax;
      const p2y = 0.1024 * by + 0.4352 * my + 0.4624 * s.ay;
      geom.push({ p1x, p1y, p2x, p2y, r, g, b, hr, hg, hb, t });
    }

    // Spider-web cross-filaments linking adjacent strands into a tangled elastic web!
    for (let i = 0; i < geom.length; i++) {
      const a = geom[i];
      for (let j = i + 1; j < geom.length && j <= i + 3; j++) {
        const b = geom[j];
        const d1 = Math.hypot(a.p1x - b.p1x, a.p1y - b.p1y);
        if (d1 > 2.2 && d1 < 22) {
          const alpha = Math.max(0.18, 0.62 - Math.max(a.t, b.t) * 0.25);
          ctx.strokeStyle = `rgba(${a.hr}, ${a.hg}, ${a.hb}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 0.48;
          ctx.beginPath();
          ctx.moveTo(a.p1x, a.p1y);
          ctx.quadraticCurveTo((a.p1x + b.p1x) * 0.5, (a.p1y + b.p1y) * 0.5 + 1.8, b.p1x, b.p1y);
          ctx.stroke();
        }
        const d2 = Math.hypot(a.p2x - b.p2x, a.p2y - b.p2y);
        if (d2 > 2.5 && d2 < 24) {
          const alpha = Math.max(0.15, 0.52 - Math.max(a.t, b.t) * 0.22);
          ctx.strokeStyle = `rgba(${a.r}, ${a.g}, ${a.b}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 0.44;
          ctx.beginPath();
          ctx.moveTo(a.p2x, a.p2y);
          ctx.quadraticCurveTo((a.p2x + b.p2x) * 0.5, (a.p2y + b.p2y) * 0.5 + 1.5, b.p2x, b.p2y);
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }
}
