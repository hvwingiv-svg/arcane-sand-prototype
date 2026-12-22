/**
 * Data-oriented material definitions and property tables (32 simulated elements).
 * Designed with flat typed lookup tables so every constant and array
 * ports cleanly 1-to-1 to a native Rust or C++ custom engine.
 */

export const MAT = Object.freeze({
  AIR: 0,
  STONE: 1,
  DIRT: 2,
  WOOD: 3,
  METAL: 4,
  SAND: 5,
  GUNPOWDER: 6,
  WATER: 7,
  OIL: 8,
  ACID: 9,
  LAVA: 10,
  FIRE: 11,
  STEAM: 12,
  SMOKE: 13,
  TOXIC_GAS: 14,
  SPARK: 15,
  EMBER: 16,
  OBSIDIAN: 17,
  BEDROCK: 18,
  PLANT: 19,
  BRICK: 20,
  COPPER: 21,
  COAL: 22,
  ICE: 23,
  MUD: 24,
  CRYSTAL: 25,
  SULFUR: 26,
  GOLD: 27,
  GLASS: 28,
  DENSE_ROCK: 29,
  SLIME: 30,
  VAULT_STEEL: 31,
  RUST: 32,
  RUST_FLAKE: 33,
});

export const CUSTOM_MAT_START = 34;
export const MAX_CUSTOM_MATS = 8;
export const MAT_COUNT = CUSTOM_MAT_START + MAX_CUSTOM_MATS;

export const STATE = Object.freeze({
  EMPTY: 0,
  SOLID: 1,
  POWDER: 2,
  LIQUID: 3,
  GAS: 4,
});

// Real-world densities encoded in 0.01 g/cm³ (10 kg/m³) so Water = 100 (= 1.00 g/cm³ ≈ 237 g/cup).
// Oil = 87 (206 g/cup), Slime = 112 (265 g/cup), Acid = 145 (343 g/cup), Sand = 160 (379 g/cup),
// Lava = 280 (662 g/cup), Steel = 785 (1,857 g/cup), Copper = 896 (2,120 g/cup), Gold = 1932 (4,571 g/cup).
export const MAT_INFO = [
  { id: MAT.AIR,         name: 'Air',           state: STATE.EMPTY,  density: 0,    flammable: 0,  conductive: 0, dispersion: 0, hardness: 0,   color: [18, 22, 29],   jitter: 0,  emissive: 0 },
  { id: MAT.STONE,       name: 'Stone',         state: STATE.SOLID,  density: 270,  flammable: 0,  conductive: 0, dispersion: 0, hardness: 3,   color: [92, 97, 108],  jitter: 14, emissive: 0 },
  { id: MAT.DIRT,        name: 'Dirt',          state: STATE.SOLID,  density: 145,  flammable: 0,  conductive: 0, dispersion: 0, hardness: 1,   color: [112, 82, 56],  jitter: 14, emissive: 0 },
  { id: MAT.WOOD,        name: 'Wood',          state: STATE.SOLID,  density: 72,   flammable: 48, conductive: 0, dispersion: 0, hardness: 2,   color: [134, 88, 48],  jitter: 12, emissive: 0 },
  { id: MAT.METAL,       name: 'Metal',         state: STATE.SOLID,  density: 785,  flammable: 0,  conductive: 4, dispersion: 0, hardness: 7,   color: [138, 152, 168],jitter: 10, emissive: 0 },
  { id: MAT.SAND,        name: 'Sand',          state: STATE.POWDER, density: 160,  flammable: 0,  conductive: 0, dispersion: 1, hardness: 1,   color: [204, 174, 114],jitter: 16, emissive: 0 },
  { id: MAT.GUNPOWDER,   name: 'Gunpowder',     state: STATE.POWDER, density: 105,  flammable: 95, conductive: 0, dispersion: 1, hardness: 1,   color: [58, 56, 62],   jitter: 10, emissive: 0 },
  { id: MAT.WATER,       name: 'Water',         state: STATE.LIQUID, density: 100,  flammable: 0,  conductive: 2, dispersion: 8, hardness: 0,   color: [46, 134, 214], jitter: 10, emissive: 0 },
  { id: MAT.OIL,         name: 'Oil',           state: STATE.LIQUID, density: 87,   flammable: 85, conductive: 0, dispersion: 5, hardness: 0,   color: [56, 44, 34],   jitter: 8,  emissive: 0 },
  { id: MAT.ACID,        name: 'Acid',          state: STATE.LIQUID, density: 145,  flammable: 0,  conductive: 1, dispersion: 6, hardness: 0,   color: [114, 232, 62], jitter: 14, emissive: 2, light: [118, 255, 76] },
  { id: MAT.LAVA,        name: 'Lava',          state: STATE.LIQUID, density: 280,  flammable: 0,  conductive: 0, dispersion: 1, hardness: 0,   color: [242, 92, 24],  jitter: 20, emissive: 3, light: [255, 118, 36] },
  { id: MAT.FIRE,        name: 'Fire',          state: STATE.GAS,    density: -40,  flammable: 0,  conductive: 0, dispersion: 2, hardness: 0,   color: [255, 148, 36], jitter: 28, emissive: 3, light: [255, 176, 56] },
  { id: MAT.STEAM,       name: 'Steam',         state: STATE.GAS,    density: -32,  flammable: 0,  conductive: 2, dispersion: 4, hardness: 0,   color: [218, 234, 248],jitter: 10, emissive: 0 },
  { id: MAT.SMOKE,       name: 'Smoke',         state: STATE.GAS,    density: -10,  flammable: 0,  conductive: 0, dispersion: 5, hardness: 0,   color: [42, 44, 52],   jitter: 18, emissive: 0 },
  { id: MAT.TOXIC_GAS,   name: 'Toxic Gas',     state: STATE.GAS,    density: -8,   flammable: 12, conductive: 0, dispersion: 3, hardness: 0,   color: [132, 212, 82], jitter: 14, emissive: 1, light: [128, 220, 82] },
  { id: MAT.SPARK,       name: 'Electric',      state: STATE.GAS,    density: 0,    flammable: 0,  conductive: 3, dispersion: 2, hardness: 0,   color: [110, 236, 255],jitter: 18, emissive: 3, light: [130, 240, 255] },
  { id: MAT.EMBER,       name: 'Ember',         state: STATE.SOLID,  density: 65,   flammable: 0,  conductive: 0, dispersion: 0, hardness: 1,   color: [216, 76, 28],  jitter: 24, emissive: 2, light: [236, 94, 34] },
  { id: MAT.OBSIDIAN,    name: 'Obsidian',      state: STATE.SOLID,  density: 240,  flammable: 0,  conductive: 0, dispersion: 0, hardness: 12,  color: [46, 52, 68],   jitter: 10, emissive: 0 },
  { id: MAT.BEDROCK,     name: 'Bedrock',       state: STATE.SOLID,  density: 3000, flammable: 0,  conductive: 0, dispersion: 0, hardness: 255, color: [34, 38, 46],   jitter: 6,  emissive: 0 },
  { id: MAT.PLANT,       name: 'Moss',          state: STATE.SOLID,  density: 55,   flammable: 45, conductive: 0, dispersion: 0, hardness: 1,   color: [62, 132, 68],  jitter: 14, emissive: 0 },
  { id: MAT.BRICK,       name: 'Brick',         state: STATE.SOLID,  density: 192,  flammable: 0,  conductive: 0, dispersion: 0, hardness: 5,   color: [118, 108, 98], jitter: 10, emissive: 0 },
  { id: MAT.COPPER,      name: 'Copper',        state: STATE.SOLID,  density: 896,  flammable: 0,  conductive: 4, dispersion: 0, hardness: 6,   color: [194, 114, 68], jitter: 12, emissive: 0 },
  { id: MAT.COAL,        name: 'Coal',          state: STATE.SOLID,  density: 135,  flammable: 60, conductive: 0, dispersion: 0, hardness: 2,   color: [42, 44, 48],   jitter: 10, emissive: 0 },
  { id: MAT.ICE,         name: 'Ice',           state: STATE.SOLID,  density: 92,   flammable: 0,  conductive: 1, dispersion: 0, hardness: 1,   color: [136, 206, 238],jitter: 10, emissive: 0 },
  { id: MAT.MUD,         name: 'Mud',           state: STATE.POWDER, density: 182,  flammable: 0,  conductive: 0, dispersion: 1, hardness: 1,   color: [78, 60, 44],   jitter: 12, emissive: 0 },
  { id: MAT.CRYSTAL,     name: 'Crystal',       state: STATE.SOLID,  density: 265,  flammable: 0,  conductive: 2, dispersion: 0, hardness: 3,   color: [88, 214, 198], jitter: 14, emissive: 2, light: [84, 232, 218] },
  { id: MAT.SULFUR,      name: 'Sulfur',        state: STATE.POWDER, density: 135,  flammable: 90, conductive: 0, dispersion: 1, hardness: 1,   color: [216, 198, 62], jitter: 16, emissive: 0 },
  { id: MAT.GOLD,        name: 'Gold Ore',      state: STATE.POWDER, density: 1932, flammable: 0,  conductive: 3, dispersion: 1, hardness: 2,   color: [232, 186, 62], jitter: 16, emissive: 0 },
  { id: MAT.GLASS,       name: 'Glass',         state: STATE.SOLID,  density: 250,  flammable: 0,  conductive: 0, dispersion: 0, hardness: 1,   color: [176, 224, 232],jitter: 8,  emissive: 0 },
  { id: MAT.DENSE_ROCK,  name: 'Dense Rock',    state: STATE.SOLID,  density: 305,  flammable: 0,  conductive: 0, dispersion: 0, hardness: 6,   color: [66, 72, 84],   jitter: 12, emissive: 0 },
  { id: MAT.SLIME,       name: 'Slime',         state: STATE.LIQUID, density: 112,  flammable: 0,  conductive: 0, dispersion: 2, hardness: 0,   sticky: 85, color: [162, 78, 186], jitter: 14, emissive: 1, light: [176, 94, 222] },
  { id: MAT.VAULT_STEEL, name: 'Vault Steel',   state: STATE.SOLID,  density: 850,  flammable: 0,  conductive: 4, dispersion: 0, hardness: 10,  color: [98, 112, 128], jitter: 8,  emissive: 0 },
  { id: MAT.RUST,        name: 'Rusted Copper', state: STATE.SOLID,  density: 390,  flammable: 0,  conductive: 1, dispersion: 0, hardness: 1,   color: [72, 150, 120], jitter: 18, emissive: 0 },
  { id: MAT.RUST_FLAKE,  name: 'Rust Flakes',   state: STATE.POWDER, density: 240,  flammable: 0,  conductive: 0, dispersion: 1, hardness: 0,   color: [96, 138, 108], jitter: 20, emissive: 0 },
];

// Flat typed lookup arrays for hot inner loops (mirrors Rust/C++ static LUTs)
export const MAT_STATE = new Uint8Array(MAT_COUNT);
export const MAT_DENSITY = new Int16Array(MAT_COUNT);
export const MAT_FLAMMABLE = new Uint8Array(MAT_COUNT);
export const MAT_CONDUCTIVE = new Uint8Array(MAT_COUNT);
export const MAT_DISPERSION = new Uint8Array(MAT_COUNT);
export const MAT_HARDNESS = new Uint8Array(MAT_COUNT);
export const MAT_EMISSIVE = new Uint8Array(MAT_COUNT);
export const MAT_COLOR_R = new Uint8Array(MAT_COUNT);
export const MAT_COLOR_G = new Uint8Array(MAT_COUNT);
export const MAT_COLOR_B = new Uint8Array(MAT_COUNT);
export const MAT_JITTER = new Uint8Array(MAT_COUNT);
// Optical opacity for dynamic shadow & GI lighting: 0 = air/gas, 1 = translucent (glass/crystal/water), 2 = opaque shadow caster
export const MAT_OPACITY = new Uint8Array(MAT_COUNT);
export const MAT_LIGHT_R = new Uint8Array(MAT_COUNT);
export const MAT_LIGHT_G = new Uint8Array(MAT_COUNT);
export const MAT_LIGHT_B = new Uint8Array(MAT_COUNT);

// Per-element flow personality.
// MAT_VISCOSITY: granular 0..100 scale (0 = ultra-thin water, 25 = syrupy oil, 55 = honey, 70 = gooey slime, 90+ = molten lava/pitch).
// MAT_FRICTION: powder slide chance out of 8 per tick (8 = free-flowing, 1 = sticky clumps).
// MAT_REPOSE: powders that need an open side cell before sliding (steeper piles / angle of repose).
// MAT_STICKY: 0..100 adhesive webbing strength (0 = non-sticky; >0 forms elastic spider-web strands on players).
export const MAT_VISCOSITY = new Uint8Array(MAT_COUNT);
export const MAT_FRICTION = new Uint8Array(MAT_COUNT).fill(8);
export const MAT_REPOSE = new Uint8Array(MAT_COUNT);
export const MAT_STICKY = new Uint8Array(MAT_COUNT);

for (const info of MAT_INFO) {
  const i = info.id;
  MAT_STATE[i] = info.state;
  MAT_DENSITY[i] = info.density;
  MAT_FLAMMABLE[i] = info.flammable;
  MAT_CONDUCTIVE[i] = info.conductive;
  MAT_DISPERSION[i] = info.dispersion;
  MAT_HARDNESS[i] = info.hardness;
  MAT_EMISSIVE[i] = info.emissive;
  MAT_STICKY[i] = info.sticky || 0;
  MAT_COLOR_R[i] = info.color[0];
  MAT_COLOR_G[i] = info.color[1];
  MAT_COLOR_B[i] = info.color[2];
  MAT_JITTER[i] = info.jitter;
  if (info.state === STATE.EMPTY || info.state === STATE.GAS) {
    MAT_OPACITY[i] = 0;
  } else if (info.state === STATE.LIQUID || i === MAT.GLASS || i === MAT.ICE || i === MAT.CRYSTAL) {
    MAT_OPACITY[i] = 1;
  } else {
    MAT_OPACITY[i] = 2;
  }
  if (info.light) {
    MAT_LIGHT_R[i] = info.light[0];
    MAT_LIGHT_G[i] = info.light[1];
    MAT_LIGHT_B[i] = info.light[2];
  } else if (info.emissive > 0) {
    MAT_LIGHT_R[i] = info.color[0];
    MAT_LIGHT_G[i] = info.color[1];
    MAT_LIGHT_B[i] = info.color[2];
  }
}

MAT_VISCOSITY[MAT.WATER] = 4;  // thin, fast
MAT_VISCOSITY[MAT.ACID] = 8;   // thin, aggressive
MAT_VISCOSITY[MAT.OIL] = 28;   // moderately syrupy
MAT_VISCOSITY[MAT.SLIME] = 66; // gooey, slow ooze
MAT_VISCOSITY[MAT.LAVA] = 88;  // very thick, mounds up
MAT_FRICTION[MAT.SAND] = 6;       MAT_REPOSE[MAT.SAND] = 1;
MAT_FRICTION[MAT.GUNPOWDER] = 8;
MAT_FRICTION[MAT.MUD] = 1;        MAT_REPOSE[MAT.MUD] = 1;
MAT_FRICTION[MAT.SULFUR] = 5;     MAT_REPOSE[MAT.SULFUR] = 1;
MAT_FRICTION[MAT.GOLD] = 4;       MAT_REPOSE[MAT.GOLD] = 1;
MAT_FRICTION[MAT.RUST_FLAKE] = 3; MAT_REPOSE[MAT.RUST_FLAKE] = 1;

let _nextCustomMatId = CUSTOM_MAT_START;

/**
 * Data-driven Custom Element registration (engine-native typed LUT slots 34..41).
 * Works identically in the JS prototype and future native Rust/C++ engine.
 */
export function registerCustomMaterial(spec) {
  if (_nextCustomMatId >= MAT_COUNT) return null;
  const id = _nextCustomMatId++;
  const state = spec.state ?? STATE.LIQUID;
  const r = Math.max(0, Math.min(255, spec.color?.[0] ?? 180));
  const g = Math.max(0, Math.min(255, spec.color?.[1] ?? 120));
  const b = Math.max(0, Math.min(255, spec.color?.[2] ?? 255));
  const visc = Math.max(0, Math.min(100, Math.round(spec.viscosity ?? 4))); // 0..100 granular viscosity
  const dispersion = state === STATE.LIQUID
    ? Math.max(1, Math.round(8 - (visc / 100) * 7))
    : (state === STATE.GAS ? 3 : (state === STATE.POWDER ? 1 : 0));
  const friction = state === STATE.POWDER
    ? Math.max(1, Math.min(8, spec.friction ?? Math.round(8 - (visc / 100) * 7)))
    : 8;
  const emissive = Math.max(0, Math.min(3, spec.emissive ?? 0));
  const opacity = (state === STATE.GAS || state === STATE.EMPTY) ? 0 : (spec.translucent || state === STATE.LIQUID ? 1 : 2);
  const name = String(spec.name || `Custom ${id - CUSTOM_MAT_START + 1}`).trim().slice(0, 20) || `Custom ${id - CUSTOM_MAT_START + 1}`;
  const info = {
    id,
    name,
    state,
    density: Math.max(-50, Math.min(2500, spec.density ?? (state === STATE.SOLID ? 250 : state === STATE.POWDER ? 160 : state === STATE.LIQUID ? 100 : -20))),
    flammable: spec.flammable ? 75 : 0,
    conductive: spec.conductive ? 3 : 0,
    dispersion,
    hardness: Math.max(0, Math.min(12, spec.hardness ?? (state === STATE.SOLID ? 3 : 0))),
    sticky: Math.max(0, Math.min(100, spec.sticky ?? 0)),
    color: [r, g, b],
    jitter: 14,
    emissive,
    custom: true,
  };
  MAT_INFO[id] = info;
  MAT_STATE[id] = info.state;
  MAT_DENSITY[id] = info.density;
  MAT_FLAMMABLE[id] = info.flammable;
  MAT_CONDUCTIVE[id] = info.conductive;
  MAT_DISPERSION[id] = info.dispersion;
  MAT_HARDNESS[id] = info.hardness;
  MAT_EMISSIVE[id] = info.emissive;
  MAT_STICKY[id] = info.sticky;
  MAT_COLOR_R[id] = r;
  MAT_COLOR_G[id] = g;
  MAT_COLOR_B[id] = b;
  MAT_JITTER[id] = info.jitter;
  MAT_OPACITY[id] = opacity;
  MAT_LIGHT_R[id] = emissive > 0 ? r : 0;
  MAT_LIGHT_G[id] = emissive > 0 ? g : 0;
  MAT_LIGHT_B[id] = emissive > 0 ? b : 0;
  MAT_VISCOSITY[id] = state === STATE.LIQUID ? visc : 0;
  MAT_FRICTION[id] = friction;
  MAT_REPOSE[id] = (state === STATE.POWDER && friction <= 6) ? 1 : 0;
  const swatch = '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
  BRUSH_MATERIALS.unshift({ id, label: name, swatch, custom: true });
  return info;
}

export function getRemainingCustomSlots() {
  return MAT_COUNT - _nextCustomMatId;
}

/**
 * Live-edit any existing or custom material's physical & optical properties in the LUTs.
 */
export function updateMaterialProperties(id, spec) {
  if (id <= 0 || id >= MAT_COUNT || !MAT_INFO[id]) return null;
  const info = MAT_INFO[id];
  if (spec.color) {
    const [r, g, b] = spec.color;
    info.color = [r, g, b];
    MAT_COLOR_R[id] = r;
    MAT_COLOR_G[id] = g;
    MAT_COLOR_B[id] = b;
    const swatch = '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
    const bm = BRUSH_MATERIALS.find((b) => b.id === id);
    if (bm) bm.swatch = swatch;
  }
  if (spec.state !== undefined) {
    info.state = spec.state;
    MAT_STATE[id] = spec.state;
  }
  if (spec.density !== undefined) {
    info.density = Math.max(-50, Math.min(2500, spec.density));
    MAT_DENSITY[id] = info.density;
  }
  if (spec.hardness !== undefined) {
    info.hardness = Math.max(0, Math.min(255, spec.hardness));
    MAT_HARDNESS[id] = info.hardness;
  }
  if (spec.sticky !== undefined) {
    info.sticky = Math.max(0, Math.min(100, spec.sticky));
    MAT_STICKY[id] = info.sticky;
  }
  if (spec.viscosity !== undefined) {
    const visc = Math.max(0, Math.min(100, Math.round(spec.viscosity)));
    if (MAT_STATE[id] === STATE.LIQUID) {
      MAT_VISCOSITY[id] = visc;
      MAT_DISPERSION[id] = Math.max(1, Math.round(8 - (visc / 100) * 7));
      info.dispersion = MAT_DISPERSION[id];
    } else if (MAT_STATE[id] === STATE.POWDER) {
      MAT_FRICTION[id] = Math.max(1, Math.round(8 - (visc / 100) * 7));
      MAT_REPOSE[id] = visc >= 15 ? 1 : 0;
    }
  }
  if (spec.emissive !== undefined) {
    info.emissive = Math.max(0, Math.min(3, spec.emissive));
    MAT_EMISSIVE[id] = info.emissive;
    if (info.emissive > 0) {
      MAT_LIGHT_R[id] = MAT_COLOR_R[id];
      MAT_LIGHT_G[id] = MAT_COLOR_G[id];
      MAT_LIGHT_B[id] = MAT_COLOR_B[id];
    } else {
      MAT_LIGHT_R[id] = 0; MAT_LIGHT_G[id] = 0; MAT_LIGHT_B[id] = 0;
    }
  }
  if (spec.flammable !== undefined) {
    info.flammable = spec.flammable ? 75 : 0;
    MAT_FLAMMABLE[id] = info.flammable;
  }
  if (spec.conductive !== undefined) {
    info.conductive = spec.conductive ? 3 : 0;
    MAT_CONDUCTIVE[id] = info.conductive;
  }
  if (spec.translucent !== undefined) {
    MAT_OPACITY[id] = (MAT_STATE[id] === STATE.GAS || MAT_STATE[id] === STATE.EMPTY)
      ? 0
      : (spec.translucent || MAT_STATE[id] === STATE.LIQUID ? 1 : 2);
  }
  return info;
}

// Focused Core Selectable Element Roster (Brush, Beta Lab Editor, Wandsmith)
export const ACTIVE_ELEMENT_IDS = [
  MAT.WATER,
  MAT.FIRE,
  MAT.SPARK,
  MAT.STEAM,
  MAT.SMOKE,
  MAT.ACID,
];

export const BRUSH_MATERIALS = [
  { id: MAT.WATER, label: 'Water',    swatch: '#2e86d6' },
  { id: MAT.FIRE,  label: 'Fire',     swatch: '#ff9424' },
  { id: MAT.SPARK, label: 'Electric', swatch: '#6eecff' },
  { id: MAT.STEAM, label: 'Steam',    swatch: '#daeaf8' },
  { id: MAT.SMOKE, label: 'Smoke',    swatch: '#2a2c34' },
  { id: MAT.ACID,  label: 'Acid',     swatch: '#72e83e' },
  { id: MAT.AIR,   label: 'Erase',    swatch: '#12161d' },
];
