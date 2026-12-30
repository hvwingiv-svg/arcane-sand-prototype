/**
 * Phase 3 — Minimal Single-Spell Vertical Slice for Arcane Sand v2.
 * Strict Sequential Gating:
 * - ONE clean spell emitter (`castSpellStream`) depositing real physical pixels
 *   directly into the SoA SandWorld (no fake circular sprites, no dual wand systems).
 * - Cooldown-gated with optional `rateScale` (0.22..1.0) ready for Phase 4's
 *   Noita-style 3–5 slot spell stack and touch aim stick.
 */

import { STATE } from './registry.js';

export const SPELL_DEFAULTS = Object.freeze({
  water_jet: {
    id: 'water_jet',
    name: 'Water Jet',
    elementSlug: 'water',
    cooldown: 0.08,   // seconds at full fire rate (100%)
    speed: 220,       // px/sec initial velocity
    streamCount: 5,   // real pixels injected per cast along the jet segment
    spread: 1.0,      // pixel radius around nozzle
    gravity: 260,     // px/sec^2 ballistic arc
    maxLife: 1.1,     // seconds before expiring
  },
  fire_bolt: {
    id: 'fire_bolt',
    name: 'Fire Jet',
    elementSlug: 'fire',
    cooldown: 0.09,
    speed: 240,
    streamCount: 4,
    spread: 1.0,
    gravity: -25,     // slight buoyancy for flame stream
    maxLife: 0.75,
  },
});

export class SingleSpellSystem {
  constructor(world) {
    this.world = world;
    this.activeSpellId = 'water_jet';
    this.cooldown = 0;
    this.particles = []; // lightweight in-flight droplets that deposit real world pixels on impact/step
    this.originX = Math.round(world.width * 0.5);
    this.originY = Math.round(world.height * 0.34);
    this.aimAngle = Math.PI * 0.28;
    this.castingCount = 0;
  }

  getActiveSpell() {
    return SPELL_DEFAULTS[this.activeSpellId] || SPELL_DEFAULTS.water_jet;
  }

  setSpell(id) {
    if (SPELL_DEFAULTS[id]) this.activeSpellId = id;
  }

  setOrigin(x, y) {
    this.originX = Math.max(4, Math.min(this.world.width - 5, x));
    this.originY = Math.max(4, Math.min(this.world.height - 5, y));
  }

  aimAt(targetX, targetY) {
    this.aimAngle = Math.atan2(targetY - this.originY, targetX - this.originX);
  }

  tryCast(rateScale = 1.0) {
    if (this.cooldown > 0) return false;
    const spec = this.getActiveSpell();
    const matId = this.world.registry.slugToId[spec.elementSlug];
    if (matId === undefined) return false;

    const clampedRate = Math.max(0.22, Math.min(1.0, rateScale));
    this.cooldown = spec.cooldown / clampedRate;
    this.castingCount++;

    const cos = Math.cos(this.aimAngle);
    const sin = Math.sin(this.aimAngle);

    for (let k = 0; k < spec.streamCount; k++) {
      const jitter = (this.world.randFloat ? this.world.randFloat() : (this.world.rand() & 0xffff) / 65536) - 0.5;
      const spreadAngle = this.aimAngle + jitter * 0.09;
      const speedVar = spec.speed * (0.9 + (k / Math.max(1, spec.streamCount)) * 0.22);
      const sx = this.originX + cos * (4 + k * 1.4);
      const sy = this.originY + sin * (4 + k * 1.4);
      this.particles.push({
        x: sx,
        y: sy,
        vx: Math.cos(spreadAngle) * speedVar,
        vy: Math.sin(spreadAngle) * speedVar,
        gravity: spec.gravity,
        life: spec.maxLife,
        matId,
      });
    }
    return true;
  }

  step(dt) {
    if (this.cooldown > 0) {
      this.cooldown = Math.max(0, this.cooldown - dt);
    }
    const w = this.world;
    const reg = w.registry;

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }

      p.vy += p.gravity * dt;
      const nx = p.x + p.vx * dt;
      const ny = p.y + p.vy * dt;
      const ix = Math.floor(nx);
      const iy = Math.floor(ny);

      if (!w.inBounds(ix, iy)) {
        this.particles.splice(i, 1);
        continue;
      }

      const hitMat = w.getCell(ix, iy);
      const hitState = reg.state[hitMat];
      if (hitMat !== 0 && hitState !== STATE.GAS) {
        // Deposit right in front of the surface we hit so pixels interact physically
        const px = Math.floor(p.x);
        const py = Math.floor(p.y);
        if (w.inBounds(px, py) && w.getCell(px, py) === 0) {
          w.setCell(px, py, p.matId);
        } else if (w.inBounds(ix, iy - 1) && w.getCell(ix, iy - 1) === 0) {
          w.setCell(ix, iy - 1, p.matId);
        } else {
          w.setCell(ix, iy, p.matId);
        }
        this.particles.splice(i, 1);
        continue;
      }

      p.x = nx;
      p.y = ny;

      // Also deposit trailing element pixel when stream settles near bottom of arc
      if (p.life < 0.08 && w.getCell(ix, iy) === 0) {
        w.setCell(ix, iy, p.matId);
        this.particles.splice(i, 1);
      }
    }
  }
}
