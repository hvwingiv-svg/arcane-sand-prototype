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
    this.stamp = new Uint32Array(this.size);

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
    this.stamp.fill(0);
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
    this.wake(x, y);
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

    this.mat[i1] = this.mat[i2];
    this.temp[i1] = this.temp[i2];
    this.life[i1] = this.life[i2];
    this.cvar[i1] = this.cvar[i2];
    this.stamp[i1] = curStamp;

    this.mat[i2] = m1;
    this.temp[i2] = t1;
    this.life[i2] = l1;
    this.cvar[i2] = v1;
    this.stamp[i2] = curStamp;

    this.wake(x1, y1);
    this.wake(x2, y2);
  }

  _applyContactReactions(x, y, i, m) {
    const contactRules = this.registry.contactRules;
    if (contactRules.size === 0) return false;

    const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0]];
    for (let d = 0; d < 4; d++) {
      const nx = x + dirs[d][0];
      const ny = y + dirs[d][1];
      if (!this.inBounds(nx, ny)) continue;
      const ni = ny * this.width + nx;
      const nm = this.mat[ni];
      if (nm === m || nm === 0) continue;

      const rules = contactRules.get(`${m}:${nm}`);
      if (!rules) continue;

      for (let r = 0; r < rules.length; r++) {
        const rule = rules[r];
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

    // 1. Timed decay (e.g. Fire expires to Air)
    const decayRule = reg.decayRules[m];
    if (decayRule && this.life[i] > 0) {
      this.life[i]--;
      this.wake(x, y);
      if (this.life[i] === 0 && (this.rand() % 100) < decayRule.probability) {
        this.setCell(x, y, decayRule.products[0], Math.max(AMBIENT_TEMP, this.temp[i] + decayRule.heatDelta));
        return;
      }
    }

    // 2. Contact reactions (e.g. Water + Fire -> Steam)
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

  step() {
    this.tick++;
    const curStamp = this.tick;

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
