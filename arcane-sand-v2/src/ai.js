/**
 * AI Rival Controller for Arcane Sand v2.
 * Produces the exact same unified `InputFrame` used by desktop & touch controls,
 * driving a second `Wizard` + `SpellStackWand` with zero unfair shortcuts.
 */

import { STATE } from './registry.js';

export class WizardAI {
  constructor() {
    this.strafeDir = -1;
    this.strafeTimer = 1.6;
    this.burstTimer = 0.7;
    this.burstOn = true;
    this.jumpHold = 0;
  }

  _hasFireNear(world, x, y) {
    const fireId = world.registry.slugToId.fire;
    if (fireId === undefined) return false;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    for (let dy = -6; dy <= 4; dy += 2) {
      for (let dx = -8; dx <= 8; dx += 4) {
        if (world.getCell(cx + dx, cy + dy) === fireId) return true;
      }
    }
    return false;
  }

  _isBlockedAhead(world, x, y, dir) {
    const reg = world.registry;
    const tx = Math.floor(x + dir * 7);
    const ty = Math.floor(y - 6);
    if (!world.inBounds(tx, ty)) return true;
    const st = reg.state[world.getCell(tx, ty)];
    return st === STATE.SOLID || st === STATE.POWDER;
  }

  update(dt, aiWizard, targetWizard, world) {
    if (!aiWizard || aiWizard.dead || !targetWizard || targetWizard.dead) {
      return {
        moveX: 0,
        jump: false,
        aimX: aiWizard ? aiWizard.facing : -1,
        aimY: 0,
        aimActive: false,
        cast: false,
        rateScale: 0,
      };
    }

    const dx = targetWizard.x - aiWizard.x;
    const dy = (targetWizard.y - targetWizard.h * 0.6) - (aiWizard.y - aiWizard.h * 0.6);
    const dist = Math.hypot(dx, dy);

    // Periodic strafe/reposition timer
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeTimer = 1.1 + (world.rand() & 1023) / 1024 * 1.4;
      this.strafeDir = (world.rand() & 1) === 0 ? -1 : 1;
    }

    // Dueling distance spacing
    let moveX = 0;
    if (dist > 145) {
      moveX = dx > 0 ? 0.9 : -0.9;
    } else if (dist < 62) {
      moveX = dx > 0 ? -0.85 : 0.85;
    } else {
      moveX = this.strafeDir * 0.45;
    }

    // Step away from immediate Fire hazards
    const fireNear = this._hasFireNear(world, aiWizard.x, aiWizard.y);
    if (fireNear) {
      moveX = dx > 0 ? -0.95 : 0.95;
      this.jumpHold = Math.max(this.jumpHold, 0.35);
    }

    // Jump/levitate over walls or when target is significantly higher
    if (this.jumpHold > 0) this.jumpHold = Math.max(0, this.jumpHold - dt);
    const blocked = Math.abs(moveX) > 0.2 && this._isBlockedAhead(world, aiWizard.x, aiWizard.y, Math.sign(moveX));
    const wantUp = blocked || (dy < -28 && aiWizard.levitation > 20) || this.jumpHold > 0;
    if (blocked && this.jumpHold <= 0) this.jumpHold = 0.28;

    // Slight target lead for realistic aiming
    const leadT = Math.min(0.45, dist / 240);
    const aimX = dx + targetWizard.vx * leadT;
    const aimY = dy + targetWizard.vy * leadT * 0.4;

    // Burst fire cadence using proportional rateScale (0.45..1.0)
    this.burstTimer -= dt;
    if (this.burstTimer <= 0) {
      this.burstOn = !this.burstOn;
      this.burstTimer = this.burstOn
        ? 0.55 + (world.rand() & 511) / 512 * 0.65
        : 0.35 + (world.rand() & 511) / 512 * 0.45;
    }

    const inRange = dist < 240;
    const shouldCast = inRange && (this.burstOn || (fireNear && dist < 130));
    const rateScale = dist < 110 ? 0.95 : (dist < 175 ? 0.72 : 0.48);

    return {
      moveX,
      jump: wantUp,
      aimX,
      aimY,
      aimActive: true,
      cast: shouldCast,
      rateScale,
    };
  }
}
