/**
 * Rust + C++ WebAssembly Accelerator Bridge for Arcane Sand Prototype.
 * Loads `./wasm/arcane_core.wasm` when served over HTTP(S) and exposes
 * zero-copy typed-array views over linear memory for ultra-fast simulation
 * stepping, fake-GI diffuse radiance bounce, and ABGR32 pixel packing.
 *
 * Gracefully falls back to the JS simulation when unavailable (e.g. file://).
 */

export class ArcaneWasmCore {
  constructor(instance) {
    this.instance = instance;
    this.exports = instance.exports;
    this.width = 0;
    this.height = 0;
  }

  static async load(url = './wasm/arcane_core.wasm') {
    if (typeof WebAssembly === 'undefined' || typeof fetch === 'undefined') {
      return null;
    }
    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const bytes = await resp.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      return new ArcaneWasmCore(instance);
    } catch {
      return null;
    }
  }

  init(width, height, seed = 1337) {
    this.width = width | 0;
    this.height = height | 0;
    this.exports.arcane_init(this.width, this.height, seed >>> 0);
  }

  paint(x, y, radius, matId) {
    this.exports.arcane_paint(x | 0, y | 0, radius | 0, matId & 255);
  }

  step() {
    return this.exports.arcane_step() >>> 0;
  }

  stepRegion(world, rx0, ry0, rx1, ry1) {
    const W = world.width;
    const H = world.height;
    const x0 = Math.max(0, Math.min(W - 1, rx0 | 0));
    const x1 = Math.max(x0, Math.min(W, rx1 | 0));
    const y0 = Math.max(0, Math.min(H - 1, ry0 | 0));
    const y1 = Math.max(y0, Math.min(H, ry1 | 0));
    if (x1 <= x0 || y1 <= y0) return 0;

    const total = W * H;
    const buf = this.exports.memory.buffer;
    const dstIds = new Uint8Array(buf, this.exports.arcane_ids_ptr() >>> 0, total);
    const dstLife = world.life ? new Uint8Array(buf, this.exports.arcane_life_ptr() >>> 0, total) : null;
    const dstCvar = world.colorVar ? new Uint8Array(buf, this.exports.arcane_color_var_ptr() >>> 0, total) : null;

    // 1. Sync active region JS -> WASM (converting Int8Array colorVar -128..127 -> u8 0..255)
    for (let y = y0; y < y1; y++) {
      const start = y * W + x0;
      const end = y * W + x1;
      dstIds.set(world.mat.subarray(start, end), start);
      if (dstLife) dstLife.set(world.life.subarray(start, end), start);
      if (dstCvar) {
        for (let i = start; i < end; i++) {
          dstCvar[i] = (world.colorVar[i] + 128) & 255;
        }
      }
    }

    // 2. Execute Rust + C++17 hydrostatic & reaction step
    const moved = this.exports.arcane_step_region(x0, y0, x1, y1) >>> 0;

    // 3. Sync active region WASM -> JS (re-fetching buffer in case WASM grew memory)
    const outBuf = this.exports.memory.buffer;
    const srcIds = new Uint8Array(outBuf, this.exports.arcane_ids_ptr() >>> 0, total);
    const srcLife = world.life ? new Uint8Array(outBuf, this.exports.arcane_life_ptr() >>> 0, total) : null;
    const srcCvar = world.colorVar ? new Uint8Array(outBuf, this.exports.arcane_color_var_ptr() >>> 0, total) : null;

    for (let y = y0; y < y1; y++) {
      const start = y * W + x0;
      const end = y * W + x1;
      world.mat.set(srcIds.subarray(start, end), start);
      if (srcLife) world.life.set(srcLife.subarray(start, end), start);
      if (srcCvar) {
        for (let i = start; i < end; i++) {
          world.colorVar[i] = srcCvar[i] - 128;
        }
      }
    }

    world.tick = (world.tick + 1) | 0;
    return moved;
  }

  runGiBounce(giR, giG, giB, opacity, gw, gh, passes = 4) {
    const n = (gw | 0) * (gh | 0);
    if (n <= 0 || giR.length < n) return false;
    const ptr = this.exports.arcane_gi_arena_ptr(gw | 0, gh | 0) >>> 0;
    if (!ptr) return false;

    const arena = new Float32Array(this.exports.memory.buffer, ptr, n * 7);
    arena.set(giR.subarray(0, n), 0);
    arena.set(giG.subarray(0, n), n);
    arena.set(giB.subarray(0, n), n * 2);
    arena.set(opacity.subarray(0, n), n * 6);

    this.exports.arcane_gi_bounce_f32(gw | 0, gh | 0, passes | 0);

    const outArena = new Float32Array(this.exports.memory.buffer, ptr, n * 7);
    giR.set(outArena.subarray(0, n), 0);
    giG.set(outArena.subarray(n, n * 2), 0);
    giB.set(outArena.subarray(n * 2, n * 3), 0);
    return true;
  }

  updateLighting(ambientU8 = 40) {
    this.exports.arcane_update_lighting(ambientU8 & 255);
  }

  syncIdsFromWorld(worldMat) {
    const ptr = this.exports.arcane_ids_ptr() >>> 0;
    const dst = new Uint8Array(this.exports.memory.buffer, ptr, worldMat.length);
    dst.set(worldMat);
  }

  syncFullFromWorld(world) {
    const buf = this.exports.memory.buffer;
    const len = world.mat.length;
    new Uint8Array(buf, this.exports.arcane_ids_ptr() >>> 0, len).set(world.mat);
    if (world.life) {
      new Uint8Array(buf, this.exports.arcane_life_ptr() >>> 0, len).set(world.life);
    }
    if (world.colorVar) {
      const dstCvar = new Uint8Array(buf, this.exports.arcane_color_var_ptr() >>> 0, len);
      for (let i = 0; i < len; i++) {
        dstCvar[i] = (world.colorVar[i] + 128) & 255;
      }
    }
    if (world.wet) {
      new Uint8Array(buf, this.exports.arcane_wet_ptr() >>> 0, len).set(world.wet);
    }
  }

  syncViewportFromWorld(world, camX, camY, viewW, viewH) {
    const W = world.width;
    const H = world.height;
    const y0 = Math.max(0, Math.min(H - 1, camY | 0));
    const y1 = Math.max(y0, Math.min(H, (camY + viewH) | 0));
    const x0 = Math.max(0, Math.min(W - 1, camX | 0));
    const span = Math.max(0, Math.min(W - x0, viewW | 0));
    if (span === 0) return;

    const buf = this.exports.memory.buffer;
    const total = W * H;
    const dstIds = new Uint8Array(buf, this.exports.arcane_ids_ptr() >>> 0, total);
    const dstLife = world.life ? new Uint8Array(buf, this.exports.arcane_life_ptr() >>> 0, total) : null;
    const dstCvar = world.colorVar ? new Uint8Array(buf, this.exports.arcane_color_var_ptr() >>> 0, total) : null;
    const dstWet = world.wet ? new Uint8Array(buf, this.exports.arcane_wet_ptr() >>> 0, total) : null;
    const dstVx = world.velX ? new Int16Array(buf, this.exports.arcane_vel_x_ptr() >>> 0, total) : null;
    const dstVy = world.velY ? new Int16Array(buf, this.exports.arcane_vel_y_ptr() >>> 0, total) : null;

    if (this.exports.arcane_set_tick) {
      this.exports.arcane_set_tick(world.tick >>> 0);
    }

    for (let y = y0; y < y1; y++) {
      const start = y * W + x0;
      const end = start + span;
      dstIds.set(world.mat.subarray(start, end), start);
      if (dstLife) dstLife.set(world.life.subarray(start, end), start);
      if (dstCvar) {
        for (let i = start; i < end; i++) {
          dstCvar[i] = (world.colorVar[i] + 128) & 255;
        }
      }
      if (dstWet) dstWet.set(world.wet.subarray(start, end), start);
      if (dstVx) dstVx.set(world.velX.subarray(start, end), start);
      if (dstVy) dstVy.set(world.velY.subarray(start, end), start);
    }
  }

  packFrame(camX, camY, viewW, viewH, ambientU8 = 255) {
    this.exports.arcane_pack_frame(camX | 0, camY | 0, viewW | 0, viewH | 0, ambientU8 & 255);
    const ptr = this.exports.arcane_frame_ptr() >>> 0;
    const len = this.exports.arcane_frame_len() >>> 0;
    return new Uint32Array(this.exports.memory.buffer, ptr, len);
  }

  renderViewport(outPixels32, world, camX, camY, viewW, viewH, ambientU8 = 255) {
    this.syncViewportFromWorld(world, camX, camY, viewW, viewH);
    const packed = this.packFrame(camX, camY, viewW, viewH, ambientU8);
    if (packed.length === outPixels32.length) {
      outPixels32.set(packed);
      return true;
    }
    return false;
  }
}

/**
 * Convenience helper used by `main.js` / `renderer.js` / `lighting.js` to attach
 * the WASM core asynchronously and expose live status on `window.__arcaneWasm`.
 */
export async function initWasmAccelerator(world) {
  const core = await ArcaneWasmCore.load('./wasm/arcane_core.wasm');
  if (!core) {
    window.__arcaneWasm = { active: false, engine: 'js-fallback' };
    return null;
  }
  core.init(world.width, world.height, world.seed || 1337);
  core.syncFullFromWorld(world);
  window.__arcaneWasm = {
    active: true,
    engine: 'rust+cpp-wasm-full-render-gi',
    core,
    // C++17 full-parity element shaders + Fake GI run in WASM;
    // JS world.js still owns cohesive stream ballistic locks, Worthington splash jets, and electric BFS.
    renderEnabled: true,
    simEnabled: false,
    giEnabled: true,
  };
  return core;
}
