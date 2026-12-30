/**
 * Wizard & Spell Simulation (Multiplayer-Ready Architecture):
 * - Player entities live in a unified `wizards` registry keyed by `id`, driven by
 *   per-player input snapshots (`step(dt, inputOrInputMap)`), so future multiplayer
 *   can attach remote players without rewriting physics or spells.
 * - Selective & Gradual Terrain Destruction: combat & trap spells preserve stone cover;
 *   only Excavator, Crater Bomb, Acid Glob, and Tunnel Bore damage solid terrain
 *   against per-material hardness.
 * - Cohesive Ballistic Liquid Blobs & Kinetic Force Pulse shoves.
 */

import { MAT, STATE, MAT_STATE, MAT_CONDUCTIVE, MAT_STICKY, MAT_COLOR_R, MAT_COLOR_G, MAT_COLOR_B } from './materials.js';
import { SPELLS, getSpell, evaluateWandCast } from './wands.js';
import { PX_SEC_TO_FP, MAX_VX_FP, MAX_VY_FP } from './world.js';

function createCoatings() {
  return {
    oil: 0,       // 0..100 hydrophobic, slick, hyper-flammable
    water: 0,     // 0..100 fireproof, conductive
    fire: 0,      // 0..100 burning DoT
    acid: 0,      // 0..100 corrosive DoT
    shock: 0,     // 0..100 electrical stun/jolt visual
    shedTimer: 0, // visual droplet-shedding pulse when oiled in water
  };
}

const DEFAULT_PLAYER_PALETTE = {
  dark: '#1d4254',
  main: '#2c6078',
  trim: '#d9a441',
  eye: '#ffd26a',
  blip: '#ffffff',
};

export class Wizard {
  constructor(x, y, wands, opts = {}) {
    this.id = opts.id || 'player';
    this.name = opts.name || 'Wizard';
    this.isPlayer = opts.isPlayer !== undefined ? Boolean(opts.isPlayer) : true;
    this.palette = opts.palette || DEFAULT_PLAYER_PALETTE;

    this.x = x;
    this.y = y;
    this.spawn = opts.spawn ? { x: opts.spawn.x, y: opts.spawn.y } : { x, y };
    this.vx = 0;
    this.vy = 0;
    this.w = 11;
    this.h = 20;
    this.facing = 1;
    this.aimAngle = 0;
    this.grounded = false;

    this.hp = 100;
    this.maxHp = 100;
    this.levitation = 100;
    this.maxLevitation = 100;
    this.hurtFlash = 0;
    this.dead = false;
    this.respawnTimer = 0;

    this.lastAttackerId = null;
    this.lastAttackerTimer = 0;
    this.lastDamageCause = 'Environment';

    this.coatings = createCoatings();
    this.wands = wands;
    this.activeWandIdx = 0;
    this.walkPhase = 0;
    this.prevSubmerged = 0;
    this.splashCooldown = 0;
    this.stickyStrands = [];
  }

  get activeWand() {
    return this.wands[this.activeWandIdx];
  }
}

/**
 * Pixel-aware AABB movement with smooth slope climbing (up to 7px for high-res dunes/stone).
 */
function moveEntityWithPixels(entity, world, dt, gravity = 420) {
  entity.vy = Math.min(340, entity.vy + gravity * dt);

  const halfW = entity.w * 0.5;
  const collidesAt = (cx, cy) => {
    const x0 = Math.floor(cx - halfW);
    const x1 = Math.floor(cx + halfW);
    const y0 = Math.floor(cy - entity.h);
    const y1 = Math.floor(cy - 1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (world.isSolid(x, y)) return true;
      }
    }
    return false;
  };

  const dx = entity.vx * dt;
  const stepsX = Math.max(1, Math.ceil(Math.abs(dx)));
  const stepX = dx / stepsX;

  for (let s = 0; s < stepsX; s++) {
    const nextX = entity.x + stepX;
    if (!collidesAt(nextX, entity.y)) {
      entity.x = nextX;
    } else {
      let climbed = false;
      for (let up = 1; up <= 7; up++) {
        if (!collidesAt(nextX, entity.y - up)) {
          entity.x = nextX;
          entity.y -= up;
          climbed = true;
          break;
        }
      }
      if (!climbed) {
        entity.vx = 0;
        break;
      }
    }
  }

  const dy = entity.vy * dt;
  const stepsY = Math.max(1, Math.ceil(Math.abs(dy)));
  const stepY = dy / stepsY;
  entity.grounded = false;

  for (let s = 0; s < stepsY; s++) {
    const nextY = entity.y + stepY;
    if (!collidesAt(entity.x, nextY)) {
      entity.y = nextY;
    } else {
      if (stepY > 0) entity.grounded = true;
      entity.vy = 0;
      break;
    }
  }

  if (collidesAt(entity.x, entity.y)) {
    for (let up = 1; up <= 10; up++) {
      if (!collidesAt(entity.x, entity.y - up)) {
        entity.y -= up;
        break;
      }
    }
  }

  entity.x = Math.max(12, Math.min(world.width - 12, entity.x));
  entity.y = Math.max(24, Math.min(world.height - 10, entity.y));
}

/**
 * Samples pixel materials overlapping an entity to update its surface coatings
 * and apply elemental coating chemistry (hydrophobic oil, fire acceleration, wet shock).
 */
export function updateEntityCoatings(entity, world, dt, particles, statusEvents) {
  const c = entity.coatings;
  const halfW = Math.ceil(entity.w * 0.5) + 1;
  const x0 = Math.max(1, Math.floor(entity.x - halfW));
  const x1 = Math.min(world.width - 2, Math.floor(entity.x + halfW));
  const y0 = Math.max(1, Math.floor(entity.y - entity.h - 1));
  const y1 = Math.min(world.height - 2, Math.floor(entity.y));

  let waterCount = 0;
  let oilCount = 0;
  let fireCount = 0;
  let acidCount = 0;
  let lavaCount = 0;
  let slimeCount = 0;
  let chargedCount = 0;

  for (let y = y0; y <= y1; y++) {
    const rowOff = y * world.width;
    for (let x = x0; x <= x1; x++) {
      const i = rowOff + x;
      const m = world.mat[i];
      if (m === MAT.WATER) waterCount++;
      else if (m === MAT.OIL) oilCount++;
      else if (m === MAT.FIRE || m === MAT.EMBER) fireCount++;
      else if (m === MAT.ACID) acidCount++;
      else if (m === MAT.LAVA) lavaCount++;
      else if (m === MAT.SLIME) slimeCount++;
      if (world.charge[i] >= 8 || m === MAT.SPARK) chargedCount++;
    }
  }

  c.water = Math.max(0, c.water - 3.2 * dt);
  c.oil = Math.max(0, c.oil - 1.5 * dt);
  c.acid = Math.max(0, c.acid - 5.2 * dt);
  c.shock = Math.max(0, c.shock - 65 * dt);
  c.shedTimer = Math.max(0, c.shedTimer - dt);

  // 1. Oil Contact: coats entity thickly and displaces water
  if (oilCount >= 3) {
    c.oil = Math.min(100, c.oil + Math.min(60, oilCount * 4.5) * dt * 6);
    c.water = Math.max(0, c.water - 70 * dt);
  }

  // 2. Water Contact: HYDROPHOBIC OIL REPELLENCY!
  if (waterCount >= 3) {
    if (c.oil > 20) {
      c.water = Math.min(c.water, 8);
      c.oil = Math.max(0, c.oil - 4.0 * dt);
      c.shedTimer = 0.30;
      if (Math.random() < 0.55 && particles) {
        particles.push({
          x: entity.x + (Math.random() - 0.5) * entity.w,
          y: entity.y - Math.random() * entity.h,
          vx: (Math.random() - 0.5) * 68,
          vy: -20 - Math.random() * 32,
          life: 0.28,
          maxLife: 0.28,
          color: '#72cbff',
          size: 2.0,
        });
      }
    } else {
      c.water = Math.min(100, c.water + Math.min(64, waterCount * 5) * dt * 6);
      c.acid = Math.max(0, c.acid - 75 * dt);
    }

    if (c.fire > 0) {
      c.fire = Math.max(0, c.fire - 180 * dt);
      if (Math.random() < 0.65) {
        world.setCell(
          Math.floor(entity.x + (Math.random() - 0.5) * 10),
          Math.floor(entity.y - entity.h - 1),
          MAT.STEAM,
          65
        );
      }
    }
  }

  // 3. Acid Contact
  if (acidCount >= 3) {
    c.acid = Math.min(100, c.acid + Math.min(55, acidCount * 8) * dt);
  }

  // 4. Fire / Lava Contact (Oil accelerates fire explosively; Water absorbs heat as steam!)
  if (fireCount >= 1 || lavaCount >= 1) {
    if (c.water > 18 && lavaCount === 0) {
      c.water = Math.max(0, c.water - 55 * dt);
      if (Math.random() < 0.4) {
        world.setCell(Math.floor(entity.x), Math.floor(entity.y - entity.h), MAT.STEAM, 55);
      }
    } else if (c.oil > 15) {
      c.fire = 100;
      c.oil = Math.max(0, c.oil - 34 * dt);
      for (let k = 0; k < 3; k++) {
        world.setCell(
          Math.floor(entity.x + (Math.random() - 0.5) * 12),
          Math.floor(entity.y - Math.random() * entity.h),
          MAT.FIRE,
          40
        );
      }
      entity.lastDamageCause = 'Oil Inferno';
      if (statusEvents) statusEvents.oilIgnited = true;
    } else {
      c.fire = Math.min(100, c.fire + (lavaCount > 0 ? 180 : 65) * dt);
    }
  }

  // 5. Ongoing Burn Damage & Oil Fueling
  if (c.fire > 0) {
    if (c.water > 15) {
      c.fire = Math.max(0, c.fire - 120 * dt);
      c.water = Math.max(0, c.water - 35 * dt);
    } else {
      const oilBoost = c.oil > 5 ? 2.4 : 1.0;
      if (c.oil > 5) {
        c.oil = Math.max(0, c.oil - 24 * dt);
        c.fire = Math.min(100, c.fire + 25 * dt);
        entity.lastDamageCause = 'Oil Inferno';
      } else {
        c.fire = Math.max(0, c.fire - 14 * dt);
        if (!entity.lastDamageCause || entity.lastDamageCause === 'Environment') {
          entity.lastDamageCause = 'Fire';
        }
      }
      entity.hp = Math.max(0, entity.hp - 7.5 * oilBoost * dt);
      entity.hurtFlash = Math.max(entity.hurtFlash, 0.12);
      if (Math.random() < 0.42) {
        world.setCell(
          Math.floor(entity.x + (Math.random() - 0.5) * 8),
          Math.floor(entity.y - entity.h),
          MAT.FIRE,
          22
        );
      }
    }
  }

  if (c.acid > 5) {
    entity.hp = Math.max(0, entity.hp - 13 * dt);
    entity.hurtFlash = Math.max(entity.hurtFlash, 0.14);
    entity.lastDamageCause = 'Acid Trap';
  }
  if (lavaCount > 0) {
    entity.hp = Math.max(0, entity.hp - 28 * dt);
    entity.hurtFlash = Math.max(entity.hurtFlash, 0.2);
    entity.lastDamageCause = 'Magma';
  }

  // 6. Electrical Conduction & Wet Shock Multiplier
  if (chargedCount > 0) {
    const wetMultiplier = c.water > 15 ? 2.8 : 1.0;
    c.shock = 100;
    entity.hp = Math.max(0, entity.hp - 10 * wetMultiplier * dt * 3);
    entity.hurtFlash = Math.max(entity.hurtFlash, 0.22);
    entity.lastDamageCause = c.water > 15 ? 'Electrified Water Trap' : 'Voltaic Shock';
    if (c.oil > 20 && c.water < 10) c.fire = 95;
  }

  entity.hurtFlash = Math.max(0, entity.hurtFlash - dt);
  if (entity.lastAttackerTimer > 0) {
    entity.lastAttackerTimer = Math.max(0, entity.lastAttackerTimer - dt);
    if (entity.lastAttackerTimer <= 0) entity.lastAttackerId = null;
  }
}

export class GameSimulation {
  constructor(world, layout, starterWands, makeRandomWand, viewW = 720, viewH = 432) {
    this.world = world;
    this.spawn = { x: layout.spawn.x, y: layout.spawn.y };
    this.spawnPoints = layout.spawnPoints || layout.arenaSpawns || [{ x: layout.spawn.x, y: layout.spawn.y }];
    this.makeRandomWand = makeRandomWand;
    this.viewW = Math.min(viewW, world.width);
    this.viewH = Math.min(viewH, world.height);

    // Unified player registry (single local player today; remote players attach cleanly later)
    this.wizard = new Wizard(layout.spawn.x, layout.spawn.y, starterWands, {
      id: 'player',
      name: 'Wizard',
      isPlayer: true,
      palette: DEFAULT_PLAYER_PALETTE,
    });
    this.wizards = [this.wizard];
    this.wizardById = new Map([[this.wizard.id, this.wizard]]);

    this.pickups = (layout.pedestals || []).map((p) => ({
      x: p.x,
      y: p.y - 9,
      wand: makeRandomWand(p.tier || 1),
      bobPhase: Math.random() * Math.PI * 2,
    }));

    this.camX = this._clampCamX(this.wizard.x - this.viewW * 0.5);
    this.camY = this._clampCamY(this.wizard.y - this.viewH * 0.5);

    this.projectiles = [];
    this.particles = [];
    this.flashes = [];
    this.ripples = [];
    this.screenShake = 0;
    this.time = 0;

    this._lastStreamByOwner = new Map();
    this._activeBlastOwner = null;
    this.world.explosionCallbacks = [(cx, cy, radius) => {
      this.onExplosion(cx, cy, radius, this._activeBlastOwner);
    }];
    this.world.splashCallbacks = [(ev) => {
      this.onSplash(ev);
    }];
  }

  addRivalWizard(x, y, wands, opts = {}) {
    const id = opts.id || 'rival';
    this.removeRivalWizard(id);
    this.world.paintCircle(x, y - 10, 14, MAT.AIR, true);
    const rival = new Wizard(x, y, wands, {
      id,
      name: opts.name || 'Rival',
      isPlayer: false,
      palette: opts.palette,
      spawn: { x, y },
    });
    rival.facing = x >= this.wizard.x ? -1 : 1;
    this.wizards.push(rival);
    this.wizardById.set(rival.id, rival);
    return rival;
  }

  removeRivalWizard(id = 'rival') {
    const idx = this.wizards.findIndex((w) => w.id === id);
    if (idx >= 0) this.wizards.splice(idx, 1);
    this.wizardById.delete(id);
    this._lastStreamByOwner.delete(id);
    this.projectiles = this.projectiles.filter((p) => p.owner !== id);
  }

  onSplash(ev) {
    if (!ev) return;
    const isOil = ev.mat === MAT.OIL;
    const mistColor = isOil ? '#c99f6b' : '#b8e8ff';
    const rippleColor = isOil ? '#b3834a' : '#8ce0ff';

    if (ev.type === 'bloop') {
      if (this.ripples.length < 24) {
        this.ripples.push({
          x: ev.x,
          y: ev.y,
          r: 2.0,
          maxR: 9 + ev.energy * 13,
          life: 0.30,
          maxLife: 0.30,
          color: rippleColor,
        });
      }
      if (this.particles.length < 180) {
        for (let k = 0; k < 2; k++) {
          this.particles.push({
            x: ev.x + (Math.random() - 0.5) * 3,
            y: ev.y - 2,
            vx: (Math.random() - 0.5) * 38,
            vy: -55 - ev.energy * 65 - Math.random() * 25,
            life: 0.24,
            maxLife: 0.24,
            color: '#ffffff',
            size: 1.6,
          });
        }
      }
    } else if (ev.type === 'crown' || ev.type === 'impact') {
      if (this.particles.length < 180) {
        const count = ev.type === 'crown' ? 4 : 2;
        for (let k = 0; k < count; k++) {
          const dir = (k & 1) ? 1 : -1;
          this.particles.push({
            x: ev.x + dir * (2 + Math.random() * 2),
            y: ev.y - 1,
            vx: dir * (28 + ev.energy * 68 + Math.random() * 24),
            vy: -(32 + ev.energy * 60 + Math.random() * 28),
            life: 0.22 + Math.random() * 0.12,
            maxLife: 0.34,
            color: mistColor,
            size: 1.5,
          });
        }
      }
    }
  }

  // Multiplayer-ready player lifecycle hooks (unused in solo prototype)
  addPlayer(wizard) {
    if (!wizard || this.wizardById.has(wizard.id)) return wizard;
    this.wizards.push(wizard);
    this.wizardById.set(wizard.id, wizard);
    return wizard;
  }

  removePlayer(id) {
    const wiz = this.wizardById.get(id);
    if (!wiz) return false;
    this.wizardById.delete(id);
    const idx = this.wizards.indexOf(wiz);
    if (idx >= 0) this.wizards.splice(idx, 1);
    return true;
  }

  setViewport(viewW, viewH) {
    this.viewW = Math.max(160, Math.min(this.world.width, Math.round(viewW)));
    this.viewH = Math.max(120, Math.min(this.world.height, Math.round(viewH)));
    this.camX = this._clampCamX(this.camX);
    this.camY = this._clampCamY(this.camY);
  }

  _clampCamX(x) {
    return Math.max(0, Math.min(Math.max(0, this.world.width - this.viewW), x));
  }

  _clampCamY(y) {
    return Math.max(0, Math.min(Math.max(0, this.world.height - this.viewH), y));
  }

  _findWizardById(id) {
    return this.wizardById.get(id) || null;
  }

  _markAttacker(target, attackerId, cause) {
    if (attackerId && attackerId !== target.id) {
      target.lastAttackerId = attackerId;
      target.lastAttackerTimer = 5.5;
    }
    if (cause) target.lastDamageCause = cause;
  }

  onExplosion(cx, cy, radius, attackerId = null) {
    const dCam = Math.hypot(cx - (this.camX + this.viewW * 0.5), cy - (this.camY + this.viewH * 0.5));
    if (dCam < this.viewW) {
      this.screenShake = Math.min(10, this.screenShake + radius * 0.22);
    }
    this.flashes.push({ x: cx, y: cy, r: radius * 1.25, life: 0.18, maxLife: 0.18, color: '#ffbe63' });

    for (const wiz of this.wizards) {
      if (wiz.dead) continue;
      const dx = wiz.x - cx;
      const dy = (wiz.y - wiz.h * 0.5) - cy;
      const dist = Math.hypot(dx, dy);
      if (dist < radius + 20) {
        const falloff = 1 - dist / (radius + 22);
        const nx = dist > 0.1 ? dx / dist : 0;
        const ny = dist > 0.1 ? dy / dist : -1;
        wiz.vx += nx * 245 * falloff;
        wiz.vy += (ny * 220 - 80) * falloff;
        const selfScale = attackerId === wiz.id ? 0.45 : 1.0;
        wiz.hp = Math.max(0, wiz.hp - 36 * falloff * selfScale);
        wiz.hurtFlash = 0.25;
        this._markAttacker(wiz, attackerId, 'Blast Crater');
        if (wiz.hp <= 0) this._handleWizardDeath(wiz);
      }
    }
  }

  _applyKineticPulse(cx, cy, radius, dirX, dirY, attackerId) {
    this.flashes.push({ x: cx, y: cy, r: radius * 1.1, life: 0.14, maxLife: 0.14, color: '#f5e7a8' });

    // 1. Shove other registered players (multiplayer-ready)
    for (const wiz of this.wizards) {
      if (wiz.dead || wiz.id === attackerId) continue;
      const dx = wiz.x - cx;
      const dy = (wiz.y - wiz.h * 0.5) - cy;
      const dist = Math.hypot(dx, dy);
      if (dist < radius + 16) {
        const falloff = Math.max(0.35, 1 - dist / (radius + 18));
        const pushX = dirX * 0.72 + (dist > 0.1 ? (dx / dist) * 0.28 : 0);
        const pushY = dirY * 0.55 - 0.55;
        wiz.vx += pushX * 320 * falloff;
        wiz.vy += pushY * 210 * falloff;
        wiz.hp = Math.max(0, wiz.hp - 12 * falloff);
        wiz.hurtFlash = 0.22;
        this._markAttacker(wiz, attackerId, 'Force Pulse');
      }
    }

    // 2. Shove liquids & powders AND shatter brittle Glass panes — ZERO stone/brick damage!
    const world = this.world;
    const x0 = Math.max(2, Math.floor(cx - radius));
    const x1 = Math.min(world.width - 3, Math.ceil(cx + radius));
    const y0 = Math.max(2, Math.floor(cy - radius));
    const y1 = Math.min(world.height - 3, Math.ceil(cy + radius));
    const rSq = radius * radius;
    const impVx = Math.round(dirX * 260 * PX_SEC_TO_FP);
    const impVy = Math.round((dirY * 180 - 115) * PX_SEC_TO_FP);

    for (let y = y0; y <= y1; y++) {
      const rowOff = y * world.width;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > rSq) continue;
        const i = rowOff + x;
        const m = world.mat[i];
        if (m === MAT.GLASS) {
          world.setCell(x, y, MAT.AIR);
          if (Math.random() < 0.08) {
            this.particles.push({
              x, y,
              vx: dirX * 90 + (Math.random() - 0.5) * 90,
              vy: dirY * 70 - 30 - Math.random() * 50,
              life: 0.32, maxLife: 0.32, color: '#c4f0f7', size: 2.0,
            });
          }
          continue;
        }
        const st = MAT_STATE[m];
        if (st === STATE.LIQUID || st === STATE.POWDER) {
          world.velX[i] = Math.max(-MAX_VX_FP, Math.min(MAX_VX_FP, world.velX[i] + impVx));
          world.velY[i] = Math.max(-MAX_VY_FP, Math.min(MAX_VY_FP, world.velY[i] + impVy));
          world.wake(x, y, 2);
        }
      }
    }
  }

  spawnSpellProjectile(spellId, x, y, angle, mods, payload = null, owner = 'player', customOverride = null) {
    const spell = getSpell(spellId) || SPELLS.SPARK_BOLT;
    const cs = customOverride || spell.customSpec || null;

    // Custom Wandsmith Elemental Stream: shoots a continuous pressurized jet of ANY element!
    if (cs && cs.chassis === 'stream') {
      const count = Math.max(1, cs.pellets || 1);
      for (let k = 0; k < count; k++) {
        const fan = count > 1 ? (k - (count - 1) * 0.5) * 0.14 : 0;
        const a = angle + fan;
        const speed = Math.max(180, cs.speed || 260);
        const svx = Math.cos(a) * speed;
        const svy = Math.sin(a) * speed;
        const tipX = x + Math.cos(a) * 12;
        const tipY = y + Math.sin(a) * 12;
        const st = MAT_STATE[cs.coreMat];
        const segR = Math.max(2.0, Math.min(4.8, (cs.radius || 5) * 0.48));

        if (st === STATE.LIQUID || st === STATE.POWDER) {
          // Pressurized continuous fluid/sandblaster ribbon directly from barrel!
          this.world.spawnStreamSegment(x, y, tipX, tipY, segR, cs.coreMat, svx, svy, false);
          if (cs.trailMat > 0) {
            const tSt = MAT_STATE[cs.trailMat];
            if (tSt === STATE.LIQUID || tSt === STATE.POWDER) {
              this.world.spawnStreamSegment(x, y, tipX, tipY, Math.max(1.5, segR * 0.65), cs.trailMat, svx * 0.95, svy * 0.95, false);
            } else if (tSt === STATE.GAS) {
              this.world.paintCircle(tipX, tipY, Math.max(2.0, segR * 0.8), cs.trailMat, false);
            }
          }
          if (cs.impactMod === 'electrify' || cs.trailMat === MAT.SPARK || mods.electricArc) {
            this.world.electrify(Math.floor(tipX), Math.floor(tipY), 750);
          } else if (cs.impactMod === 'ignite') {
            this.world.paintCircle(tipX, tipY, 2.2, MAT.FIRE, false);
          } else if (cs.impactMod === 'bore') {
            // Launch a short invisible bore pulse along the stream so Tunnel Bore drills at range
            this.projectiles.push({
              spellId, payload: null, mods: { ...mods, scatter: 1 },
              customSpec: { ...cs, chassis: 'bolt', coreMat: 0, trailMat: 0, radius: Math.max(3, (cs.radius || 5) * 0.7), _isStreamCarrier: true },
              owner, x: tipX, y: tipY, prevX: x, prevY: y, vx: svx * 1.25, vy: svy * 1.25,
              gravity: 0, life: 0.28, maxLife: 0.28, radius: 2.4, color: cs.color, bounces: 0, trailAccum: 0.02,
            });
          }
        } else {
          // Gases (Steam, Fire, Electric, Smoke, Toxic Gas) & Solids (Glass, Ice, Crystal):
          // Launch a rapid stream-carrier jet that sprays a continuous directional beam at full range!
          const carrierLife = st === STATE.GAS ? 0.34 : 0.48;
          const carrierGrav = st === STATE.GAS ? Math.min(40, cs.gravity || 0) : (cs.gravity ?? 80);
          this.projectiles.push({
            spellId,
            payload: null,
            mods: { ...mods, scatter: 1 },
            customSpec: {
              ...cs,
              chassis: 'bolt',
              // Gases trail themselves along the entire jet beam!
              trailMat: st === STATE.GAS ? cs.coreMat : cs.trailMat,
              radius: Math.max(2.2, Math.min(6, (cs.radius || 5) * 0.65)),
              _isStreamCarrier: true,
              _streamTrail2: st === STATE.GAS ? cs.trailMat : 0,
            },
            owner,
            x: tipX,
            y: tipY,
            prevX: x,
            prevY: y,
            vx: svx * (st === STATE.GAS ? 1.15 : 1.0),
            vy: svy * (st === STATE.GAS ? 1.15 : 1.0),
            gravity: carrierGrav,
            life: carrierLife,
            maxLife: carrierLife,
            radius: Math.max(2.2, segR * 0.85),
            color: cs.color,
            bounces: 0,
            trailAccum: 0.016,
          });
        }
      }
      return;
    }

    const baseScatter = cs ? Math.max(1, cs.pellets || 1) : 1;
    const spreadCount = Math.min(7, baseScatter * (mods.scatter || 1));
    for (let k = 0; k < spreadCount; k++) {
      const fanStep = cs && cs.chassis === 'shotgun' ? 0.11 : 0.15;
      const fan = spreadCount > 1 ? (k - (spreadCount - 1) * 0.5) * fanStep : 0;
      const a = angle + fan;

      // Precision Hydro Lance: fires a cohesive, aimed water jet that flies cleanly for mid-air or ground combos
      if (spellId === 'WATER_STREAM') {
        const streamSpeed = 285;
        const svx = Math.cos(a) * streamSpeed;
        const svy = Math.sin(a) * streamSpeed;
        const tipX = x + Math.cos(a) * 18;
        const tipY = y + Math.sin(a) * 18;
        this.world.spawnStreamSegment(x, y, tipX, tipY, 2.0, MAT.WATER, svx, svy, false);
        if (mods.electricArc) {
          this.world.electrify(Math.floor(tipX), Math.floor(tipY), 280);
        }
        continue;
      }

      // Precision Acid Lance: fires a tight, surgical corrosive jet straight down the aim line
      if (spellId === 'ACID_STREAM') {
        const streamSpeed = 275;
        const svx = Math.cos(a) * streamSpeed;
        const svy = Math.sin(a) * streamSpeed;
        const tipX = x + Math.cos(a) * 15;
        const tipY = y + Math.sin(a) * 15;
        this.world.spawnStreamSegment(x, y, tipX, tipY, 1.9, MAT.ACID, svx, svy, false);
        continue;
      }

      // Precision Ember Lance: fires a narrow, fast flame jet requiring aim & timing to flash water into steam
      if (spellId === 'FIRE_STREAM') {
        const streamSpeed = 325;
        const svx = Math.cos(a) * streamSpeed;
        const svy = Math.sin(a) * streamSpeed;
        const tipX = x + Math.cos(a) * 9;
        const tipY = y + Math.sin(a) * 9;
        this.world.paintCircle(tipX, tipY, 1.7, MAT.FIRE, false);
        this.projectiles.push({
          spellId: 'FIRE_STREAM',
          payload: null,
          mods: { ...mods, scatter: 1 },
          customSpec: null,
          owner,
          x: tipX,
          y: tipY,
          prevX: x,
          prevY: y,
          vx: svx,
          vy: svy,
          gravity: -14, // subtle flame lift for readable lead timing
          life: 0.27,
          maxLife: 0.27,
          radius: 1.9,
          color: '#ff8a24',
          bounces: 0,
          trailAccum: 0.016,
        });
        continue;
      }

      let speed = 400;
      let gravity = 0;
      let life = 1.35;
      let radius = 3.0;
      let bounces = spellId === 'BOMB' ? 3 : 0;

      if (cs) {
        speed = cs.speed || 320;
        gravity = cs.gravity ?? 120;
        life = cs.chassis === 'bouncer' ? 2.2 : (cs.chassis === 'bolt' ? 1.4 : 1.85);
        radius = Math.max(2.2, Math.min(8.0, 2.0 + (cs.radius || 5) * 0.5));
        bounces = cs.bounces || 0;
      } else if (spellId === 'DIG_BEAM') { speed = 420; life = 0.34; radius = 6.0; }
      else if (spellId === 'FORCE_PULSE') { speed = 430; gravity = 0; life = 0.60; radius = 5.0; }
      else if (spellId === 'FIREBALL') { speed = 310; gravity = 95; life = 1.6; radius = 4.2; }
      else if (spellId === 'WATER_ORB') { speed = 275; gravity = 200; life = 1.6; radius = 4.2; }
      else if (spellId === 'OIL_FLASK') { speed = 260; gravity = 225; life = 1.6; radius = 4.2; }
      else if (spellId === 'LIGHTNING') { speed = 540; gravity = 0; life = 0.44; radius = 3.2; }
      else if (spellId === 'ACID_GLOB') { speed = 265; gravity = 220; life = 1.6; radius = 4.2; }
      else if (spellId === 'BOMB') { speed = 235; gravity = 380; life = 1.5; radius = 5.5; }
      else if (spellId === 'LAVA_BOLT') { speed = 275; gravity = 175; life = 1.6; radius = 4.2; }

      this.projectiles.push({
        spellId,
        payload,
        mods: { ...mods, scatter: 1 },
        customSpec: cs ? { ...cs } : null,
        owner,
        x,
        y,
        prevX: x,
        prevY: y,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
        gravity,
        life,
        maxLife: life,
        radius,
        color: cs ? cs.color : spell.color,
        bounces,
        trailAccum: 0.022,
      });
    }
  }

  tryCastWizardWand(w) {
    if (!w || w.dead) return false;
    const wand = w.activeWand;
    if (!wand) return false;
    const res = evaluateWandCast(wand);
    if (!res) return false;

    const muzzleX = w.x + Math.cos(w.aimAngle) * 12;
    const muzzleY = w.y - w.h * 0.55 + Math.sin(w.aimAngle) * 12;
    const spreadRad = (res.spreadDeg * Math.PI) / 180;

    for (const d of res.draws) {
      const jitter = (Math.random() - 0.5) * spreadRad;
      this.spawnSpellProjectile(d.spellId, muzzleX, muzzleY, w.aimAngle + jitter, d.mods, d.payload, w.id);
    }

    w.vx -= Math.cos(w.aimAngle) * 18;
    w.vy -= Math.sin(w.aimAngle) * 10;
    const isStreamDraw = res.draws.length > 0 && (
      res.draws[0].spellId === 'WATER_STREAM' || res.draws[0].spellId === 'FIRE_STREAM' ||
      res.draws[0].spellId === 'ACID_STREAM' || getSpell(res.draws[0].spellId)?.customSpec?.chassis === 'stream'
    );
    if (!isStreamDraw) {
      this.flashes.push({ x: muzzleX, y: muzzleY, r: 8, life: 0.06, maxLife: 0.06, color: wand.palette.gem });
    }

    if (res.broke) {
      // Shatter temporary wand in a burst of arcane crystal shards when its final charge is spent!
      for (let k = 0; k < 14; k++) {
        this.particles.push({
          x: muzzleX + (Math.random() - 0.5) * 6,
          y: muzzleY + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 150,
          vy: -40 - Math.random() * 110,
          life: 0.42,
          maxLife: 0.42,
          color: k & 1 ? wand.palette.gem : '#e8c468',
          size: 2.2,
        });
      }
      this.flashes.push({ x: muzzleX, y: muzzleY, r: 18, life: 0.16, maxLife: 0.16, color: '#ffcf6b' });
      const idx = w.activeWandIdx;
      w.wands.splice(idx, 1);
      w.activeWandIdx = Math.max(0, Math.min(w.wands.length - 1, idx));
      if (this.onWandBroken) this.onWandBroken(wand, w);
    }
    return true;
  }

  tryCastActiveWand() {
    return this.tryCastWizardWand(this.wizard);
  }

  tryPickupNearbyWand(w = this.wizard) {
    if (!w || w.dead) return null;
    let nearestIdx = -1;
    let bestDist = 34;
    for (let i = 0; i < this.pickups.length; i++) {
      const p = this.pickups[i];
      const d = Math.hypot(p.x - w.x, p.y - (w.y - 10));
      if (d < bestDist) {
        bestDist = d;
        nearestIdx = i;
      }
    }
    if (nearestIdx < 0) return null;

    const pickup = this.pickups[nearestIdx];
    const picked = pickup.wand;
    if (w.wands.length < 4) {
      w.wands.push(picked);
      w.activeWandIdx = w.wands.length - 1;
      this.pickups.splice(nearestIdx, 1);
    } else {
      const old = w.wands[w.activeWandIdx];
      w.wands[w.activeWandIdx] = picked;
      pickup.wand = old;
    }
    return picked;
  }

  getNearestPickup(w = this.wizard) {
    let best = null;
    let bestDist = 36;
    for (const p of this.pickups) {
      const d = Math.hypot(p.x - w.x, p.y - (w.y - 10));
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return best;
  }

  _handleWizardDeath(victim) {
    victim.dead = true;
    victim.respawnTimer = 2.0;
    victim.stickyStrands = [];

    this.flashes.push({ x: victim.x, y: victim.y - 10, r: 24, life: 0.3, maxLife: 0.3, color: victim.palette.trim });
    const dropMat = victim.coatings.oil > 25 ? MAT.OIL : (victim.coatings.water > 25 ? MAT.WATER : MAT.SPARK);
    if (dropMat === MAT.SPARK) {
      for (let k = 0; k < 14; k++) {
        this.particles.push({
          x: victim.x,
          y: victim.y - 10,
          vx: (Math.random() - 0.5) * 180,
          vy: -40 - Math.random() * 140,
          life: 0.45,
          maxLife: 0.45,
          color: victim.palette.trim,
          size: 2.5,
        });
      }
    } else {
      this.world.spawnBlobBurst(victim.x, victim.y - 10, dropMat, 5, 2.2, 50, 140, 0, -60);
    }
  }

  _respawnWizard(wiz) {
    const pt = wiz.spawn || this.spawn || this.spawnPoints[0];
    this.world.paintCircle(pt.x, pt.y - 10, 14, MAT.AIR, true);
    wiz.x = pt.x;
    wiz.y = pt.y;
    wiz.vx = 0;
    wiz.vy = 0;
    wiz.hp = wiz.maxHp;
    wiz.levitation = wiz.maxLevitation;
    wiz.coatings = createCoatings();
    wiz.stickyStrands = [];
    wiz.dead = false;
    wiz.respawnTimer = 0;
    wiz.prevSubmerged = 0;
    wiz.splashCooldown = 0;
    wiz.lastAttackerId = null;
    wiz.lastAttackerTimer = 0;
    wiz.lastDamageCause = 'Environment';
    this.flashes.push({ x: wiz.x, y: wiz.y - 10, r: 24, life: 0.32, maxLife: 0.32, color: '#6eecff' });
  }

  /**
   * Selective Adhesive Webbing Physics:
   * Only elements with MAT_STICKY[m] > 0 attach elastic spider-web strands to the player's
   * boots, robes, and limbs as they move through or try to jump out. Strands stretch taut,
   * exert realistic spring-damping pull resisting movement/jumping, and snap dramatically
   * with recoiling goo droplets once pulled past their breaking length.
   */
  _stepStickyStrands(w, dt) {
    const world = this.world;
    const strands = w.stickyStrands || (w.stickyStrands = []);
    const halfW = w.w * 0.5;

    // 1. Discover sticky cells touching or directly underfoot of the wizard and attach strands
    if (strands.length < 16) {
      const x0 = Math.max(2, Math.floor(w.x - halfW - 2));
      const x1 = Math.min(world.width - 3, Math.ceil(w.x + halfW + 2));
      const y0 = Math.max(2, Math.floor(w.y - w.h - 1));
      const y1 = Math.min(world.height - 3, Math.floor(w.y + 2));
      const step = 2;
      let added = 0;
      for (let y = y1; y >= y0 && strands.length < 16 && added < 3; y -= step) {
        for (let x = x0; x <= x1 && strands.length < 16 && added < 3; x += step) {
          const m = world.getCell(x, y);
          const stVal = MAT_STICKY[m];
          if (stVal <= 0) continue;

          // Keep anchors cleanly spaced so strands form a spider-web lattice rather than clumping
          let tooClose = false;
          for (let k = 0; k < strands.length; k++) {
            const dx = strands[k].ax - (x + 0.5);
            const dy = strands[k].ay - (y + 0.5);
            if (dx * dx + dy * dy < 22) {
              tooClose = true;
              break;
            }
          }
          if (tooClose) continue;

          const sticky = stVal / 100;
          const ox = Math.max(-halfW * 0.92, Math.min(halfW * 0.92, (x + 0.5 - w.x) * 0.85 + (Math.random() - 0.5) * 2.5));
          const oy = Math.max(-w.h * 0.92, Math.min(-0.8, (y + 0.5 - w.y) * 0.9 + (Math.random() - 0.5) * 2.2));
          strands.push({
            ax: x + 0.5,
            ay: y + 0.5,
            ox,
            oy,
            mat: m,
            sticky,
            restLen: 2.2 + Math.random() * 2.0,
            maxLen: 14 + sticky * 18 + (Math.random() * 4),
            thickness: 1.05 + sticky * 0.95 + Math.random() * 0.35,
            tension: 0,
            seed: ((x * 73856093) ^ (y * 19349663) ^ (world.tick * 83492791)) >>> 0,
          });
          added++;
        }
      }
    }

    if (strands.length === 0) return;

    // 2. Update anchor tracking, spring tension, breaking snaps, and adhesive pull
    let pullX = 0;
    let pullY = 0;
    let activePull = 0;
    let stickySum = 0;

    for (let i = strands.length - 1; i >= 0; i--) {
      const s = strands[i];
      // If user disabled stickiness on this element live in Beta Lab, release cleanly
      const liveSticky = MAT_STICKY[s.mat];
      if (liveSticky <= 0) {
        strands.splice(i, 1);
        continue;
      }
      s.sticky = liveSticky / 100;

      // Verify anchor still has sticky material nearby (tracks slow oozing slime!)
      const aix = Math.floor(s.ax);
      const aiy = Math.floor(s.ay);
      let anchored = world.inBounds(aix, aiy) && MAT_STICKY[world.getCell(aix, aiy)] > 0;
      if (!anchored) {
        for (let dy = -2; dy <= 2 && !anchored; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = aix + dx;
            const ny = aiy + dy;
            if (world.inBounds(nx, ny) && MAT_STICKY[world.getCell(nx, ny)] > 0) {
              s.ax = nx + 0.5;
              s.ay = ny + 0.5;
              anchored = true;
              break;
            }
          }
        }
      }
      if (!anchored) {
        strands.splice(i, 1);
        continue;
      }

      const bx = w.x + s.ox;
      const by = w.y + s.oy;
      const dx = s.ax - bx;
      const dy = s.ay - by;
      const dist = Math.hypot(dx, dy);

      s.tension = Math.max(0, Math.min(1, (dist - s.restLen) / Math.max(1, s.maxLen - s.restLen)));

      if (dist > s.maxLen) {
        // SNAP! Recoil sticky goo droplets back toward anchor and off the wizard
        const col = `rgb(${MAT_COLOR_R[s.mat]},${MAT_COLOR_G[s.mat]},${MAT_COLOR_B[s.mat]})`;
        const inv = 1 / Math.max(1, dist);
        for (let k = 0; k < 2; k++) {
          const frac = k === 0 ? 0.35 : 0.72;
          const dir = k === 0 ? -1 : 1;
          this.particles.push({
            x: bx + dx * frac,
            y: by + dy * frac,
            vx: dx * inv * dir * (48 + Math.random() * 42) + (Math.random() - 0.5) * 28,
            vy: dy * inv * dir * (48 + Math.random() * 42) - 18,
            life: 0.28,
            maxLife: 0.28,
            color: col,
            size: 1.6,
          });
        }
        strands.splice(i, 1);
        continue;
      }

      if (dist > s.restLen) {
        const inv = 1 / Math.max(0.001, dist);
        const pull = s.sticky * s.tension * (145 + s.sticky * 190);
        pullX += dx * inv * pull;
        pullY += dy * inv * pull;
        activePull++;
        stickySum += s.sticky;
      }
    }

    if (activePull > 0) {
      const avgSticky = stickySum / activePull;
      const maxPull = 220 + avgSticky * 180;
      const mag = Math.hypot(pullX, pullY);
      if (mag > maxPull) {
        const sc = maxPull / mag;
        pullX *= sc;
        pullY *= sc;
      }
      // Cap downward tug so jumping/levitating visibly strains & stretches strands taut before snapping free!
      if (pullY > 170) pullY = 170;
      w.vx += pullX * dt;
      w.vy += pullY * dt;

      const dampX = 1 - Math.min(0.16, activePull * 0.016 * avgSticky);
      const dampY = 1 - Math.min(0.05, activePull * 0.006 * avgSticky);
      w.vx *= Math.pow(dampX, dt * 60);
      if (w.vy < 0) w.vy *= Math.pow(dampY, dt * 60);
    }
  }

  _stepPlayerControl(w, input, dt) {
    if (!w || w.dead) return;
    const inp = input || {};
    const aimX = inp.mouseWorldX ?? inp.mouseX ?? (w.x + 80);
    const aimY = inp.mouseWorldY ?? inp.mouseY ?? (w.y - 10);

    const oiled = w.coatings.oil > 18;
    const moveAccel = oiled ? 660 : (w.grounded ? 840 : 500);
    const maxSpeed = oiled ? 225 : 165;
    const friction = oiled ? 0.96 : (w.grounded ? 0.74 : 0.92);

    const moveDir = Math.max(-1, Math.min(1, (inp.right ? 1 : 0) - (inp.left ? 1 : 0) + (inp.touchMoveX || 0)));
    if (Math.abs(moveDir) > 0.08) {
      w.vx += moveDir * moveAccel * dt;
      const cap = maxSpeed * Math.min(1, Math.abs(moveDir) * 1.15);
      w.vx = Math.max(-cap, Math.min(cap, w.vx));
      w.walkPhase += dt * 13 * Math.abs(moveDir);
    } else {
      w.vx *= Math.pow(friction, dt * 60);
      if (Math.abs(w.vx) < 1) w.vx = 0;
    }

    const wantJump = inp.jump || inp.touchJump;
    if (wantJump && w.levitation > 2) {
      if (w.grounded) {
        w.vy = -195;
        w.grounded = false;
      } else {
        w.vy = Math.max(-180, w.vy - 820 * dt);
      }
      w.levitation = Math.max(0, w.levitation - 36 * dt);
      if (Math.random() < 0.75) {
        this.particles.push({
          x: w.x + (Math.random() - 0.5) * 7,
          y: w.y,
          vx: (Math.random() - 0.5) * 38,
          vy: 34 + Math.random() * 40,
          life: 0.25,
          maxLife: 0.25,
          color: '#f5d27a',
          size: 2.0,
        });
      }
    } else if (w.grounded) {
      w.levitation = Math.min(w.maxLevitation, w.levitation + 74 * dt);
    }

    if (inp.touchAimActive && (inp.touchAimX !== 0 || inp.touchAimY !== 0)) {
      w.aimAngle = Math.atan2(inp.touchAimY, inp.touchAimX);
    } else {
      w.aimAngle = Math.atan2(aimY - (w.y - w.h * 0.55), aimX - w.x);
    }
    w.facing = Math.cos(w.aimAngle) >= 0 ? 1 : -1;

    const preVy = w.vy;
    const wasGrounded = w.grounded;
    moveEntityWithPixels(w, this.world, dt);

    // Two-way Rigid-Body <-> Element Physics Coupling (splashes, walking wake, buoyancy, powder kicks, glass stomp)
    const impactVy = (!wasGrounded && w.grounded) ? Math.max(0, preVy + 420 * dt) : 0;
    const phys = this.world.interactBody({
      x: w.x,
      y: w.y,
      w: w.w,
      h: w.h,
      vx: w.vx,
      vy: w.grounded ? impactVy : w.vy,
      grounded: w.grounded,
      impactVy,
      prevSubmerged: w.prevSubmerged,
      splashCooldown: w.splashCooldown,
    });
    w.prevSubmerged = phys.submerged;
    w.splashCooldown = phys.splashed ? 0.22 : Math.max(0, w.splashCooldown - dt);

    if (phys.splashed && w.vy > 0) {
      w.vy *= phys.vyBrake;
    }
    if (phys.submerged >= 6) {
      const subFrac = Math.min(1, phys.submerged / (w.w * w.h));
      // Archimedes buoyancy scaled by true real-world fluid density (Water=100, Oil=87, Lava=280, Mercury=1355)
      const buoyancyAccel = 420 * subFrac * Math.min(1.65, phys.avgDensity / 112);
      w.vy -= buoyancyAccel * dt;
      const viscDrag = Math.max(0.68, (oiled ? 0.96 : 0.92) - (phys.avgViscosity / 100) * 0.24);
      w.vx *= Math.pow(viscDrag, dt * 60);
      w.vy *= Math.pow(Math.max(0.74, viscDrag), dt * 60);
    }
    if (phys.shatteredGlass > 0) {
      for (let k = 0; k < Math.min(8, phys.shatteredGlass * 2); k++) {
        this.particles.push({
          x: w.x + (Math.random() - 0.5) * w.w,
          y: w.y - 1,
          vx: (Math.random() - 0.5) * 90,
          vy: -30 - Math.random() * 60,
          life: 0.3,
          maxLife: 0.3,
          color: '#c4f0f7',
          size: 1.8,
        });
      }
    }

    // Selective Sticky Web Strands (only for elements with MAT_STICKY > 0)
    this._stepStickyStrands(w, dt);

    updateEntityCoatings(w, this.world, dt, this.particles);

    if (w.hp <= 0) {
      this._handleWizardDeath(w);
    } else if (inp.casting || inp.touchCast || inp.touchAimActive) {
      const fired = this.tryCastWizardWand(w);
      if (fired && inp.touchAimActive && !inp.casting && !inp.touchCast) {
        const rateScale = Math.max(0.2, Math.min(1, inp.touchAimRateScale ?? 1));
        const wand = w.activeWand;
        if (wand && wand.cooldown > 0 && rateScale < 1) {
          wand.cooldown = wand.cooldown / rateScale;
        }
      }
    }
  }

  /**
   * Advances simulation by fixed dt.
   * Accepts either a single local input object OR a Map/record keyed by wizard.id
   * so multiplayer input frames can drive multiple players deterministically later.
   */
  step(dt, inputOrMap) {
    this.time += dt;
    this.screenShake = Math.max(0, this.screenShake - 28 * dt);

    const isMap = inputOrMap instanceof Map;
    const isKeyed = !isMap && inputOrMap && typeof inputOrMap === 'object' && this.wizard.id in inputOrMap;

    for (const wiz of this.wizards) {
      for (const wand of wiz.wands) {
        wand.mana = Math.min(wand.manaMax, wand.mana + wand.manaRegen * dt);
        wand.cooldown = Math.max(0, wand.cooldown - dt);
        if (wand.cooldown <= 0) wand.recharging = false;
      }
      if (wiz.dead) {
        wiz.respawnTimer -= dt;
        if (wiz.respawnTimer <= 0) this._respawnWizard(wiz);
        continue;
      }
      const wizInput = isMap
        ? inputOrMap.get(wiz.id)
        : (isKeyed ? inputOrMap[wiz.id] : (wiz === this.wizard ? inputOrMap : null));
      this._stepPlayerControl(wiz, wizInput, dt);
    }

    // Smooth look-ahead camera tracking local player wizard
    const w = this.wizard;
    const localInput = isMap
      ? inputOrMap.get(w.id)
      : (isKeyed ? inputOrMap[w.id] : inputOrMap);
    const aimX = localInput?.mouseWorldX ?? localInput?.mouseX ?? (w.x + 80);
    const aimY = localInput?.mouseWorldY ?? localInput?.mouseY ?? (w.y - 10);
    const lookX = Math.max(-72, Math.min(72, (aimX - w.x) * 0.22));
    const lookY = Math.max(-44, Math.min(44, (aimY - (w.y - 10)) * 0.18));
    const targetCamX = this._clampCamX(w.x + lookX - this.viewW * 0.5);
    const targetCamY = this._clampCamY((w.y - 10) + lookY - this.viewH * 0.5);
    const lerp = Math.min(1, dt * 8.5);
    this.camX += (targetCamX - this.camX) * lerp;
    this.camY += (targetCamY - this.camY) * lerp;

    // Update nearby wand pickups
    const simMinX = this.camX - 240;
    const simMaxX = this.camX + this.viewW + 240;
    const simMinY = this.camY - 200;
    const simMaxY = this.camY + this.viewH + 200;
    for (const p of this.pickups) {
      p.bobPhase += dt * 3.0;
      if (p.x < simMinX || p.x > simMaxX || p.y < simMinY || p.y > simMaxY) continue;
      const gx = Math.floor(p.x);
      const gy = Math.floor(p.y + 8);
      if (gy < this.world.height - 8 && !this.world.isSolid(gx, gy)) {
        p.y += 68 * dt;
      }
    }

    this._stepProjectiles(dt);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vy += 135 * dt;
      pt.life -= dt;
      if (pt.life <= 0) this.particles.splice(i, 1);
    }
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      this.flashes[i].life -= dt;
      if (this.flashes[i].life <= 0) this.flashes.splice(i, 1);
    }
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.life -= dt;
      rp.r += ((rp.maxR - rp.r) * Math.min(1, dt * 11));
      if (rp.life <= 0) this.ripples.splice(i, 1);
    }
  }

  _stepProjectiles(dt) {
    const world = this.world;

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      p.vy += p.gravity * dt;
      p.prevX = p.x;
      p.prevY = p.y;

      const dx = p.vx * dt;
      const dy = p.vy * dt;
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) * 1.2));
      const sx = dx / steps;
      const sy = dy / steps;

      let impacted = false;

      for (let s = 0; s < steps; s++) {
        p.x += sx;
        p.y += sy;
        const ix = Math.floor(p.x);
        const iy = Math.floor(p.y);

        if (!world.inBounds(ix, iy)) {
          impacted = true;
          break;
        }

        if (p.mods.fireTrail && Math.random() < 0.6) {
          world.paintCircle(ix, iy, 2.2, MAT.FIRE, false);
        }
        const isElec = p.mods.electricArc || p.spellId === 'LIGHTNING' ||
          (p.customSpec && (p.customSpec.coreMat === MAT.SPARK || p.customSpec.trailMat === MAT.SPARK || p.customSpec.impactMod === 'electrify'));
        if (isElec) {
          const curM = world.getCell(ix, iy);
          if (MAT_CONDUCTIVE[curM] > 0 || world.wet[iy * world.width + ix] > 96) {
            world.electrify(ix, iy, p.spellId === 'LIGHTNING' ? 2000 : 1000, 0);
          }
        }

        // ONLY dedicated excavation spells/mods chip solid terrain, respecting material hardness!
        const isCustomBore = Boolean(p.customSpec && p.customSpec.impactMod === 'bore');
        if (p.spellId === 'DIG_BEAM' || p.mods.piercingDig || isCustomBore) {
          const curM = world.getCell(ix, iy);
          if (curM !== MAT.AIR && curM !== MAT.BEDROCK && MAT_STATE[curM] === STATE.SOLID) {
            const digRadius = p.spellId === 'DIG_BEAM' ? 6.2 : (isCustomBore ? Math.max(3.6, (p.customSpec.radius || 5) * 0.85) : 4.2);
            const digPower = p.spellId === 'DIG_BEAM' ? 1 : 2;
            world.damageCircle(ix, iy, digRadius, digPower);
            if (p.spellId === 'DIG_BEAM' || isCustomBore) {
              p.life -= 0.09;
              if (p.life <= 0) {
                impacted = true;
                break;
              }
            }
            // If hard stone/brick/metal survived this chip, stop here instead of teleporting through!
            if (world.getCell(ix, iy) !== MAT.AIR) {
              impacted = true;
              break;
            }
            continue;
          }
        }

        // Check direct hit against opposing Wizards
        for (const wiz of this.wizards) {
          if (wiz.dead || wiz.id === p.owner) continue;
          if (
            p.x >= wiz.x - wiz.w * 0.65 && p.x <= wiz.x + wiz.w * 0.65 &&
            p.y >= wiz.y - wiz.h - 2 && p.y <= wiz.y + 2
          ) {
            let dmg = 18;
            const spInfo = getSpell(p.spellId);
            let cause = spInfo?.name || 'Arcane Spell';
            if (p.spellId === 'LIGHTNING') {
              dmg = wiz.coatings.water > 15 ? 48 : 30;
              wiz.coatings.shock = 100;
              cause = wiz.coatings.water > 15 ? 'Electrified Water' : 'Lightning';
            } else if (p.spellId === 'FIREBALL') {
              dmg = wiz.coatings.oil > 15 ? 42 : 24;
              wiz.coatings.fire = Math.max(wiz.coatings.fire, wiz.coatings.oil > 15 ? 100 : 55);
              cause = wiz.coatings.oil > 15 ? 'Oil Fireball' : 'Fireball';
            } else if (p.spellId === 'SPARK_BOLT') {
              dmg = 20;
            } else if (p.spellId === 'FORCE_PULSE') {
              dmg = 12;
            } else if (p.spellId === 'DIG_BEAM') {
              dmg = 6;
            } else if (p.spellId === 'WATER_ORB' || p.spellId === 'OIL_FLASK') {
              dmg = 8;
            } else if (p.spellId === 'ACID_GLOB' || p.spellId === 'LAVA_BOLT') {
              dmg = 16;
            } else if (p.customSpec) {
              dmg = p.customSpec.chassis === 'shotgun' ? 11 : 18;
            }

            wiz.hp = Math.max(0, wiz.hp - dmg);
            wiz.hurtFlash = 0.24;
            const knock = p.spellId === 'FORCE_PULSE' ? 210 : 75;
            wiz.vx += Math.sign(p.vx || 1) * knock;
            wiz.vy -= p.spellId === 'FORCE_PULSE' ? 115 : 42;
            this._markAttacker(wiz, p.owner, cause);
            if (wiz.hp <= 0) this._handleWizardDeath(wiz);
            impacted = true;
            break;
          }
        }
        if (impacted) break;

        const cell = world.getCell(ix, iy);
        if (MAT_STATE[cell] === STATE.SOLID || MAT_STATE[cell] === STATE.POWDER) {
          if (p.bounces > 0 && (p.spellId === 'BOMB' || p.customSpec)) {
            p.x -= sx;
            p.y -= sy;
            if (world.isSolid(Math.floor(p.x + Math.sign(p.vx) * 3), Math.floor(p.y))) {
              p.vx *= -0.68;
            } else {
              p.vy *= -0.58;
              p.vx *= 0.80;
            }
            p.bounces--;
            break;
          }
          impacted = true;
          break;
        }
        if (p.spellId === 'LIGHTNING' && (cell === MAT.WATER || cell === MAT.STEAM)) {
          world.electrify(ix, iy, 420, 0);
          impacted = true;
          break;
        }
        // Direct aimed Fire Lance intersecting Water flashes a localized Steam cloud right at the crossing point!
        if (p.spellId === 'FIRE_STREAM' && cell === MAT.WATER) {
          world.setCell(ix, iy, MAT.STEAM, 105);
          for (let k = 0; k < 5; k++) {
            const ox = ix + Math.round((Math.random() - 0.5) * 4);
            const oy = iy + Math.round((Math.random() - 0.5) * 4);
            if (world.inBounds(ox, oy)) {
              const om = world.getCell(ox, oy);
              if (om === MAT.WATER || om === MAT.AIR) world.setCell(ox, oy, MAT.STEAM, 95 + Math.floor(Math.random() * 25));
            }
          }
          p.life -= 0.14;
          if (p.life <= 0) {
            impacted = true;
            break;
          }
        }
      }

      // Live Lightning Bolt Trail & Tight Precision Conductor Arcing:
      // Requires close aim (11px for Voltaic Bolt, 6px for Spark) — misses no longer auto-trigger reactions from across the room!
      const isElectricProj = p.mods.electricArc || p.spellId === 'LIGHTNING' || p.spellId === 'SPARK_BOLT' || p.spellId === 'SPARK_TRIGGER' ||
        (p.customSpec && (p.customSpec.coreMat === MAT.SPARK || p.customSpec.trailMat === MAT.SPARK || p.customSpec.impactMod === 'electrify'));
      if (isElectricProj) {
        world.emitArc(p.prevX, p.prevY, p.x, p.y, p.spellId === 'LIGHTNING' ? 1.1 : 0.78, 5);
        const px = Math.floor(p.x);
        const py = Math.floor(p.y);
        const snapR = p.spellId === 'LIGHTNING' ? 11 : 6;
        if (world.inBounds(px, py)) {
          const nearby = world.findNearbyConductor(px, py, snapR, 0, false);
          if (nearby) {
            world.emitArc(p.x, p.y, nearby.x, nearby.y, 1.0, 6);
            world.electrify(nearby.x, nearby.y, p.spellId === 'LIGHTNING' ? 380 : 180, 0);
          }
        }
        // Only jump sideways onto opposing wizards on a close graze (11px)
        for (const wiz of this.wizards) {
          if (wiz.dead || wiz.id === p.owner) continue;
          const dist = Math.hypot(wiz.x - p.x, (wiz.y - wiz.h * 0.5) - p.y);
          if (dist < 11) {
            world.emitArc(p.x, p.y, wiz.x, wiz.y - wiz.h * 0.5, 0.95, 5);
            wiz.coatings.shock = Math.min(100, wiz.coatings.shock + 35);
          }
        }
      }

      // Pure Pixel-Native Elemental Streams in Flight (zero 2D vector circular balls!)
      if (!p.customSpec) {
        if (p.spellId === 'WATER_ORB') {
          world.spawnStreamSegment(p.prevX, p.prevY, p.x, p.y, 1.9, MAT.WATER, p.vx * 0.78, p.vy * 0.78, false);
        } else if (p.spellId === 'OIL_FLASK') {
          world.spawnStreamSegment(p.prevX, p.prevY, p.x, p.y, 1.9, MAT.OIL, p.vx * 0.76, p.vy * 0.76, false);
        } else if (p.spellId === 'ACID_GLOB') {
          world.spawnStreamSegment(p.prevX, p.prevY, p.x, p.y, 1.9, MAT.ACID, p.vx * 0.78, p.vy * 0.78, false);
        } else if (p.spellId === 'LAVA_BOLT') {
          world.spawnStreamSegment(p.prevX, p.prevY, p.x, p.y, 1.9, MAT.LAVA, p.vx * 0.74, p.vy * 0.74, false);
        } else if (p.spellId === 'FIRE_STREAM' || p.spellId === 'FIREBALL') {
          const segDist = Math.hypot(p.x - p.prevX, p.y - p.prevY);
          const nPts = Math.max(1, Math.min(5, Math.ceil(segDist / 2.4)));
          const fRad = p.spellId === 'FIREBALL' ? 2.4 : 1.75;
          for (let k = 0; k <= nPts; k++) {
            const t = k / nPts;
            const fx = p.prevX + (p.x - p.prevX) * t;
            const fy = p.prevY + (p.y - p.prevY) * t;
            world.paintCircle(fx, fy, fRad, MAT.FIRE, false);
          }
          if (Math.random() < 0.14) {
            world.paintCircle(p.prevX, p.prevY - 1.5, 1.2, MAT.SMOKE, false);
          }
        } else if (p.spellId === 'DIG_BEAM') {
          this.particles.push({
            x: p.x, y: p.y,
            vx: -p.vx * 0.15 + (Math.random() - 0.5) * 40,
            vy: -p.vy * 0.15 + (Math.random() - 0.5) * 40,
            life: 0.14, maxLife: 0.14, color: '#f2c96b', size: 1.5,
          });
        } else if (p.spellId === 'BOMB' && Math.random() < 0.65) {
          world.paintCircle(p.x, p.y - 2, 1.2, Math.random() < 0.5 ? MAT.FIRE : MAT.SMOKE, false);
        }
      } else if (p.customSpec.coreMat > 0 && !p.customSpec._isStreamCarrier) {
        // Custom Wandsmith non-stream deliveries also visibly stream their core element in flight!
        const cm = p.customSpec.coreMat;
        const cSt = MAT_STATE[cm];
        if (cSt === STATE.LIQUID || cSt === STATE.POWDER) {
          const segR = Math.max(1.8, Math.min(3.0, (p.customSpec.radius || 5) * 0.4));
          world.spawnStreamSegment(p.prevX, p.prevY, p.x, p.y, segR, cm, p.vx * 0.76, p.vy * 0.76, false);
        } else if (cSt === STATE.GAS && cm !== MAT.SPARK) {
          const segDist = Math.hypot(p.x - p.prevX, p.y - p.prevY);
          const nPts = Math.max(1, Math.min(5, Math.ceil(segDist / 2.4)));
          const gRad = Math.max(1.8, Math.min(3.2, (p.customSpec.radius || 5) * 0.44));
          for (let k = 0; k <= nPts; k++) {
            const t = k / nPts;
            world.paintCircle(p.prevX + (p.x - p.prevX) * t, p.prevY + (p.y - p.prevY) * t, gRad, cm, false);
          }
        } else if (cSt === STATE.SOLID) {
          this.particles.push({
            x: p.x, y: p.y,
            vx: -p.vx * 0.12 + (Math.random() - 0.5) * 32,
            vy: -p.vy * 0.12 + (Math.random() - 0.5) * 32,
            life: 0.18, maxLife: 0.18,
            color: `rgb(${MAT_COLOR_R[cm]},${MAT_COLOR_G[cm]},${MAT_COLOR_B[cm]})`,
            size: 1.8,
          });
        }
      }

      // Emit a seamless, unbroken coherent liquid ribbon along the projectile's arc (zero tearing jitter!)
      if (p.mods.waterTrail) {
        world.spawnStreamSegment(p.prevX, p.prevY, p.x, p.y, 1.9, MAT.WATER, p.vx * 0.62, p.vy * 0.62, false);
      }
      if (p.mods.oilTrail) {
        world.spawnStreamSegment(p.prevX, p.prevY, p.x, p.y, 1.9, MAT.OIL, p.vx * 0.62, p.vy * 0.62, false);
      }
      // Custom Wandsmith Trail Element (supports ANY liquid, powder, gas, fire, electric, or custom element!)
      if (p.customSpec && p.customSpec.trailMat > 0) {
        const tm = p.customSpec.trailMat;
        const tSt = MAT_STATE[tm];
        if (tSt === STATE.LIQUID) {
          world.spawnStreamSegment(p.prevX, p.prevY, p.x, p.y, 1.9, tm, p.vx * 0.55, p.vy * 0.55, false);
        } else if (tm === MAT.SPARK) {
          const tx = Math.floor(p.x), ty = Math.floor(p.y);
          if (world.inBounds(tx, ty)) {
            if (MAT_CONDUCTIVE[world.getCell(tx, ty)] > 0) world.electrify(tx, ty, 360, 0);
            else if (world.getCell(tx, ty) === MAT.AIR) world.setCell(tx, ty, MAT.SPARK, 8);
          }
        } else if (tSt === STATE.GAS) {
          const segDist = Math.hypot(p.x - p.prevX, p.y - p.prevY);
          const nPts = Math.max(1, Math.min(5, Math.ceil(segDist / 2.5)));
          const gRad = p.customSpec._isStreamCarrier ? Math.max(2.4, p.radius * 1.05) : 2.2;
          for (let k = 0; k <= nPts; k++) {
            const t = k / nPts;
            world.paintCircle(p.prevX + (p.x - p.prevX) * t, p.prevY + (p.y - p.prevY) * t, gRad, tm, false);
          }
          if (p.customSpec._streamTrail2 === MAT.SPARK || p.customSpec.impactMod === 'electrify') {
            world.electrify(Math.floor(p.x), Math.floor(p.y), 360, 0);
          } else if (p.customSpec._streamTrail2 > 0) {
            world.paintCircle(p.x, p.y, 1.6, p.customSpec._streamTrail2, false);
          }
        } else if (Math.random() < 0.65) {
          world.paintCircle(p.x, p.y, 1.6, tm, false);
        }
      }

      if (impacted || p.life <= 0) {
        this._resolveProjectileImpact(p);
        this.projectiles.splice(i, 1);
      }
    }
  }

  _emitLightningImpactBurst(ix, iy, radius = 10, count = 2) {
    const world = this.world;
    world.electrify(ix, iy, 420, 0);
    // Snap only into conductors within the tight aimed strike radius (no cross-screen auto-trigger)
    const hit = world.findNearbyConductor(ix, iy, Math.max(6, radius), 0, false);
    if (hit) {
      world.emitArc(ix, iy, hit.x, hit.y, 1.15, 7);
      world.electrify(hit.x, hit.y, 380, 0);
    }
    // Emit tight, surgical grounding forks around the actual strike point
    for (let k = 0; k < count; k++) {
      const ang = (k / Math.max(1, count)) * Math.PI * 2 + (Math.random() - 0.5) * 0.9;
      const dist = 5 + Math.random() * Math.max(4, radius * 0.7);
      const tx = Math.max(2, Math.min(world.width - 3, Math.round(ix + Math.cos(ang) * dist)));
      const ty = Math.max(2, Math.min(world.height - 3, Math.round(iy + Math.sin(ang) * dist)));
      world.emitArc(ix, iy, tx, ty, 0.85, 6);
      if (MAT_CONDUCTIVE[world.getCell(tx, ty)] > 0) {
        world.electrify(tx, ty, 240, 1);
      }
    }
  }

  _deliverCustomMaterial(ix, iy, matId, radius, vx, vy) {
    const world = this.world;
    if (!matId || matId <= 0) return;
    const st = MAT_STATE[matId];
    const r = Math.max(2, Math.min(12, radius || 5));
    if (st === STATE.LIQUID) {
      const blobs = Math.max(3, Math.min(8, Math.round(r * 1.1)));
      const blobR = Math.max(1.8, Math.min(3.4, r * 0.48));
      world.spawnBlobBurst(ix, iy, matId, blobs, blobR, 48, 145, -vx * 0.14, -55);
    } else if (matId === MAT.SPARK) {
      this._emitLightningImpactBurst(ix, iy, Math.max(8, r * 1.6), 2);
    } else if (st === STATE.GAS) {
      const gasLife = matId === MAT.FIRE ? 42 : (matId === MAT.STEAM ? 120 : 80);
      const r2 = (r * 1.35) * (r * 1.35);
      const span = Math.ceil(r * 1.4);
      for (let dy = -span; dy <= span; dy++) {
        for (let dx = -span; dx <= span; dx++) {
          if (dx * dx + dy * dy > r2) continue;
          const nx = ix + dx, ny = iy + dy;
          if (world.inBounds(nx, ny) && world.getCell(nx, ny) === MAT.AIR) {
            world.setCell(nx, ny, matId, gasLife);
          }
        }
      }
    } else if (st === STATE.POWDER) {
      const blobs = Math.max(3, Math.min(8, Math.round(r * 1.0)));
      world.spawnBlobBurst(ix, iy, matId, blobs, Math.max(1.8, r * 0.44), 40, 115, -vx * 0.12, -50);
    } else {
      world.paintCircle(ix, iy, r, matId, false);
    }
  }

  _resolveProjectileImpact(p) {
    const ix = Math.max(6, Math.min(this.world.width - 7, Math.floor(p.x)));
    const iy = Math.max(6, Math.min(this.world.height - 7, Math.floor(p.y)));
    const world = this.world;

    // Custom Wandsmith Modular Projectile Resolution
    if (p.customSpec) {
      const cs = p.customSpec;
      const rad = cs.radius || 5;
      this._deliverCustomMaterial(ix, iy, cs.coreMat, rad, p.vx, p.vy);

      if (cs.impactMod === 'blast') {
        this._activeBlastOwner = p.owner;
        world.explode(ix, iy, Math.max(12, Math.round(rad * 3.0)), 0.4, 4);
        this._activeBlastOwner = null;
      } else if (cs.impactMod === 'bore') {
        world.damageCircle(ix, iy, Math.max(4.2, rad * 1.1), 3);
      } else if (cs.impactMod === 'electrify') {
        this._emitLightningImpactBurst(ix, iy, Math.max(9, rad * 1.7), 2);
      } else if (cs.impactMod === 'ignite') {
        world.paintCircle(ix, iy, Math.max(3.5, rad * 0.9), MAT.FIRE, false);
      } else if (cs.impactMod === 'kinetic') {
        const spd = Math.hypot(p.vx, p.vy) || 1;
        this._applyKineticPulse(ix, iy, Math.max(18, rad * 3.8), p.vx / spd, p.vy / spd, p.owner);
      }

      // If core is Steam & trail is Electric (or impactMod is electrify), charge the cloud cleanly
      if (cs.coreMat === MAT.STEAM && (cs.trailMat === MAT.SPARK || cs.impactMod === 'electrify')) {
        world.electrify(ix, iy, 650, 0);
      }

      // Cluster Bomb sub-munitions split cleanly on first impact!
      if (cs.chassis === 'cluster' && !cs._isSub) {
        const subMat = cs.trailMat > 0 ? cs.trailMat : cs.coreMat;
        for (let k = 0; k < 4; k++) {
          const ang = -Math.PI * 0.85 + (k / 3) * (Math.PI * 0.70);
          const subSpec = {
            ...cs,
            chassis: 'orb',
            coreMat: subMat,
            trailMat: 0,
            speed: 175 + Math.random() * 50,
            gravity: 280,
            radius: Math.max(2.5, rad * 0.6),
            pellets: 1,
            bounces: 0,
            _isSub: true,
          };
          this.spawnSpellProjectile(p.spellId, ix, iy - 3, ang, { ...p.mods, scatter: 1 }, null, p.owner, subSpec);
        }
      }

      if (!cs._isStreamCarrier) {
        this.flashes.push({ x: ix, y: iy, r: Math.max(8, rad * 1.8), life: 0.11, maxLife: 0.11, color: cs.color });
      }
      return;
    }

    // Selective & Gradual Terrain Destruction:
    // - Combat & trap spells preserve solid rock/brick/metal cover!
    // - Dedicated breach spells (DIG_BEAM, BOMB, ACID_GLOB) respect material hardness
    //   so wood/ice/dirt yield quickly while stone, brick, and metal crack progressively.
    if (p.spellId === 'FIRE_STREAM') {
      world.paintCircle(ix, iy, 2.0, MAT.FIRE, false);
      if (Math.random() < 0.22) world.paintCircle(ix, iy - 2, 1.3, MAT.SMOKE, false);
    } else if (p.spellId === 'SPARK_BOLT' || p.spellId === 'SPARK_TRIGGER') {
      this._emitLightningImpactBurst(ix, iy, 6, 1);
      this.flashes.push({ x: ix, y: iy, r: 8, life: 0.07, maxLife: 0.07, color: '#76e8ff' });
    } else if (p.spellId === 'FORCE_PULSE') {
      const spd = Math.hypot(p.vx, p.vy) || 1;
      this._applyKineticPulse(ix, iy, 28, p.vx / spd, p.vy / spd, p.owner);
    } else if (p.spellId === 'LIGHTNING') {
      this._emitLightningImpactBurst(ix, iy, 10, 2);
      this.flashes.push({ x: ix, y: iy, r: 16, life: 0.11, maxLife: 0.11, color: '#9df7ff' });
    } else if (p.spellId === 'FIREBALL') {
      // Focused combustion burst — ignites direct oil, wood, coal, sulfur & melts ice without spamming the room
      world.paintCircle(ix, iy, 6, MAT.FIRE, false);
      for (let dy = -8; dy <= 8; dy++) {
        for (let dx = -8; dx <= 8; dx++) {
          if (dx * dx + dy * dy > 64) continue;
          const nx = ix + dx, ny = iy + dy;
          if (!world.inBounds(nx, ny)) continue;
          const nm = world.getCell(nx, ny);
          if (nm === MAT.OIL) world.setCell(nx, ny, MAT.FIRE, 48);
          else if (nm === MAT.ICE) world.setCell(nx, ny, MAT.WATER);
          else if (nm === MAT.SULFUR) {
            world.setCell(nx, ny, MAT.FIRE, 46);
            if (ny > 1 && world.getCell(nx, ny - 1) === MAT.AIR) world.setCell(nx, ny - 1, MAT.TOXIC_GAS, 70);
          } else if (nm === MAT.COAL) world.setCell(nx, ny, MAT.EMBER, 120);
          else if (nm === MAT.WOOD || nm === MAT.PLANT) world.setCell(nx, ny, MAT.EMBER, 65);
          else if (nm === MAT.GUNPOWDER) world.queueExplosion(nx, ny, 20);
        }
      }
      this.flashes.push({ x: ix, y: iy, r: 16, life: 0.13, maxLife: 0.13, color: '#ff9638' });
      for (const wiz of this.wizards) {
        if (wiz.dead) continue;
        const dist = Math.hypot(wiz.x - ix, (wiz.y - wiz.h * 0.5) - iy);
        if (dist < 22) {
          const falloff = 1 - dist / 24;
          const scale = wiz.id === p.owner ? 0.35 : 1.0;
          wiz.hp = Math.max(0, wiz.hp - 22 * falloff * scale);
          wiz.coatings.fire = Math.min(100, wiz.coatings.fire + 50 * falloff);
          wiz.hurtFlash = 0.22;
          this._markAttacker(wiz, p.owner, 'Fireball');
          if (wiz.hp <= 0) this._handleWizardDeath(wiz);
        }
      }
    } else if (p.spellId === 'WATER_ORB') {
      world.spawnBlobBurst(ix, iy, MAT.WATER, 6, 2.5, 55, 160, -p.vx * 0.14, -62);
      this.flashes.push({ x: ix, y: iy, r: 14, life: 0.10, maxLife: 0.10, color: '#4cb3ff' });
    } else if (p.spellId === 'OIL_FLASK') {
      world.spawnBlobBurst(ix, iy, MAT.OIL, 5, 2.5, 52, 150, -p.vx * 0.14, -58);
      this.flashes.push({ x: ix, y: iy, r: 13, life: 0.10, maxLife: 0.10, color: '#9c7852' });
    } else if (p.spellId === 'LAVA_BOLT') {
      world.spawnBlobBurst(ix, iy, MAT.LAVA, 5, 2.3, 45, 125, -p.vx * 0.12, -50);
      this.flashes.push({ x: ix, y: iy, r: 14, life: 0.11, maxLife: 0.11, color: '#ff6e2b' });
    } else if (p.spellId === 'DIG_BEAM') {
      world.damageCircle(ix, iy, 6.2, 1);
      this.flashes.push({ x: ix, y: iy, r: 9, life: 0.08, maxLife: 0.08, color: '#f2c96b' });
    } else if (p.spellId === 'ACID_GLOB') {
      world.spawnBlobBurst(ix, iy, MAT.ACID, 5, 2.4, 48, 140, -p.vx * 0.12, -55);
      this.flashes.push({ x: ix, y: iy, r: 13, life: 0.10, maxLife: 0.10, color: '#7ae83e' });
    } else if (p.spellId === 'BOMB') {
      this._activeBlastOwner = p.owner;
      world.explode(ix, iy, 26, 0.5, 4);
      this._activeBlastOwner = null;
    }

    if (p.mods.explosive) {
      this._activeBlastOwner = p.owner;
      world.explode(ix, iy, 18, 0.45);
      this._activeBlastOwner = null;
    }
    if (p.mods.electricArc) {
      world.electrify(ix, iy, 360);
    }

    if (p.payload) {
      const bounceAngle = Math.atan2(-p.vy, -p.vx) + (Math.random() - 0.5) * 0.4;
      this.spawnSpellProjectile(
        p.payload,
        ix + Math.cos(bounceAngle) * 4,
        iy + Math.sin(bounceAngle) * 4,
        bounceAngle,
        { oilTrail: false, waterTrail: false, fireTrail: false, electricArc: false, explosive: false, piercingDig: false, scatter: 1 },
        null,
        p.owner
      );
    }
  }
}
