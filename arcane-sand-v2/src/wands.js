/**
 * Phase 4 & 7 — Unified Noita-Style 5-Slot Non-Shuffle Spell Stack for Arcane Sand v2.
 * - Precision mana pool + cast delay + recharge cycle
 * - All 11 core materials available as castable spell cards + modifiers/multicast/trigger
 * - Emits real physical element pixel streams into SandWorld (zero fake sprites)
 * - Direct hit coating chemistry & tight ~14px conductive Electricity arc jumps
 */

import { STATE } from './registry.js';

export const SPELL_CARDS = Object.freeze({
  // All 11 materials as castable spells
  water_jet:    { id: 'water_jet',    name: 'Water Jet',   kind: 'projectile', element: 'water',       mana: 10, delay: 0.16, speed: 235, gravity: 245, count: 4, color: '#2e9bf0', tag: 'PROJ' },
  oil_flask:    { id: 'oil_flask',    name: 'Oil Spray',   kind: 'projectile', element: 'oil',         mana: 10, delay: 0.18, speed: 215, gravity: 260, count: 4, color: '#8f623d', tag: 'PROJ' },
  fire_bolt:    { id: 'fire_bolt',    name: 'Fire Bolt',   kind: 'projectile', element: 'fire',        mana: 12, delay: 0.18, speed: 255, gravity: -18, count: 4, color: '#ff7a18', tag: 'PROJ' },
  acid_stream:  { id: 'acid_stream',  name: 'Acid Jet',    kind: 'projectile', element: 'acid',        mana: 14, delay: 0.20, speed: 230, gravity: 240, count: 4, color: '#4ade80', tag: 'PROJ' },
  spark_arc:    { id: 'spark_arc',    name: 'Spark Arc',   kind: 'projectile', element: 'electricity', mana: 15, delay: 0.22, speed: 300, gravity: 0,   count: 3, color: '#fde047', tag: 'PROJ' },
  sand_stream:  { id: 'sand_stream',  name: 'Sand Shot',   kind: 'projectile', element: 'sand',        mana: 8,  delay: 0.14, speed: 225, gravity: 290, count: 4, color: '#d9a84e', tag: 'PROJ' },
  steam_jet:    { id: 'steam_jet',    name: 'Steam Jet',   kind: 'projectile', element: 'steam',       mana: 8,  delay: 0.15, speed: 210, gravity: -32, count: 4, color: '#cbd5e1', tag: 'PROJ' },
  smoke_puff:   { id: 'smoke_puff',   name: 'Smoke Puff',  kind: 'projectile', element: 'smoke',       mana: 7,  delay: 0.16, speed: 175, gravity: -16, count: 5, color: '#6b7280', tag: 'PROJ' },
  stone_shot:   { id: 'stone_shot',   name: 'Stone Shot',  kind: 'projectile', element: 'stone',       mana: 14, delay: 0.24, speed: 220, gravity: 310, count: 3, color: '#64748b', tag: 'PROJ' },
  wood_shard:   { id: 'wood_shard',   name: 'Wood Shard',  kind: 'projectile', element: 'wood',        mana: 10, delay: 0.18, speed: 225, gravity: 260, count: 3, color: '#a16207', tag: 'PROJ' },
  air_blast:    { id: 'air_blast',    name: 'Air Gust',    kind: 'projectile', element: 'air',         mana: 8,  delay: 0.16, speed: 290, gravity: 0,   count: 3, color: '#e2e8f0', tag: 'PROJ' },
  // Stack modifiers / multicast / trigger
  double_cast:  { id: 'double_cast',  name: 'Double Cast', kind: 'multicast',  count: 2,             mana: 10, delay: 0.06, color: '#a78bfa', tag: 'MULTI' },
  speed_up:     { id: 'speed_up',     name: 'Speed Up',    kind: 'modifier',   mod: 'speed',           mana: 5,  delay: -0.02, color: '#38bdf8', tag: 'MOD' },
  fire_trail:   { id: 'fire_trail',   name: 'Fire Trail',  kind: 'modifier',   mod: 'fireTrail',       mana: 8,  delay: 0.04, color: '#fb923c', tag: 'MOD' },
  trigger:      { id: 'trigger',      name: 'Trigger',     kind: 'trigger',                            mana: 8,  delay: 0.06, color: '#facc15', tag: 'TRIG' },
});

export const SPELL_LIST = Object.values(SPELL_CARDS);

export class SpellStackWand {
  constructor(world, capacity = 5) {
    this.world = world;
    this.capacity = Math.max(3, Math.min(5, capacity));
    // Default 5-slot non-shuffle starter stack tuned for 2-step elemental combos
    this.slots = ['speed_up', 'water_jet', 'fire_trail', 'trigger', 'spark_arc'].slice(0, this.capacity);
    this.cursor = 0;
    this.cooldown = 0;
    this.rechargeTime = 0.42;
    this.recharging = false;
    this.manaMax = 100;
    this.mana = 100;
    this.manaRegen = 24;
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
    this.recharging = false;
  }

  setSlot(index, spellId) {
    if (index < 0 || index >= this.slots.length || !SPELL_CARDS[spellId]) return;
    this.slots[index] = spellId;
    this.cursor = 0;
    this.recharging = false;
  }

  resetEconomy() {
    this.mana = this.manaMax;
    this.cooldown = 0;
    this.cursor = 0;
    this.recharging = false;
    this.particles.length = 0;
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
    this.recharging = wrapped;
    this.cooldown = Math.max(0.06, wrapped ? Math.max(totalDelay, this.rechargeTime) : totalDelay);
    return { actions, wrapped, totalMana };
  }

  _spawnAction(card, x, y, angle, mods, payload = null) {
    const matId = this.world.registry.slugToId[card.element];
    if (matId === undefined) return;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (let k = 0; k < card.count; k++) {
      // Tighter precision spread for intentional 2-step elemental combos
      const jitter = ((this.world.rand() & 0xffff) / 65536 - 0.5) * 0.055;
      const spd = card.speed * mods.speedMul * (0.94 + (k / Math.max(1, card.count)) * 0.14);
      this.particles.push({
        x: x + cos * (2 + k * 1.3),
        y: y + sin * (2 + k * 1.3),
        vx: Math.cos(angle + jitter) * spd,
        vy: Math.sin(angle + jitter) * spd,
        gravity: card.gravity,
        life: card.element === 'electricity' ? 0.55 : 1.0,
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

  step(dt, targets = [], owner = null) {
    this.mana = Math.min(this.manaMax, this.mana + this.manaRegen * dt);
    if (this.cooldown > 0) {
      this.cooldown = Math.max(0, this.cooldown - dt);
      if (this.cooldown <= 0) this.recharging = false;
    }

    const w = this.world;
    const reg = w.registry;
    const fireId = reg.slugToId.fire;
    const sandId = reg.slugToId.sand;
    const waterId = reg.slugToId.water;
    const oilId = reg.slugToId.oil;
    const acidId = reg.slugToId.acid;
    const elecId = reg.slugToId.electricity;
    const stoneId = reg.slugToId.stone;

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

      if (p.fireTrail && fireId !== undefined && (w.rand() & 7) === 0 && w.getCell(ix, iy) === 0) {
        w.setCell(ix, iy, fireId);
      }

      // Live electricity trail & tight ~14px arc snap into conductors or soaked targets
      if (p.matId === elecId) {
        w.emitArc(p.x, p.y, nx, ny, 0.08);
        const near = w.findNearbyConductor(ix, iy, 14);
        if (near && (w.rand() & 3) === 0) {
          w.emitArc(nx, ny, near.x, near.y, 0.12);
          w.electrify(near.x, near.y, 240, 1);
        }
        // Tight close-range graze onto wet/soaked opposing wizard (14px)
        for (let t = 0; t < targets.length; t++) {
          const tgt = targets[t];
          if (!tgt || tgt.dead || tgt.wet <= 15) continue;
          const dist = Math.hypot(tgt.x - nx, (tgt.y - tgt.h * 0.55) - ny);
          if (dist <= 14) {
            w.emitArc(nx, ny, tgt.x, tgt.y - tgt.h * 0.55, 0.14);
            tgt.shock = Math.min(100, (tgt.shock || 0) + 45);
            tgt.takeDamage(2.4, owner);
          }
        }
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
          let baseDmg = 3.0;
          let knockX = 16;
          let knockY = -12;
          if (p.matId === 0) {
            // Air gust: low damage, strong knockback shove
            baseDmg = 1.0;
            knockX = 72;
            knockY = -36;
          } else if (p.matId === fireId) {
            const mult = tgt.oiled > 20 ? 1.85 : (tgt.wet > 20 ? 0.35 : 1.0);
            baseDmg = 6.5 * mult;
            if (tgt.wet < 15) tgt.burn = Math.min(100, (tgt.burn || 0) + 42);
          } else if (p.matId === acidId) {
            baseDmg = 6.0;
            tgt.acid = Math.min(100, (tgt.acid || 0) + 48);
          } else if (p.matId === elecId) {
            const wetMult = tgt.wet > 15 ? 1.9 : 1.0;
            baseDmg = 5.5 * wetMult;
            tgt.shock = Math.min(100, (tgt.shock || 0) + 60);
          } else if (p.matId === stoneId) {
            baseDmg = 5.2;
            knockX = 28;
          } else if (p.matId === sandId) {
            baseDmg = 4.2;
          } else if (p.matId === waterId) {
            tgt.wet = Math.min(100, tgt.wet + 42);
            tgt.burn = Math.max(0, (tgt.burn || 0) - 50);
          } else if (p.matId === oilId) {
            tgt.oiled = Math.min(100, tgt.oiled + 48);
          }

          tgt.takeDamage(baseDmg, owner);
          tgt.vx += Math.sign(p.vx || 1) * knockX;
          tgt.vy += knockY;
          if (p.matId !== 0 && w.getCell(ix, iy) === 0) w.setCell(ix, iy, p.matId);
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
        if (p.matId === elecId) {
          w.electrify(ix, iy, 255, 2);
          w.setCell(ix, iy, elecId);
        } else if (p.matId === 0) {
          // Air Gust carves a tiny pocket in loose powder/smoke (never breaks outer walls)
          if (hitState === STATE.POWDER) w.setCell(ix, iy, 0);
        } else {
          const px = Math.floor(p.x);
          const py = Math.floor(p.y);
          if (w.inBounds(px, py) && w.getCell(px, py) === 0) w.setCell(px, py, p.matId);
          else if (w.inBounds(ix, iy - 1) && w.getCell(ix, iy - 1) === 0) w.setCell(ix, iy - 1, p.matId);
          else if (p.matId !== stoneId || !w._isOuterWall(ix, iy)) w.setCell(ix, iy, p.matId);
        }

        if (p.payload) {
          this._spawnAction(p.payload, Math.floor(p.x), Math.max(2, Math.floor(p.y) - 2), -Math.PI * 0.5, { speedMul: 0.65, fireTrail: false }, null);
        }
        this.particles.splice(i, 1);
        continue;
      }

      p.x = nx;
      p.y = ny;

      if (p.life < 0.08 && p.matId !== 0 && w.getCell(ix, iy) === 0) {
        w.setCell(ix, iy, p.matId);
        this.particles.splice(i, 1);
      }
    }
  }
}
