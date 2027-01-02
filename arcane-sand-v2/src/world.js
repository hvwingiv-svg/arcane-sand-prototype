/**
 * Arcane Sand v2 — Clean SoA Cellular Automata Simulation Core.
 * - Flat contiguous typed arrays (Uint8Array / Int16Array / Uint16Array)
 * - CHUNK_SIZE = 32 dirty-rect tracking for sleeping static terrain
 * - Per-cell temperature grid (°C) with local diffusion
 * - Pure data-driven reactions compiled from `data/elements.json`
 * - Zero rendering or color logic in this module
 */

import { STATE } from './registry.js';

export const CHUNK_SIZE = 32;
export const AMBIENT_TEMP = 20;

export class SandWorld {
  constructor(width, height, registry) {
    this.width = width | 0;
    this.height = height | 0;
    this.size = this.width * this.height;
    this.registry = registry;

    this.chunksX = Math.ceil(this.width / CHUNK_SIZE);
    this.chunksY = Math.ceil(this.height / CHUNK_SIZE);
    this.chunkCount = this.chunksX * this.chunksY;

    // SoA cell buffers
    this.mat = new Uint8Array(this.size);
    this.temp = new Int16Array(this.size);
    this.life = new Uint16Array(this.size);
    this.cvar = new Int8Array(this.size);
    this.charge = new Uint8Array(this.size);
    this.mixAcid = new Uint8Array(this.size);
    this.stamp = new Uint32Array(this.size);
    this.arcs = [];

    // Dirty-chunk double buffers
    this.curActive = new Uint8Array(this.chunkCount);
    this.nextActive = new Uint8Array(this.chunkCount);

    this.tick = 0;
    this.activeChunkCount = 0;
    this.rngState = 0x9e3779b9;

    // Live simulation tuning multipliers (1.0 = exact default physics)
    this.tuning = {
      gravity: 1.0,      // 0.2 .. 2.5
      viscosity: 1.0,    // 0.1 .. 3.0
      dispersion: 1.0,   // 0.25 .. 2.5
      reactionRate: 1.0, // 0.1 .. 3.0
    };

    this.clear();
  }

  rand() {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState;
  }

  inBounds(x, y) {
    return x >= 0 && x < this.width && y >= 0 && y < this.height;
  }

  clear() {
    this.mat.fill(0);
    this.temp.fill(AMBIENT_TEMP);
    this.life.fill(0);
    this.cvar.fill(0);
    this.charge.fill(0);
    this.mixAcid.fill(0);
    this.stamp.fill(0);
    this.arcs.length = 0;
    this.curActive.fill(0);
    this.nextActive.fill(0);
    this.tick = 0;
    this.activeChunkCount = 0;
  }

  wake(x, y) {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    const cx = x >> 5;
    const cy = y >> 5;
    for (let dy = -1; dy <= 1; dy++) {
      const ncy = cy + dy;
      if (ncy < 0 || ncy >= this.chunksY) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const ncx = cx + dx;
        if (ncx < 0 || ncx >= this.chunksX) continue;
        this.nextActive[ncy * this.chunksX + ncx] = 1;
      }
    }
  }

  wakeAll() {
    this.nextActive.fill(1);
    this.curActive.fill(1);
  }

  setCell(x, y, matId, customTemp = null) {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    const i = y * this.width + x;
    this.mat[i] = matId;
    this.temp[i] = customTemp !== null ? customTemp : this.registry.baseTemp[matId];
    const maxLife = this.registry.lifespan[matId];
    this.life[i] = maxLife > 0 ? Math.max(1, maxLife - (this.rand() % Math.max(1, maxLife >> 2))) : 0;
    this.cvar[i] = (this.rand() & 31) - 16;
    const elecId = this.registry.slugToId.electricity;
    this.charge[i] = matId === elecId ? 240 : 0;
    this.mixAcid[i] = 0;
    this.wake(x, y);
  }

  emitArc(x0, y0, x1, y1, life = 0.14) {
    if (this.arcs.length > 64) this.arcs.shift();
    this.arcs.push({ x0, y0, x1, y1, life, maxLife: life });
  }

  findNearbyConductor(cx, cy, radius = 14) {
    const r = Math.min(18, Math.max(2, radius | 0));
    const r2 = r * r;
    const reg = this.registry;
    let best = null;
    let bestD2 = r2 + 1;
    for (let dy = -r; dy <= r; dy += 2) {
      const ny = cy + dy;
      if (ny < 0 || ny >= this.height) continue;
      const row = ny * this.width;
      for (let dx = -r; dx <= r; dx += 2) {
        const d2 = dx * dx + dy * dy;
        if (d2 < 9 || d2 > r2 || d2 >= bestD2) continue;
        const nx = cx + dx;
        if (nx < 0 || nx >= this.width) continue;
        const m = this.mat[row + nx];
        if (m === 0) continue;
        if (reg.conductivity[m] >= 40 && this.charge[row + nx] < 60) {
          bestD2 = d2;
          best = { x: nx, y: ny };
        }
      }
    }
    return best;
  }

  electrify(cx, cy, power = 220, radius = 1) {
    const reg = this.registry;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (!this.inBounds(nx, ny)) continue;
        const i = ny * this.width + nx;
        const m = this.mat[i];
        if (m !== 0 && reg.conductivity[m] >= 35) {
          if (power > this.charge[i]) {
            this.charge[i] = Math.min(255, power | 0);
            this.wake(nx, ny);
          }
        }
      }
    }
  }

  getCell(x, y) {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return 0;
    return this.mat[y * this.width + x];
  }

  paintDisc(cx, cy, radius, matId) {
    const r = Math.max(1, radius | 0);
    const r2 = r * r;
    const x0 = Math.max(0, (cx - r) | 0);
    const x1 = Math.min(this.width - 1, (cx + r) | 0);
    const y0 = Math.max(0, (cy - r) | 0);
    const y1 = Math.min(this.height - 1, (cy + r) | 0);
    const st = this.registry.state[matId];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > r2) continue;
        if (matId === 0 || st === STATE.SOLID || this.mat[y * this.width + x] === 0) {
          this.setCell(x, y, matId);
        }
      }
    }
  }

  _swap(i1, i2, x1, y1, x2, y2, curStamp) {
    const m1 = this.mat[i1];
    const t1 = this.temp[i1];
    const l1 = this.life[i1];
    const v1 = this.cvar[i1];
    const q1 = this.charge[i1];
    const a1 = this.mixAcid[i1];

    this.mat[i1] = this.mat[i2];
    this.temp[i1] = this.temp[i2];
    this.life[i1] = this.life[i2];
    this.cvar[i1] = this.cvar[i2];
    this.charge[i1] = this.charge[i2];
    this.mixAcid[i1] = this.mixAcid[i2];
    this.stamp[i1] = curStamp;

    this.mat[i2] = m1;
    this.temp[i2] = t1;
    this.life[i2] = l1;
    this.cvar[i2] = v1;
    this.charge[i2] = q1;
    this.mixAcid[i2] = a1;
    this.stamp[i2] = curStamp;

    this.wake(x1, y1);
    this.wake(x2, y2);
  }

  _isOuterWall(x, y) {
    return x < 6 || x >= this.width - 6 || y >= this.height - 6;
  }

  _applyContactReactions(x, y, i, m) {
    const reg = this.registry;
    const acidId = reg.slugToId.acid;
    const waterId = reg.slugToId.water;
    const stoneId = reg.slugToId.stone;
    const contactRules = reg.contactRules;

    const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0]];
    for (let d = 0; d < 4; d++) {
      const nx = x + dirs[d][0];
      const ny = y + dirs[d][1];
      if (!this.inBounds(nx, ny)) continue;
      const ni = ny * this.width + nx;
      const nm = this.mat[ni];
      if (nm === 0) continue;

      // Smooth Acid -> Water visual mixing (Acid contaminates adjacent Water cells & diffuses tint)
      if (acidId !== undefined && waterId !== undefined) {
        if (m === acidId && nm === waterId) {
          this.mixAcid[ni] = Math.min(255, this.mixAcid[ni] + 18);
          this.wake(nx, ny);
          if ((this.rand() & 7) === 0) {
            this.setCell(x, y, waterId, this.temp[i]);
            this.mixAcid[i] = Math.max(this.mixAcid[i], 190);
            return true;
          }
        } else if (m === waterId && nm === waterId && this.mixAcid[i] > this.mixAcid[ni] + 6) {
          const delta = Math.max(2, (this.mixAcid[i] - this.mixAcid[ni]) >> 2);
          this.mixAcid[i] -= delta;
          this.mixAcid[ni] += delta;
          this.wake(nx, ny);
        }
      }

      if (nm === m || contactRules.size === 0) continue;

      const rules = contactRules.get(`${m}:${nm}`);
      if (!rules) continue;

      for (let r = 0; r < rules.length; r++) {
        const rule = rules[r];
        // Never allow Acid to dissolve outer Stone arena boundary walls
        if (m === acidId && nm === stoneId && this._isOuterWall(nx, ny)) continue;
        if (nm === acidId && m === stoneId && this._isOuterWall(x, y)) continue;

        const rateMul = this.tuning.reactionRate;
        const effTick = Math.max(1, Math.round(rule.tickRate / Math.max(0.1, rateMul)));
        if ((this.tick % effTick) !== 0) continue;
        const effProb = Math.max(0, Math.min(100, rule.probability * Math.min(2.0, rateMul)));
        if (effProb < 100 && (this.rand() % 100) >= effProb) continue;

        const outId = rule.products[0];
        if (rule.consumeTarget === 'transform' && outId !== undefined) {
          this.setCell(nx, ny, outId, Math.max(AMBIENT_TEMP, this.temp[ni] + rule.heatDelta));
        } else if (rule.consumeTarget === 'consume') {
          this.setCell(nx, ny, 0, AMBIENT_TEMP);
        }

        if (rule.consumeSource === 'transform' && outId !== undefined) {
          this.setCell(x, y, outId, Math.max(AMBIENT_TEMP, this.temp[i] + rule.heatDelta));
          return true;
        } else if (rule.consumeSource === 'consume') {
          this.setCell(x, y, 0, AMBIENT_TEMP);
          return true;
        }

        if (rule.heatDelta !== 0) {
          this.temp[i] = Math.max(-200, Math.min(2000, this.temp[i] + rule.heatDelta));
          this.wake(x, y);
        }
      }
    }
    return false;
  }

  _stepTempAndPhase(x, y, i, m) {
    const curT = this.temp[i];
    const rules = this.registry.tempRules[m];
    if (rules && rules.length > 0) {
      const rateMul = this.tuning.reactionRate;
      for (let r = 0; r < rules.length; r++) {
        const rule = rules[r];
        const effTick = Math.max(1, Math.round(rule.tickRate / Math.max(0.1, rateMul)));
        if ((this.tick % effTick) !== 0) continue;
        if (rule.minTemp !== null && curT < rule.minTemp) continue;
        if (rule.maxTemp !== null && curT > rule.maxTemp) continue;
        const effProb = Math.max(0, Math.min(100, rule.probability * Math.min(2.0, rateMul)));
        if (effProb < 100 && (this.rand() % 100) >= effProb) continue;

        const outId = rule.products[0];
        if (outId !== undefined) {
          this.setCell(x, y, outId, Math.max(-200, Math.min(2000, curT + rule.heatDelta)));
          return true;
        }
      }
    }

    // Gradual thermal diffusion toward neighbors & ambient
    if (curT !== AMBIENT_TEMP && ((this.tick + i) & 3) === 0) {
      let sum = curT;
      let n = 1;
      if (x > 0) { sum += this.temp[i - 1]; n++; }
      if (x < this.width - 1) { sum += this.temp[i + 1]; n++; }
      if (y > 0) { sum += this.temp[i - this.width]; n++; }
      if (y < this.height - 1) { sum += this.temp[i + this.width]; n++; }
      const avg = sum / n;
      let nextT = Math.round(curT + (avg - curT) * 0.2);
      if (nextT === curT) {
        if (curT > AMBIENT_TEMP) nextT -= 1;
        else if (curT < AMBIENT_TEMP) nextT += 1;
      }
      if (nextT !== curT) {
        this.temp[i] = nextT;
        if (Math.abs(nextT - AMBIENT_TEMP) > 2) this.wake(x, y);
      }
    }
    return false;
  }

  _stepCell(x, y, i, m, curStamp) {
    const reg = this.registry;
    const st = reg.state[m];

    // 1. Timed decay (e.g. Fire -> Smoke, Smoke -> Air, Electricity -> Air)
    const decayRule = reg.decayRules[m];
    if (decayRule && this.life[i] > 0) {
      this.life[i]--;
      this.wake(x, y);
      if (this.life[i] === 0 && (this.rand() % 100) < decayRule.probability) {
        this.setCell(x, y, decayRule.products[0], Math.max(AMBIENT_TEMP, this.temp[i] + decayRule.heatDelta));
        return;
      }
    }

    // 1b. Electrical charge propagation & tight ~14px arc jumping
    const elecId = reg.slugToId.electricity;
    if (this.charge[i] > 0) {
      const q = this.charge[i];
      if (m === elecId || reg.conductivity[m] >= 35) {
        if (q > 24) {
          const drop = m === elecId ? 14 : 26;
          const nextQ = q - drop;
          const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0]];
          for (let d = 0; d < 4; d++) {
            const nx = x + dirs[d][0];
            const ny = y + dirs[d][1];
            if (!this.inBounds(nx, ny)) continue;
            const ni = ny * this.width + nx;
            const nm = this.mat[ni];
            if (nm !== 0 && reg.conductivity[nm] >= 35 && nextQ > this.charge[ni]) {
              this.charge[ni] = nextQ;
              this.wake(nx, ny);
            }
          }
          // Tight ~14px jump from live Electricity into nearby conductive liquid/gas
          if (m === elecId && (this.rand() & 7) === 0) {
            const near = this.findNearbyConductor(x, y, 14);
            if (near) {
              this.emitArc(x, y, near.x, near.y, 0.14);
              this.electrify(near.x, near.y, Math.min(220, q), 1);
            }
          }
        }
        this.charge[i] = Math.max(0, q - (m === elecId ? 18 : 24));
        if (this.charge[i] > 0) this.wake(x, y);
      } else {
        this.charge[i] = 0;
      }
    }

    // 2. Contact reactions (e.g. Water + Fire -> Steam, Acid + Wood -> Smoke)
    if (this._applyContactReactions(x, y, i, m)) return;

    // 3. Temperature diffusion & phase changes (boil / condense)
    if (this._stepTempAndPhase(x, y, i, m)) return;

    if (st === STATE.SOLID) return;

    const W = this.width;
    const H = this.height;
    const myDens = reg.density[m];
    const dir = (this.rand() & 1) === 0 ? 1 : -1;

    const grav = this.tuning.gravity;
    if (st === STATE.POWDER) {
      if (grav < 0.99 && (this.rand() % 100) >= Math.round(grav * 100)) {
        this.wake(x, y);
        return;
      }
      if (y + 1 < H) {
        const below = i + W;
        const bm = this.mat[below];
        if (bm === 0 || (reg.state[bm] === STATE.LIQUID && myDens > reg.density[bm])) {
          this._swap(i, below, x, y, x, y + 1, curStamp);
          return;
        }
        const tx1 = x + dir;
        if (tx1 >= 0 && tx1 < W && this.mat[below + dir] === 0) {
          this._swap(i, below + dir, x, y, tx1, y + 1, curStamp);
          return;
        }
        const tx2 = x - dir;
        if (tx2 >= 0 && tx2 < W && this.mat[below - dir] === 0) {
          this._swap(i, below - dir, x, y, tx2, y + 1, curStamp);
        }
      }
      return;
    }

    if (st === STATE.LIQUID) {
      const viscMul = Math.max(0.1, this.tuning.viscosity);
      const dispMul = Math.max(0.25, this.tuning.dispersion);
      const allowFall = grav >= 0.99 || (this.rand() % 100) < Math.round(grav * 100);
      if (allowFall && y + 1 < H) {
        const below = i + W;
        const bm = this.mat[below];
        if (bm === 0 || (reg.state[bm] === STATE.LIQUID && myDens > reg.density[bm])) {
          this._swap(i, below, x, y, x, y + 1, curStamp);
          return;
        }
        const tx1 = x + dir;
        if (tx1 >= 0 && tx1 < W) {
          const dm1 = this.mat[below + dir];
          if (dm1 === 0 || (reg.state[dm1] === STATE.LIQUID && myDens > reg.density[dm1])) {
            this._swap(i, below + dir, x, y, tx1, y + 1, curStamp);
            return;
          }
        }
        const tx2 = x - dir;
        if (tx2 >= 0 && tx2 < W) {
          const dm2 = this.mat[below - dir];
          if (dm2 === 0 || (reg.state[dm2] === STATE.LIQUID && myDens > reg.density[dm2])) {
            this._swap(i, below - dir, x, y, tx2, y + 1, curStamp);
            return;
          }
        }
      } else if (!allowFall) {
        this.wake(x, y);
      }
      // Granular viscosity & horizontal dispersion
      if (viscMul > 1.05) {
        const flowChance = Math.max(12, Math.round(100 / Math.pow(viscMul, 1.35)));
        if ((this.rand() % 100) >= flowChance) {
          this.wake(x, y);
          return;
        }
      }
      const baseDisp = Math.max(1, 6 - Math.floor((reg.viscosity[m] * viscMul) / 18));
      const disp = Math.max(1, Math.min(14, Math.round(baseDisp * dispMul)));
      for (let side = 0; side < 2; side++) {
        const d = side === 0 ? dir : -dir;
        for (let s = 1; s <= disp; s++) {
          const tx = x + d * s;
          if (tx < 0 || tx >= W) break;
          const ti = y * W + tx;
          const tm = this.mat[ti];
          if (tm === 0) {
            this._swap(i, ti, x, y, tx, y, curStamp);
            return;
          }
          if (reg.state[tm] === STATE.LIQUID && myDens > reg.density[tm] && (this.rand() & 3) === 0) {
            this._swap(i, ti, x, y, tx, y, curStamp);
            return;
          }
          if (reg.state[tm] !== STATE.LIQUID) break;
        }
      }
      return;
    }

    if (st === STATE.GAS) {
      const smokeId = reg.slugToId.smoke;
      if (m === smokeId) {
        // Swirling, billowing curl drift — lingers noticeably longer than rising Steam
        const swirl = Math.sin(this.tick * 0.08 + y * 0.14 + x * 0.07) >= 0 ? 1 : -1;
        const driftX = (this.rand() & 3) === 0 ? -swirl : swirl;
        const nx = x + driftX;
        if (nx >= 0 && nx < W && this.mat[y * W + nx] === 0 && (this.rand() & 1) === 0) {
          this._swap(i, y * W + nx, x, y, nx, y, curStamp);
          return;
        }
        if (y > 0 && (this.rand() & 3) === 0) {
          const above = i - W;
          if (this.mat[above] === 0) {
            this._swap(i, above, x, y, x, y - 1, curStamp);
            return;
          }
        }
        if (y > 0 && nx >= 0 && nx < W && this.mat[(y - 1) * W + nx] === 0 && (this.rand() & 2) === 0) {
          this._swap(i, (y - 1) * W + nx, x, y, nx, y - 1, curStamp);
          return;
        }
        this.wake(x, y);
        return;
      }

      if (m === elecId) {
        // Electricity jitters erratically in air rather than rising smoothly
        const jx = x + ((this.rand() % 3) - 1);
        const jy = y + ((this.rand() % 3) - 1);
        if (this.inBounds(jx, jy) && this.mat[jy * W + jx] === 0) {
          this._swap(i, jy * W + jx, x, y, jx, jy, curStamp);
        } else {
          this.wake(x, y);
        }
        return;
      }

      if (y > 0) {
        const above = i - W;
        if (this.mat[above] === 0 && (this.rand() & 3) !== 0) {
          this._swap(i, above, x, y, x, y - 1, curStamp);
          return;
        }
        const tx1 = x + dir;
        if (tx1 >= 0 && tx1 < W && this.mat[above + dir] === 0) {
          this._swap(i, above + dir, x, y, tx1, y - 1, curStamp);
          return;
        }
        const tx2 = x - dir;
        if (tx2 >= 0 && tx2 < W && this.mat[above - dir] === 0) {
          this._swap(i, above - dir, x, y, tx2, y - 1, curStamp);
          return;
        }
      }
      const tx = x + dir;
      if (tx >= 0 && tx < W && this.mat[y * W + tx] === 0) {
        this._swap(i, y * W + tx, x, y, tx, y, curStamp);
      }
    }
  }

  step(dt = 1 / 60) {
    this.tick++;
    const curStamp = this.tick;

    // Decay transient lightning arcs
    for (let a = this.arcs.length - 1; a >= 0; a--) {
      this.arcs[a].life -= dt;
      if (this.arcs[a].life <= 0) this.arcs.splice(a, 1);
    }

    // Swap active chunk buffers
    const prev = this.curActive;
    this.curActive = this.nextActive;
    this.nextActive = prev;
    this.nextActive.fill(0);

    let activeCount = 0;
    const W = this.width;
    const H = this.height;
    const flip = (this.tick & 1) === 1;

    for (let cy = this.chunksY - 1; cy >= 0; cy--) {
      const y0 = cy * CHUNK_SIZE;
      const y1 = Math.min(H - 1, y0 + CHUNK_SIZE - 1);

      for (let cxi = 0; cxi < this.chunksX; cxi++) {
        const cx = flip ? (this.chunksX - 1 - cxi) : cxi;
        const ci = cy * this.chunksX + cx;
        if (!this.curActive[ci]) continue;
        activeCount++;

        const x0 = cx * CHUNK_SIZE;
        const x1 = Math.min(W - 1, x0 + CHUNK_SIZE - 1);

        for (let y = y1; y >= y0; y--) {
          const row = y * W;
          const rowFlip = ((this.tick + y) & 1) === 0;
          const xs = rowFlip ? x0 : x1;
          const xe = rowFlip ? x1 + 1 : x0 - 1;
          const dx = rowFlip ? 1 : -1;

          for (let x = xs; x !== xe; x += dx) {
            const i = row + x;
            if (this.stamp[i] === curStamp) continue;
            const m = this.mat[i];
            if (m === 0) {
              if (this.temp[i] !== AMBIENT_TEMP) this._stepTempAndPhase(x, y, i, 0);
              continue;
            }
            this._stepCell(x, y, i, m, curStamp);
          }
        }
      }
    }

    this.activeChunkCount = activeCount;
  }
}
