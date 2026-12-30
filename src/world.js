/**
 * Chunked 2D Cellular Automata World (Structure-of-Arrays layout).
 *
 * Native engine porting notes:
 * - All per-pixel state lives in contiguous TypedArrays (mat, life, charge, colorVar, stepStamp)
 *   matching Rust `Vec<u8>` / C++ `std::vector<uint8_t>` buffers.
 * - Fixed 32x32 chunks track dirty bounding boxes (`dirtyMinX/Y`, `dirtyMaxX/Y`) so static
 *   cavern rock sleeps at zero cost and wakes immediately when disturbed.
 * - Row traversal alternates left-to-right / right-to-left every frame to prevent lateral drift.
 */

import {
  MAT,
  STATE,
  MAT_STATE,
  MAT_DENSITY,
  MAT_FLAMMABLE,
  MAT_CONDUCTIVE,
  MAT_DISPERSION,
  MAT_HARDNESS,
  MAT_VISCOSITY,
  MAT_FRICTION,
  MAT_REPOSE,
  MAT_STICKY,
} from './materials.js';

export const CHUNK_SIZE = 32;
// Unified Newtonian freefall constants matching entity physics (420 px/s^2, 340 px/s terminal @ 60Hz)
export const WORLD_GRAVITY = 420;
export const WORLD_TERMINAL_VY = 340;
const GRAVITY_FP = 30;    // (420 / 3600) * 256 = 29.87 -> 421.9 px/s^2
export const MAX_VY_FP = 1451;   // (340 / 60) * 256   = 1450.7 -> 340.1 px/s
export const MAX_VX_FP = 1792;   // 7.0 px/tick max ballistic horizontal speed (420 px/s)
export const PX_SEC_TO_FP = 256 / 60;

export class PixelWorld {
  constructor(width = 1920, height = 1152) {
    this.width = width;
    this.height = height;
    this.size = width * height;

    // Structure-of-Arrays per-pixel buffers
    this.mat = new Uint8Array(this.size);
    this.life = new Uint8Array(this.size);      // burn timer / gas lifetime / acid potency
    this.charge = new Uint8Array(this.size);    // 0 = idle, 1..7 = refractory, 8..15 = live voltage
    this.colorVar = new Int8Array(this.size);   // deterministic per-pixel visual grain (-16..+16)
    this.stepStamp = new Uint8Array(this.size); // prevents moving the same pixel twice per tick
    this.velX = new Int16Array(this.size);      // horizontal velocity in 1/256 px/tick fixed-point
    this.velY = new Int16Array(this.size);      // vertical velocity in 1/256 px/tick fixed-point
    this.subX = new Uint8Array(this.size);      // sub-pixel horizontal remainder (0..255)
    this.subY = new Uint8Array(this.size);      // sub-pixel vertical remainder (0..255)

    // Chunk dirty-rectangle buffers (double-buffered: current tick vs next tick)
    this.chunksX = Math.ceil(width / CHUNK_SIZE);
    this.chunksY = Math.ceil(height / CHUNK_SIZE);
    this.chunkCount = this.chunksX * this.chunksY;

    this.curActive = new Uint8Array(this.chunkCount);
    this.curMinX = new Int16Array(this.chunkCount);
    this.curMaxX = new Int16Array(this.chunkCount);
    this.curMinY = new Int16Array(this.chunkCount);
    this.curMaxY = new Int16Array(this.chunkCount);

    this.nextActive = new Uint8Array(this.chunkCount);
    this.nextMinX = new Int16Array(this.chunkCount);
    this.nextMaxX = new Int16Array(this.chunkCount);
    this.nextMinY = new Int16Array(this.chunkCount);
    this.nextMaxY = new Int16Array(this.chunkCount);

    // Pre-allocated BFS ring buffer for fast electrical conduction across huge water & metal networks
    this._bfsQueue = new Int32Array(4096);
    this._bfsSeen = new Uint16Array(this.size);
    this._bfsEpoch = 1;

    // Pending explosions, delayed Worthington jets & live branching lightning arcs
    this._pendingExplosions = [];
    this.explosionCallbacks = [];
    this._pendingJets = [];
    this._recentSplashes = [];
    this.splashCallbacks = [];
    this.arcs = [];

    // Surface wetness & live tunable fluid parameters (Beta Lab sliders)
    this.wet = new Uint8Array(this.size);
    this._wetList = [];
    // Smooth elemental mixing concentration channels (0=none, 1=acid, 2=dirt/mud, 3=slime)
    this.mixKind = new Uint8Array(this.size);
    this.mixConc = new Uint8Array(this.size);
    this.hasMixedCells = false;
    this._waterChunkStamp = new Uint32Array(this.chunkCount);
    this.waterClumping = 0.72;        // 0.0 (loose) .. 1.0 (tight cohesive clumps)
    this.dropletSoakThreshold = 1;    // max water neighbors for lone drops to soak & wet surface

    this.tick = 0;
    this.activeChunkCount = 0;
    this.activePixelUpdates = 0;
    this.rngState = 0x9e3779b9;
  }

  rand() {
    // Fast xorshift32 PRNG (deterministic & easily mirrored in Rust/C++)
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState;
  }

  randFloat() {
    return (this.rand() & 0xffff) / 65536;
  }

  inBounds(x, y) {
    return x >= 0 && x < this.width && y >= 0 && y < this.height;
  }

  idx(x, y) {
    return y * this.width + x;
  }

  clear() {
    this.mat.fill(MAT.AIR);
    this.life.fill(0);
    this.charge.fill(0);
    this.colorVar.fill(0);
    this.stepStamp.fill(0);
    this.velX.fill(0);
    this.velY.fill(0);
    this.subX.fill(0);
    this.subY.fill(0);
    this.wet.fill(0);
    this._wetList.length = 0;
    this.mixKind.fill(0);
    this.mixConc.fill(0);
    this.hasMixedCells = false;
    this._waterChunkStamp.fill(0);
    this.curActive.fill(0);
    this.nextActive.fill(0);
    this._pendingExplosions.length = 0;
    this._pendingJets.length = 0;
    this._recentSplashes.length = 0;
    this.arcs.length = 0;
    this.wakeAll();
  }

  wakeAll() {
    for (let cy = 0; cy < this.chunksY; cy++) {
      for (let cx = 0; cx < this.chunksX; cx++) {
        const ci = cy * this.chunksX + cx;
        this.nextActive[ci] = 1;
        this.nextMinX[ci] = cx * CHUNK_SIZE;
        this.nextMaxX[ci] = Math.min(this.width - 1, (cx + 1) * CHUNK_SIZE - 1);
        this.nextMinY[ci] = cy * CHUNK_SIZE;
        this.nextMaxY[ci] = Math.min(this.height - 1, (cy + 1) * CHUNK_SIZE - 1);
      }
    }
  }

  wake(x, y, pad = 2) {
    const x0 = Math.max(0, x - pad);
    const y0 = Math.max(0, y - pad);
    const x1 = Math.min(this.width - 1, x + pad);
    const y1 = Math.min(this.height - 1, y + pad);

    const cx0 = x0 >> 5;
    const cy0 = y0 >> 5;
    const cx1 = x1 >> 5;
    const cy1 = y1 >> 5;

    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const ci = cy * this.chunksX + cx;
        const bx0 = Math.max(x0, cx << 5);
        const by0 = Math.max(y0, cy << 5);
        const bx1 = Math.min(x1, ((cx + 1) << 5) - 1);
        const by1 = Math.min(y1, ((cy + 1) << 5) - 1);
        if (!this.nextActive[ci]) {
          this.nextActive[ci] = 1;
          this.nextMinX[ci] = bx0;
          this.nextMaxX[ci] = bx1;
          this.nextMinY[ci] = by0;
          this.nextMaxY[ci] = by1;
        } else {
          if (bx0 < this.nextMinX[ci]) this.nextMinX[ci] = bx0;
          if (bx1 > this.nextMaxX[ci]) this.nextMaxX[ci] = bx1;
          if (by0 < this.nextMinY[ci]) this.nextMinY[ci] = by0;
          if (by1 > this.nextMaxY[ci]) this.nextMaxY[ci] = by1;
        }
      }
    }
  }

  setCell(x, y, material, customLife = -1) {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    const i = y * this.width + x;
    if (this.mat[i] === MAT.BEDROCK && material !== MAT.BEDROCK) return;

    this.mat[i] = material;
    this.charge[i] = material === MAT.SPARK ? 15 : 0;
    this.colorVar[i] = ((this.rand() & 31) - 16);
    this.velX[i] = 0;
    this.velY[i] = 0;
    this.subX[i] = 0;
    this.subY[i] = 0;
    this.mixKind[i] = 0;
    this.mixConc[i] = 0;

    if (customLife >= 0) {
      this.life[i] = customLife;
    } else if (material === MAT.FIRE) {
      this.life[i] = 18 + (this.rand() & 31);
    } else if (material === MAT.STEAM) {
      this.life[i] = 55 + (this.rand() & 31);
    } else if (material === MAT.SMOKE) {
      this.life[i] = 160 + (this.rand() & 63);
    } else if (material === MAT.TOXIC_GAS) {
      this.life[i] = 65 + (this.rand() & 63);
    } else if (material === MAT.SPARK) {
      this.life[i] = 10 + (this.rand() & 15);
    } else if (material === MAT.EMBER) {
      this.life[i] = 55 + (this.rand() & 63);
    } else if (material === MAT.ACID) {
      this.life[i] = 4; // corrosion charges before acid neutralizes
    } else if (MAT_STATE[material] === STATE.GAS) {
      this.life[i] = 75 + (this.rand() & 63); // custom gases persist, drift & glow
    } else {
      this.life[i] = 0;
    }

    this.wake(x, y, 2);
  }

  /**
   * Spawns a dense cohesive liquid/powder blob (e.g. 2x2 to 4x4+) where every
   * pixel shares the exact same initial ballistic velocity (vx, vy in px/s) so
   * the entire blob arcs smoothly together instead of shredding into vertical lines.
   * WATER & OIL pixels receive `life = 1` (coherent airborne stream state) until impact.
   */
  spawnBlob(cx, cy, radius, material, vxPxSec = 0, vyPxSec = 0, replaceSolid = false) {
    const vxFp = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, Math.round(vxPxSec * PX_SEC_TO_FP)));
    const vyFp = Math.max(-MAX_VY_FP, Math.min(MAX_VY_FP, Math.round(vyPxSec * PX_SEC_TO_FP)));
    const r2 = radius * radius;
    const minX = Math.max(5, Math.floor(cx - radius));
    const maxX = Math.min(this.width - 6, Math.ceil(cx + radius));
    const minY = Math.max(5, Math.floor(cy - radius));
    const maxY = Math.min(this.height - 6, Math.ceil(cy + radius));
    const cohesive = material === MAT.WATER || material === MAT.OIL;

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= r2) {
          const i = y * this.width + x;
          const cur = this.mat[i];
          if (cur === MAT.BEDROCK) continue;
          if (!replaceSolid && MAT_STATE[cur] === STATE.SOLID && material !== MAT.AIR) continue;
          this.setCell(x, y, material, cohesive ? 1 : -1);
          this.velX[i] = vxFp;
          this.velY[i] = vyFp;
        }
      }
    }
  }

  /**
   * Spawns a continuous, gap-free capsule stream connecting (x0, y0) -> (x1, y1)
   * with uniform shared velocity and coherent stream state (`life = 1` for WATER/OIL)
   * so the entire stream arcs as ONE unified liquid ribbon until it impacts & splashes.
   */
  spawnStreamSegment(x0, y0, x1, y1, radius, material, vxPxSec = 0, vyPxSec = 0, replaceSolid = false) {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const stepLen = Math.max(1.0, radius * 0.65);
    const steps = Math.max(1, Math.min(24, Math.ceil(dist / stepLen)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      this.spawnBlob(
        x0 + (x1 - x0) * t,
        y0 + (y1 - y0) * t,
        radius,
        material,
        vxPxSec,
        vyPxSec,
        replaceSolid
      );
    }
  }

  /**
   * Spawns a radial splash burst of multiple cohesive 2x2..4x4 droplets flying outward.
   */
  spawnBlobBurst(cx, cy, material, blobCount = 7, blobRadius = 2.4, speedMin = 65, speedMax = 185, baseVx = 0, baseVy = -45) {
    // Central cohesive core blob
    this.spawnBlob(cx, cy, blobRadius + 1.0, material, baseVx * 0.4, baseVy * 0.4, false);
    for (let k = 0; k < blobCount; k++) {
      const a = (k / blobCount) * Math.PI * 2 + (this.randFloat() - 0.5) * 0.55;
      const spd = speedMin + this.randFloat() * (speedMax - speedMin);
      const bx = cx + Math.cos(a) * (blobRadius * 1.6);
      const by = cy + Math.sin(a) * (blobRadius * 1.6);
      const r = Math.max(1.5, blobRadius * (0.75 + this.randFloat() * 0.45));
      this.spawnBlob(bx, by, r, material, baseVx + Math.cos(a) * spd, baseVy + Math.sin(a) * spd, false);
    }
  }

  getCell(x, y) {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return MAT.BEDROCK;
    return this.mat[y * this.width + x];
  }

  isSolid(x, y) {
    const m = this.getCell(x, y);
    const st = MAT_STATE[m];
    return st === STATE.SOLID || st === STATE.POWDER;
  }

  paintCircle(cx, cy, radius, material, replaceSolid = true) {
    const r2 = radius * radius;
    const minX = Math.max(1, Math.floor(cx - radius));
    const maxX = Math.min(this.width - 2, Math.ceil(cx + radius));
    const minY = Math.max(1, Math.floor(cy - radius));
    const maxY = Math.min(this.height - 2, Math.ceil(cy + radius));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= r2) {
          const cur = this.mat[y * this.width + x];
          if (cur === MAT.BEDROCK) continue;
          if (!replaceSolid && MAT_STATE[cur] === STATE.SOLID && material !== MAT.AIR) continue;

          if (material === MAT.SPARK) {
            if (MAT_CONDUCTIVE[cur] > 0) {
              this.electrify(x, y, 420);
            } else if (cur === MAT.AIR || MAT_STATE[cur] === STATE.GAS) {
              this.setCell(x, y, MAT.SPARK);
            }
          } else {
            // Slight organic scatter for powders/gases only (keep liquids solid & cohesive)
            if ((MAT_STATE[material] === STATE.POWDER || MAT_STATE[material] === STATE.GAS) && radius > 2) {
              if ((this.rand() & 3) === 0) continue;
            }
            this.setCell(x, y, material);
          }
        }
      }
    }
  }

  /**
   * Applies structural damage to solids inside a circle, respecting MAT_HARDNESS.
   * Soft materials (wood, dirt, ice) break immediately; stone, brick, copper, metal,
   * and obsidian accumulate visible fracture damage in `life[]` before crumbling.
   */
  damageCircle(cx, cy, radius, power = 1) {
    const r2 = radius * radius;
    const minX = Math.max(1, Math.floor(cx - radius));
    const maxX = Math.min(this.width - 2, Math.ceil(cx + radius));
    const minY = Math.max(1, Math.floor(cy - radius));
    const maxY = Math.min(this.height - 2, Math.ceil(cy + radius));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy > r2) continue;
        const i = y * this.width + x;
        const cur = this.mat[i];
        if (cur === MAT.AIR || cur === MAT.BEDROCK) continue;
        if (MAT_STATE[cur] !== STATE.SOLID) continue;
        const hard = MAT_HARDNESS[cur] || 1;
        if (hard >= 250) continue;
        if (cur === MAT.EMBER) {
          this.setCell(x, y, MAT.AIR);
          continue;
        }
        const nextDmg = this.life[i] + power;
        if (nextDmg >= hard) {
          this.setCell(x, y, cur === MAT.ICE ? MAT.WATER : MAT.AIR);
        } else {
          this.life[i] = nextDmg;
          this.wake(x, y, 1);
        }
      }
    }
  }

  emitArc(x0, y0, x1, y1, intensity = 1.0, life = 6) {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    if (dist < 2.2) return;
    // Deduplicate overlapping identical arcs so lightning stays crisp without stacking
    for (let k = this.arcs.length - 1; k >= 0; k--) {
      const a = this.arcs[k];
      if (Math.abs(a.x0 - x0) <= 3 && Math.abs(a.y0 - y0) <= 3 && Math.abs(a.x1 - x1) <= 3 && Math.abs(a.y1 - y1) <= 3) {
        a.life = Math.max(a.life, life);
        a.intensity = Math.max(a.intensity, intensity);
        return;
      }
    }
    if (this.arcs.length >= 48) this.arcs.shift();
    this.arcs.push({
      x0, y0, x1, y1,
      life,
      maxLife: life,
      intensity: Math.max(0.3, Math.min(1.5, intensity)),
      seed: this.rand() & 0xffff,
    });
  }

  /**
   * Scans radially around (x, y) for conductive materials (Copper, Metal, Steel, Water, Steam,
   * Acid, Gold, Crystal, Mercury, or wet surfaces). Optionally requires a real air gap so
   * arcs visibly jump across open space from one conductive body to another.
   */
  findNearbyConductor(x, y, maxR = 18, minAirGap = 0, unchargedOnly = false) {
    const W = this.width;
    const H = this.height;
    const maxR2 = maxR * maxR;
    const minR2 = minAirGap > 0 ? (minAirGap * minAirGap) : 2;
    const step = maxR > 12 ? 2 : 1;
    let bestX = -1, bestY = -1, bestD2 = maxR2 + 1;

    for (let dy = -maxR; dy <= maxR; dy += step) {
      const ty = y + dy;
      if (ty < 2 || ty >= H - 2) continue;
      const rowOff = ty * W;
      for (let dx = -maxR; dx <= maxR; dx += step) {
        const d2 = dx * dx + dy * dy;
        if (d2 < minR2 || d2 >= bestD2) continue;
        const tx = x + dx;
        if (tx < 2 || tx >= W - 2) continue;
        const ti = rowOff + tx;
        const tm = this.mat[ti];
        if (tm === MAT.AIR || tm === MAT.SPARK) continue;
        if (MAT_CONDUCTIVE[tm] <= 0 && !(this.wet && this.wet[ti] > 96)) continue;
        if (unchargedOnly && this.charge[ti] >= 6) continue;
        if (minAirGap > 0) {
          // Verify open air lies midway so we jump across a real gap between separate bodies
          const mx = (x + tx) >> 1;
          const my = (y + ty) >> 1;
          const mm = this.mat[my * W + mx];
          if (mm !== MAT.AIR && MAT_STATE[mm] !== STATE.GAS) continue;
        }
        bestD2 = d2;
        bestX = tx;
        bestY = ty;
      }
    }
    return bestX >= 0 ? { x: bestX, y: bestY, dist: Math.sqrt(bestD2) } : null;
  }

  /**
   * Rapid bounded BFS electrical surge through contiguous Water, Metal, Copper, Gold, Steam & Crystal,
   * PLUS physical air-gap lightning jumps to nearby conductive objects!
   */
  electrify(startX, startY, maxCells = 480, depth = 0) {
    if (!this.inBounds(startX, startY)) return 0;
    this._bfsEpoch = (this._bfsEpoch + 1) & 0xffff;
    if (this._bfsEpoch === 0) {
      this._bfsSeen.fill(0);
      this._bfsEpoch = 1;
    }
    const epoch = this._bfsEpoch;
    const queue = this._bfsQueue;
    let head = 0;
    let tail = 0;

    // Seed from 3x3 neighborhood around impact
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = startX + dx;
        const ny = startY + dy;
        if (!this.inBounds(nx, ny)) continue;
        const ni = ny * this.width + nx;
        const m = this.mat[ni];
        if ((MAT_CONDUCTIVE[m] > 0 || (this.wet && this.wet[ni] > 96)) && this.charge[ni] < 6) {
          this._bfsSeen[ni] = epoch;
          queue[tail++] = ni;
        }
      }
    }

    let shocked = 0;
    const dirs = [-1, 1, -this.width, this.width, -this.width - 1, -this.width + 1, this.width - 1, this.width + 1];
    const boundaryPoints = [];
    let farX = startX, farY = startY, farD2 = 0;

    while (head < tail && shocked < maxCells) {
      const ci = queue[head++];
      const cx = ci % this.width;
      const cy = (ci / this.width) | 0;
      const cm = this.mat[ci];

      this.charge[ci] = (cm === MAT.STEAM)
        ? 16
        : ((cm === MAT.METAL || cm === MAT.VAULT_STEEL || cm === MAT.COPPER || cm === MAT.GOLD) ? 15 : 13);
      this.wake(cx, cy, 2);
      shocked++;

      const d2 = (cx - startX) * (cx - startX) + (cy - startY) * (cy - startY);
      if (d2 > farD2) { farD2 = d2; farX = cx; farY = cy; }

      let touchedAir = false;
      for (let d = 0; d < 8; d++) {
        const ni = ci + dirs[d];
        if (ni < 0 || ni >= this.size) continue;
        const nx = ni % this.width;
        if (Math.abs(nx - cx) > 1) continue;

        const nm = this.mat[ni];
        if (nm === MAT.GUNPOWDER) {
          this.queueExplosion(nx, (ni / this.width) | 0, 14);
          this.setCell(nx, (ni / this.width) | 0, MAT.FIRE);
        } else if (nm === MAT.SULFUR) {
          const ny = (ni / this.width) | 0;
          this.setCell(nx, ny, MAT.FIRE, 46);
          if (ny > 1 && this.mat[(ny - 1) * this.width + nx] === MAT.AIR) this.setCell(nx, ny - 1, MAT.TOXIC_GAS, 70);
        } else if (nm === MAT.OIL && (this.rand() & 7) === 0) {
          this.setCell(nx, (ni / this.width) | 0, MAT.FIRE, 42);
        } else if (nm === MAT.AIR) {
          touchedAir = true;
          if ((this.rand() & 95) === 0) {
            this.setCell(nx, (ni / this.width) | 0, MAT.SPARK, 7);
          }
        } else if ((MAT_CONDUCTIVE[nm] > 0 || (this.wet && this.wet[ni] > 96)) && this._bfsSeen[ni] !== epoch && this.charge[ni] < 6) {
          if (tail < queue.length) {
            this._bfsSeen[ni] = epoch;
            queue[tail++] = ni;
          }
        }
      }
      if (touchedAir && boundaryPoints.length < 4 && (shocked === 1 || (shocked & 15) === 0)) {
        boundaryPoints.push({ x: cx, y: cy });
      }
    }

    // Visual surface crackling bolt along the energized conductor itself
    if (shocked >= 6 && farD2 >= 16) {
      this.emitArc(startX, startY, farX, farY, depth === 0 ? 1.0 : 0.85, 6);
    }

    // Precision air-gap arc jumping: jumps only across tight gaps (<= 13px) to keep reactions localized & skill-based
    if (shocked > 0 && depth < 2) {
      if (boundaryPoints.length === 0) boundaryPoints.push({ x: farX, y: farY });
      let jumps = 0;
      for (const bp of boundaryPoints) {
        if (jumps >= 1) break;
        const target = this.findNearbyConductor(bp.x, bp.y, 13, 4, true);
        if (target) {
          this.emitArc(bp.x, bp.y, target.x, target.y, 1.1 - depth * 0.15, 7);
          shocked += this.electrify(target.x, target.y, Math.max(90, maxCells >> 1), depth + 1);
          jumps++;
        }
      }
    }

    return shocked;
  }

  queueExplosion(x, y, radius) {
    if (this._pendingExplosions.length < 24) {
      this._pendingExplosions.push({ x, y, radius });
    }
  }

  explode(cx, cy, radius = 14, fireChance = 0.45, blastPower = 4) {
    const r2 = radius * radius;
    const minX = Math.max(1, Math.floor(cx - radius - 2));
    const maxX = Math.min(this.width - 2, Math.ceil(cx + radius + 2));
    const minY = Math.max(1, Math.floor(cy - radius - 2));
    const maxY = Math.min(this.height - 2, Math.ceil(cy + radius + 2));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const dist2 = dx * dx + dy * dy;
        const edgeJitter = (this.rand() & 7) - 3;
        if (dist2 > r2 + edgeJitter * radius * 0.35) continue;

        const i = y * this.width + x;
        const m = this.mat[i];
        if (m === MAT.BEDROCK) continue;

        if (m === MAT.GUNPOWDER) {
          this.setCell(x, y, MAT.FIRE, 38);
          if ((this.rand() & 3) === 0) {
            this.queueExplosion(x, y, Math.max(10, radius - 2));
          }
          continue;
        }
        if (m === MAT.SULFUR) {
          this.setCell(x, y, MAT.FIRE, 50);
          if (y > 1 && this.mat[(y - 1) * this.width + x] === MAT.AIR) this.setCell(x, y - 1, MAT.TOXIC_GAS, 72);
          continue;
        }
        if (m === MAT.OIL) {
          this.setCell(x, y, MAT.FIRE, 50);
          continue;
        }
        if (m === MAT.ICE) {
          this.setCell(x, y, MAT.WATER);
          continue;
        }
        if (m === MAT.RUST) {
          this.setCell(x, y, (this.rand() & 1) ? MAT.RUST_FLAKE : MAT.AIR);
          continue;
        }

        // Apply hardness-scaled structural damage so stone/brick/metal crack realistically instead of vaporizing
        if (MAT_STATE[m] === STATE.SOLID && m !== MAT.EMBER) {
          const hard = MAT_HARDNESS[m] || 1;
          const localPower = dist2 < r2 * 0.48 ? blastPower : Math.max(1, blastPower >> 1);
          const nextDmg = this.life[i] + localPower;
          if (nextDmg < hard) {
            this.life[i] = nextDmg;
            if (MAT_FLAMMABLE[m] > 10 && dist2 < r2 * 0.85) this.setCell(x, y, MAT.EMBER, 75);
            else this.wake(x, y, 1);
            continue;
          }
        }

        if (dist2 < r2 * 0.65) {
          const roll = this.randFloat();
          if (roll < fireChance * 0.6) {
            this.setCell(x, y, MAT.FIRE, 24 + (this.rand() & 23));
          } else if (roll < fireChance) {
            this.setCell(x, y, MAT.SMOKE, 50);
          } else {
            this.setCell(x, y, MAT.AIR);
          }
        } else {
          if (MAT_FLAMMABLE[m] > 10) {
            this.setCell(x, y, MAT.EMBER, 70);
          } else {
            this.setCell(x, y, (this.rand() & 1) ? MAT.SMOKE : MAT.AIR);
          }
        }
      }
    }

    // Hydrostatic blast heave: underwater / buried explosions launch cohesive water geysers, plumes & waves!
    const heaveR = Math.min(48, Math.round(radius * 2.2));
    const heaveR2 = heaveR * heaveR;
    const hMinX = Math.max(2, Math.floor(cx - heaveR));
    const hMaxX = Math.min(this.width - 3, Math.ceil(cx + heaveR));
    const hMinY = Math.max(2, Math.floor(cy - heaveR));
    const hMaxY = Math.min(this.height - 3, Math.ceil(cy + heaveR));
    for (let y = hMinY; y <= hMaxY; y++) {
      const dy = y - cy;
      for (let x = hMinX; x <= hMaxX; x++) {
        const dx = x - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r2 * 0.5 || d2 > heaveR2) continue;
        const i = y * this.width + x;
        const m = this.mat[i];
        const st = MAT_STATE[m];
        if (st !== STATE.LIQUID && st !== STATE.POWDER) continue;
        const dist = Math.sqrt(d2) || 1;
        const falloff = 1 - dist / heaveR;
        // Lighter materials accelerate faster than heavy gold ore (F = m*a -> a = F / weight)!
        const weightFactor = Math.max(0.22, Math.min(1.4, 150 / Math.max(50, MAT_DENSITY[m])));
        const impulse = (360 + radius * 16) * falloff * weightFactor;
        const addVx = Math.round((dx / dist) * impulse);
        const addVy = Math.round(((dy / dist) - 0.55) * impulse); // strong upward plume bias
        this.velX[i] = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, this.velX[i] + addVx));
        this.velY[i] = Math.max(-MAX_VY_FP, Math.min(MAX_VY_FP, this.velY[i] + addVy));
        if (m === MAT.WATER || m === MAT.OIL) this.life[i] = 1;
        this.wake(x, y, 2);
      }
    }

    for (const cb of this.explosionCallbacks) {
      cb(cx, cy, radius);
    }
  }

  _swap(i1, i2, x1, y1, x2, y2, stamp) {
    const m1 = this.mat[i1];
    const l1 = this.life[i1];
    const c1 = this.charge[i1];
    const v1 = this.colorVar[i1];
    const vx1 = this.velX[i1];
    const vy1 = this.velY[i1];
    const sx1 = this.subX[i1];
    const sy1 = this.subY[i1];
    const mk1 = this.mixKind[i1];
    const mc1 = this.mixConc[i1];

    this.mat[i1] = this.mat[i2];
    this.life[i1] = this.life[i2];
    this.charge[i1] = this.charge[i2];
    this.colorVar[i1] = this.colorVar[i2];
    this.velX[i1] = this.velX[i2];
    this.velY[i1] = this.velY[i2];
    this.subX[i1] = this.subX[i2];
    this.subY[i1] = this.subY[i2];
    this.mixKind[i1] = this.mixKind[i2];
    this.mixConc[i1] = this.mixConc[i2];
    this.stepStamp[i1] = stamp;

    this.mat[i2] = m1;
    this.life[i2] = l1;
    this.charge[i2] = c1;
    this.colorVar[i2] = v1;
    this.velX[i2] = vx1;
    this.velY[i2] = vy1;
    this.subX[i2] = sx1;
    this.subY[i2] = sy1;
    this.mixKind[i2] = mk1;
    this.mixConc[i2] = mc1;
    this.stepStamp[i2] = stamp;

    this.wake(x1, y1, 2);
    this.wake(x2, y2, 2);
  }

  _canDisplace(moverMat, targetMat) {
    if (targetMat === MAT.AIR) return true;
    const targetState = MAT_STATE[targetMat];
    if (targetState === STATE.SOLID) return false;
    return MAT_DENSITY[moverMat] > MAT_DENSITY[targetMat];
  }

  step(winMinX = 0, winMinY = 0, winMaxX = this.width - 1, winMaxY = this.height - 1) {
    this.tick++;
    const stamp = (this.tick % 255) + 1;
    if ((this.tick & 3) === 0) this._dryWetCells();

    const cMinX = Math.max(0, Math.floor(winMinX) >> 5);
    const cMaxX = Math.min(this.chunksX - 1, Math.floor(winMaxX) >> 5);
    const cMinY = Math.max(0, Math.floor(winMinY) >> 5);
    const cMaxY = Math.min(this.chunksY - 1, Math.floor(winMaxY) >> 5);

    // Swap dirty chunk buffers ONLY inside the active camera simulation window
    // (chunks outside the window retain their nextActive state until approached)
    this.curActive.fill(0);
    for (let cy = cMinY; cy <= cMaxY; cy++) {
      const rowOff = cy * this.chunksX;
      for (let cx = cMinX; cx <= cMaxX; cx++) {
        const ci = rowOff + cx;
        if (!this.nextActive[ci]) continue;
        this.curActive[ci] = 1;
        this.curMinX[ci] = this.nextMinX[ci];
        this.curMaxX[ci] = this.nextMaxX[ci];
        this.curMinY[ci] = this.nextMinY[ci];
        this.curMaxY[ci] = this.nextMaxY[ci];
        this.nextActive[ci] = 0;
      }
    }

    let activeChunks = 0;
    let updatedCells = 0;
    const leftToRightBase = (this.tick & 1) === 0;
    const spanX = cMaxX - cMinX + 1;

    // Bottom-to-top chunk & row sweep for falling elements inside active window
    for (let cy = cMaxY; cy >= cMinY; cy--) {
      for (let iOff = 0; iOff < spanX; iOff++) {
        const cx = leftToRightBase ? (cMinX + iOff) : (cMaxX - iOff);
        const ci = cy * this.chunksX + cx;
        if (!this.curActive[ci]) continue;
        activeChunks++;

        const minX = this.curMinX[ci];
        const maxX = this.curMaxX[ci];
        const minY = this.curMinY[ci];
        const maxY = this.curMaxY[ci];

        for (let y = maxY; y >= minY; y--) {
          const rowFlip = ((this.tick + y) & 1) === 0;
          const xStart = rowFlip ? minX : maxX;
          const xEnd = rowFlip ? maxX + 1 : minX - 1;
          const xStep = rowFlip ? 1 : -1;

          for (let x = xStart; x !== xEnd; x += xStep) {
            const i = y * this.width + x;
            if (this.stepStamp[i] === stamp) continue;

            const m = this.mat[i];
            if (m === MAT.AIR) {
              if (this.charge[i] > 0) {
                this.charge[i]--;
                this.wake(x, y, 1);
              }
              continue;
            }
            if (m === MAT.WATER) {
              this._waterChunkStamp[ci] = stamp;
            } else if (MAT_STATE[m] === STATE.SOLID && m !== MAT.EMBER && this.charge[i] === 0) {
              continue;
            }

            updatedCells++;
            this._stepCell(x, y, i, m, stamp);
          }
        }
      }
    }

    // Drain any explosions queued by gunpowder / electrical sparks
    let guard = 0;
    while (this._pendingExplosions.length > 0 && guard < 16) {
      const ex = this._pendingExplosions.shift();
      this.explode(ex.x, ex.y, ex.radius);
      guard++;
    }
    this._pendingExplosions.length = 0;

    // Instant hydrostatic pool equalizer: immediately flatten elevated resting water crests
    // into lower open basin cells within the same walls (prevents sand-like mounds on pools!).
    this._instantLevelWater(winMinX, winMinY, winMaxX, winMaxY, stamp);

    // Step delayed Worthington splash-back rebound jets ("bloop" cavity collapse)
    if (this._pendingJets.length > 0) {
      this._stepPendingJets(stamp);
    }

    // Decay live branching lightning arcs
    for (let k = this.arcs.length - 1; k >= 0; k--) {
      this.arcs[k].life--;
      if (this.arcs[k].life <= 0) this.arcs.splice(k, 1);
    }

    this.activeChunkCount = activeChunks;
    this.activePixelUpdates = updatedCells;
  }

  /**
   * Instant mass-conserving hydrostatic basin equalizer for MAT.WATER:
   * Moves resting surface crests (`life === 0`, sitting directly on a supported water column)
   * straight into lower open waterline slots inside the same solid container walls so pouring
   * or painting water into a pool never piles up into slow-draining mounds.
   */
  _instantLevelWater(winMinX, winMinY, winMaxX, winMaxY, stamp) {
    const W = this.width;
    const H = this.height;
    const xMin = Math.max(1, winMinX | 0);
    const xMax = Math.min(W - 2, winMaxX | 0);
    const yMin = Math.max(2, winMinY | 0);
    const yMax = Math.min(H - 3, winMaxY | 0);
    const maxSpan = 120;
    const flip = (this.tick & 1) === 1;
    const cMinX = Math.max(0, xMin >> 5);
    const cMaxX = Math.min(this.chunksX - 1, xMax >> 5);
    const cMinY = Math.max(0, yMin >> 5);
    const cMaxY = Math.min(this.chunksY - 1, yMax >> 5);

    // Precompute active bounding box & per-row dirty span flags (avoids scanning empty air!)
    let actMinX = W, actMaxX = -1, actMinY = H, actMaxY = -1;
    let hasActiveChunk = false;
    for (let cy = cMinY; cy <= cMaxY; cy++) {
      const cRow = cy * this.chunksX;
      for (let cx = cMinX; cx <= cMaxX; cx++) {
        const ci = cRow + cx;
        if (this._waterChunkStamp[ci] !== stamp) continue;
        hasActiveChunk = true;
        const rMinX = this.curMinX[ci] <= this.curMaxX[ci] ? this.curMinX[ci] : (cx << 5);
        const rMaxX = this.curMinX[ci] <= this.curMaxX[ci] ? this.curMaxX[ci] : ((cx << 5) + 31);
        const rMinY = this.curMinY[ci] <= this.curMaxY[ci] ? this.curMinY[ci] : (cy << 5);
        const rMaxY = this.curMinY[ci] <= this.curMaxY[ci] ? this.curMaxY[ci] : ((cy << 5) + 31);
        if (rMinX < actMinX) actMinX = rMinX;
        if (rMaxX > actMaxX) actMaxX = rMaxX;
        if (rMinY < actMinY) actMinY = rMinY;
        if (rMaxY > actMaxY) actMaxY = rMaxY;
      }
    }
    if (!hasActiveChunk) return;
    const scanX0 = Math.max(xMin, actMinX);
    const scanX1 = Math.min(xMax, actMaxX);
    const scanY0 = Math.max(yMin, actMinY);
    const scanY1 = Math.min(yMax, actMaxY);

    for (let pass = 0; pass < 2; pass++) {
      let moved = 0;
      const baseDir = ((pass + (flip ? 1 : 0)) & 1) === 0 ? 1 : -1;
      const dirs = [baseDir, -baseDir];

      for (let y = scanY0; y <= scanY1; y++) {
        const rowOff = y * W;
        const cRow = (y >> 5) * this.chunksX;
        for (let xi = scanX0; xi <= scanX1; xi++) {
          const x = flip ? (scanX1 - (xi - scanX0)) : xi;
          const ci = cRow + (x >> 5);
          if (this._waterChunkStamp[ci] !== stamp) {
            continue;
          }
          const i = rowOff + x;
          if (this.mat[i] !== MAT.WATER) continue;
          if (this.mat[i - W] !== MAT.AIR) continue; // Only top crest of a column
          if (this.mat[i + W] !== MAT.WATER) continue; // Must sit ON water (never a 1px floor puddle)
          if (y + 2 >= H || this.mat[i + W * 2] !== MAT.WATER) continue; // Skip tiny 2px open-floor puddles
          // Skip fast cohesive blobs sliding off a roof or falling through mid-air
          if (this.life[i] === 1 && (Math.abs(this.velX[i]) >= 32 || this.velY[i] >= GRAVITY_FP * 2)) {
            continue;
          }
          // O(1) fast-skip: flat pool interior with water neighbors left/right
          if (this.mat[i - 1] === MAT.WATER && this.mat[i + 1] === MAT.WATER &&
              this.mat[i + W - 1] === MAT.WATER && this.mat[i + W + 1] === MAT.WATER &&
              this.mat[i - 2] === MAT.WATER && this.mat[i + 2] === MAT.WATER) {
            continue;
          }

          // Confirm source column rests on a solid floor (not falling over an abyss)
          let sourceFloorY = -1;
          for (let d = 2; d <= 52 && y + d < H; d++) {
            const cm = this.mat[(y + d) * W + x];
            if (cm === MAT.AIR || MAT_STATE[cm] === STATE.GAS) break;
            if (cm !== MAT.WATER) { sourceFloorY = y + d; break; }
          }
          if (sourceFloorY < 0) continue;

          // Find lowest open pool surface cell within the same solid walls & basin elevation
          let bestTx = -1;
          let bestTy = y + 1;
          for (let p = 0; p < 2; p++) {
            const dir = dirs[p];
            for (let step = 1; step <= maxSpan; step++) {
              const tx = x + dir * step;
              if (tx < 1 || tx >= W - 1) break;
              const wallM = this.mat[rowOff + tx];
              if (MAT_STATE[wallM] === STATE.SOLID || MAT_STATE[wallM] === STATE.POWDER) break;
              if (wallM === MAT.AIR && this.mat[(y + 1) * W + tx] === MAT.AIR && this.mat[(y + 2) * W + tx] === MAT.AIR) {
                break;
              }
              const floorM = this.mat[sourceFloorY * W + tx];
              if (floorM === MAT.AIR || MAT_STATE[floorM] === STATE.GAS) break;

              let sy = -1;
              for (let down = 1; down <= 36 && y + down < H - 1; down++) {
                const cy2 = y + down;
                const cm = this.mat[cy2 * W + tx];
                if (MAT_STATE[cm] === STATE.SOLID || MAT_STATE[cm] === STATE.POWDER) {
                  if (down === 1) sy = -2;
                  break;
                }
                if (cm === MAT.WATER) {
                  sy = cy2 - 1;
                  break;
                }
              }
              if (sy === -2 || sy === -1) break;
              if (sy >= bestTy + 1 && this.mat[sy * W + tx] === MAT.AIR) {
                const underM = this.mat[(sy + 1) * W + tx];
                if (underM === MAT.WATER) {
                  let targetFloorY = -1;
                  for (let td = 2; td <= 52 && sy + td < H; td++) {
                    const tcm = this.mat[(sy + td) * W + tx];
                    if (tcm === MAT.AIR || MAT_STATE[tcm] === STATE.GAS) break;
                    if (tcm !== MAT.WATER) { targetFloorY = sy + td; break; }
                  }
                  if (targetFloorY < 0 || Math.abs(targetFloorY - sourceFloorY) > 12) break;
                  const tiCheck = sy * W + tx;
                  if (this.mat[tiCheck - 1] === MAT.WATER || this.mat[tiCheck + 1] === MAT.WATER || step === 1) {
                    bestTx = tx;
                    bestTy = sy;
                  }
                }
              }
            }
          }

          if (bestTx >= 0 && bestTy >= y + 2) {
            const ti = bestTy * W + bestTx;
            this._swap(i, ti, x, y, bestTx, bestTy, stamp);
            this.life[ti] = 0;
            this.velX[ti] = 0;
            this.velY[ti] = 0;
            this.subX[ti] = 0;
            this.subY[ti] = 0;
            this.wake(bestTx, bestTy, 1);
            moved++;
          }
        }
      }
      if (moved === 0) break;
    }
  }

  _emitSplash(type, x, y, mat, energy) {
    for (const cb of this.splashCallbacks) {
      cb({ type, x, y, mat, energy });
    }
  }

  /**
   * Slow-motion water-into-water splash-back:
   * Only triggers when a decent-sized blob/stream (>= 6 moving liquid pixels)
   * impacts a larger resting body of water (>= 4px deep and >= 28px basin mass).
   * Single stray droplets or tiny puddles merge silently without splashing.
   */
  /**
   * Immediately absorbs an incoming water pixel INTO the resting pool below it
   * (mass-conserving swap to the nearest open basin cell along/below the waterline),
   * so dropping a second body of water into a pool never piles up into tall mounds.
   */
  _absorbIntoPool(destIdx, bestX, bestY, hitX, hitY, m, stamp) {
    const W = this.width;
    const H = this.height;
    const maxRadius = 48;
    const baseDir = (this.rand() & 1) ? 1 : -1;
    const dirs = [baseDir, -baseDir];

    // Search rows starting at the pool surface downward/outward for the nearest open basin spot
    // strictly inside the same container (stop immediately at solid walls!).
    for (let dy = 0; dy <= 4; dy++) {
      const sy = hitY + dy;
      if (sy <= bestY || sy >= H - 1) continue;
      const rowOff = sy * W;
      let blocked0 = false, blocked1 = false;
      for (let step = 1; step <= maxRadius; step++) {
        for (let p = 0; p < 2; p++) {
          if (p === 0 ? blocked0 : blocked1) continue;
          const tx = hitX + dirs[p] * step;
          if (tx < 1 || tx >= W - 1) {
            if (p === 0) blocked0 = true; else blocked1 = true;
            continue;
          }
          const ti = rowOff + tx;
          const tm = this.mat[ti];
          if (MAT_STATE[tm] === STATE.SOLID || MAT_STATE[tm] === STATE.POWDER) {
            if (p === 0) blocked0 = true; else blocked1 = true;
            continue;
          }
          if (tm === MAT.AIR || MAT_STATE[tm] === STATE.GAS) {
            this._swap(destIdx, ti, bestX, bestY, tx, sy, stamp);
            this.life[ti] = 0;
            this.velX[ti] = 0;
            this.velY[ti] = 0;
            this.subX[ti] = 0;
            this.subY[ti] = 0;
            this.wake(tx, sy, 2);
            return true;
          }
        }
        if (blocked0 && blocked1) break;
      }
    }

    // Basin packed at `hitY`: spread outward along the flat surface row `hitY - 1`
    // strictly inside the same walls (never piling above `hitY - 1` into a mound!).
    const surfY = hitY - 1;
    if (surfY >= 1 && surfY >= bestY) {
      const rowOff = surfY * W;
      let blocked0 = false, blocked1 = false;
      for (let step = 1; step <= maxRadius; step++) {
        for (let p = 0; p < 2; p++) {
          if (p === 0 ? blocked0 : blocked1) continue;
          const tx = hitX + dirs[p] * step;
          if (tx < 1 || tx >= W - 1) {
            if (p === 0) blocked0 = true; else blocked1 = true;
            continue;
          }
          const ti = rowOff + tx;
          const tm = this.mat[ti];
          if (MAT_STATE[tm] === STATE.SOLID || MAT_STATE[tm] === STATE.POWDER) {
            if (p === 0) blocked0 = true; else blocked1 = true;
            continue;
          }
          if (tm === MAT.AIR) {
            const belowM = this.mat[(surfY + 1) * W + tx];
            const adjM = this.mat[ti - 1] === m || this.mat[ti + 1] === m;
            if ((belowM === m || MAT_STATE[belowM] === STATE.SOLID) && (step === 1 || adjM)) {
              this._swap(destIdx, ti, bestX, bestY, tx, surfY, stamp);
              this.life[ti] = 0;
              this.velX[ti] = 0;
              this.velY[ti] = 0;
              this.subX[ti] = 0;
              this.subY[ti] = 0;
              this.wake(tx, surfY, 2);
              return true;
            }
          }
        }
        if (blocked0 && blocked1) break;
      }
    }
    return false;
  }

  _triggerPoolSplash(ix, iy, vxFp, vyFp, m, stamp, srcX = ix, srcY = iy - 1) {
    const W = this.width;
    const H = this.height;
    const speed = Math.hypot(vxFp, vyFp);
    if (speed < 270) return;

    // 1. Incoming blob size gate: ignore single pixels & tiny 1-4px specks
    let incomingMass = 1; // count the impacting pixel itself
    for (let dy = -7; dy <= 2; dy++) {
      const ny = srcY + dy;
      if (ny < 1 || ny >= H - 1) continue;
      const rowOff = ny * W;
      for (let dx = -6; dx <= 6; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = srcX + dx;
        if (nx < 1 || nx >= W - 1) continue;
        const ni = rowOff + nx;
        if (this.mat[ni] === m && (this.life[ni] === 1 || this.velY[ni] >= 150 || Math.abs(this.velX[ni]) >= 150)) {
          incomingMass++;
        }
      }
    }
    if (incomingMass < 6) return;

    // 2. Find true top surface of the RESTING pool (never climb up into the incoming falling blob!)
    let sy = Math.max(4, Math.min(H - 5, iy));
    for (let up = 0; up < 6 && sy > 4; up++) {
      const ui = (sy - 1) * W + ix;
      if (this.mat[ui] === m && this.life[ui] === 0) sy--;
      else break;
    }
    const aboveIdx0 = (sy - 1) * W + ix;
    const aboveMat0 = this.mat[aboveIdx0];
    if (aboveMat0 !== MAT.AIR && MAT_STATE[aboveMat0] !== STATE.GAS && !(aboveMat0 === m && this.life[aboveIdx0] === 1)) {
      return; // Submerged interior contact, not a free liquid surface
    }

    // 3. Target pool size gate: require a real body of water (>= 4px deep & >= 28px resting mass)
    for (let d = 0; d < 4; d++) {
      const py = sy + d;
      if (py >= H - 2) return;
      const pi = py * W + ix;
      if (this.mat[pi] !== m || this.life[pi] !== 0) return;
    }
    let poolMass = 0;
    for (let dy = 0; dy < 4; dy++) {
      const rowOff = (sy + dy) * W;
      for (let dx = -5; dx <= 5; dx++) {
        const px = ix + dx;
        if (px < 1 || px >= W - 1) continue;
        const pi = rowOff + px;
        if (this.mat[pi] === m && this.life[pi] === 0) poolMass++;
      }
    }
    if (poolMass < 28) return;

    // Splashback scales smoothly with BOTH incoming body mass AND impact speed!
    const speedBoost = Math.max(0.0, Math.min(0.95, (speed - 240) / 900));
    const massBoost = Math.max(0.0, Math.min(0.95, (incomingMass - 6) * 0.015));
    const energy = Math.max(0.20, Math.min(2.0, speedBoost + massBoost));

    // Prune stale recent splashes & spatially coalesce simultaneous drop pixels into one clean splash
    for (let k = this._recentSplashes.length - 1; k >= 0; k--) {
      if (this.tick - this._recentSplashes[k].tick > 11) {
        this._recentSplashes.splice(k, 1);
      }
    }
    for (const prev of this._recentSplashes) {
      if (Math.abs(prev.x - ix) <= 12 && Math.abs(prev.y - iy) <= 12) {
        if (energy > prev.energy) prev.energy = energy;
        for (const jet of this._pendingJets) {
          if (Math.abs(jet.x - ix) <= 12 && Math.abs(jet.y - iy) <= 12) {
            if (energy > jet.energy) jet.energy = energy;
            break;
          }
        }
        return;
      }
    }
    if (this._recentSplashes.length >= 16) this._recentSplashes.shift();
    this._recentSplashes.push({ x: ix, y: iy, tick: this.tick, energy });

    // Phase 1: Symmetrical outward/upward Crown Splash droplets scaled by incoming mass + speed
    const clampedCrownE = Math.min(1.35, energy);
    const crownSpan = Math.min(8, Math.max(3, Math.round(3 + clampedCrownE * 3.0)));
    for (const side of [-1, 1]) {
      for (let ox = 2; ox <= crownSpan; ox++) {
        const cx = ix + side * ox;
        if (cx < 2 || cx >= W - 2) continue;
        // Find local surface at cx
        let ly = sy;
        if (this.mat[ly * W + cx] !== m && ly + 1 < H - 2 && this.mat[(ly + 1) * W + cx] === m) ly++;
        if (this.mat[ly * W + cx] !== m) continue;
        const aboveIdx = (ly - 1) * W + cx;
        if (this.mat[aboveIdx] !== MAT.AIR) continue;

        const ci = ly * W + cx;
        const kickVx = side * Math.round((125 + clampedCrownE * 230) * (0.72 + this.randFloat() * 0.42));
        const kickVy = -Math.round((205 + clampedCrownE * 330) * (0.76 + this.randFloat() * 0.36));
        // Lift 1px above surface so crown droplets visibly erupt out of the water!
        this._swap(ci, aboveIdx, cx, ly, cx, ly - 1, stamp);
        this.velX[aboveIdx] = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, kickVx));
        this.velY[aboveIdx] = Math.max(-MAX_VY_FP, Math.min(MAX_VY_FP, kickVy));
        if (m === MAT.WATER || m === MAT.OIL) this.life[aboveIdx] = 1;
        this.wake(cx, ly - 1, 2);
      }
    }

    this._emitSplash('crown', ix, sy, m, energy);

    // Phase 2: Queue delayed cavity-collapse Worthington Rebound Jet + "bloop" splash-back!
    if (this._pendingJets.length < 18) {
      this._pendingJets.push({
        x: ix,
        y: sy,
        mat: m,
        energy,
        delay: 4 + (this.rand() & 1),
      });
    }
  }

  /**
   * Two-way Rigid-Body <-> Pixel Physics Coupling (for player wizards & physics objects):
   * - Plunging into liquids physically displaces volume, erupts symmetrical crown splashes,
   *   sends outward pool ripples, and brakes entry momentum.
   * - Walking/wading through liquids parts water around the body, raises a foaming bow wave,
   *   and leaves a trailing wake (strictly mass-conserved: pixels swap/accelerate, never vanish).
   * - Applies real-world density buoyancy & viscosity drag back onto the body.
   * - Running or landing on loose powders (Sand, Gunpowder, Sulfur, Gold, Mud) kicks real grains
   *   into the air; moving through gases (Steam, Smoke, Fire) swirls and parts clouds;
   *   stomping hard onto brittle Glass or Rusted Copper cracks/shatters it underfoot.
   */
  interactBody(body) {
    const W = this.width;
    const H = this.height;
    const cx = body.x;
    const bottomY = body.y;
    const halfW = body.w * 0.5;
    const vx = body.vx || 0;
    const vy = body.vy || 0;
    const speed = Math.hypot(vx, vy);
    const prevSub = body.prevSubmerged || 0;
    const stamp = (this.tick % 255) + 1;

    const x0 = Math.max(2, Math.floor(cx - halfW));
    const x1 = Math.min(W - 3, Math.ceil(cx + halfW));
    const y0 = Math.max(2, Math.floor(bottomY - body.h));
    const y1 = Math.min(H - 3, Math.floor(bottomY - 1));

    let liqCount = 0;
    let densitySum = 0;
    let viscSum = 0;
    let dominantLiq = MAT.AIR;
    let waterCount = 0;
    let surfaceY = y1;
    let gasMoved = 0;

    // 1. Scan body volume for liquids & gases
    for (let y = y0; y <= y1; y++) {
      const rowOff = y * W;
      for (let x = x0; x <= x1; x++) {
        const i = rowOff + x;
        const m = this.mat[i];
        if (m === MAT.AIR) continue;
        const st = MAT_STATE[m];
        if (st === STATE.LIQUID) {
          liqCount++;
          densitySum += MAT_DENSITY[m];
          viscSum += MAT_VISCOSITY[m];
          if (y < surfaceY) surfaceY = y;
          if (m === MAT.WATER) waterCount++;
          if (dominantLiq === MAT.AIR || m === MAT.WATER) dominantLiq = m;
        } else if (st === STATE.GAS && speed >= 32 && gasMoved < 28 && (this.rand() & 1) === 0) {
          // Swirl and part Steam, Smoke, Toxic Gas, and Fire along the body's slipstream!
          const pushX = Math.max(-2, Math.min(2, Math.round(vx / 60) + (x < cx ? -1 : 1)));
          const pushY = Math.max(-2, Math.min(2, Math.round(vy / 80) - 1));
          const tx = Math.max(2, Math.min(W - 3, x + pushX));
          const ty = Math.max(2, Math.min(H - 3, y + pushY));
          const ti = ty * W + tx;
          if (this.mat[ti] === MAT.AIR) {
            this._swap(i, ti, x, y, tx, ty, stamp);
            gasMoved++;
          }
        }
      }
    }
    if (waterCount > 0 && waterCount >= liqCount * 0.4) dominantLiq = MAT.WATER;

    const result = {
      submerged: liqCount,
      dominantLiq,
      avgDensity: liqCount > 0 ? densitySum / liqCount : 0,
      avgViscosity: liqCount > 0 ? viscSum / liqCount : 0,
      splashed: false,
      waded: false,
      kickedPowders: 0,
      shatteredGlass: 0,
      vyBrake: 1.0,
    };

    // 2. Plunge Splash: body falls or dives into a body of liquid!
    const plungingIn = liqCount >= 8 && (
      (prevSub < 8 && vy >= 52) ||
      (prevSub < 28 && vy >= 135 && !(body.splashCooldown > 0))
    );
    if (plungingIn && dominantLiq !== MAT.AIR) {
      const visc = MAT_VISCOSITY[dominantLiq] || 0;
      const denseScale = Math.max(0.45, Math.min(1.15, 115 / Math.max(70, MAT_DENSITY[dominantLiq])));
      const viscScale = Math.max(0.28, 1.0 - (visc / 100) * 0.72);
      const energy = Math.max(0.25, Math.min(1.0, (vy - 40) / 240)) * viscScale;
      const isWater = dominantLiq === MAT.WATER;
      const cohesive = dominantLiq === MAT.WATER || dominantLiq === MAT.OIL;

      // Find true free surface right above the entry zone
      let surfY = surfaceY;
      for (let up = 0; up < 8 && surfY > 4; up++) {
        const upM = this.mat[(surfY - 1) * W + Math.floor(cx)];
        if (MAT_STATE[upM] === STATE.LIQUID) surfY--;
        else break;
      }

      // Erupt symmetrical crown splash droplets from left & right rims + displace interior volume
      const rimSpan = Math.min(10, Math.round(halfW + 3 + energy * 4));
      const layers = vy >= 100 ? 2 : 1;
      let launched = 0;
      for (let layer = 0; layer < layers; layer++) {
        for (const side of [-1, 1]) {
          for (let ox = 1; ox <= rimSpan && launched < 44; ox++) {
            const sx = Math.max(2, Math.min(W - 3, Math.round(cx + side * ox)));
            // Find topmost liquid pixel in this column near surfY
            let ly = -1;
            for (let dy = -2; dy <= 6; dy++) {
              const ty = surfY + dy;
              if (ty < 4 || ty >= H - 2) continue;
              if (MAT_STATE[this.mat[ty * W + sx]] === STATE.LIQUID) { ly = ty; break; }
            }
            if (ly < 4) continue;
            const li = ly * W + sx;
            // Launch 1-3px up into open air above surface (strictly mass-conserved swap!)
            const lift = 1 + layer + (ox <= halfW + 1 ? 1 : 0);
            const dstY = Math.max(2, ly - lift);
            const dstX = Math.max(2, Math.min(W - 3, sx + side * (ox <= halfW ? 2 + layer : 1 + layer)));
            const dstIdx = dstY * W + dstX;
            if (this.mat[dstIdx] === MAT.AIR) {
              this._swap(li, dstIdx, sx, ly, dstX, dstY, stamp);
              const kickVx = side * Math.round((155 + energy * 340) * denseScale * (0.72 + this.randFloat() * 0.55));
              const kickVy = -Math.round((250 + energy * 450) * denseScale * (0.75 + this.randFloat() * 0.45));
              this.velX[dstIdx] = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, kickVx + Math.round(vx * 0.4 * PX_SEC_TO_FP)));
              this.velY[dstIdx] = Math.max(-MAX_VY_FP, Math.min(MAX_VY_FP, kickVy));
              if (cohesive) this.life[dstIdx] = 1;
              this.wake(dstX, dstY, 2);
              launched++;
            }
          }
        }
      }

      // Send outward radial ripple impulse through the surrounding pool
      const waveMinX = Math.max(2, x0 - 10);
      const waveMaxX = Math.min(W - 3, x1 + 10);
      const waveMaxY = Math.min(H - 3, y1 + 4);
      for (let y = Math.max(2, surfY); y <= waveMaxY; y++) {
        const rowOff = y * W;
        for (let x = waveMinX; x <= waveMaxX; x++) {
          const i = rowOff + x;
          if (MAT_STATE[this.mat[i]] !== STATE.LIQUID) continue;
          const side = x < cx ? -1 : 1;
          const dist = Math.max(1, Math.abs(x - cx));
          const falloff = Math.max(0.2, 1 - dist / 18);
          const pushVx = side * Math.round((120 + energy * 240) * falloff * denseScale);
          const pushVy = y <= surfY + 2 ? -Math.round((60 + energy * 140) * falloff * denseScale) : 0;
          this.velX[i] = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, this.velX[i] + pushVx));
          this.velY[i] = Math.max(-MAX_VY_FP, Math.min(MAX_VY_FP, this.velY[i] + pushVy));
          this.wake(x, y, 2);
        }
      }

      if (isWater || dominantLiq === MAT.OIL) {
        this._emitSplash('crown', cx, surfY, dominantLiq, energy);
        if (isWater && energy >= 0.35) {
          this._emitSplash('bloop', cx, surfY, dominantLiq, energy * 0.85);
          if (this._pendingJets.length < 18) {
            this._pendingJets.push({ x: Math.round(cx), y: surfY, mat: MAT.WATER, energy: Math.min(0.9, energy * 0.85), delay: 5 });
          }
        }
      }

      // Physical momentum transfer: plunging into dense fluid brakes entry speed
      result.splashed = true;
      result.vyBrake = Math.max(0.42, 0.86 - energy * 0.32 * (MAT_DENSITY[dominantLiq] / 100));
    }

    // 3. Walking / Wading Wake & Volume Parting (continuous manipulation while moving through fluid!)
    if (liqCount >= 4 && (Math.abs(vx) >= 18 || Math.abs(vy) >= 28)) {
      const moveDir = Math.abs(vx) >= 12 ? Math.sign(vx) : 0;
      const visc = MAT_VISCOSITY[dominantLiq] || 0;
      const flowScale = Math.max(0.3, 1.0 - (visc / 100) * 0.68);
      const bodyVxFp = Math.round(vx * PX_SEC_TO_FP * 1.15 * flowScale);
      const bodyVyFp = Math.round(vy * PX_SEC_TO_FP * 0.65 * flowScale);

      // Push & part liquid cells inside and right ahead of the moving body
      const padL = moveDir < 0 ? 4 : 2;
      const padR = moveDir > 0 ? 4 : 2;
      const wX0 = Math.max(2, x0 - padL);
      const wX1 = Math.min(W - 3, x1 + padR);
      let liftedWake = 0;

      for (let y = Math.max(2, surfaceY); y <= y1; y++) {
        const rowOff = y * W;
        const nearTop = y <= surfaceY + 3;
        for (let x = wX0; x <= wX1; x++) {
          const i = rowOff + x;
          const m = this.mat[i];
          if (MAT_STATE[m] !== STATE.LIQUID) continue;

          const inLead = moveDir !== 0 && ((moveDir > 0 && x >= cx - 1) || (moveDir < 0 && x <= cx + 1));
          const partDir = moveDir !== 0 ? moveDir : (x < cx ? -1 : 1);

          // Bow wave & wake kick: physically lift surface crests into open air ahead/above!
          if (nearTop && liftedWake < 12 && y > 3 && this.mat[(y - 1) * W + x] === MAT.AIR) {
            const kickAhead = inLead && Math.abs(vx) >= 38 && (this.rand() & 1) === 0;
            const kickJump = vy < -45 && (this.rand() & 1) === 0;
            if (kickAhead || kickJump) {
              const dstX = Math.max(2, Math.min(W - 3, x + (inLead ? moveDir : partDir)));
              const dstY = y - 1;
              const dstIdx = dstY * W + dstX;
              if (this.mat[dstIdx] === MAT.AIR) {
                this._swap(i, dstIdx, x, y, dstX, dstY, stamp);
                this.velX[dstIdx] = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, bodyVxFp + partDir * Math.round((85 + Math.abs(vx) * 0.9) * flowScale)));
                this.velY[dstIdx] = -Math.min(340, Math.round((95 + Math.abs(vx) * 1.15 + Math.max(0, -vy) * 0.8) * flowScale));
                if (m === MAT.WATER && Math.abs(vx) >= 75) this.life[dstIdx] = 1;
                this.wake(dstX, dstY, 2);
                liftedWake++;
                continue;
              }
            }
          }

          // Impart hydrodynamic wake momentum to submerged cells so the whole pool visibly sloshes!
          const sideBoost = inLead ? partDir * Math.round(90 * flowScale) : partDir * Math.round(45 * flowScale);
          const upRipple = nearTop ? -Math.round((28 + Math.min(90, Math.abs(vx) * 0.5)) * flowScale) : 0;
          this.velX[i] = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, ((this.velX[i] + bodyVxFp + sideBoost) >> 1) + sideBoost));
          this.velY[i] = Math.max(-MAX_VY_FP, Math.min(MAX_VY_FP, this.velY[i] + bodyVyFp + upRipple));
          this.wake(x, y, 2);
        }
      }

      if (dominantLiq === MAT.WATER && Math.abs(vx) >= 55 && (this.tick & 7) === 0) {
        const bowX = Math.max(2, Math.min(W - 3, cx + moveDir * (halfW + 1)));
        this._emitSplash('impact', bowX, surfaceY, MAT.WATER, Math.min(0.65, Math.abs(vx) / 260));
      }
      result.waded = true;
    }

    // 4. Loose Powder Manipulation (Sand, Gunpowder, Sulfur, Mud, Gold, Rust Flakes) & Brittle Glass Stomp
    const impactVy = body.impactVy || 0;
    const hardLanding = body.grounded && impactVy >= 105;
    const sprinting = body.grounded && Math.abs(vx) >= 42;
    if (hardLanding || sprinting) {
      const fY0 = Math.max(2, Math.floor(bottomY - 3));
      const fY1 = Math.min(H - 3, Math.floor(bottomY + 2));
      const fX0 = Math.max(2, x0 - 2);
      const fX1 = Math.min(W - 3, x1 + 2);
      const moveDir = Math.sign(vx);

      for (let y = fY0; y <= fY1; y++) {
        const rowOff = y * W;
        for (let x = fX0; x <= fX1; x++) {
          const i = rowOff + x;
          const m = this.mat[i];
          if (m === MAT.AIR) continue;

          // Hard stomp shatters brittle Glass or Rusted Copper right underfoot!
          if (impactVy >= 210 && (m === MAT.GLASS || m === MAT.RUST) && y >= bottomY - 1 && x >= x0 && x <= x1) {
            this.setCell(x, y, m === MAT.RUST ? MAT.RUST_FLAKE : MAT.AIR);
            result.shatteredGlass++;
            continue;
          }

          if (MAT_STATE[m] !== STATE.POWDER) continue;
          if (result.kickedPowders >= 14) continue;
          // Only kick exposed top grains (with air above) so terrain stays solid underfoot
          if (y <= 2 || this.mat[(y - 1) * W + x] !== MAT.AIR) continue;

          const kickChance = hardLanding ? 1 : 3;
          if ((this.rand() & kickChance) !== 0) continue;

          const aboveIdx = (y - 1) * W + x;
          const weightScale = Math.max(0.35, Math.min(1.2, 160 / Math.max(80, MAT_DENSITY[m])));
          this._swap(i, aboveIdx, x, y, x, y - 1, stamp);
          if (hardLanding) {
            const side = x < cx ? -1 : 1;
            this.velX[aboveIdx] = side * Math.round((95 + Math.min(180, impactVy * 0.65)) * weightScale);
            this.velY[aboveIdx] = -Math.round((130 + Math.min(240, impactVy * 0.8)) * weightScale);
          } else {
            // Sprinting kicks grains backward behind the heels!
            this.velX[aboveIdx] = -moveDir * Math.round((85 + Math.abs(vx) * 0.75) * weightScale);
            this.velY[aboveIdx] = -Math.round((110 + Math.abs(vx) * 0.65) * weightScale);
          }
          this.wake(x, y - 1, 2);
          result.kickedPowders++;
        }
      }
    }

    return result;
  }

  _stepPendingJets(stamp) {
    const W = this.width;
    const H = this.height;
    for (let k = this._pendingJets.length - 1; k >= 0; k--) {
      const jet = this._pendingJets[k];
      jet.delay--;
      if (jet.delay > 0) continue;
      this._pendingJets.splice(k, 1);

      const m = jet.mat;
      const x = Math.max(3, Math.min(W - 4, jet.x));
      let sy = -1;
      for (let dy = -5; dy <= 5; dy++) {
        const ty = jet.y + dy;
        if (ty < 4 || ty >= H - 4) continue;
        if (this.mat[ty * W + x] === m && this.mat[(ty - 1) * W + x] === MAT.AIR) {
          sy = ty;
          break;
        }
      }
      if (sy < 0) continue;

      // Launch a cohesive central vertical Worthington jet (2x2 tip bead + trailing stem):
      // The rounded 2x2 tip rises fastest and pinches off cleanly above the surface before falling back!
      const baseVy = Math.round(370 + jet.energy * 320);
      let launched = 0;

      // 1. Cohesive 2x2 tip bead rising straight up out of the cavity center
      const tipCols = [x, x + 1];
      for (const tx of tipCols) {
        if (tx < 2 || tx >= W - 2) continue;
        for (let d = 0; d < 2; d++) {
          const srcY = sy + d;
          const dstY = sy - 1 - d;
          if (srcY >= H - 2 || dstY < 2) break;
          const srcIdx = srcY * W + tx;
          const dstIdx = dstY * W + tx;
          if (this.mat[srcIdx] !== m || this.mat[dstIdx] !== MAT.AIR) continue;
          this._swap(srcIdx, dstIdx, tx, srcY, tx, dstY, stamp);
          this.velX[dstIdx] = 0;
          this.velY[dstIdx] = -Math.min(MAX_VY_FP, baseVy);
          if (m === MAT.WATER || m === MAT.OIL) this.life[dstIdx] = 1;
          this.wake(tx, dstY, 2);
          launched++;
        }
      }

      // 2. Trailing central stem & base shoulders slightly slower so the tip visibly pinches off!
      for (const ox of [-1, 0, 1]) {
        const sx = x + ox;
        if (sx < 2 || sx >= W - 2) continue;
        const srcY = sy + 2;
        const dstY = sy;
        if (srcY >= H - 2) continue;
        const srcIdx = srcY * W + sx;
        const dstIdx = dstY * W + sx;
        if (this.mat[srcIdx] === m && this.mat[dstIdx] === MAT.AIR) {
          this._swap(srcIdx, dstIdx, sx, srcY, sx, dstY, stamp);
          this.velX[dstIdx] = ox * Math.round(28 + jet.energy * 42);
          this.velY[dstIdx] = -Math.min(MAX_VY_FP, Math.round(baseVy * (ox === 0 ? 0.72 : 0.56)));
          if (m === MAT.WATER || m === MAT.OIL) this.life[dstIdx] = 1;
          this.wake(sx, dstY, 2);
          launched++;
        }
      }

      if (launched > 0) {
        this._emitSplash('bloop', x, sy, m, jet.energy);
      }
    }
  }

  _stepCell(x, y, i, m, stamp) {
    // 1. Decay electrical charge & emit sparks / ignite flammables
    if (this.charge[i] > 0) {
      const ch = this.charge[i];
      if (ch >= 10 && (this.rand() & 7) === 0) {
        // Live current arcs to nearby conductive cells or ignites flammables
        const dx = ((this.rand() % 3) - 1);
        const dy = ((this.rand() % 3) - 1);
        const nx = x + dx;
        const ny = y + dy;
        if (this.inBounds(nx, ny)) {
          const ni = ny * this.width + nx;
          const nm = this.mat[ni];
          if (nm === MAT.OIL) {
            this.setCell(nx, ny, MAT.FIRE, 44);
          } else if (nm === MAT.GUNPOWDER) {
            this.queueExplosion(nx, ny, 14);
            this.setCell(nx, ny, MAT.FIRE, 30);
          } else if (nm === MAT.SULFUR) {
            this.setCell(nx, ny, MAT.FIRE, 46);
            if (ny > 1 && this.mat[(ny - 1) * this.width + nx] === MAT.AIR) {
              this.setCell(nx, ny - 1, MAT.TOXIC_GAS, 70);
            }
          } else if (MAT_CONDUCTIVE[nm] > 0 && this.charge[ni] < ch - 1) {
            this.charge[ni] = ch - 1;
            this.wake(nx, ny, 2);
          }
        }
      }
      // Precision air-gap arcing: energized conductors & electrified steam jump only across tight gaps (10-12px)
      if (ch >= 11 && (this.rand() & 95) === 0) {
        const jump = this.findNearbyConductor(x, y, m === MAT.STEAM ? 12 : 10, 4, true);
        if (jump) {
          this.emitArc(x, y, jump.x, jump.y, m === MAT.STEAM ? 0.95 : 0.8, 5);
          this.electrify(jump.x, jump.y, 180, 1);
        }
      }
      // Electrified Steam clouds hold static charge longer and discharge crisp localized storm bolts
      if (m === MAT.STEAM && ch >= 8) {
        if ((this.rand() & 95) === 0 && y < this.height - 2) {
          const strike = this.findNearbyConductor(x, y, 12, 3, false);
          if (strike) {
            this.emitArc(x, y, strike.x, strike.y, 1.0, 6);
            this.electrify(strike.x, strike.y, 200, 1);
          } else {
            const tx = x + ((this.rand() % 11) - 5);
            const ty = Math.min(this.height - 3, y + 5 + (this.rand() % 7));
            this.emitArc(x, y, tx, ty, 0.7, 5);
          }
        }
        if (((this.tick + i) & 3) === 0) this.charge[i] = ch - 1;
      } else {
        this.charge[i] = ch - 1;
      }
      this.wake(x, y, 1);
    }

    const st = MAT_STATE[m];

    // 2. Active Solids (Ember burns nearby wood/coal/oil/sulfur, melts ice, eventually turns to air)
    if (st === STATE.SOLID) {
      if (m === MAT.EMBER) {
        this._stepEmber(x, y, i);
      }
      return;
    }

    // 3. Powders (Sand, Gunpowder, Mud, Sulfur, Gold)
    if (st === STATE.POWDER) {
      this._stepPowder(x, y, i, m, stamp);
      return;
    }

    // 4. Liquids (Water, Oil, Acid, Lava)
    if (st === STATE.LIQUID) {
      this._stepLiquid(x, y, i, m, stamp);
      return;
    }

    // 5. Gases & Energy (Fire, Steam, Smoke, Toxic Gas, Spark)
    if (st === STATE.GAS) {
      this._stepGas(x, y, i, m, stamp);
    }
  }

  _stepEmber(x, y, i) {
    this.wake(x, y, 2);
    if ((this.rand() & 3) === 0 && y > 1) {
      const upIdx = (y - 1) * this.width + x;
      if (this.mat[upIdx] === MAT.AIR) {
        this.setCell(x, y - 1, (this.rand() & 3) === 0 ? MAT.SMOKE : MAT.FIRE, 20 + (this.rand() & 15));
      }
    }

    // Spread ignition to adjacent wood/plant/coal/oil/sulfur/gunpowder, melt ice, or extinguish in water
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (!this.inBounds(nx, ny)) continue;
        const ni = ny * this.width + nx;
        const nm = this.mat[ni];
        if (nm === MAT.WATER) {
          this.setCell(x, y, MAT.STEAM, 60);
          return;
        } else if (nm === MAT.ICE && (this.rand() & 3) === 0) {
          this.setCell(nx, ny, MAT.WATER);
        } else if (nm === MAT.OIL && (this.rand() & 1) === 0) {
          this.setCell(nx, ny, MAT.FIRE, 46);
        } else if (nm === MAT.GUNPOWDER) {
          this.queueExplosion(nx, ny, 14);
          this.setCell(nx, ny, MAT.FIRE, 30);
        } else if (nm === MAT.SULFUR) {
          this.setCell(nx, ny, MAT.FIRE, 48);
          if (ny > 1 && this.mat[(ny - 1) * this.width + nx] === MAT.AIR) this.setCell(nx, ny - 1, MAT.TOXIC_GAS, 72);
        } else if (nm === MAT.COAL && (this.rand() & 15) === 0) {
          this.setCell(nx, ny, MAT.EMBER, 130 + (this.rand() & 45));
        } else if ((nm === MAT.WOOD || nm === MAT.PLANT) && (this.rand() & 31) === 0) {
          this.setCell(nx, ny, MAT.EMBER, 55 + (this.rand() & 45));
        }
      }
    }

    if (this.life[i] <= 1) {
      this.setCell(x, y, (this.rand() & 1) ? MAT.SMOKE : MAT.AIR, 36);
    } else {
      this.life[i]--;
    }
  }

  /**
   * 2D Newtonian ballistic integrator, cohesive fluid stream mover & splash-back trigger.
   *
   * - Applies identical 420 px/s^2 gravity (340 px/s terminal) to airborne pixels.
   * - WATER/OIL pixels with `life === 1` fly as ONE unified cohesive stream/clump
   *   (8-neighbor velocity lock + surface-tension clumping + depth-8 sibling lead-stepping)
   *   without tearing or losing momentum on internal sibling contact.
   * - On solid impact, the stream clears `life = 0` and breaks apart into energetic
   *   splashing droplets.
   * - On impacting a resting body of water (`life === 0`), triggers a slow-motion
   *   symmetrical Crown Splash + delayed central Worthington Rebound Jet ("bloop").
   */
  _stepBallistic(x, y, i, m, stamp, depth = 0) {
    const W = this.width;
    const H = this.height;
    const isFluidCohesiveMat = m === MAT.WATER || m === MAT.OIL;
    let isCohesive = isFluidCohesiveMat && this.life[i] === 1;
    const belowIdx = y < H - 1 ? (y + 1) * W + x : -1;
    const belowMat = belowIdx >= 0 ? this.mat[belowIdx] : MAT.BEDROCK;
    const below2Idx = y < H - 2 ? (y + 2) * W + x : -1;
    const below2Mat = below2Idx >= 0 ? this.mat[below2Idx] : MAT.BEDROCK;
    const belowOpenAir = belowMat === MAT.AIR || MAT_STATE[belowMat] === STATE.GAS;
    let siblingAirborne = false;
    let columnOverAbyss = false;
    if (belowMat === m) {
      if ((isCohesive && this.life[belowIdx] === 1) || this.velY[belowIdx] >= GRAVITY_FP) {
        siblingAirborne = true;
      }
      if (
        siblingAirborne ||
        Math.abs(this.velX[i]) >= 16 ||
        Math.abs(this.velX[belowIdx]) >= 32 ||
        this.life[belowIdx] === 1
      ) {
        // Walk down the liquid column (up to 24px) to detect genuine open empty space (>= 2 air cells)
        // underneath a sheet rushing over a cliff vs. a supported column settling onto a solid floor!
        for (let d = 2; d <= 24 && y + d < H; d++) {
          const ci = (y + d) * W + x;
          const cm = this.mat[ci];
          if (cm === MAT.AIR || MAT_STATE[cm] === STATE.GAS) {
            const nextM = (y + d + 1 < H) ? this.mat[(y + d + 1) * W + x] : MAT.BEDROCK;
            if (nextM === MAT.AIR || MAT_STATE[nextM] === STATE.GAS) {
              columnOverAbyss = true;
              siblingAirborne = true;
              break;
            }
            continue; // 1px bubble inside a supported pool
          }
          if (cm !== m) {
            break; // Genuine solid/powder floor support underneath!
          }
        }
      }
    }
    const inAir = belowOpenAir || siblingAirborne;
    let vx = this.velX[i];
    let vy = this.velY[i];
    const hasVx = vx >= 16 || vx <= -16;
    const rising = vy < 0;

    if (inAir || hasVx || rising) {
      this.stepStamp[i] = stamp;

      // Pouring cohesion: when resting liquid spills off a roof/ledge into real open air (>= 4px drop) as a group,
      // re-enter cohesive body mode (life = 1) so it starts falling as ONE unified body!
      if (
        isFluidCohesiveMat && !isCohesive && vy >= 0 &&
        belowMat === MAT.AIR && below2Mat === MAT.AIR &&
        x > 1 && x < W - 2 && y > 1 && y < H - 5 &&
        this.mat[(y + 3) * W + x] === MAT.AIR && this.mat[(y + 4) * W + x] === MAT.AIR
      ) {
        let sibs = 0;
        if (this.mat[i - 1] === m) sibs++;
        if (this.mat[i + 1] === m) sibs++;
        if (this.mat[i - W] === m) sibs++;
        if (this.mat[i - W - 1] === m) sibs++;
        if (this.mat[i - W + 1] === m) sibs++;
        if (sibs >= 2) {
          this.life[i] = 1;
          isCohesive = true;
        }
      }

      // Airborne liquid cohesion: velocity lock + surface-tension clumping + wind-resistance breakup
      if (depth === 0 && MAT_STATE[m] === STATE.LIQUID && (inAir || rising)) {
        let sumVx = 0, sumVy = 0, count = 0;
        const considerNeighbor = (ni) => {
          if (this.mat[ni] !== m) return;
          if (isCohesive && this.life[ni] === 0 && Math.abs(this.velY[ni]) < 64 && Math.abs(this.velX[ni]) < 64) return;
          sumVx += this.velX[ni];
          sumVy += this.velY[ni];
          count++;
        };
        if (x > 1) considerNeighbor(i - 1);
        if (x < W - 2) considerNeighbor(i + 1);
        if (y > 1) considerNeighbor(i - W);
        if (y < H - 2) considerNeighbor(i + W);
        if (isCohesive && x > 1 && x < W - 2 && y > 1 && y < H - 2) {
          considerNeighbor(i - W - 1);
          considerNeighbor(i - W + 1);
          considerNeighbor(i + W - 1);
          considerNeighbor(i + W + 1);
        }

        if (count > 0) {
          const avgVx = (sumVx / count) | 0;
          const avgVy = (sumVy / count) | 0;
          if (isCohesive) {
            vx = (vx + avgVx) >> 1;
            vy = (vy + avgVy) >> 1;
          } else {
            vx = (vx * 3 + avgVx) >> 2;
            vy = (vy * 3 + avgVy) >> 2;
          }
        }

        const leftAir = x > 1 && this.mat[i - 1] === MAT.AIR;
        const rightAir = x < W - 2 && this.mat[i + 1] === MAT.AIR;
        const upAir = y > 1 && this.mat[i - W] === MAT.AIR;
        const downAir = y < H - 2 && this.mat[i + W] === MAT.AIR;
        const airN = (leftAir ? 1 : 0) + (rightAir ? 1 : 0) + (upAir ? 1 : 0) + (downAir ? 1 : 0);

        // Gravity stretching + aerodynamic wind-resistance breakup on high-speed falls (like pouring off a roof):
        // Uses zero-mean 4x4 spatial pocket turbulence so a large falling body splits into coherent mid-air clumps
        // without slowing center-of-mass Galileo freefall or shattering into 1px static noise!
        const clump = this.waterClumping ?? 0.72;
        let windBreakup = 0;
        if (isCohesive && inAir && vy >= 580 && airN >= 1) {
          const breakupScale = Math.max(0.15, 1.32 - clump * 0.78);
          windBreakup = Math.min(1.0, (vy - 560) / 620) * breakupScale;
          const gx = x >> 2;
          const gy = y >> 2;
          const gt = this.tick >> 2;
          const shear = Math.sin(gx * 1.91 + gy * 1.37 + gt * 0.65);
          const gust = Math.cos(gx * 1.13 - gy * 2.17 + gt * 0.45);
          const edgeScale = airN >= 2 ? 1.25 : 0.85;
          vx += Math.round(shear * (20 + windBreakup * 44) * edgeScale);
          if (downAir || airN >= 2) {
            vy += Math.round(gust * (5 + windBreakup * 11));
          }
        }

        // Surface tension pull: airborne droplets & streams clump together into rounded bodies when within 2-5px
        // Controlled live by `this.waterClumping` slider so stray 1px drops snap back into clumps!
        if (inAir && (isCohesive || vy >= GRAVITY_FP * 2) && x > 5 && x < W - 6 && y > 3 && y < H - 4) {
          const pullX = isCohesive
            ? Math.round((16 + clump * 46) * (1 - Math.min(0.65, windBreakup * 0.55)))
            : Math.round(14 + clump * 34);
          if (pullX > 6) {
            const reachWide = clump >= 0.55 && windBreakup < 0.45;
            if (leftAir && (this.mat[i - 2] === m || this.mat[i - 3] === m || (reachWide && (this.mat[i - 4] === m || this.mat[i - 5] === m)))) vx -= pullX;
            if (rightAir && (this.mat[i + 2] === m || this.mat[i + 3] === m || (reachWide && (this.mat[i + 4] === m || this.mat[i + 5] === m)))) vx += pullX;
          }
          if (isCohesive && windBreakup < 0.55) {
            const pullY = Math.round(10 + clump * 16);
            if (upAir && !downAir && (this.mat[i - W * 2] === m || this.mat[i - W * 3] === m)) vy -= pullY;
            else if (downAir && !upAir && (this.mat[i + W * 2] === m || this.mat[i + W * 3] === m)) vy += pullY;
          }
        }
      }

      // Gravity & horizontal drag
      if (inAir || rising) {
        const touchWall = (x > 1 && MAT_STATE[this.mat[i - 1]] === STATE.SOLID)
          || (x < W - 2 && MAT_STATE[this.mat[i + 1]] === STATE.SOLID);
        const touchCeil = y > 1 && MAT_STATE[this.mat[i - W]] === STATE.SOLID;
        const isStickyGel = m === MAT.SLIME || MAT_STICKY[m] >= 40 || (m >= 34 && MAT_STATE[m] === STATE.LIQUID && MAT_VISCOSITY[m] >= 55);

        if (isStickyGel && (touchWall || touchCeil) && vy >= 0) {
          // Slime clings to vertical walls & drips lazily off ceilings like real goo!
          this.velX[i] = 0;
          this.subX[i] = 0;
          if (((this.tick + i) & 3) !== 0) {
            this.velY[i] = Math.min(vy, 64);
            this.wake(x, y, 1);
            return 1;
          }
          vy = Math.min(96, vy + (GRAVITY_FP >> 1));
          vx = 0;
        } else if (m === MAT.MUD && touchWall && vy >= 0) {
          // Wet mud drags stickily down stone walls instead of pouring freely like dry sand
          vy = Math.min(160, vy + (GRAVITY_FP >> 1));
          vx = vx >> 1;
        } else if (m === MAT.LAVA && vy >= 0) {
          // Molten lava accelerates slightly heavier/thicker when shearing past solid rock
          vy = Math.min(MAX_VY_FP, vy + (touchWall ? (GRAVITY_FP * 3) >> 2 : GRAVITY_FP));
          vx = (vx * 7) >> 3;
        } else {
          vy = Math.min(MAX_VY_FP, vy + GRAVITY_FP);
          if (!isCohesive) {
            if (vx > 64) vx -= 1;
            else if (vx < -64) vx += 1;
          }
        }
      } else {
        vy = 0;
        vx = (vx * 7) >> 3;
      }

      vx = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, vx));
      const origVx = vx;
      const origVy = vy;
      const totX = this.subX[i] + vx;
      const stepX = totX >> 8;
      const totY = this.subY[i] + vy;
      const stepY = totY >> 8;

      this.velX[i] = vx;
      this.subX[i] = totX & 255;
      this.velY[i] = vy;
      this.subY[i] = totY & 255;

      if (stepX === 0 && stepY === 0) {
        if (inAir || Math.abs(vx) >= 16 || vy < 0) {
          this.wake(x, y, 2);
          return 1;
        }
        this.velX[i] = 0;
        this.subX[i] = 0;
        if (isFluidCohesiveMat) this.life[i] = 0;
        return 0;
      }

      const maxSteps = Math.min(8, Math.max(Math.abs(stepX), Math.abs(stepY)));
      let bestX = x;
      let bestY = y;
      let hitObstacle = false;
      let hitX = x;
      let hitY = y;
      let hitMat = MAT.AIR;

      for (let k = 1; k <= maxSteps; k++) {
        const nx = x + Math.round((stepX * k) / maxSteps);
        const ny = y + Math.round((stepY * k) / maxSteps);
        if (nx === bestX && ny === bestY) continue;
        if (nx < 1 || nx >= W - 1 || ny < 1 || ny >= H - 1) {
          hitObstacle = true;
          hitX = nx;
          hitY = ny;
          hitMat = MAT.BEDROCK;
          break;
        }
        const ni = ny * W + nx;
        let nm = this.mat[ni];

        if (nm === MAT.AIR || MAT_STATE[nm] === STATE.GAS) {
          bestX = nx;
          bestY = ny;
          continue;
        }

        if (nm === m) {
          // Check if we are slamming into a genuinely RESTING pool of the same liquid (splash-back!)
          const belowHitAir = ny + 1 < H && (this.mat[(ny + 1) * W + nx] === MAT.AIR || MAT_STATE[this.mat[(ny + 1) * W + nx]] === STATE.GAS);
          const hitRestingPool = isFluidCohesiveMat && !belowHitAir && this.life[ni] === 0 && Math.abs(this.velY[ni]) < GRAVITY_FP && Math.abs(this.velX[ni]) < 96;
          const splashMinVy = isCohesive ? 300 : 620;
          if (hitRestingPool && origVy >= splashMinVy) {
            hitObstacle = true;
            hitX = nx;
            hitY = ny;
            hitMat = nm;
            break;
          }

          // Cohesive sibling lead-step: let the front of our stream/blob advance first!
          if (depth < 8 && this.stepStamp[ni] !== stamp) {
            this._stepBallistic(nx, ny, ni, m, stamp, depth + 1);
            nm = this.mat[ni];
            if (nm === MAT.AIR || MAT_STATE[nm] === STATE.GAS) {
              bestX = nx;
              bestY = ny;
              continue;
            }
          }
          if (k < maxSteps) continue;
          hitObstacle = true;
          hitX = nx;
          hitY = ny;
          hitMat = nm;
          break;
        }

        hitObstacle = true;
        hitX = nx;
        hitY = ny;
        hitMat = nm;
        break;
      }

      let destIdx = i;
      if (bestX !== x || bestY !== y) {
        destIdx = bestY * W + bestX;
        this._swap(i, destIdx, x, y, bestX, bestY, stamp);
        // If a supported flat-floor surge just carried a liquid/powder off a ledge into open air,
        // engage gravity immediately and damp excess flat-floor surge speed into a realistic waterfall arc!
        if (!inAir && !isCohesive && bestX !== x && bestY + 1 < H && this.velY[destIdx] < GRAVITY_FP * 2) {
          const underDest = this.mat[(bestY + 1) * W + bestX];
          if (underDest === MAT.AIR || MAT_STATE[underDest] === STATE.GAS) {
            this.velY[destIdx] = Math.max(this.velY[destIdx], GRAVITY_FP * 2);
            if (MAT_STATE[m] === STATE.LIQUID && Math.abs(this.velX[destIdx]) > 220) {
              this.velX[destIdx] = this.velX[destIdx] > 0 ? 220 : -220;
            }
          }
        }
      }

      let hitMovingSibling = false;
      if (hitObstacle) {
        if (hitMat === m) {
          const hi = Math.max(0, Math.min(this.size - 1, hitY * W + hitX));
          const belowHitAir = hitY + 1 < H && (this.mat[(hitY + 1) * W + hitX] === MAT.AIR || MAT_STATE[this.mat[(hitY + 1) * W + hitX]] === STATE.GAS);
          const hitRestingPool = isFluidCohesiveMat && !belowHitAir && this.life[hi] === 0 && Math.abs(this.velY[hi]) < GRAVITY_FP && Math.abs(this.velX[hi]) < 96;
          if (hitRestingPool) {
            this.life[destIdx] = 0;
            this.velX[destIdx] = (origVx * 2) >> 3;
            this.velY[destIdx] = 0;
            this.subY[destIdx] = 0;
            const splashMinVy = isCohesive ? 300 : 620;
            if (m === MAT.WATER && origVy >= splashMinVy) {
              this._triggerPoolSplash(hitX, hitY, origVx, origVy, m, stamp, bestX, bestY);
            }
            if (m === MAT.WATER && origVy >= 260) {
              this._absorbIntoPool(destIdx, bestX, bestY, hitX, hitY, m, stamp);
            }
          } else if (
            isFluidCohesiveMat &&
            !belowOpenAir &&
            !columnOverAbyss &&
            origVy >= GRAVITY_FP * 2 &&
            Math.abs(origVx) < 32 &&
            Math.abs(this.velY[hi]) < GRAVITY_FP
          ) {
            // Supported column (solid/pool floor underneath & slow landed water below):
            // Clear cohesive state so continuous vertical streams never freeze into towers!
            this.life[destIdx] = 0;
            this.life[hi] = 0;
            this.velX[destIdx] = (this.velX[destIdx] + this.velX[hi]) >> 1;
            this.velY[destIdx] = 0;
            this.subY[destIdx] = 0;
          } else if (isCohesive || belowOpenAir || columnOverAbyss) {
            // Fellow airborne/cliff-waterfall sibling: blend velocities cleanly, NEVER zero gravity
            // or fall back to flat-floor horizontal dispersion in mid-air!
            hitMovingSibling = true;
            this.velX[destIdx] = (this.velX[destIdx] + this.velX[hi]) >> 1;
            this.velY[destIdx] = Math.max(GRAVITY_FP, (this.velY[destIdx] + this.velY[hi]) >> 1);
            this.wake(bestX, bestY, 2);
          } else {
            this.velX[destIdx] = (this.velX[destIdx] + this.velX[hi]) >> 1;
            this.velY[destIdx] = (this.velY[destIdx] + this.velY[hi]) >> 1;
          }
        } else if (MAT_STATE[hitMat] === STATE.LIQUID && this._canDisplace(m, hitMat)) {
          if (isFluidCohesiveMat) this.life[destIdx] = 0;
          this.velX[destIdx] = this.velX[destIdx] >> 1;
          this.velY[destIdx] = Math.min(this.velY[destIdx] >> 1, 384);
        } else {
          // Hit solid wall/floor/powder: transition to pooled liquid state so water settles & coalesces
          if (isFluidCohesiveMat) {
            this.life[destIdx] = 0;
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                const bx = bestX + dx, by = bestY + dy;
                if (bx > 0 && bx < W - 1 && by > 0 && by < H - 1) {
                  const bi = by * W + bx;
                  if (this.mat[bi] === m) this.life[bi] = 0;
                }
              }
            }
          }

          const blockedY = hitY !== bestY && (
            hitY < 0 || hitY >= H ||
            (this.mat[hitY * W + bestX] !== MAT.AIR && MAT_STATE[this.mat[hitY * W + bestX]] !== STATE.GAS)
          );
          const blockedX = hitX !== bestX && (
            hitX < 0 || hitX >= W ||
            (this.mat[bestY * W + hitX] !== MAT.AIR && MAT_STATE[this.mat[bestY * W + hitX]] !== STATE.GAS)
          );
          const impSpd = Math.hypot(origVx, origVy);
          const clump = this.waterClumping ?? 0.72;
          const isHeavyOrThick = MAT_VISCOSITY[m] >= 55 || MAT_DENSITY[m] >= 500;

          if (blockedY) {
            this.velY[destIdx] = 0;
            this.subY[destIdx] = 0;
            // Single tiny water drops hitting a solid/powder immediately soak in & wet the surface (never bounce/skitter!)
            if (m === MAT.WATER && !isCohesive && this._tryAbsorbDroplet(bestX, bestY, destIdx)) {
              return 2;
            }
            if (MAT_STATE[m] === STATE.LIQUID && isHeavyOrThick) {
              // Lava, Slime, and ultra-dense Mercury land heavily without water-like scatter or rebound!
              this.velX[destIdx] = origVx >> 2;
              this.subX[destIdx] = 0;
            } else if (MAT_STATE[m] === STATE.LIQUID && impSpd > 260) {
              // Coherent floor landing: push ONLY outer/angled edges smoothly outward so the body
              // pools back up instead of atomizing into random 1px confetti!
              const leftLiq = bestX > 2 && this.mat[bestY * W + bestX - 1] === m;
              const rightLiq = bestX < W - 3 && this.mat[bestY * W + bestX + 1] === m;
              let spreadDir = 0;
              if (leftLiq && !rightLiq) spreadDir = 1;
              else if (rightLiq && !leftLiq) spreadDir = -1;
              else if (Math.abs(origVx) >= 64) spreadDir = Math.sign(origVx);

              const scatterScale = Math.max(0.25, 1.25 - clump * 0.72);
              if (spreadDir !== 0) {
                this.velX[destIdx] = spreadDir * Math.min(260, Math.round((impSpd * 0.24 + 44) * scatterScale));
                // Modest localized bounce only on fast cohesive water impacts (never on oil/lava/slime or lone drops)
                if (m === MAT.WATER && isCohesive && clump < 0.88 && (leftLiq || rightLiq) && impSpd > 540 && (this.rand() & 7) === 0 && bestY > 2 && this.mat[(bestY - 1) * W + bestX] === MAT.AIR) {
                  this.velY[destIdx] = -Math.min(300, Math.round((impSpd * 0.24 + (this.rand() & 63)) * scatterScale));
                }
              } else {
                this.velX[destIdx] = (origVx * 2) >> 3;
              }
              if (m === MAT.WATER && isCohesive && impSpd > 320 && (this.rand() & 7) === 0) {
                this._emitSplash('impact', bestX, bestY, m, Math.min(1.0, (impSpd - 260) / 850));
              }
            } else {
              this.velX[destIdx] = (this.velX[destIdx] * 2) >> 2;
            }
          }
          if (blockedX) {
            if (MAT_STATE[m] === STATE.LIQUID && isHeavyOrThick) {
              // Sticky slime & heavy magma slump/cling on wall impact instead of rebounding
              this.velX[destIdx] = 0;
              this.velY[destIdx] = Math.min(this.velY[destIdx], 96);
            } else if (MAT_STATE[m] === STATE.LIQUID && isCohesive && impSpd > 260) {
              const wallScale = Math.max(0.35, 1.22 - clump * 0.55);
              const bounceSign = origVx >= 0 ? -1 : 1;
              this.velX[destIdx] = bounceSign * Math.min(420, Math.round((Math.abs(origVx) * 0.34 + (this.rand() & 127)) * wallScale));
              this.velY[destIdx] = Math.max(-520, Math.min(480, Math.round((origVy * 0.35 + ((this.rand() & 255) - 165) * 1.45) * wallScale)));
              if (m === MAT.WATER && (this.rand() & 7) === 0) {
                this._emitSplash('impact', bestX, bestY, m, Math.min(1.0, (impSpd - 220) / 850));
              }
            } else {
              this.velX[destIdx] = -(this.velX[destIdx] >> 2);
            }
            this.subX[destIdx] = 0;
          }
          if (!blockedX && !blockedY) {
            this.velX[destIdx] = (this.velX[destIdx] * 3) >> 2;
            this.velY[destIdx] = 0;
            this.subY[destIdx] = 0;
          }
        }
      }

      if (bestX === x && bestY === y && hitObstacle) {
        if (hitMovingSibling) {
          this.wake(x, y, 2);
          return 1;
        }
        // Keep upward rebound splash velocity when bouncing off solid impact
        if (this.velY[i] < -80) {
          this.wake(x, y, 2);
          return 1;
        }
        this.velX[i] = 0;
        this.velY[i] = 0;
        this.subX[i] = 0;
        this.subY[i] = 0;
        if (isFluidCohesiveMat) this.life[i] = 0;
        return 0;
      }

      return 2;
    }

    // Case B: Sinking through a lighter liquid (velocity scales with true real-world density difference!)
    if (y < H - 1 && this._canDisplace(m, belowMat)) {
      const dWeight = Math.max(8, MAT_DENSITY[m] - MAT_DENSITY[belowMat]);
      this.velX[i] = 0;
      this.velY[i] = Math.min(640, 128 + dWeight);
      this.subX[i] = 0;
      this.subY[i] = 0;
      if (isFluidCohesiveMat) this.life[i] = 0;
      this._swap(i, (y + 1) * W + x, x, y, x, y + 1, stamp);
      return 2;
    }

    // Case C: Supported directly below and at rest horizontally
    const impact = this.velY[i];
    this.velX[i] = 0;
    this.velY[i] = 0;
    this.subX[i] = 0;
    this.subY[i] = 0;
    if (isFluidCohesiveMat) this.life[i] = 0;
    return -impact;
  }

  /**
   * Element Weight = Volume × Density (True 2D Body Mass):
   * Measures the connected 2D volume of ALL liquids/powders resting on a thin unsupported bridge
   * or pushing laterally against a thin dam wall (`totalMass = sum(volume * MAT_DENSITY)`).
   * A single drop or small pinch weighs almost nothing; a large body of water, sand, gold, lava,
   * slime, acid, or custom element exerts massive cumulative load, cracking (`life++`) and buckling
   * the structure underneath!
   */
  _applyStructuralWeight(x, y, i, m) {
    const W = this.width;
    const H = this.height;
    if (y >= H - 3) return;

    const bi = i + W;
    const bm = this.mat[bi];
    const isBreakableSolid = (sm) =>
      MAT_STATE[sm] === STATE.SOLID &&
      sm !== MAT.BEDROCK &&
      sm !== MAT.OBSIDIAN &&
      sm !== MAT.VAULT_STEEL;

    const onBreakableFloor = isBreakableSolid(bm);
    const isLiq = MAT_STATE[m] === STATE.LIQUID;
    const nearWall = isLiq && x > 5 && x < W - 6 && (isBreakableSolid(this.mat[i - 1]) || isBreakableSolid(this.mat[i + 1]));
    if (!onBreakableFloor && !nearWall) return;

    // Deterministic 1-in-4 column stride: keeps CPU tiny while guaranteeing overloaded
    // resting bodies NEVER randomly miss a tick and fall asleep before collapsing a span!
    if (((this.tick + x + y) & 3) !== 0) return;

    // Helper: estimate connected 2D body mass (volume * density) above (sx, sy)
    // Samples every 2px horizontally across the resting body (up to ±16px wide x 32px tall)
    // so both depth AND width (true 2D volume!) determine total weight.
    const measureBodyMass = (sx, sy, liquidOnly = false) => {
      let mass = 0;
      let colHeight = 0;
      for (let up = 0; up <= 32 && sy - up > 0; up++) {
        const yy = sy - up;
        const rowOff = yy * W;
        const cm = this.mat[rowOff + sx];
        const cst = MAT_STATE[cm];
        if (liquidOnly ? (cst !== STATE.LIQUID) : (cst !== STATE.LIQUID && cst !== STATE.POWDER)) break;
        colHeight++;
        mass += MAT_DENSITY[cm];
        // Expand left and right within the contiguous resting body at this slice
        for (let dx = 2; dx <= 16 && sx + dx < W - 1; dx += 2) {
          const rm = this.mat[rowOff + sx + dx];
          const rst = MAT_STATE[rm];
          if (liquidOnly ? (rst !== STATE.LIQUID) : (rst !== STATE.LIQUID && rst !== STATE.POWDER)) break;
          mass += MAT_DENSITY[rm] * 2;
        }
        for (let dx = 2; dx <= 16 && sx - dx > 0; dx += 2) {
          const lm = this.mat[rowOff + sx - dx];
          const lst = MAT_STATE[lm];
          if (liquidOnly ? (lst !== STATE.LIQUID) : (lst !== STATE.LIQUID && lst !== STATE.POWDER)) break;
          mass += MAT_DENSITY[lm] * 2;
        }
      }
      return { mass, colHeight };
    };

    // 1. Vertical bridge/floor load: check if sitting directly on a thin unsupported solid span
    if (onBreakableFloor) {
      let spanThickness = 0;
      for (let d = 1; d <= 7 && y + 1 + d < H; d++) {
        const um = this.mat[(y + 1 + d) * W + x];
        if (um === MAT.AIR || MAT_STATE[um] === STATE.GAS) {
          spanThickness = d;
          break;
        }
        if (MAT_STATE[um] !== STATE.SOLID) break;
      }
      if (spanThickness > 0) {
        const { mass, colHeight } = measureBodyMass(x, y, false);
        const hard = MAT_HARDNESS[bm] || 1;
        // Scale capacity for real g/cm^3 x100 densities (Water=100, Lava=280, Gold=1932):
        // Small pools hold cleanly; large bodies of water/lava/sand or dense Gold collapse spans!
        const baseCap = bm === MAT.RUST ? 6000 : hard * 36000;
        const capacity = baseCap + (spanThickness - 1) * hard * 7000;
        if (colHeight >= 3 && mass > capacity) {
          this.life[bi]++;
          this.wake(x, y, 2);
          this.wake(x, y + 1, 2);
          if (this.life[bi] >= hard * 2) {
            this.setCell(x, y + 1, bm === MAT.RUST ? MAT.RUST_FLAKE : MAT.AIR);
            this.velY[i] = Math.min(MAX_VY_FP, this.velY[i] + 180);
            if (m === MAT.WATER || m === MAT.OIL) this.life[i] = 1;
            this.wake(x, y, 3);
            return;
          }
        }
      }
    }

    // 2. Lateral hydrostatic dam pressure: large-volume liquid body pushing sideways on a thin wall
    if (nearWall) {
      for (const dir of [-1, 1]) {
        const wi = i + dir;
        const wm = this.mat[wi];
        if (!isBreakableSolid(wm)) continue;
        let wallThick = 0;
        for (let d = 1; d <= 5; d++) {
          const tx = x + dir * (1 + d);
          if (tx < 1 || tx >= W - 1) break;
          const behind = this.mat[y * W + tx];
          if (behind === MAT.AIR || MAT_STATE[behind] === STATE.GAS) {
            wallThick = d;
            break;
          }
          if (MAT_STATE[behind] !== STATE.SOLID) break;
        }
        if (wallThick > 0) {
          const { mass, colHeight } = measureBodyMass(x, y, true);
          const hard = MAT_HARDNESS[wm] || 1;
          const wallCap = (wm === MAT.RUST ? 5000 : hard * 34000) + (wallThick - 1) * hard * 7500;
          if (colHeight >= 4 && mass > wallCap) {
            this.life[wi]++;
            this.wake(x, y, 2);
            this.wake(x + dir, y, 2);
            if (this.life[wi] >= hard * 2) {
              this.setCell(x + dir, y, wm === MAT.RUST ? MAT.RUST_FLAKE : MAT.AIR);
              this.velX[i] = dir * 320;
              if (m === MAT.WATER || m === MAT.OIL) this.life[i] = 1;
              this.wake(x, y, 3);
            }
          }
        }
      }
    }
  }

  _stepPowder(x, y, i, m, stamp) {
    if (y >= this.height - 1) return;

    const fallRes = this._stepBallistic(x, y, i, m, stamp, 0);
    if (fallRes > 0) return;

    // Heavy resting powders (Gold, Sand, Mud) exert gravitational weight on thin bridges underneath
    this._applyStructuralWeight(x, y, i, m);

    // Granular friction & true angle of repose:
    // - Sticky powders (Mud, fr <= 2): ~63° steep pile, only slides down a 2-cell drop
    // - Granular powders (Sand, Sulfur, Gold, fr 3..6): ~45° repose
    // - Fine dry powders (Gunpowder, fr >= 7): ~30° shallow spread
    const fr = MAT_FRICTION[m];
    if (fr < 8 && (this.rand() & 7) >= fr) {
      // Only stay awake if a valid slope actually exists
      return;
    }

    const W = this.width;
    const H = this.height;
    const belowY = y + 1;
    const dir = (this.rand() & 1) ? 1 : -1;
    const repose = MAT_REPOSE[m] === 1;
    const sticky = fr <= 2;

    for (let pass = 0; pass < 2; pass++) {
      const d = pass === 0 ? dir : -dir;
      const nx = x + d;
      if (nx < 1 || nx >= W - 1) continue;
      const sideIdx = y * W + nx;
      const diagIdx = belowY * W + nx;
      if (this._canDisplace(m, this.mat[diagIdx]) && (!repose || this._canDisplace(m, this.mat[sideIdx]))) {
        if (sticky) {
          // Mud clumps steeply unless there is a 2-pixel drop-off beside it
          if (belowY + 1 >= H || !this._canDisplace(m, this.mat[(belowY + 1) * W + nx])) continue;
        }
        this._swap(i, diagIdx, x, y, nx, belowY, stamp);
        return;
      }
      // Fine dry powder (Gunpowder): gentler angle of repose (~30°) via 2-wide shallow slip
      if (fr >= 7 && !repose) {
        const nx2 = x + d * 2;
        if (
          nx2 >= 1 && nx2 < W - 1 &&
          this._canDisplace(m, this.mat[sideIdx]) &&
          this._canDisplace(m, this.mat[y * W + nx2]) &&
          this._canDisplace(m, this.mat[belowY * W + nx2])
        ) {
          this._swap(i, belowY * W + nx2, x, y, nx2, belowY, stamp);
          return;
        }
      }
    }
  }

  _stepLiquid(x, y, i, m, stamp) {
    // Elemental reactions on contact with 4-cardinal neighbors
    if (this._reactLiquid(x, y, i, m)) return;

    // 1. Unified 2D ballistic & cohesive blob motion (or buoyant density sinking)
    const fallRes = this._stepBallistic(x, y, i, m, stamp, 0);
    if (fallRes > 0) return;

    // Droplet threshold: a lone 1-2 px water drop that lands on a solid/powder soaks in and wets it
    if (m === MAT.WATER && this._tryAbsorbDroplet(x, y, i)) return;

    // Hydrostatic weight & lateral dam pressure on thin bridges/dams
    this._applyStructuralWeight(x, y, i, m);

    // Granular Viscosity (0..100%): smoothly scales sideways flow rate & lateral reach from watery (0%) to molten/pitch (100%)
    const visc = MAT_VISCOSITY[m];
    if (visc > 10) {
      const skipPct = Math.min(93, Math.round(((visc - 10) / 90) * 92));
      if ((this.rand() % 100) < skipPct) {
        this.wake(x, y, 1);
        return;
      }
    }

    const W = this.width;
    const H = this.height;
    const disp = MAT_DISPERSION[m] + ((-fallRes) > 512 ? 3 : 0);
    const rowOff = y * W;
    const belowRowOff = y < H - 1 ? (y + 1) * W : -1;
    const belowMat = belowRowOff >= 0 ? this.mat[belowRowOff + x] : MAT.BEDROCK;
    const hasFluidAbove = y > 0 && this.mat[i - W] === m;
    const onLiquid = belowMat === m;
    const isCohesiveLiquid = m === MAT.WATER || m === MAT.OIL;

    // 2. Zero-Gap Contiguous Hydrostatic Outflow & Surface Leveling:
    // - Scan outward through contiguous same-liquid cells to the IMMEDIATE open edge `tx`
    //   (NEVER leaping across empty air leaving single-pixel speckles!).
    // - Granular viscosity smoothly tapers lateral reach from 96px (0% watery) down to 2px (90%+ thick mounds).
    const isVeryThick = visc >= 80; // Lava / thick pitch mounds
    const isThick = visc >= 55;     // Gooey gels (Slime, Honey, etc.)
    const viscInv = 1 - Math.min(1, visc <= 5 ? 0 : (visc - 5) / 95);
    const maxReach = Math.max(2, Math.round(2 + viscInv * viscInv * Math.min(94, disp * 12)));
    const allowFlatSpread = isVeryThick
      ? (hasFluidAbove && y > 1 && this.mat[i - W * 2] === m) // Very thick fluids need >= 2px stack above to spread -> realistic mounds!
      : (isThick ? hasFluidAbove : (hasFluidAbove || onLiquid));
    const dir = (this.rand() & 1) ? 1 : -1;

    let destX = -1;
    let destY = y;
    let destDir = 0;
    let destDrops = false;
    let destStep = 0;
    let bestScore = 9999;

    for (let pass = 0; pass < 2; pass++) {
      const d = pass === 0 ? dir : -dir;
      let firstOpenX = -1;
      for (let step = 1; step <= maxReach; step++) {
        const tx = x + d * step;
        if (tx < 1 || tx >= W - 1) break;
        const ti = rowOff + tx;
        const tMat = this.mat[ti];

        if (tMat === m) {
          // Only stop scanning across same-liquid cells once we step past a ledge over real open air (>= 2px drop),
          // ignoring 1px air bubbles inside a churning supported pool!
          if (belowRowOff >= 0) {
            const btm = this.mat[belowRowOff + tx];
            if (btm === MAT.AIR || MAT_STATE[btm] === STATE.GAS) {
              const btm2 = (y + 2 < H) ? this.mat[(y + 2) * W + tx] : MAT.BEDROCK;
              if (btm2 === MAT.AIR || MAT_STATE[btm2] === STATE.GAS) break;
            }
          }
          continue;
        }
        if (this._canDisplace(m, tMat)) {
          const belowTIdx = belowRowOff >= 0 ? belowRowOff + tx : -1;
          const belowT = belowTIdx >= 0 ? this.mat[belowTIdx] : MAT.BEDROCK;
          const dropsDown = belowTIdx >= 0 && this._canDisplace(m, belowT);
          if (dropsDown) {
            const score = step - 40;
            if (score < bestScore) {
              bestScore = score;
              destX = tx;
              destY = y + 1;
              destDir = d;
              destDrops = true;
              destStep = step;
            }
            break;
          }
          // Verify whether `belowT` sits on a supported floor/pool vs. an unsupported waterfall over empty air!
          let belowOverAbyss = false;
          if (belowT === m && belowTIdx >= 0) {
            for (let d2 = 2; d2 <= 24 && y + d2 < H; d2++) {
              const ci = (y + d2) * W + tx;
              const cm = this.mat[ci];
              if (cm === MAT.AIR || MAT_STATE[cm] === STATE.GAS) {
                const nm2 = (y + d2 + 1 < H) ? this.mat[(y + d2 + 1) * W + tx] : MAT.BEDROCK;
                if (nm2 === MAT.AIR || MAT_STATE[nm2] === STATE.GAS) { belowOverAbyss = true; break; }
                continue;
              }
              if (cm !== m) {
                break; // Genuine solid/powder floor support underneath!
              }
            }
          }
          if (belowOverAbyss) {
            // Never treat a waterfall column over empty air as a flat ledge (always break here,
            // never skim/teleport horizontally past the lip!), while letting hydrostatic pressure
            // feed the immediate lip cell with immediate downward gravity.
            if (this.stepStamp[ti] !== stamp) {
              const score = step - 24;
              if (score < bestScore) {
                bestScore = score;
                destX = tx;
                destY = y;
                destDir = d;
                destDrops = true;
                destStep = step;
              }
            }
            break;
          }
          if (firstOpenX < 0 && this.stepStamp[ti] !== stamp) {
            firstOpenX = tx;
          }
          // If this cell is a crest sitting ON TOP of a calm supported pool (`onLiquid`), keep skimming
          // over liquid-supported surface air to find the nearest lower dip in the pool!
          if (!isThick && onLiquid && belowT === m) {
            continue;
          }
          if (allowFlatSpread && firstOpenX >= 0) {
            const fStep = Math.abs(firstOpenX - x);
            if (fStep < bestScore) {
              bestScore = fStep;
              destX = firstOpenX;
              destY = y;
              destDir = d;
              destDrops = false;
              destStep = fStep;
            }
          }
          break;
        }
        // Solid wall or denser obstacle: stop scanning this direction
        break;
      }
      // If we skimmed all the way across liquid-supported air without finding a dip, only spread if under pressure
      if (destX < 0 && firstOpenX >= 0 && allowFlatSpread) {
        const fStep = Math.abs(firstOpenX - x);
        if (fStep < bestScore) {
          bestScore = fStep;
          destX = firstOpenX;
          destY = y;
          destDir = d;
          destDrops = false;
          destStep = fStep;
        }
      }
    }

    if (destX >= 0) {
      const destIdx = destY * W + destX;
      this._swap(i, destIdx, x, y, destX, destY, stamp);
      const underDestIdx = destY + 1 < H ? (destY + 1) * W + destX : -1;
      const underDestMat = underDestIdx >= 0 ? this.mat[underDestIdx] : MAT.BEDROCK;
      let intoOpenAir = underDestMat === MAT.AIR || MAT_STATE[underDestMat] === STATE.GAS;
      if (!intoOpenAir && destDrops && underDestMat === m) {
        // Check if dropping onto a waterfall column over empty air
        for (let d2 = 2; d2 <= 24 && destY + d2 < H; d2++) {
          const cm = this.mat[(destY + d2) * W + destX];
          if (cm === MAT.AIR || MAT_STATE[cm] === STATE.GAS) {
            const nm2 = (destY + d2 + 1 < H) ? this.mat[(destY + d2 + 1) * W + destX] : MAT.BEDROCK;
            if (nm2 === MAT.AIR || MAT_STATE[nm2] === STATE.GAS) { intoOpenAir = true; break; }
            continue;
          }
          if (cm !== m) break;
        }
      }
      // When pouring over a roof/ledge into real open air (>= 4px drop), enter cohesive pouring body mode (`life = 1`)
      if (
        isCohesiveLiquid && destDrops && destY + 4 < H &&
        this.mat[(destY + 1) * W + destX] === MAT.AIR &&
        this.mat[(destY + 2) * W + destX] === MAT.AIR &&
        this.mat[(destY + 3) * W + destX] === MAT.AIR
      ) {
        this.life[destIdx] = 1;
      }
      if (intoOpenAir) {
        // Pouring over a cliff/edge into open air: gravity engages immediately with a natural parabolic waterfall arc!
        this.velY[destIdx] = Math.max(this.velY[destIdx], GRAVITY_FP * 2);
        if (!isThick && disp >= 4 && hasFluidAbove) {
          this.velX[destIdx] = destDir * Math.min(96, disp * 12);
        } else {
          this.velX[destIdx] = destDir * Math.min(64, disp * 8);
        }
      } else if (!isThick && disp >= 4 && hasFluidAbove) {
        // Supported flat-floor hydrostatic surge: fast leveling across solid basins without airborne shelf artifacts
        this.velX[destIdx] = destDir * Math.min(384, disp * 48);
      }
      return;
    }

    // 3. Surface Tension & Capillary Re-Pooling (for calm 1px top layers on flat floors OR flat pool surfaces):
    // Pulls scattered droplets & fragments back together into ONE unified body of water
    // by gliding the trailing edge to the front edge (guaranteed zero air gaps!).
    // Reach scales live with `this.waterClumping` slider (10..30px).
    if (isCohesiveLiquid && !hasFluidAbove) {
      const clump = this.waterClumping ?? 0.72;
      const pullReach = Math.round(10 + clump * 20);
      const leftSame = x > 1 && this.mat[i - 1] === m;
      const rightSame = x < W - 2 && this.mat[i + 1] === m;
      if (!(leftSame && rightSame)) {
        let bestEdgeX = -1;
        let bestPullScore = 9999;

        // Deterministic direction order (+1 then -1) prevents tie oscillation so pools converge & sleep cleanly
        for (let pass = 0; pass < 2; pass++) {
          const d = pass === 0 ? 1 : -1;
          // Only move when this pixel is the trailing edge for direction `d` (never tear a hole in a puddle!)
          const behindX = x - d;
          if (behindX >= 0 && behindX < W && this.mat[rowOff + behindX] === m) continue;

          // Walk forward across our own contiguous fragment (up to 64px) to find its leading open edge
          let selfRun = 0;
          let edgeX = -1;
          for (let s = 1; s <= 64; s++) {
            const tx = x + d * s;
            if (tx < 1 || tx >= W - 1) break;
            const tm = this.mat[rowOff + tx];
            if (tm === m) {
              selfRun++;
              continue;
            }
            if (this._canDisplace(m, tm)) {
              edgeX = tx;
            }
            break;
          }
          if (edgeX < 0) continue;

          const selfWidth = selfRun + 1;
          // Scan across flat floor past our leading edge for another water body (or immediate rim drop)
          for (let gap = 1; gap <= pullReach; gap++) {
            const sx = edgeX + d * gap;
            if (sx < 1 || sx >= W - 1) break;
            const sm = this.mat[rowOff + sx];
            if (sm === m) {
              // Measure target body's local size & depth so smaller fragments glide into larger pools
              let otherMass = 0;
              let otherDeep = false;
              for (let k = 0; k < 64; k++) {
                const ox = sx + d * k;
                if (ox < 1 || ox >= W - 1 || this.mat[rowOff + ox] !== m) break;
                otherMass++;
                if (y > 0 && this.mat[(y - 1) * W + ox] === m) otherDeep = true;
              }
              const effectiveMass = otherMass + (otherDeep ? 12 : 0);
              if (effectiveMass >= selfWidth || selfWidth <= 4) {
                const score = gap * 4 - Math.min(28, effectiveMass);
                if (score < bestPullScore) {
                  bestPullScore = score;
                  bestEdgeX = edgeX;
                }
              }
              break;
            }
            // Pool sitting 1px lower just past a slight floor bump
            if (belowRowOff >= 0 && this.mat[belowRowOff + sx] === m && this._canDisplace(m, sm)) {
              const score = gap * 4 - 14;
              if (score < bestPullScore) {
                bestPullScore = score;
                bestEdgeX = edgeX;
              }
              break;
            }
            if (!this._canDisplace(m, sm)) break;
            // Immediate lip of a drop-off (within 2px): glide smoothly over the rim
            if (gap <= 2 && belowRowOff >= 0 && this._canDisplace(m, this.mat[belowRowOff + sx])) {
              const score = 80 + gap * 4;
              if (score < bestPullScore) {
                bestPullScore = score;
                bestEdgeX = edgeX;
              }
            }
          }
        }

        if (bestEdgeX >= 0) {
          this._swap(i, rowOff + bestEdgeX, x, y, bestEdgeX, y, stamp);
          return;
        }
      }
    }

    // 4. Fallback diagonal downhill slip for viscous liquids (Lava / Slime / Acid)
    if (belowRowOff >= 0) {
      if (isVeryThick && (this.rand() & 1) !== 0) return;
      const dx1 = x + dir;
      if (dx1 >= 1 && dx1 < W - 1 && this._canDisplace(m, this.mat[belowRowOff + dx1])) {
        this._swap(i, belowRowOff + dx1, x, y, dx1, y + 1, stamp);
        return;
      }
      const dx2 = x - dir;
      if (dx2 >= 1 && dx2 < W - 1 && this._canDisplace(m, this.mat[belowRowOff + dx2])) {
        this._swap(i, belowRowOff + dx2, x, y, dx2, y + 1, stamp);
      }
    }
  }

  _tryAbsorbDroplet(x, y, i) {
    const threshold = this.dropletSoakThreshold ?? 1;
    if (threshold <= 0) return false;
    const W = this.width, H = this.height;
    if (y >= H - 1) return false;
    const bi = i + W;
    const bs = MAT_STATE[this.mat[bi]];
    if (bs !== STATE.SOLID && bs !== STATE.POWDER) return false;
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= H) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        if ((dx | dy) === 0 || xx < 0 || xx >= W) continue;
        if (this.mat[yy * W + xx] === MAT.WATER && ++n > threshold) return false;
      }
    }
    this.setCell(x, y, MAT.AIR);
    this._wetCell(bi);
    if (x > 0) this._wetCell(bi - 1);
    if (x < W - 1) this._wetCell(bi + 1);
    if (this.mat[bi] === MAT.SAND && (this.rand() & 3) === 0) this.mat[bi] = MAT.MUD;
    if (this.mat[bi] === MAT.COPPER && (this.rand() & 7) === 0) this.setCell(bi % W, (bi / W) | 0, MAT.RUST);
    return true;
  }

  _wetCell(idx) {
    const s = MAT_STATE[this.mat[idx]];
    if (s !== STATE.SOLID && s !== STATE.POWDER) return;
    if (!this.wet) { this.wet = new Uint8Array(this.width * this.height); this._wetList = []; }
    if (this.wet[idx] === 0 && this._wetList.length < 30000) this._wetList.push(idx);
    this.wet[idx] = 255;
  }

  // Wet surfaces slowly dry out (bounded batch, called from step()).
  _dryWetCells() {
    const list = this._wetList;
    if (!list || list.length === 0) return;
    let w = 0;
    for (let k = 0; k < list.length; k++) {
      const idx = list[k];
      const v = this.wet[idx];
      const nv = (MAT_STATE[this.mat[idx]] === STATE.SOLID || MAT_STATE[this.mat[idx]] === STATE.POWDER) && v > 3 ? v - 3 : 0;
      this.wet[idx] = nv;
      if (nv > 0) list[w++] = idx;
    }
    list.length = w;
  }

  // Deep vitrification: heat from a lava body conducts through freshly formed glass
  // and bores down into the entire sand body proportional to how much lava sits above.
  _vitrifySandBody(lx, ly, sx, sy) {
    const W = this.width, H = this.height;
    let lavaMass = 0;
    for (let yy = ly; yy >= 0 && lavaMass < 36 && this.mat[yy * W + lx] === MAT.LAVA; yy--) lavaMass++;
    if (this.mat[sy * W + sx] === MAT.SAND) {
      this.setCell(sx, sy, MAT.GLASS);
    }
    // Depth scales directly with lava mass above: thin trickle glazes ~5px, deep lava pool vitrifies entire sand beds!
    const maxDepth = 4 + lavaMass * 4;
    const dx = sx - lx, dy = sy - ly;
    let cx = sx, cy = sy;
    for (let d = 0; d < maxDepth; d++) {
      const side = (this.rand() % 3) - 1;
      cx += dy !== 0 ? side : dx;
      cy += dy !== 0 ? dy : (side === 0 ? 1 : 0);
      if (cx < 1 || cx >= W - 1 || cy < 1 || cy >= H - 1) return false;
      const cm = this.mat[cy * W + cx];
      if (cm === MAT.GLASS) continue;
      if (cm === MAT.SAND) {
        if ((this.rand() & 15) < Math.min(15, 2 + lavaMass)) {
          this.setCell(cx, cy, MAT.GLASS);
        }
        return true; // Still sand remaining underneath -> keep lava awake
      }
      return false;
    }
    return false;
  }

  _reactLiquid(x, y, i, m) {
    // Check 4 neighbors for chemistry
    const offsets = [[0, -1], [0, 1], [-1, 0], [1, 0]];
    const start = this.rand() & 3;

    for (let k = 0; k < 4; k++) {
      const off = offsets[(start + k) & 3];
      const nx = x + off[0];
      const ny = y + off[1];
      if (!this.inBounds(nx, ny)) continue;
      const ni = ny * this.width + nx;
      const nm = this.mat[ni];

      if (m === MAT.WATER) {
        if (nm === MAT.FIRE || nm === MAT.EMBER) {
          // Water puts out fire -> crisp localized steam cloud (NEVER absorbed into water)
          this.setCell(nx, ny, MAT.STEAM, 100);
          if ((this.rand() & 3) === 0) {
            this.setCell(x, y, MAT.STEAM, 92);
            return true;
          }
        } else if (nm === MAT.LAVA) {
          // Water cools lava -> obsidian + steam (instant quench, no smooth blend)
          this.setCell(nx, ny, MAT.OBSIDIAN);
          this.setCell(x, y, MAT.STEAM, 95);
          return true;
        } else if (nm === MAT.ACID) {
          // Acid is absorbed by water -> smoothly diffusing contaminated water gradient!
          this.setCell(nx, ny, MAT.WATER);
          this.mixKind[ni] = 1;
          this.mixConc[ni] = Math.min(255, Math.max(this.mixConc[ni], 210));
          this.mixKind[i] = 1;
          this.mixConc[i] = Math.min(255, this.mixConc[i] + 125);
          this.hasMixedCells = true;
          this.wake(x, y, 2);
          this.wake(nx, ny, 2);
          return true;
        } else if (nm === MAT.DIRT) {
          // Dirt entering water tints it dirty brown and gradually saturates into Mud
          if (this.mixKind[i] === 0 || this.mixKind[i] === 2) {
            if (this.mixConc[i] < 230 && (this.rand() & 3) === 0) {
              this.mixKind[i] = 2;
              this.mixConc[i] = Math.min(255, this.mixConc[i] + 34);
              this.hasMixedCells = true;
              this.wake(x, y, 2);
            }
            if ((this.rand() & 15) === 0 && (this.velY[i] !== 0 || this.velX[i] !== 0 || this.mixConc[i] > 80)) {
              this.setCell(nx, ny, MAT.WATER);
              this.mixKind[ni] = 2;
              this.mixConc[ni] = Math.min(255, 130 + (this.rand() & 47));
              this.hasMixedCells = true;
              this.wake(nx, ny, 2);
            }
            if (this.mixKind[i] === 2 && this.mixConc[i] >= 224) {
              this.setCell(x, y, MAT.MUD);
              this.wake(x, y, 2);
              return true;
            }
          }
        } else if (nm === MAT.MUD) {
          // Adjacent mud slowly colors water murky brown
          if ((this.mixKind[i] === 0 || this.mixKind[i] === 2) && (this.rand() & 15) === 0) {
            this.mixKind[i] = 2;
            this.mixConc[i] = Math.min(215, this.mixConc[i] + 12);
            this.hasMixedCells = true;
            this.wake(x, y, 1);
          }
        } else if (nm === MAT.SLIME) {
          // Water gently absorbs a translucent purple-magenta slime sheen
          if ((this.mixKind[i] === 0 || this.mixKind[i] === 3) && (this.rand() & 15) === 0) {
            this.mixKind[i] = 3;
            this.mixConc[i] = Math.min(185, this.mixConc[i] + 16);
            this.hasMixedCells = true;
            this.wake(x, y, 1);
          }
        } else if (nm === MAT.WATER) {
          // Smooth concentration diffusion across connected water body (fast-skip pure water)
          const ci = this.mixConc[i];
          const cn = this.mixConc[ni];
          if (ci !== cn && (ci > 2 || cn > 2)) {
            const ki = this.mixKind[i];
            const kn = this.mixKind[ni];
            if (ci > cn && (kn === 0 || kn === ki)) {
              const delta = Math.max(1, (ci - cn) >> 2);
              this.mixConc[i] = ci - delta;
              this.mixConc[ni] = cn + delta;
              this.mixKind[ni] = ki;
              if (delta >= 2) this.wake(nx, ny, 1);
            } else if (cn > ci && (ki === 0 || ki === kn)) {
              const delta = Math.max(1, (cn - ci) >> 2);
              this.mixConc[ni] = cn - delta;
              this.mixConc[i] = ci + delta;
              this.mixKind[i] = kn;
              if (delta >= 2) this.wake(x, y, 1);
            }
            if (this.mixKind[i] === 2 && this.mixConc[i] >= 224) {
              this.setCell(x, y, MAT.MUD);
              this.wake(x, y, 2);
              return true;
            }
          }
        } else if (nm === MAT.SAND && (this.rand() & 63) === 0) {
          // Water saturates sand edges into mud
          this.setCell(nx, ny, MAT.MUD);
        } else if (nm === MAT.COPPER) {
          this._wetCell(ni);
          if ((this.rand() & 95) === 0) {
            // Water oxidizes copper -> verdigris brittle rusted copper
            this.setCell(nx, ny, MAT.RUST);
          }
          this.wake(x, y, 1);
        } else if (nm === MAT.RUST) {
          this._wetCell(ni);
          const r = this.rand() & 63;
          if (r === 0) {
            // Rusted copper corrodes further and crumbles into falling flakes
            this.setCell(nx, ny, MAT.RUST_FLAKE);
            this.wake(nx, ny, 2);
          } else if (r === 1) {
            // Rust spreads into adjacent copper
            const rx = nx + off[0], ry = ny + off[1];
            if (this.inBounds(rx, ry) && this.mat[ry * this.width + rx] === MAT.COPPER) {
              this.setCell(rx, ry, MAT.RUST);
            }
          }
          this.wake(x, y, 1);
        }
      } else if (m === MAT.OIL) {
        if ((nm === MAT.FIRE || nm === MAT.LAVA || nm === MAT.EMBER || nm === MAT.SPARK) && (this.rand() & 3) === 0) {
          // Oil ignites cleanly on direct thermal contact without instant 1-pixel flashover
          this.setCell(x, y, MAT.FIRE, 54 + (this.rand() & 23));
          if (y > 1 && this.mat[(y - 1) * this.width + x] === MAT.AIR) {
            this.setCell(x, y - 1, MAT.FIRE, 40 + (this.rand() & 20));
          }
          return true;
        }
      } else if (m === MAT.SLIME) {
        // Viscous Slime reacts violently with Acid (toxic gas) & Lava (dense rock slag)
        if (nm === MAT.ACID) {
          this.setCell(x, y, MAT.TOXIC_GAS, 70);
          this.setCell(nx, ny, MAT.STEAM, 55);
          return true;
        } else if (nm === MAT.LAVA) {
          this.setCell(x, y, MAT.DENSE_ROCK);
          if (y > 1 && this.mat[(y - 1) * this.width + x] === MAT.AIR) this.setCell(x, y - 1, MAT.TOXIC_GAS, 65);
          return true;
        } else if (nm === MAT.FIRE && (this.rand() & 3) === 0) {
          this.setCell(nx, ny, MAT.SMOKE, 45);
        }
      } else if (m === MAT.ACID) {
        // Acid corrodes solids & powders (GLASS, OBSIDIAN, CRYSTAL, GOLD & BEDROCK resist acid!)
        if (
          nm === MAT.STONE || nm === MAT.DENSE_ROCK || nm === MAT.DIRT || nm === MAT.WOOD || nm === MAT.BRICK ||
          nm === MAT.METAL || nm === MAT.VAULT_STEEL || nm === MAT.COPPER || nm === MAT.RUST || nm === MAT.COAL || nm === MAT.ICE ||
          nm === MAT.SAND || nm === MAT.MUD || nm === MAT.PLANT || nm === MAT.GUNPOWDER || nm === MAT.SULFUR || nm === MAT.RUST_FLAKE
        ) {
          const meltRate = (nm === MAT.VAULT_STEEL) ? 11
            : (nm === MAT.METAL || nm === MAT.COPPER || nm === MAT.BRICK || nm === MAT.DENSE_ROCK) ? 7
            : (nm === MAT.STONE ? 5 : 2);
          if ((this.rand() % meltRate) === 0) {
            this.setCell(nx, ny, (this.rand() & 1) ? MAT.TOXIC_GAS : MAT.AIR, 55);
            if (this.life[i] <= 1) {
              this.setCell(x, y, MAT.TOXIC_GAS, 45);
              return true;
            } else {
              this.life[i]--;
            }
          } else if ((this.rand() & 15) === 0 && y > 1 && this.mat[(y - 1) * this.width + x] === MAT.AIR) {
            // Active corrosive effervescence: fizzing bubbles erupt off dissolving rock/metal
            this.setCell(x, y - 1, MAT.TOXIC_GAS, 26);
          }
          this.wake(x, y, 2);
        } else if (nm === MAT.SLIME) {
          this.setCell(nx, ny, MAT.TOXIC_GAS, 70);
          this.setCell(x, y, MAT.STEAM, 55);
          return true;
        }
      } else if (m === MAT.LAVA) {
        if (nm === MAT.WATER) {
          this.setCell(x, y, MAT.OBSIDIAN);
          this.setCell(nx, ny, MAT.STEAM, 90);
          return true;
        } else if (nm === MAT.SAND) {
          // Elemental Vitrification: Lava melts Sand into brittle breakable GLASS,
          // and its heat bores into the whole sand body proportional to the lava mass above.
          this._vitrifySandBody(x, y, nx, ny);
          this.wake(x, y, 2);
          if ((this.rand() & 31) === 0) {
            this.setCell(x, y, MAT.GLASS);
            return true;
          }
        } else if (nm === MAT.GLASS && (this.rand() & 7) === 0) {
          // Conduct thermal energy THROUGH glass into deeper sand beds underneath!
          if (this._vitrifySandBody(x, y, nx, ny)) {
            this.wake(x, y, 2);
          }
        } else if (nm === MAT.MUD) {
          // Lava bakes wet Mud into solid Stone + Steam!
          this.setCell(nx, ny, MAT.STONE);
          if (ny > 1 && this.mat[(ny - 1) * this.width + nx] === MAT.AIR) this.setCell(nx, ny - 1, MAT.STEAM, 65);
        } else if (nm === MAT.SLIME) {
          // Lava hardens Slime into Dense Rock + Toxic Gas
          this.setCell(nx, ny, MAT.DENSE_ROCK);
          if (ny > 1 && this.mat[(ny - 1) * this.width + nx] === MAT.AIR) this.setCell(nx, ny - 1, MAT.TOXIC_GAS, 65);
        } else if (nm === MAT.ICE) {
          this.setCell(nx, ny, MAT.WATER);
          if ((this.rand() & 1) === 0) { this.setCell(x, y, MAT.OBSIDIAN); return true; }
        } else if (nm === MAT.OIL) {
          this.setCell(nx, ny, MAT.FIRE, 56);
        } else if (nm === MAT.GUNPOWDER) {
          this.queueExplosion(nx, ny, 14);
          this.setCell(nx, ny, MAT.FIRE, 34);
        } else if (nm === MAT.SULFUR) {
          this.setCell(nx, ny, MAT.FIRE, 52);
          if (ny > 1 && this.mat[(ny - 1) * this.width + nx] === MAT.AIR) this.setCell(nx, ny - 1, MAT.TOXIC_GAS, 72);
        } else if (nm === MAT.COAL && (this.rand() & 3) === 0) {
          this.setCell(nx, ny, MAT.EMBER, 135);
        } else if ((nm === MAT.WOOD || nm === MAT.PLANT) && (this.rand() & 7) === 0) {
          this.setCell(nx, ny, MAT.EMBER, 65);
        } else if (nm === MAT.AIR && off[1] === -1 && (this.rand() & 63) === 0) {
          this.setCell(nx, ny, MAT.FIRE, 18);
        }
      }
    }
    return false;
  }

  _stepGas(x, y, i, m, stamp) {
    this.wake(x, y, 2);

    // Lifetime decay
    if (this.life[i] <= 1) {
      if (m === MAT.FIRE && (this.rand() & 3) === 0) {
        this.setCell(x, y, MAT.SMOKE, 32 + (this.rand() & 24));
      } else if (m === MAT.STEAM && (this.rand() & 7) === 0) {
        // Condense fraction of steam back into water droplets
        this.setCell(x, y, MAT.WATER);
      } else {
        this.setCell(x, y, MAT.AIR);
      }
      return;
    }
    this.life[i]--;

    // Fire, Steam & Spark neighbor ignition/melting/conduction
    if (m === MAT.FIRE || m === MAT.SPARK || m === MAT.STEAM) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (!this.inBounds(nx, ny)) continue;
          const ni = ny * this.width + nx;
          const nm = this.mat[ni];

          if (m === MAT.STEAM) {
            if (nm === MAT.ICE && (this.rand() & 7) === 0) {
              this.setCell(nx, ny, MAT.WATER);
              this.setCell(x, y, MAT.WATER);
              return;
            }
          } else if (m === MAT.FIRE) {
            if (nm === MAT.WATER) {
              this.setCell(x, y, MAT.STEAM, 96);
              return;
            } else if (nm === MAT.ICE) {
              this.setCell(nx, ny, MAT.WATER);
              this.setCell(x, y, MAT.STEAM, 80);
              return;
            } else if (nm === MAT.OIL && (this.rand() & 3) === 0) {
              this.setCell(nx, ny, MAT.FIRE, 54);
            } else if (nm === MAT.GUNPOWDER) {
              this.queueExplosion(nx, ny, 15);
              this.setCell(nx, ny, MAT.FIRE, 34);
            } else if (nm === MAT.SULFUR) {
              this.setCell(nx, ny, MAT.FIRE, 50);
              if (ny > 1 && this.mat[(ny - 1) * this.width + nx] === MAT.AIR) this.setCell(nx, ny - 1, MAT.TOXIC_GAS, 75);
            } else if (nm === MAT.COAL && (this.rand() & 7) === 0) {
              if (this.wet && this.wet[ni] > 64) { this.wet[ni] = Math.max(0, this.wet[ni] - 90); this.setCell(x, y, MAT.STEAM, 55); return; }
              this.setCell(nx, ny, MAT.EMBER, 135);
            } else if ((nm === MAT.WOOD || nm === MAT.PLANT) && (this.rand() & 15) === 0) {
              if (this.wet && this.wet[ni] > 64) { this.wet[ni] = Math.max(0, this.wet[ni] - 90); this.setCell(x, y, MAT.STEAM, 55); return; }
              this.setCell(nx, ny, MAT.EMBER, 70);
            } else if (nm === MAT.TOXIC_GAS && (this.rand() & 3) === 0) {
              this.setCell(nx, ny, MAT.FIRE, 28);
            } else if (MAT_FLAMMABLE[nm] > 0 && (this.rand() & 15) === 0) {
              if (this.wet && this.wet[ni] > 64) { this.wet[ni] = Math.max(0, this.wet[ni] - 90); this.setCell(x, y, MAT.STEAM, 55); return; }
              this.setCell(nx, ny, MAT_STATE[nm] === STATE.SOLID ? MAT.EMBER : MAT.FIRE, 64);
            }
          } else if (m === MAT.SPARK) {
            if (MAT_CONDUCTIVE[nm] > 0 || (this.wet && this.wet[ni] > 96)) {
              this.electrify(nx, ny, 240);
              this.setCell(x, y, MAT.AIR);
              return;
            } else if (nm === MAT.OIL && (this.rand() & 3) === 0) {
              this.setCell(nx, ny, MAT.FIRE, 48);
            } else if (nm === MAT.SULFUR) {
              this.setCell(nx, ny, MAT.FIRE, 48);
              if (ny > 1 && this.mat[(ny - 1) * this.width + nx] === MAT.AIR) this.setCell(nx, ny - 1, MAT.TOXIC_GAS, 70);
            } else if (nm === MAT.GUNPOWDER) {
              this.queueExplosion(nx, ny, 15);
              this.setCell(nx, ny, MAT.FIRE, 32);
            } else if (MAT_FLAMMABLE[nm] >= 60 && (this.rand() & 7) === 0) {
              this.setCell(nx, ny, MAT.FIRE, 46);
            }
          }
        }
      }
    }

    // High-voltage Electric Discharge: snaps branching lightning bolts only to close conductors (<= 9px)
    if (m === MAT.SPARK) {
      const target = this.findNearbyConductor(x, y, 9, 0, false);
      if (target) {
        this.emitArc(x, y, target.x, target.y, 1.0, 5);
        this.electrify(target.x, target.y, 260, 0);
        this.setCell(x, y, MAT.AIR);
        return;
      }
      // No conductor within 9px: fork a compact jagged spark through air
      const dx = ((this.rand() % 7) - 3);
      const dy = ((this.rand() % 7) - 2);
      const nx = Math.max(1, Math.min(this.width - 2, x + dx));
      const ny = Math.max(1, Math.min(this.height - 2, y + dy));
      const ni = ny * this.width + nx;
      const nm = this.mat[ni];
      if (Math.hypot(nx - x, ny - y) >= 2.5) {
        this.emitArc(x, y, nx, ny, 0.72, 4);
      }
      if (nm !== MAT.SPARK && (MAT_CONDUCTIVE[nm] > 0 || (this.wet && this.wet[ni] > 96))) {
        this.electrify(nx, ny, 240, 0);
        this.setCell(x, y, MAT.AIR);
        return;
      }
      if (nm === MAT.AIR) {
        this._swap(i, ni, x, y, nx, ny, stamp);
      } else if (MAT_STATE[nm] === STATE.SOLID) {
        // Grounded into rock/surface — crackle and dissipate
        this.setCell(x, y, MAT.AIR);
      }
      return;
    }

    // Swirling, lingering curl-vortex physics for SMOKE (distinct from briskly rising STEAM)
    if (m === MAT.SMOKE) {
      const t = this.tick * 0.05;
      const phase = (x * 0.09) + (y * 0.07) + t;
      const curlX = Math.sin(phase) + 0.65 * Math.cos((y * 0.12) - t * 1.15);
      const curlY = Math.cos((x * 0.10) - (y * 0.08) + t * 0.9);
      const driftX = curlX > 0.22 ? 1 : (curlX < -0.22 ? -1 : ((this.rand() & 3) === 0 ? ((this.rand() & 1) ? 1 : -1) : 0));
      // Most ticks smoke lingers sideways or curls subtly; sometimes dips slightly in an eddy!
      let stepY = 0;
      if (curlY < -0.58 && (this.rand() & 3) === 0) {
        stepY = -1; // gentle upward curl
      } else if (curlY > 0.68 && (this.rand() & 7) === 0) {
        stepY = 1;  // brief downward eddy twirl
      } else if ((this.rand() & 7) === 0) {
        stepY = -1; // slow overall buoyancy
      }

      const nx = Math.max(1, Math.min(this.width - 2, x + driftX));
      const ny = Math.max(2, Math.min(this.height - 2, y + stepY));
      const ni = ny * this.width + nx;
      const nm = this.mat[ni];
      if (ni !== i && (nm === MAT.AIR || (nm === MAT.STEAM && (this.rand() & 3) === 0))) {
        this._swap(i, ni, x, y, nx, ny, stamp);
        return;
      }
      // Fallback: try pure sideways curl so smoke keeps twirling around ceilings/walls
      if (driftX !== 0) {
        const sx = Math.max(1, Math.min(this.width - 2, x + driftX));
        const si = y * this.width + sx;
        if (this.mat[si] === MAT.AIR) {
          this._swap(i, si, x, y, sx, y, stamp);
          return;
        }
      }
      return;
    }

    // Rise upward (Fire leaps 1-2px/tick; Steam rises briskly and straighter!)
    if (y > 2) {
      const dir = (this.rand() & 1) ? 1 : -1;
      const stepUp = (m === MAT.FIRE && (this.rand() & 1) === 0 && this.mat[(y - 1) * this.width + x] === MAT.AIR) ? 2 : 1;
      const tryX = (m === MAT.FIRE && (this.rand() & 2) === 0)
        ? Math.max(1, Math.min(this.width - 2, x + dir))
        : (m === MAT.STEAM && (this.rand() & 3) !== 0
          ? x
          : ((this.rand() & 1) ? x : Math.max(1, Math.min(this.width - 2, x + dir))));
      const upIdx = (y - stepUp) * this.width + tryX;
      const upMat = this.mat[upIdx];
      if (upMat === MAT.AIR || (MAT_STATE[upMat] === STATE.GAS && MAT_DENSITY[m] < MAT_DENSITY[upMat])) {
        this._swap(i, upIdx, x, y, tryX, y - stepUp, stamp);
        return;
      } else if (m === MAT.STEAM && MAT_STATE[upMat] === STATE.SOLID && (this.rand() & 31) === 0) {
        // Condense on cool rock ceiling
        this.setCell(x, y, MAT.WATER);
        return;
      }
    }

    // Drift sideways
    const side = x + ((this.rand() & 1) ? 1 : -1);
    if (side > 0 && side < this.width - 1 && this.mat[y * this.width + side] === MAT.AIR) {
      this._swap(i, y * this.width + side, x, y, side, y, stamp);
    }
  }
}
