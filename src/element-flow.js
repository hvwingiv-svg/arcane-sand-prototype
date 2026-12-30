/**
 * Element Flow Flowchart JSON Loader & Reaction Compiler.
 * Makes `data/elements.json` (or a live-uploaded Element Flow JSON override in Beta Lab)
 * the single source of truth for element properties, custom elements, brush roster,
 * and data-driven reaction rules.
 */

import {
  MAT,
  STATE,
  MAT_INFO,
  ACTIVE_ELEMENT_IDS,
  BRUSH_MATERIALS,
  registerCustomMaterial,
  updateMaterialProperties,
} from './materials.js';

export const FLOW_STORAGE_KEY = 'arcane-sand-element-flow-v1';

const SLUG_TO_BUILTIN = {
  air: MAT.AIR,
  stone: MAT.STONE,
  dirt: MAT.DIRT,
  wood: MAT.WOOD,
  metal: MAT.METAL,
  sand: MAT.SAND,
  gunpowder: MAT.GUNPOWDER,
  water: MAT.WATER,
  oil: MAT.OIL,
  acid: MAT.ACID,
  lava: MAT.LAVA,
  fire: MAT.FIRE,
  steam: MAT.STEAM,
  smoke: MAT.SMOKE,
  toxic_gas: MAT.TOXIC_GAS,
  electricity: MAT.SPARK,
  electric: MAT.SPARK,
  spark: MAT.SPARK,
  ember: MAT.EMBER,
  obsidian: MAT.OBSIDIAN,
  bedrock: MAT.BEDROCK,
  plant: MAT.PLANT,
  moss: MAT.PLANT,
  brick: MAT.BRICK,
  copper: MAT.COPPER,
  coal: MAT.COAL,
  ice: MAT.ICE,
  mud: MAT.MUD,
  crystal: MAT.CRYSTAL,
  sulfur: MAT.SULFUR,
  gold: MAT.GOLD,
  glass: MAT.GLASS,
  dense_rock: MAT.DENSE_ROCK,
  slime: MAT.SLIME,
  vault_steel: MAT.VAULT_STEEL,
  rust: MAT.RUST,
  rust_flake: MAT.RUST_FLAKE,
};

function mapFlowState(flowState) {
  switch (flowState) {
    case 'empty': return STATE.EMPTY;
    case 'solid':
    case 'solid_static': return STATE.SOLID;
    case 'powder': return STATE.POWDER;
    case 'liquid': return STATE.LIQUID;
    case 'gas':
    case 'plasma':
    case 'energy': return STATE.GAS;
    default: return STATE.SOLID;
  }
}

function hexToRgb(hex) {
  if (typeof hex !== 'string') return [128, 128, 128];
  const m = hex.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function validateElementFlow(json) {
  const errors = [];
  const warnings = [];
  if (!json || typeof json !== 'object') {
    errors.push('Root JSON must be an object.');
    return { valid: false, errors, warnings };
  }
  if (!Array.isArray(json.elements) || json.elements.length === 0) {
    errors.push('Missing or empty "elements" array.');
    return { valid: false, errors, warnings };
  }

  const slugs = new Set();
  for (const el of json.elements) {
    if (!el.slug || typeof el.slug !== 'string') {
      errors.push(`Element "${el.name || el.nodeId || '?'}" is missing a valid slug.`);
      continue;
    }
    if (slugs.has(el.slug)) {
      warnings.push(`Duplicate slug "${el.slug}".`);
    }
    slugs.add(el.slug);
  }

  const reactions = Array.isArray(json.reactions) ? json.reactions : [];
  for (const rx of reactions) {
    const refs = [
      ...(Array.isArray(rx.reactants) ? rx.reactants : []),
      ...(Array.isArray(rx.products) ? rx.products : []),
      ...(Array.isArray(rx.extraOutputs) ? rx.extraOutputs.map((o) => o.elementId) : []),
    ];
    for (const ref of refs) {
      if (ref && !slugs.has(ref) && SLUG_TO_BUILTIN[ref] === undefined) {
        warnings.push(`Reaction "${rx.label || rx.id}" references unknown element "${ref}".`);
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function applyElementFlow(json) {
  const check = validateElementFlow(json);
  if (!check.valid) {
    return { ok: false, ...check, slugToId: {}, reactions: [], contactMap: new Map(), airRules: [] };
  }

  const slugToId = { ...SLUG_TO_BUILTIN };
  const addedCustom = [];
  const updatedBuiltins = [];

  for (const el of json.elements) {
    const slug = String(el.slug).toLowerCase();
    const color = hexToRgb(el.swatchColor);
    const state = mapFlowState(el.state);
    const density = Math.round((Number(el.density) || 0) * 100);
    const flammable = Math.round(Math.max(0, Math.min(1, Number(el.flammability) || 0)) * 100);
    const conductive = Math.round(Math.max(0, Math.min(1, Number(el.conductivity) || 0)) * 4);
    const viscosity = Math.round(Math.max(0, Math.min(100, (Number(el.viscosity) || 0) * 12)));
    const hardness = Math.round(Math.max(0, Math.min(12, (Number(el.durability) || 0) / 8.5)));
    const emissive = el.emissiveLight && el.emissiveLight.enabled
      ? Math.max(1, Math.min(3, Math.round((Number(el.emissiveLight.radius) || 12) / 14)))
      : 0;
    const jitter = Math.round(Math.max(0, Math.min(36, (Number(el.colorVariance) || 0.08) * 120)));

    let matId = SLUG_TO_BUILTIN[slug];
    if (matId === undefined) {
      // Check if already registered in a previous hot-reload by matching name
      const existing = MAT_INFO.find((info) => info && info.flowSlug === slug);
      if (existing) {
        matId = existing.id;
      } else {
        const reg = registerCustomMaterial({
          name: el.name || slug,
          state,
          density,
          viscosity,
          hardness,
          flammable,
          conductive,
          emissive,
          color: el.swatchColor || '#38bdf8',
          jitter,
        });
        if (reg !== null && reg !== undefined && typeof reg === 'object' && reg.id !== undefined) {
          matId = reg.id;
        } else if (typeof reg === 'number') {
          matId = reg;
        }
        if (matId !== undefined && MAT_INFO[matId]) {
          MAT_INFO[matId].flowSlug = slug;
          addedCustom.push({ slug, id: matId, name: el.name || slug });
        }
      }
    } else {
      updateMaterialProperties(matId, {
        name: el.name || MAT_INFO[matId]?.name || slug,
        state,
        density,
        viscosity,
        hardness,
        flammable,
        conductive,
        emissive,
        color: el.swatchColor,
        jitter,
      });
      updatedBuiltins.push({ slug, id: matId, name: el.name || slug });
    }

    if (matId !== undefined) {
      slugToId[slug] = matId;
    }
  }

  // Sync Element Brush roster with the flowchart elements (always keep Erase!)
  const newActive = [];
  const newBrush = [];
  for (const el of json.elements) {
    const matId = slugToId[String(el.slug).toLowerCase()];
    if (matId === undefined || matId === MAT.AIR) continue;
    if (!newActive.includes(matId)) {
      newActive.push(matId);
      newBrush.push({
        id: matId,
        label: el.name || el.slug,
        swatch: el.swatchColor || '#38bdf8',
      });
    }
  }
  if (newBrush.length > 0) {
    ACTIVE_ELEMENT_IDS.length = 0;
    ACTIVE_ELEMENT_IDS.push(...newActive);
    BRUSH_MATERIALS.length = 0;
    BRUSH_MATERIALS.push(...newBrush);
  }

  // Compile fast lookup tables for reactions
  const reactions = (Array.isArray(json.reactions) ? json.reactions : [])
    .slice()
    .sort((a, b) => (b.priority || 0) - (a.priority || 0));

  const contactMap = new Map();
  const airRules = [];

  for (const rx of reactions) {
    const rIds = (Array.isArray(rx.reactants) ? rx.reactants : [])
      .map((s) => slugToId[String(s).toLowerCase()])
      .filter((v) => v !== undefined);
    const pIds = (Array.isArray(rx.products) ? rx.products : [])
      .map((s) => slugToId[String(s).toLowerCase()])
      .filter((v) => v !== undefined);
    const extras = (Array.isArray(rx.extraOutputs) ? rx.extraOutputs : [])
      .map((o) => ({ id: slugToId[String(o.elementId).toLowerCase()], chance: Number(o.chance) || 100 }))
      .filter((o) => o.id !== undefined);

    const compiled = {
      id: rx.id,
      label: rx.label || rx.id,
      trigger: rx.trigger,
      probability: Number(rx.probability ?? 100),
      tickRate: Math.max(1, Number(rx.tickRate) || 1),
      priority: Number(rx.priority) || 0,
      consumeSource: rx.consumeSource || 'keep',
      consumeTarget: rx.consumeTarget || 'keep',
      reactants: rIds,
      products: pIds,
      extras,
      notes: rx.notes || '',
    };

    if (rx.trigger === 'on_contact' && rIds.length >= 2) {
      for (let i = 0; i < rIds.length; i++) {
        for (let j = 0; j < rIds.length; j++) {
          if (i === j) continue;
          const key = `${rIds[i]}:${rIds[j]}`;
          if (!contactMap.has(key)) contactMap.set(key, []);
          contactMap.get(key).push(compiled);
        }
      }
    } else if (rx.trigger === 'exposure_to_air' && rIds.length >= 1 && pIds.length >= 1) {
      airRules.push(compiled);
    }
  }

  const runtime = {
    ok: true,
    boardName: json.boardName || 'Untitled Board',
    exportedAt: json.exportedAt || null,
    elementCount: json.elements.length,
    reactionCount: reactions.length,
    addedCustom,
    updatedBuiltins,
    warnings: check.warnings,
    errors: [],
    slugToId,
    reactions,
    contactMap,
    airRules,
  };

  if (typeof window !== 'undefined') {
    window.__elementFlow = runtime;
  }
  return runtime;
}

export function saveElementFlowOverride(json) {
  try {
    localStorage.setItem(FLOW_STORAGE_KEY, JSON.stringify(json));
  } catch {
    // ignore quota errors
  }
}

export function clearElementFlowOverride() {
  try {
    localStorage.removeItem(FLOW_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export async function loadElementFlow(url = './data/elements.json') {
  try {
    const rawOverride = typeof localStorage !== 'undefined' ? localStorage.getItem(FLOW_STORAGE_KEY) : null;
    if (rawOverride) {
      const parsed = JSON.parse(rawOverride);
      const res = applyElementFlow(parsed);
      if (res.ok) return { ...res, source: 'local-override' };
    }
  } catch {
    // fall through to repo JSON
  }

  if (typeof fetch === 'undefined') return null;
  try {
    const resp = await fetch(`${url}?v=${Date.now()}`, { cache: 'no-store' });
    if (!resp.ok) return null;
    const json = await resp.json();
    const res = applyElementFlow(json);
    return { ...res, source: url };
  } catch {
    return null;
  }
}
