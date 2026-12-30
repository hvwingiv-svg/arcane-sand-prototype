/**
 * Symmetric AI Rival Wizard Controller for v1 (arcane-sand-prototype).
 * Outputs the exact same input snapshot shape as the local player
 * ({ left, right, jump, casting, mouseWorldX, mouseWorldY }) so the rival
 * fights using the identical Wizard class, physics, coatings, sticky strands,
 * levitation, starter wands, projectiles, damage, death, and respawn rules.
 */

import { MAT } from './materials.js';

export const RIVAL_PALETTE = {
  dark: '#5c1f24',
  main: '#9e333c',
  trim: '#f0b85b',
  eye: '#ff8a73',
  blip: '#ff5c4d',
};

export class RivalWizardAI {
  constructor() {
    this.strafeDir = -1;
    this.strafeTimer = 1.1;
    this.burstTimer = 0.45;
    this.firing = false;
    this.jumpHold = 0;
    this.wandSwapTimer = 4.5;
    this.lastX = 0;
    this.stuckTime = 0;
    this.input = {
      left: false,
      right: false,
      jump: false,
      casting: false,
      mouseWorldX: 0,
      mouseWorldY: 0,
    };
  }

  /**
   * Computes the next input frame for `rival` fighting `target`.
   */
  update(dt, rival, target, world) {
    const out = this.input;
    if (!rival || rival.dead || !target || target.dead) {
      out.left = false;
      out.right = false;
      out.jump = false;
      out.casting = false;
      return out;
    }

    const dx = target.x - rival.x;
    const dy = (target.y - target.h * 0.55) - (rival.y - rival.h * 0.55);
    const dist = Math.hypot(dx, dy);

    // 1. Rotate through the exact same wands deck periodically (or if active wand is dry)
    this.wandSwapTimer -= dt;
    const activeWand = rival.activeWand;
    const activeLowMana = activeWand && activeWand.mana < 14;
    if ((this.wandSwapTimer <= 0 || activeLowMana) && rival.wands && rival.wands.length > 1) {
      const nextIdx = (rival.activeWandIdx + 1) % rival.wands.length;
      if (rival.wands[nextIdx].mana >= 12 || !activeLowMana) {
        rival.activeWandIdx = nextIdx;
      }
      this.wandSwapTimer = 3.6 + Math.random() * 2.8;
    }

    // 2. Strafe / spacing decision (prefer medium dueling range 85–175 px)
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeTimer = 0.75 + Math.random() * 0.9;
      this.strafeDir = Math.random() < 0.5 ? -1 : 1;
    }

    let move = 0;
    if (dist > 175) {
      move = Math.sign(dx);
    } else if (dist < 78) {
      move = -Math.sign(dx || 1);
    } else {
      move = this.strafeDir;
    }

    // Detect being stuck horizontally against a ledge/wall
    if (Math.abs(rival.x - this.lastX) < 0.15 && Math.abs(move) > 0) {
      this.stuckTime += dt;
    } else {
      this.stuckTime = 0;
    }
    this.lastX = rival.x;

    // 3. Jump / levitate for ledges, stuck recovery, higher ground, or fire hazards
    let wantJump = false;
    if (world) {
      const aheadX = Math.floor(rival.x + Math.sign(move || dx || 1) * 10);
      const footY = Math.floor(rival.y - 3);
      const shinY = Math.floor(rival.y - 10);
      if (world.isSolid(aheadX, footY) || world.isSolid(aheadX, shinY)) {
        wantJump = true;
      }
      const underMat = world.getCell(Math.floor(rival.x), Math.floor(rival.y));
      const bodyMat = world.getCell(Math.floor(rival.x), Math.floor(rival.y - 6));
      if (underMat === MAT.FIRE || underMat === MAT.LAVA || underMat === MAT.ACID ||
          bodyMat === MAT.FIRE || bodyMat === MAT.LAVA || bodyMat === MAT.ACID) {
        wantJump = true;
      }
    }
    if (this.stuckTime > 0.35 || (dy < -36 && rival.levitation > 35)) {
      wantJump = true;
    }
    if (wantJump && this.jumpHold <= 0) {
      this.jumpHold = 0.24 + Math.random() * 0.18;
    }
    if (this.jumpHold > 0) {
      this.jumpHold -= dt;
    }

    // 4. Predictive lead aim toward target center
    const leadT = Math.min(0.45, dist / 300);
    const aimWorldX = target.x + (target.vx || 0) * leadT;
    const aimWorldY = (target.y - target.h * 0.55) + (target.vy || 0) * leadT * 0.45;

    // 5. Burst-fire cadence (challenging but fair, not relentless laser spam)
    this.burstTimer -= dt;
    if (this.burstTimer <= 0) {
      this.firing = !this.firing;
      this.burstTimer = this.firing
        ? (0.35 + Math.random() * 0.42)
        : (0.48 + Math.random() * 0.52);
    }

    out.left = move < -0.1;
    out.right = move > 0.1;
    out.jump = this.jumpHold > 0 && rival.levitation > 8;
    out.casting = this.firing && dist < 340;
    out.mouseWorldX = aimWorldX;
    out.mouseWorldY = aimWorldY;
    return out;
  }
}
