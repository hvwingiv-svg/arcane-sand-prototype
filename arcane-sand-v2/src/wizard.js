/**
 * Phase 3 & 7 — Playable Wizard Entity for Arcane Sand v2.
 * - Walk, jump, and short levitation burst driven by unified `InputFrame`
 * - 1–2px step-up pixel collision so the wizard glides over Sand slopes
 * - Full elemental coatings: wet, oiled, acid, shock, burn
 * - Electrified water, Acid corrosion, and Oil+Fire chemistry
 * - Attacker attribution & onKill hook for duel scorekeeping
 */

import { STATE } from './registry.js';

export class Wizard {
  constructor(world, x, y, opts = {}) {
    this.world = world;
    this.x = x;
    this.y = y;
    this.spawnX = x;
    this.spawnY = y;
    this.w = 6;   // collision width (centered on x)
    this.h = 12;  // collision height (feet at y)
    this.vx = 0;
    this.vy = 0;
    this.grounded = false;
    this.facing = opts.facing ?? 1;
    this.aimAngle = opts.facing === -1 ? Math.PI : 0;
    this.levitation = 100;
    this.maxLevitation = 100;
    this.hp = 100;
    this.maxHp = 100;
    this.dead = false;
    this.respawnTimer = 0;
    this.hitFlash = 0;
    this.isAI = Boolean(opts.isAI);
    this.infiniteFly = Boolean(opts.infiniteFly);
    this.lastAttacker = null;
    this.lastAttackerTimer = 0;
    this.onKill = opts.onKill || null;

    // Surface coatings (0..100)
    this.wet = 0;
    this.oiled = 0;
    this.acid = 0;
    this.shock = 0;
    this.burn = 0;

    this.gravity = 360;
    this.moveSpeed = 68;
    this.jumpSpeed = 128;
  }

  takeDamage(amount, attacker = null) {
    if (this.dead || amount <= 0) return;
    if (attacker && attacker !== this) {
      this.lastAttacker = attacker;
      this.lastAttackerTimer = 4.5;
    }
    this.hp = Math.max(0, this.hp - amount);
    this.hitFlash = 0.14;
    if (this.hp <= 0) {
      this.dead = true;
      this.respawnTimer = 2.0;
      this.vx = 0;
      this.vy = 0;
      if (this.onKill) this.onKill(this, this.lastAttacker);
    }
  }

  respawn(x = this.spawnX, y = this.spawnY) {
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.hp = this.maxHp;
    this.levitation = this.maxLevitation;
    this.dead = false;
    this.respawnTimer = 0;
    this.hitFlash = 0;
    this.lastAttacker = null;
    this.lastAttackerTimer = 0;
    this.wet = 0;
    this.oiled = 0;
    this.acid = 0;
    this.shock = 0;
    this.burn = 0;
  }

  _isSolidAt(px, py) {
    if (px < 1 || px >= this.world.width - 1 || py >= this.world.height - 1) return true;
    if (py < 1) return false;
    const m = this.world.getCell(px | 0, py | 0);
    const st = this.world.registry.state[m];
    return st === STATE.SOLID || st === STATE.POWDER;
  }

  _hitsTerrain(cx, feetY) {
    const x0 = Math.floor(cx - this.w * 0.5);
    const x1 = Math.floor(cx + this.w * 0.5 - 0.01);
    const y0 = Math.floor(feetY - this.h);
    const y1 = Math.floor(feetY - 0.01);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (this._isSolidAt(x, y)) return true;
      }
    }
    return false;
  }

  /**
   * Unified InputFrame:
   * { moveX: -1..1, jump: bool, aimX: number, aimY: number, aimActive: bool, cast: bool, rateScale: 0.22..1 }
   */
  step(dt, input) {
    if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt);
    if (this.lastAttackerTimer > 0) {
      this.lastAttackerTimer -= dt;
      if (this.lastAttackerTimer <= 0) this.lastAttacker = null;
    }
    if (this.dead) {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) this.respawn();
      return;
    }

    const moveX = Math.max(-1, Math.min(1, input.moveX || 0));
    const speedMult = this.shock > 25 ? 0.65 : (this.oiled > 25 ? 1.15 : 1.0);
    const targetVx = moveX * this.moveSpeed * speedMult;
    this.vx += (targetVx - this.vx) * Math.min(1, dt * (this.oiled > 25 ? 7 : 14));
    if (Math.abs(moveX) > 0.1) this.facing = moveX > 0 ? 1 : -1;

    // Aiming from unified InputFrame
    if (input.aimActive && (input.aimX !== 0 || input.aimY !== 0)) {
      this.aimAngle = Math.atan2(input.aimY, input.aimX);
      this.facing = Math.cos(this.aimAngle) >= 0 ? 1 : -1;
    }

    // Jump, levitation, or infinite flight mode (hover indefinitely without falling)
    if (this.infiniteFly) {
      this.levitation = this.maxLevitation;
      const moveY = (input.jump ? -1 : 0) + Math.max(0, Math.min(1, input.moveY || 0));
      const targetVy = moveY * this.moveSpeed;
      this.vy += (targetVy - this.vy) * Math.min(1, dt * 12);
      this.grounded = false;
    } else {
      if (input.jump) {
        if (this.grounded) {
          this.vy = -this.jumpSpeed;
          this.grounded = false;
        } else if (this.levitation > 0) {
          this.vy = Math.max(-105, this.vy - 520 * dt);
          this.levitation = Math.max(0, this.levitation - 65 * dt);
        }
      } else if (this.grounded) {
        this.levitation = Math.min(this.maxLevitation, this.levitation + 85 * dt);
      }

      // Gravity
      this.vy = Math.min(240, this.vy + this.gravity * dt);
    }

    // Horizontal move with 1–2px step-up over Sand slopes
    const nextX = this.x + this.vx * dt;
    if (!this._hitsTerrain(nextX, this.y)) {
      this.x = nextX;
    } else if (!this._hitsTerrain(nextX, this.y - 1)) {
      this.x = nextX;
      this.y -= 1;
    } else if (!this._hitsTerrain(nextX, this.y - 2)) {
      this.x = nextX;
      this.y -= 2;
    } else {
      this.vx = 0;
    }

    // Vertical move
    const nextY = this.y + this.vy * dt;
    if (!this._hitsTerrain(this.x, nextY)) {
      this.y = nextY;
      this.grounded = false;
    } else {
      if (this.vy > 0) this.grounded = true;
      this.vy = 0;
    }

    // Clamp to world bounds
    this.x = Math.max(8, Math.min(this.world.width - 9, this.x));
    this.y = Math.max(this.h + 1, Math.min(this.world.height - 8, this.y));

    // Environmental coatings (wet / oiled / acid / shock / burn) & gentle liquid displacement
    const reg = this.world.registry;
    const waterId = reg.slugToId.water;
    const oilId = reg.slugToId.oil;
    const fireId = reg.slugToId.fire;
    const steamId = reg.slugToId.steam;
    const acidId = reg.slugToId.acid;
    const elecId = reg.slugToId.electricity;

    let inWater = false;
    let inOil = false;
    let inFire = false;
    let inSteam = false;
    let inAcid = false;
    let inShock = false;
    let waterAcidMix = 0;

    const x0 = Math.floor(this.x - this.w * 0.5);
    const x1 = Math.floor(this.x + this.w * 0.5);
    const y0 = Math.floor(this.y - this.h);
    const y1 = Math.floor(this.y);
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        if (!this.world.inBounds(px, py)) continue;
        const idx = py * this.world.width + px;
        const m = this.world.mat[idx];
        if (this.world.charge[idx] >= 32) inShock = true;
        if (m === waterId) {
          inWater = true;
          if (this.world.mixAcid[idx] > waterAcidMix) waterAcidMix = this.world.mixAcid[idx];
          const pushX = px + (this.vx >= 0 ? 2 : -2);
          if (Math.abs(this.vx) > 20 && this.world.inBounds(pushX, py - 1) && this.world.getCell(pushX, py - 1) === 0) {
            this.world.setCell(px, py, 0);
            this.world.setCell(pushX, py - 1, waterId);
          }
        } else if (m === oilId) {
          inOil = true;
        } else if (m === fireId) {
          inFire = true;
        } else if (m === steamId) {
          inSteam = true;
        } else if (m === acidId) {
          inAcid = true;
        } else if (m === elecId) {
          inShock = true;
        }
      }
    }

    // Coating updates & decays
    if (inWater) {
      this.wet = Math.min(100, this.wet + 140 * dt);
      this.oiled = Math.max(0, this.oiled - 40 * dt);
      this.burn = Math.max(0, this.burn - 180 * dt);
      this.acid = Math.max(0, this.acid - 30 * dt);
      if (waterAcidMix > 40) {
        this.acid = Math.min(100, this.acid + (waterAcidMix / 255) * 35 * dt);
      }
    } else {
      this.wet = Math.max(0, this.wet - 12 * dt);
    }
    if (inOil) {
      this.oiled = Math.min(100, this.oiled + 140 * dt);
    } else {
      this.oiled = Math.max(0, this.oiled - 8 * dt);
    }
    if (inAcid) {
      this.acid = Math.min(100, this.acid + 120 * dt);
    } else {
      this.acid = Math.max(0, this.acid - 14 * dt);
    }
    if (inShock) {
      this.shock = Math.min(100, this.shock + 180 * dt);
    } else {
      this.shock = Math.max(0, this.shock - 75 * dt);
    }
    if (inFire) {
      if (this.wet < 18) this.burn = Math.min(100, this.burn + (this.oiled > 20 ? 220 : 120) * dt);
      else this.wet = Math.max(0, this.wet - 40 * dt);
    } else {
      this.burn = Math.max(0, this.burn - 28 * dt);
    }

    // Hazard & coating DoT damage
    if (inFire) {
      const mult = this.oiled > 20 ? 1.85 : (this.wet > 20 ? 0.35 : 1.0);
      this.takeDamage(26 * mult * dt);
    } else if (this.burn > 20) {
      this.takeDamage(9 * (this.oiled > 20 ? 1.5 : 1.0) * dt);
    } else if (inSteam) {
      this.takeDamage(5 * dt);
    }

    if (inAcid) {
      this.takeDamage(22 * dt);
    } else if (this.acid > 20) {
      this.takeDamage(6.5 * dt);
    }

    if (inShock) {
      const wetMult = this.wet > 15 ? 1.9 : 1.0;
      this.takeDamage(20 * wetMult * dt);
    }
  }

  getMuzzle() {
    const cy = this.y - this.h * 0.6;
    return {
      x: this.x + Math.cos(this.aimAngle) * 7,
      y: cy + Math.sin(this.aimAngle) * 7,
    };
  }
}
