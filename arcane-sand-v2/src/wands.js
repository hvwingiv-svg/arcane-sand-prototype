/**
 * Phase 4 — Unified Noita-Style 3–5 Slot Non-Shuffle Spell Stack for Arcane Sand v2.
 * Evaluates slots strictly left-to-right:
 *   Projectile | Modifier | Multicast | Trigger
 * Emits real physical element pixel streams into SandWorld (no fake sprites).
 */

import { STATE } from './registry.js';

export const SPELL_CARDS = Object.freeze({
  water_jet: { id: 'water_jet', name: 'Water Jet', kind: 'projectile', element: 'water', mana: 4, delay: 0.09, speed: 225, gravity: 250, count: 4, color: '#2e9bf0', tag: 'PROJ' },
  fire_bolt: { id: 'fire_bolt', name: 'Fire Bolt', kind: 'projectile', element: 'fire', mana: 5, delay: 0.10, speed: 245, gravity: -20, count: 4, color: '#ff7a18', tag: 'PROJ' },
  sand_stream: { id: 'sand_stream', name: 'Sand Stream', kind: 'projectile', element: 'sand', mana: 3, delay: 0.08, speed: 215, gravity: 290, count: 4, color: '#d9a84e', tag: 'PROJ' },
  oil_flask: { id: 'oil_flask', name: 'Oil Spray', kind: 'projectile', element: 'oil', mana: 4, delay: 0.11, speed: 210, gravity: 265, count: 4, color: '#8f623d', tag: 'PROJ' },
  double_cast: { id: 'double_cast', name: 'Double Cast', kind: 'multicast', count: 2, mana: 6, delay: 0.04, color: '#a78bfa', tag: 'MULTI' },
  speed_up: { id: 'speed_up', name: 'Speed Up', kind: 'modifier', mod: 'speed', mana: 3, delay: -0.02, color: '#38bdf8', tag: 'MOD' },
  fire_trail: { id: 'fire_trail', name: 'Fire Trail', kind: 'modifier', mod: 'fireTrail', mana: 5, delay: 0.02, color: '#fb923c', tag: 'MOD' },
  trigger: { id: 'trigger', name: 'Trigger', kind: 'trigger', mana: 6, delay: 0.04, color: '#facc15', tag: 'TRIG' },
});

export const SPELL_LIST = Object.values(SPELL_CARDS);

export class SpellStackWand {
  constructor(world, capacity = 5) {
    this.world = world;
    this.capacity = Math.max(3, Math.min(5, capacity));
    // Default 5-slot non-shuffle starter stack
    this.slots = ['speed_up', 'water_jet', 'fire_trail', 'trigger', 'fire_bolt'].slice(0, this.capacity);
    this.cursor = 0;
    this.cooldown = 0;
    this.rechargeTime = 0.22;
    this.manaMax = 100;
    this.mana = 100;
    this.manaRegen = 42;
    this.particles = [];
    this.originX = Math.round(world.width * 0.5);
    this.originY = Math.round(world.height * 0.34);
    this.aimAngle = 0;
  }

  setOrigin(x, y) {
    this.originX = x;
    this.originY = y;
  }

  swapSlots(a, b) {
    if (a < 0 || b < 0 || a >= this.slots.length || b >= this.slots.length || a === b) return;
    const tmp = this.slots[a];
    this.slots[a] = this.slots[b];
    this.slots[b] = tmp;
    this.cursor = 0;
  }

  setSlot(index, spellId) {
    if (index < 0 || index >= this.slots.length || !SPELL_CARDS[spellId]) return;
    this.slots[index] = spellId;
    this.cursor = 0;
  }

  /**
   * Evaluates left-to-right non-shuffle stack for one cast pull.
   */
  evaluateCast() {
    let remaining = 1;
    let totalMana = 0;
    let totalDelay = 0;
    let pendingTrigger = false;
    const mods = { speedMul: 1, fireTrail: false };
    const actions = [];
    let wrapped = false;
    let guard = 0;

    while (remaining > 0 && guard < this.slots.length * 2 + 1) {
      guard++;
      if (this.cursor >= this.slots.length) {
        this.cursor = 0;
        wrapped = true;
        if (actions.length > 0) break;
      }
      const id = this.slots[this.cursor++];
      const card = SPELL_CARDS[id];
      if (!card) continue;

      if (totalMana + card.mana > this.mana && actions.length === 0) {
        this.cursor = Math.max(0, this.cursor - 1);
        return null;
      }
      if (totalMana + card.mana > this.mana) break;

      totalMana += card.mana;
      totalDelay += card.delay || 0;

      if (card.kind === 'multicast') {
        remaining += card.count - 1;
      } else if (card.kind === 'modifier') {
        if (card.mod === 'speed') mods.speedMul *= 1.45;
        if (card.mod === 'fireTrail') mods.fireTrail = true;
      } else if (card.kind === 'trigger') {
        pendingTrigger = true;
      } else if (card.kind === 'projectile') {
        if (pendingTrigger && actions.length > 0) {
          actions[actions.length - 1].payload = card;
          pendingTrigger = false;
        } else {
          actions.push({ card, mods: { ...mods }, payload: null });
          mods.speedMul = 1;
          mods.fireTrail = false;
          if (!pendingTrigger) remaining--;
        }
      }
    }

    if (this.cursor >= this.slots.length) {
      this.cursor = 0;
      wrapped = true;
    }
    if (actions.length === 0) return null;

    this.mana = Math.max(0, this.mana - totalMana);
    this.cooldown = Math.max(0.05, wrapped ? Math.max(totalDelay, this.rechargeTime) : totalDelay);
    return { actions, wrapped, totalMana };
  }

  _spawnAction(card, x, y, angle, mods, payload = null) {
    const matId = this.world.registry.slugToId[card.element];
    if (matId === undefined) return;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (let k = 0; k < card.count; k++) {
      const jitter = ((this.world.rand() & 0xffff) / 65536 - 0.5) * 0.1;
      const spd = card.speed * mods.speedMul * (0.9 + (k / Math.max(1, card.count)) * 0.22);
      this.particles.push({
        x: x + cos * (2 + k * 1.4),
        y: y + sin * (2 + k * 1.4),
        vx: Math.cos(angle + jitter) * spd,
        vy: Math.sin(angle + jitter) * spd,
        gravity: card.gravity,
        life: 1.0,
        matId,
        fireTrail: mods.fireTrail,
        payload: k === 0 ? payload : null,
      });
    }
  }

  tryCast(rateScale = 1.0) {
    if (this.cooldown > 0) return false;
    const res = this.evaluateCast();
    if (!res) return false;

    const clamped = Math.max(0.22, Math.min(1.0, rateScale));
    this.cooldown = this.cooldown / clamped;

    for (const act of res.actions) {
      this._spawnAction(act.card, this.originX, this.originY, this.aimAngle, act.mods, act.payload);
    }
    return true;
  }

  step(dt, targets = []) {
    this.mana = Math.min(this.manaMax, this.mana + this.manaRegen * dt);
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);

    const w = this.world;
    const reg = w.registry;
    const fireId = reg.slugToId.fire;
    const sandId = reg.slugToId.sand;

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

      if (p.fireTrail && fireId !== undefined && (this.world.rand() & 7) === 0 && w.getCell(ix, iy) === 0) {
        w.setCell(ix, iy, fireId);
      }

      // Direct hit check against opposing Wizard target(s)
      let hitTarget = false;
      for (let t = 0; t < targets.length; t++) {
        const tgt = targets[t];
        if (!tgt || tgt.dead) continue;
        if (
          nx >= tgt.x - tgt.w * 0.65 &&
          nx <= tgt.x + tgt.w * 0.65 &&
          ny >= tgt.y - tgt.h &&
          ny <= tgt.y
        ) {
          const baseDmg = p.matId === fireId ? 6.5 : (p.matId === sandId ? 4.5 : 3.2);
          tgt.takeDamage(baseDmg);
          tgt.vx += Math.sign(p.vx || 1) * 16;
          tgt.vy -= 12;
          if (w.getCell(ix, iy) === 0) w.setCell(ix, iy, p.matId);
          if (p.payload) {
            this._spawnAction(p.payload, ix, Math.max(2, iy - 2), -Math.PI * 0.5, { speedMul: 0.65, fireTrail: false }, null);
          }
          this.particles.splice(i, 1);
          hitTarget = true;
          break;
        }
      }
      if (hitTarget) continue;

      const hitMat = w.getCell(ix, iy);
      const hitState = reg.state[hitMat];
      if (hitMat !== 0 && hitState !== STATE.GAS) {
        const px = Math.floor(p.x);
        const py = Math.floor(p.y);
        if (w.inBounds(px, py) && w.getCell(px, py) === 0) w.setCell(px, py, p.matId);
        else if (w.inBounds(ix, iy - 1) && w.getCell(ix, iy - 1) === 0) w.setCell(ix, iy - 1, p.matId);
        else w.setCell(ix, iy, p.matId);

        if (p.payload) {
          this._spawnAction(p.payload, px, Math.max(2, py - 2), -Math.PI * 0.5, { speedMul: 0.65, fireTrail: false }, null);
        }
        this.particles.splice(i, 1);
        continue;
      }

      p.x = nx;
      p.y = ny;

      if (p.life < 0.08 && w.getCell(ix, iy) === 0) {
        w.setCell(ix, iy, p.matId);
        this.particles.splice(i, 1);
      }
    }
  }
}
