/**
 * Procedural Wand & Composable Spell-Stack Engine.
 * Wands roll procedural stats and hold ordered or shuffled spell slots
 * (modifiers, triggers, projectiles) evaluated like a stack machine.
 */

export const SPELLS = Object.freeze({
  // Modifiers (augment the next projectile(s) in the cast block)
  OIL_TRAIL: {
    id: 'OIL_TRAIL', name: 'Oil Trail', kind: 'mod', role: 'mod', terrainDamage: 'none', mana: 8, delay: 0,
    color: '#9c7852', badge: 'MOD', desc: 'Streams cohesive hydrophobic oil blobs in flight (no rock damage).',
  },
  WATER_TRAIL: {
    id: 'WATER_TRAIL', name: 'Water Trail', kind: 'mod', role: 'mod', terrainDamage: 'none', mana: 7, delay: 0,
    color: '#3b9eff', badge: 'MOD', desc: 'Streams cohesive conductive water blobs in flight (no rock damage).',
  },
  FIRE_TRAIL: {
    id: 'FIRE_TRAIL', name: 'Fire Trail', kind: 'mod', role: 'mod', terrainDamage: 'soft', mana: 9, delay: 0,
    color: '#ff8a2b', badge: 'MOD', desc: 'Trails live flames that ignite oil, wood, coal, and sulfur (no stone damage).',
  },
  ELECTRIC_ARC: {
    id: 'ELECTRIC_ARC', name: 'Electric Arc', kind: 'mod', role: 'mod', terrainDamage: 'none', mana: 14, delay: 2,
    color: '#63e8ff', badge: 'MOD', desc: 'Electrifies nearby water, copper, and metal mid-flight (no terrain damage).',
  },
  SCATTER_3: {
    id: 'SCATTER_3', name: 'Triple Scatter', kind: 'mod', role: 'mod', terrainDamage: 'none', mana: 12, delay: 3,
    color: '#e5c158', badge: 'MOD', desc: 'Splits the next spell into three fanned projectiles.',
  },
  EXPLOSIVE: {
    id: 'EXPLOSIVE', name: 'Blast Payload', kind: 'mod', role: 'breach', terrainDamage: 'blast', mana: 20, delay: 7,
    color: '#f2573f', badge: 'BRC', desc: 'Adds a tactical terrain-breaching blast on impact.',
  },
  PIERCING_DIG: {
    id: 'PIERCING_DIG', name: 'Tunnel Bore', kind: 'mod', role: 'breach', terrainDamage: 'carve', mana: 12, delay: 2,
    color: '#b8c4d4', badge: 'BRC', desc: 'Lets a spell bore shafts through rock, brick, and wood.',
  },

  // Trigger Spell
  SPARK_TRIGGER: {
    id: 'SPARK_TRIGGER', name: 'Spark Trigger', kind: 'trigger', role: 'trigger', terrainDamage: 'none', mana: 12, delay: 5,
    color: '#62e0ff', badge: 'TRG', desc: 'Precision bolt that casts the next spell on impact (preserves stone cover).',
  },

  // Direct Combat Spells (zero solid stone destruction)
  SPARK_BOLT: {
    id: 'SPARK_BOLT', name: 'Spark Bolt', kind: 'proj', role: 'combat', terrainDamage: 'none', mana: 10, delay: 10,
    color: '#76e8ff', badge: 'CMB', desc: 'Fast precision spark; conducts only on close contact.',
  },
  FORCE_PULSE: {
    id: 'FORCE_PULSE', name: 'Force Pulse', kind: 'proj', role: 'combat', terrainDamage: 'none', mana: 16, delay: 14,
    color: '#e6d896', badge: 'CMB', desc: 'Kinetic shockwave that shoves targets and liquid jets into setups.',
  },
  LIGHTNING: {
    id: 'LIGHTNING', name: 'Voltaic Bolt', kind: 'proj', role: 'combat', terrainDamage: 'none', mana: 24, delay: 18,
    color: '#7ef3ff', badge: 'CMB', desc: 'Surgical high-voltage bolt; aim directly into water, steam, or metal to trigger a surge.',
  },
  FIREBALL: {
    id: 'FIREBALL', name: 'Fireball', kind: 'proj', role: 'combat', terrainDamage: 'soft', mana: 24, delay: 18,
    color: '#ff7b24', badge: 'CMB', desc: 'Focused combustion burst that ignites oil, wood, and sulfur without breaking stone.',
  },

  // Pure Elemental Precision Streams (real physical pixel jets, zero vector balls)
  WATER_STREAM: {
    id: 'WATER_STREAM', name: 'Hydro Lance', kind: 'proj', role: 'trap', terrainDamage: 'none', mana: 14, delay: 4,
    color: '#2e9bff', badge: 'STR', desc: 'Fires a cohesive, aimed water jet; follow up with Fire or Electric for timed reactions.',
  },
  FIRE_STREAM: {
    id: 'FIRE_STREAM', name: 'Ember Lance', kind: 'proj', role: 'combat', terrainDamage: 'soft', mana: 16, delay: 5,
    color: '#ff8a24', badge: 'STR', desc: 'Fires a focused, narrow flame jet; nail water mid-air or on the ground to flash Steam.',
  },
  ACID_STREAM: {
    id: 'ACID_STREAM', name: 'Acid Lance', kind: 'proj', role: 'breach', terrainDamage: 'corrode', mana: 18, delay: 6,
    color: '#72e83e', badge: 'STR', desc: 'Fires a measured corrosive acid jet that etches stone, brick, and metal on direct contact.',
  },
  WATER_ORB: {
    id: 'WATER_ORB', name: 'Water Surge', kind: 'proj', role: 'trap', terrainDamage: 'none', mana: 18, delay: 14,
    color: '#3498f5', badge: 'TRP', desc: 'Launches an arcing water stream to soak a target zone for follow-up combos.',
  },
  OIL_FLASK: {
    id: 'OIL_FLASK', name: 'Oil Surge', kind: 'proj', role: 'trap', terrainDamage: 'none', mana: 18, delay: 14,
    color: '#8f6944', badge: 'TRP', desc: 'Launches a slick stream of hydrophobic oil to prime a surface before igniting.',
  },
  LAVA_BOLT: {
    id: 'LAVA_BOLT', name: 'Magma Surge', kind: 'proj', role: 'trap', terrainDamage: 'none', mana: 26, delay: 20,
    color: '#f54f1c', badge: 'TRP', desc: 'Streams heavy molten lava to vitrify sand into glass or forge obsidian on water.',
  },

  // Tactical Terrain Destruction Spells (escape routes, breach cover, drop overhead hazards)
  DIG_BEAM: {
    id: 'DIG_BEAM', name: 'Excavator', kind: 'proj', role: 'breach', terrainDamage: 'carve', mana: 10, delay: 8,
    color: '#f2c96b', badge: 'BRC', desc: 'Tactical carver: progressively chips stone/brick and opens overhead pockets.',
  },
  ACID_GLOB: {
    id: 'ACID_GLOB', name: 'Acid Torrent', kind: 'proj', role: 'breach', terrainDamage: 'corrode', mana: 22, delay: 16,
    color: '#7ae83e', badge: 'BRC', desc: 'Heavy corrosive acid surge that eats through stone, brick & metal floors.',
  },
  BOMB: {
    id: 'BOMB', name: 'Crater Charge', kind: 'proj', role: 'breach', terrainDamage: 'blast', mana: 34, delay: 26,
    color: '#e85d3c', badge: 'BRC', desc: 'Bouncing demolition charge that cracks reinforced walls and breaches terrain.',
  },
});

const MOD_IDS = ['OIL_TRAIL', 'WATER_TRAIL', 'FIRE_TRAIL', 'ELECTRIC_ARC', 'SCATTER_3', 'EXPLOSIVE', 'PIERCING_DIG'];
const COMBAT_PROJ_IDS = ['SPARK_BOLT', 'FORCE_PULSE', 'FIRE_STREAM', 'FIREBALL', 'LIGHTNING'];
const TRAP_PROJ_IDS = ['WATER_STREAM', 'WATER_ORB', 'OIL_FLASK', 'LAVA_BOLT'];
const BREACH_PROJ_IDS = ['DIG_BEAM', 'ACID_STREAM', 'ACID_GLOB', 'BOMB'];
const PROJ_IDS = [...COMBAT_PROJ_IDS, ...TRAP_PROJ_IDS, ...BREACH_PROJ_IDS];

const ADJECTIVES = ['Crackling', 'Volatile', 'Ashen', 'Voltaic', 'Alchemical', 'Sunken', 'Gilded', 'Charred', 'Tempest', 'Runed'];
const MATERIALS = ['Cedar', 'Copper', 'Ironwood', 'Basalt', 'Brass', 'Bone', 'Obsidian', 'Quartz', 'Amber'];
const FORMS = ['Wand', 'Rod', 'Staff', 'Scepter', 'Catalyst', 'Spire'];

const STAFF_PALETTES = [
  { body: '#8f5d38', trim: '#d9a441', gem: '#66e6ff' },
  { body: '#606d7a', trim: '#b8c7d9', gem: '#ff8a2b' },
  { body: '#4f3a2e', trim: '#c77c3c', gem: '#7ef043' },
  { body: '#3b4958', trim: '#d6bc68', gem: '#ff5232' },
  { body: '#7c6b53', trim: '#e0d6b8', gem: '#42a5ff' },
];

let _wandUid = 1;
let _customSpellUid = 1;

export const CUSTOM_SPELLS = {};

export function getSpell(id) {
  return SPELLS[id] || CUSTOM_SPELLS[id] || null;
}

const CHASSIS_META = {
  stream:  { label: 'Elemental Stream', badge: 'STR', speed: 260, gravity: 0,   bounces: 0, pellets: 1 },
  bolt:    { label: 'Arcane Jet',       badge: 'JET', speed: 440, gravity: 15,  bounces: 0, pellets: 1 },
  orb:     { label: 'Arcing Surge',     badge: 'ARC', speed: 265, gravity: 215, bounces: 0, pellets: 1 },
  shotgun: { label: 'Scatter Spray',    badge: 'SPR', speed: 340, gravity: 85,  bounces: 0, pellets: 5 },
  bouncer: { label: 'Ricochet Stream',  badge: 'RIC', speed: 310, gravity: 280, bounces: 4, pellets: 1 },
  cluster: { label: 'Cluster Burst',    badge: 'CLU', speed: 255, gravity: 245, bounces: 1, pellets: 1 },
};

const IMPACT_META = {
  splash:    { label: 'Burst / Coat',     terrainDamage: 'none' },
  blast:     { label: 'Explosive Breach', terrainDamage: 'blast' },
  bore:      { label: 'Tunnel Bore',      terrainDamage: 'carve' },
  electrify: { label: 'Voltaic Surge',    terrainDamage: 'none' },
  ignite:    { label: 'Ignite / Combust', terrainDamage: 'soft' },
  kinetic:   { label: 'Kinetic Shove',    terrainDamage: 'none' },
};

/**
 * Registers a Wandsmith ("Gunsmith for Wands") custom modular elemental spell.
 */
export function registerCustomSpell(spec) {
  const id = `CUSTOM_SPELL_${_customSpellUid++}`;
  const chassis = CHASSIS_META[spec.chassis] ? spec.chassis : 'stream';
  const impactMod = IMPACT_META[spec.impactMod] ? spec.impactMod : 'splash';
  const cMeta = CHASSIS_META[chassis];
  const iMeta = IMPACT_META[impactMod];
  const pellets = Math.max(1, Math.min(7, Math.round(spec.pellets ?? cMeta.pellets)));
  const radius = Math.max(2, Math.min(12, Number(spec.radius ?? 5)));
  const speed = Math.max(120, Math.min(640, Number(spec.speed ?? cMeta.speed)));
  const gravity = Math.max(0, Math.min(440, Number(spec.gravity ?? cMeta.gravity)));
  const bounces = Math.max(0, Math.min(6, Math.round(spec.bounces ?? cMeta.bounces)));
  const coreMat = Number(spec.coreMat ?? 7);
  const trailMat = spec.trailMat !== undefined && spec.trailMat !== null ? Number(spec.trailMat) : 0;
  const color = spec.color || '#66e6ff';
  const coreLabel = spec.coreName || `Element #${coreMat}`;
  const trailLabel = trailMat > 0 ? (spec.trailName || `Element #${trailMat}`) : null;
  const mana = chassis === 'stream'
    ? Math.max(2, Math.min(5, Math.round(2 + (pellets - 1) * 0.6)))
    : Math.max(
      6,
      Math.min(45, Math.round(8 + pellets * 2 + radius * 0.8 + (impactMod === 'blast' ? 12 : impactMod === 'electrify' ? 8 : 2)))
    );
  const desc = `${cMeta.label} carrying ${coreLabel}${trailLabel ? ` + ${trailLabel} trail` : ''} (${iMeta.label}).`;

  const spellObj = {
    id,
    name: spec.spellName || `${coreLabel} ${cMeta.label}`,
    kind: 'proj',
    role: 'custom',
    terrainDamage: iMeta.terrainDamage,
    mana,
    delay: chassis === 'stream' ? 0 : Math.max(1, Math.round((spec.castDelay ?? 0.14) * 40)),
    color,
    badge: cMeta.badge,
    desc,
    custom: true,
    customSpec: {
      chassis,
      coreMat,
      trailMat,
      impactMod,
      speed,
      gravity,
      radius,
      pellets,
      bounces,
      color,
      coreName: coreLabel,
      trailName: trailLabel,
    },
  };
  CUSTOM_SPELLS[id] = spellObj;
  return spellObj;
}

export function createCustomGunsmithWand(config) {
  const spell = registerCustomSpell(config);
  const isStream = spell.customSpec.chassis === 'stream';
  const defaultDelay = isStream ? 0.28 : 0.34;
  const castDelay = Math.max(0.03, Math.min(0.6, Number(config.castDelay ?? defaultDelay)));
  const isRapidStream = isStream && castDelay <= 0.08;
  const spreadDeg = Math.max(0, Math.min(28, Number(config.spreadDeg ?? (spell.customSpec.chassis === 'shotgun' ? 12 : 1))));
  const name = String(config.name || `${spell.customSpec.coreName} Caster`).trim().slice(0, 26) || 'Custom Wand';
  const gem = config.gem || spell.color || '#66e6ff';
  const temporary = Boolean(config.temporary);
  const maxAmmo = temporary ? Math.max(1, Math.min(200, Math.round(Number(config.maxAmmo ?? 12)))) : null;
  const spells = isRapidStream
    ? [spell.id, spell.id, spell.id, spell.id, spell.id, spell.id]
    : [spell.id];
  return createWand({
    name,
    palette: { body: '#414c5e', trim: '#e0b858', gem },
    manaMax: isRapidStream ? 260 : 120,
    manaRegen: isRapidStream ? 140 : 42,
    castDelay,
    rechargeTime: isRapidStream ? 0.04 : Math.max(0.22, castDelay * 1.1),
    spreadDeg,
    multicast: 1,
    shuffle: false,
    capacity: spells.length,
    spells,
    temporary,
    maxAmmo,
  });
}

export function createWand(spec) {
  const spells = [...spec.spells];
  const temporary = Boolean(spec.temporary);
  const maxAmmo = temporary ? Math.max(1, Math.min(200, Math.round(Number(spec.maxAmmo ?? 12)))) : null;
  return {
    uid: _wandUid++,
    name: spec.name,
    palette: spec.palette || STAFF_PALETTES[0],
    manaMax: spec.manaMax ?? 120,
    mana: spec.manaMax ?? 120,
    manaRegen: spec.manaRegen ?? 34,     // per second
    castDelay: spec.castDelay ?? 0.30,   // seconds
    rechargeTime: spec.rechargeTime ?? 0.45,
    spreadDeg: spec.spreadDeg ?? 1,
    multicast: spec.multicast ?? 1,
    shuffle: Boolean(spec.shuffle),
    capacity: spec.capacity ?? spells.length,
    spells,
    temporary,
    maxAmmo,
    ammo: maxAmmo,
    deck: spells.map((_, i) => i),
    cursor: 0,
    cooldown: 0,
    recharging: false,
  };
}

export function createStarterWands() {
  // Competitive single-element precision loadout: one pure element per wand, zero auto-combos.
  // Swap wands (1-4 / Q / scroll) and time & aim follow-up shots to trigger deliberate reactions.
  return [
    createWand({
      name: 'Hydro Lance',
      palette: { body: '#3a556a', trim: '#a6c4db', gem: '#2e9bff' },
      manaMax: 100, manaRegen: 38, castDelay: 0.30, rechargeTime: 0.30,
      spreadDeg: 0, multicast: 1, shuffle: false, capacity: 2,
      spells: ['WATER_STREAM'],
    }),
    createWand({
      name: 'Ember Lance',
      palette: { body: '#5a3a26', trim: '#d97a32', gem: '#ff8a24' },
      manaMax: 100, manaRegen: 36, castDelay: 0.34, rechargeTime: 0.34,
      spreadDeg: 0, multicast: 1, shuffle: false, capacity: 2,
      spells: ['FIRE_STREAM'],
    }),
    createWand({
      name: 'Voltaic Bolt',
      palette: { body: '#465870', trim: '#e2bc58', gem: '#76e8ff' },
      manaMax: 100, manaRegen: 32, castDelay: 0.44, rechargeTime: 0.44,
      spreadDeg: 0, multicast: 1, shuffle: false, capacity: 2,
      spells: ['LIGHTNING'],
    }),
    createWand({
      name: 'Acid Lance',
      palette: { body: '#454836', trim: '#c7b458', gem: '#7ae83e' },
      manaMax: 100, manaRegen: 34, castDelay: 0.40, rechargeTime: 0.40,
      spreadDeg: 0, multicast: 1, shuffle: false, capacity: 2,
      spells: ['ACID_STREAM'],
    }),
  ];
}

export function generateProceduralWand(rngFn = Math.random, tier = 1) {
  const pick = (arr) => arr[Math.floor(rngFn() * arr.length) % arr.length];
  const name = `${pick(ADJECTIVES)} ${pick(MATERIALS)} ${pick(FORMS)}`;
  const palette = pick(STAFF_PALETTES);

  const t = Math.max(1, Math.min(3, tier));
  const capacity = 2 + t; // focused 3..5 slot wands
  const shuffle = false;
  const multicast = 1; // single deliberate cast per trigger pull (no chaotic multi-element barrages)
  const manaMax = 95 + t * 25 + Math.floor(rngFn() * 45);
  const manaRegen = 28 + t * 7 + Math.floor(rngFn() * 14);
  const castDelay = +(Math.max(0.24, 0.36 + rngFn() * 0.16 - (t - 1) * 0.04)).toFixed(2);
  const rechargeTime = +(Math.max(0.32, 0.42 + rngFn() * 0.24 - (t - 1) * 0.05)).toFixed(2);
  const spreadDeg = Math.floor(rngFn() * 3); // tight 0..2° precision

  // Pure single-element tactical archetypes — combos require swapping wands with aim & timing!
  const spells = [];
  const archetype = Math.floor(rngFn() * 5);

  if (archetype === 0) {
    // Pure Hydro Precision
    const sp = rngFn() < 0.65 ? 'WATER_STREAM' : 'WATER_ORB';
    spells.push(sp, sp);
  } else if (archetype === 1) {
    // Pure Pyromancy
    const sp = rngFn() < 0.7 ? 'FIRE_STREAM' : 'FIREBALL';
    spells.push(sp, sp);
  } else if (archetype === 2) {
    // Pure Voltaic Precision
    const sp = rngFn() < 0.65 ? 'LIGHTNING' : 'SPARK_BOLT';
    spells.push(sp, sp);
  } else if (archetype === 3) {
    // Pure Corrosive / Breacher
    const sp = rngFn() < 0.55 ? 'ACID_STREAM' : (rngFn() < 0.5 ? 'DIG_BEAM' : 'BOMB');
    if (t >= 2 && rngFn() < 0.35) spells.push('PIERCING_DIG', sp);
    else spells.push(sp, sp);
  } else {
    // Pure Kinetic / Utility Setup
    const sp = rngFn() < 0.6 ? 'FORCE_PULSE' : 'OIL_FLASK';
    spells.push(sp, sp);
  }

  return createWand({
    name,
    palette,
    manaMax,
    manaRegen,
    castDelay,
    rechargeTime,
    spreadDeg,
    multicast,
    shuffle,
    capacity: Math.max(capacity, spells.length),
    spells,
  });
}

/**
 * Evaluates the next cast block from a wand's spell stack.
 * Consumes modifiers + triggers + projectiles, deducts mana, and returns
 * a list of projectile descriptors ready to spawn.
 */
export function evaluateWandCast(wand, rngFn = Math.random) {
  if (wand.cooldown > 0 || wand.spells.length === 0) return null;
  if (wand.temporary && wand.ammo !== null && wand.ammo <= 0) return null;

  if (!wand.deck || wand.deck.length !== wand.spells.length) {
    wand.deck = wand.spells.map((_, i) => i);
  }
  if (wand.cursor === 0) {
    for (let i = 0; i < wand.deck.length; i++) wand.deck[i] = i;
    if (wand.shuffle) {
      for (let i = wand.deck.length - 1; i > 0; i--) {
        const j = Math.floor(rngFn() * (i + 1));
        const tmp = wand.deck[i];
        wand.deck[i] = wand.deck[j];
        wand.deck[j] = tmp;
      }
    }
  }

  const draws = [];
  let remainingProjectiles = wand.multicast;
  let totalMana = 0;
  let totalDelay = wand.castDelay;
  const mods = {
    oilTrail: false,
    waterTrail: false,
    fireTrail: false,
    electricArc: false,
    explosive: false,
    piercingDig: false,
    scatter: 1,
  };

  let wrapped = false;
  let safety = 0;
  const maxSteps = wand.spells.length * 2 + 2;

  while (remainingProjectiles > 0 && safety < maxSteps) {
    safety++;
    if (wand.cursor >= wand.deck.length) {
      wand.cursor = 0;
      wrapped = true;
      // If we already collected projectiles, stop at recharge boundary;
      // if we only collected dangling modifiers, wrap once to attach them to the first projectile!
      if (draws.length > 0 || safety > wand.spells.length + 1) break;
    }

    const slotIdx = wand.deck[wand.cursor++];
    const spellId = wand.spells[slotIdx];
    const spell = getSpell(spellId);
    if (!spell) continue;

    if (totalMana + spell.mana > wand.mana && draws.length === 0) {
      wand.cursor = Math.max(0, wand.cursor - 1);
      return null;
    }
    if (totalMana + spell.mana > wand.mana) {
      wand.cursor = Math.max(0, wand.cursor - 1);
      break;
    }

    totalMana += spell.mana;
    totalDelay += spell.delay * 0.012;

    if (spell.kind === 'mod') {
      if (spellId === 'OIL_TRAIL') mods.oilTrail = true;
      else if (spellId === 'WATER_TRAIL') mods.waterTrail = true;
      else if (spellId === 'FIRE_TRAIL') mods.fireTrail = true;
      else if (spellId === 'ELECTRIC_ARC') mods.electricArc = true;
      else if (spellId === 'EXPLOSIVE') mods.explosive = true;
      else if (spellId === 'PIERCING_DIG') mods.piercingDig = true;
      else if (spellId === 'SCATTER_3') mods.scatter = Math.min(5, mods.scatter + 2);
      continue;
    }

    if (spell.kind === 'trigger') {
      let payload = null;
      if (wand.cursor < wand.deck.length) {
        const nextId = wand.spells[wand.deck[wand.cursor++]];
        const nextSpell = getSpell(nextId);
        if (nextSpell && nextSpell.kind === 'proj' && totalMana + nextSpell.mana <= wand.mana) {
          totalMana += nextSpell.mana;
          payload = nextId;
        }
      }
      draws.push({
        spellId: 'SPARK_TRIGGER',
        payload,
        mods: { ...mods },
      });
      remainingProjectiles--;
      continue;
    }

    if (spell.kind === 'proj') {
      draws.push({
        spellId,
        payload: null,
        mods: { ...mods },
      });
      remainingProjectiles--;
    }
  }

  if (wand.cursor >= wand.deck.length) {
    wand.cursor = 0;
    wrapped = true;
  }

  if (draws.length === 0) return null;

  wand.mana = Math.max(0, wand.mana - totalMana);
  wand.recharging = wrapped;
  wand.cooldown = wrapped ? Math.max(totalDelay, wand.rechargeTime) : totalDelay;

  let broke = false;
  if (wand.temporary && wand.ammo !== null) {
    wand.ammo = Math.max(0, wand.ammo - 1);
    if (wand.ammo <= 0) broke = true;
  }

  return {
    draws,
    spreadDeg: wand.spreadDeg,
    recharged: wrapped,
    broke,
  };
}
