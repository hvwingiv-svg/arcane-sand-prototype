/**
 * AI Rival Controller for Arcane Sand v2.
 * Produces the exact same unified `InputFrame` used by desktop & touch controls,
 * driving a second `Wizard` + `SpellStackWand` with full parity.
 * Respects mana/recharge discipline and avoids Fire & Acid hazards.
 */

import { STATE } from './registry.js';

export class WizardAI {
  constructor() {
    this.strafeDir = -1;
    this.strafeTimer = 1.6;
    this.burstTimer = 0.65;
    this.burstOn = true;
    this.jumpHold = 0;
  }

  _hasHazardNear(world, x, y) {
    const fireId = world.registry.slugToId.fire;
    const acidId = world.registry.slugToId.acid;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    for (let dy = -6; dy <= 4; dy += 2) {
      for (let dx = -8; dx <= 8; dx += 4) {
        const m = world.getCell(cx + dx, cy + dy);
        if (m === fireId || m === acidId) return true;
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

  update(dt, aiWizard, targetWizard, world, aiWand = null) {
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
      this.strafeTimer = 1.0 + (world.rand() & 1023) / 1024 * 1.4;
      this.strafeDir = (world.rand() & 1) === 0 ? -1 : 1;
    }

    // Dueling distance spacing (retreat slightly while wand recharges/low mana)
    const lowMana = aiWand && (aiWand.recharging || aiWand.mana < 22);
    let moveX = 0;
    if (lowMana && dist < 130) {
      moveX = dx > 0 ? -0.85 : 0.85;
    } else if (dist > 145) {
      moveX = dx > 0 ? 0.9 : -0.9;
    } else if (dist < 68) {
      moveX = dx > 0 ? -0.85 : 0.85;
    } else {
      moveX = this.strafeDir * 0.45;
    }

    // Avoid immediate Fire & Acid hazards
    const hazardNear = this._hasHazardNear(world, aiWizard.x, aiWizard.y);
    if (hazardNear) {
      moveX = dx > 0 ? -0.95 : 0.95;
      this.jumpHold = Math.max(this.jumpHold, 0.35);
    }

    // Jump/levitate over walls or when target is higher
    if (this.jumpHold > 0) this.jumpHold = Math.max(0, this.jumpHold - dt);
    const blocked = Math.abs(moveX) > 0.2 && this._isBlockedAhead(world, aiWizard.x, aiWizard.y, Math.sign(moveX));
    const wantUp = blocked || (dy < -28 && aiWizard.levitation > 20) || this.jumpHold > 0;
    if (blocked && this.jumpHold <= 0) this.jumpHold = 0.28;

    // Slight predictive lead aiming for intentional 2-step combos
    const leadT = Math.min(0.42, dist / 250);
    const aimX = dx + targetWizard.vx * leadT;
    const aimY = dy + targetWizard.vy * leadT * 0.38;

    // Precision burst-fire cadence respecting wand mana pool
    this.burstTimer -= dt;
    if (this.burstTimer <= 0) {
      this.burstOn = !this.burstOn;
      this.burstTimer = this.burstOn
        ? 0.42 + (world.rand() & 511) / 512 * 0.55
        : 0.45 + (world.rand() & 511) / 512 * 0.50;
    }

    const canCast = !aiWand || (!aiWand.recharging && aiWand.mana >= 16);
    const inRange = dist < 245;
    const shouldCast = canCast && inRange && (this.burstOn || (hazardNear && dist < 130));
    const rateScale = dist < 105 ? 0.95 : (dist < 175 ? 0.72 : 0.52);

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
