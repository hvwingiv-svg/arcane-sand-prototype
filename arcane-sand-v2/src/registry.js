/**
 * Pure Physics & Chemistry Registry for Arcane Sand v2.
 * Driven strictly by `data/elements.json` (Element Flow format).
 * Contains ZERO color, shader, or rendering fields.
 */

export const STATE = Object.freeze({
  EMPTY: 0,
  SOLID: 1,
  POWDER: 2,
  LIQUID: 3,
  GAS: 4,
});

function mapState(s) {
  switch (String(s || '').toLowerCase()) {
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

export function validateElementsDoc(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object') {
    return { valid: false, errors: ['Root JSON must be an object.'] };
  }
  if (!Array.isArray(doc.elements) || doc.elements.length === 0) {
    return { valid: false, errors: ['Missing or empty "elements" array.'] };
  }
  const slugs = new Set();
  for (const el of doc.elements) {
    if (!el.slug || typeof el.slug !== 'string') {
      errors.push(`Element "${el.name || '?'}" is missing a valid slug.`);
    } else if (slugs.has(el.slug)) {
      errors.push(`Duplicate slug "${el.slug}".`);
    } else {
      slugs.add(el.slug);
    }
    if ('color' in el || 'swatchColor' in el) {
      // Allowed when importing raw Element Flow JSON directly; renderer owns palette.json
    }
  }
  const reactions = Array.isArray(doc.reactions) ? doc.reactions : [];
  for (const rx of reactions) {
    const refs = [...(rx.reactants || []), ...(rx.products || [])];
    for (const ref of refs) {
      if (!slugs.has(ref)) {
        errors.push(`Reaction "${rx.id || rx.label}" references unknown slug "${ref}".`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

export function buildRegistry(doc) {
  const check = validateElementsDoc(doc);
  if (!check.valid) {
    throw new Error(`Invalid elements.json: ${check.errors.join(' ')}`);
  }

  const count = doc.elements.length;
  const slugToId = Object.create(null);
  const idToSlug = new Array(count);
  const idToName = new Array(count);

  // Flat typed lookup tables (1-to-1 portable to Rust/C++)
  const state = new Uint8Array(count);
  const density = new Int16Array(count);       // 0.01 g/cm³ (Water = 100)
  const viscosity = new Uint8Array(count);     // 0..100
  const baseTemp = new Int16Array(count);      // °C
  const flammability = new Uint8Array(count);  // 0..100
  const conductivity = new Uint8Array(count);  // 0..100
  const durability = new Uint8Array(count);    // 0..100
  const corrosionRes = new Uint8Array(count);  // 0..100
  const lifespan = new Uint16Array(count);     // ticks (0 = infinite)

  for (let id = 0; id < count; id++) {
    const el = doc.elements[id];
    const slug = String(el.slug).toLowerCase();
    slugToId[slug] = id;
    idToSlug[id] = slug;
    idToName[id] = el.name || slug;

    state[id] = mapState(el.state);
    density[id] = Math.round((Number(el.density) || 0) * 100);
    viscosity[id] = Math.max(0, Math.min(100, Math.round((Number(el.viscosity) || 0) * 10)));
    baseTemp[id] = Math.round(Number(el.baseTemp ?? 20));
    flammability[id] = Math.max(0, Math.min(100, Math.round((Number(el.flammability) || 0) * 100)));
    conductivity[id] = Math.max(0, Math.min(100, Math.round((Number(el.conductivity) || 0) * 100)));
    durability[id] = Math.max(0, Math.min(100, Math.round(Number(el.durability) || 0)));
    corrosionRes[id] = Math.max(0, Math.min(100, Math.round((Number(el.corrosionResistance ?? 1)) * 100)));
    lifespan[id] = Math.max(0, Math.min(65535, Math.round(Number(el.lifespan) || 0)));
  }

  // Compile data-driven reactions sorted by priority descending
  const rawReactions = (Array.isArray(doc.reactions) ? doc.reactions : [])
    .slice()
    .sort((a, b) => (b.priority || 0) - (a.priority || 0));

  const contactRules = new Map();
  const tempRules = new Array(count).fill(null).map(() => []);
  const decayRules = new Array(count).fill(null);

  for (const rx of rawReactions) {
    const rIds = (rx.reactants || []).map((s) => slugToId[String(s).toLowerCase()]);
    const pIds = (rx.products || []).map((s) => slugToId[String(s).toLowerCase()]);
    const rule = {
      id: rx.id,
      label: rx.label || rx.id,
      trigger: rx.trigger,
      minTemp: rx.minTemp !== null && rx.minTemp !== undefined ? Number(rx.minTemp) : null,
      maxTemp: rx.maxTemp !== null && rx.maxTemp !== undefined ? Number(rx.maxTemp) : null,
      probability: Math.max(0, Math.min(100, Number(rx.probability ?? 100))),
      tickRate: Math.max(1, Number(rx.tickRate) || 1),
      priority: Number(rx.priority) || 0,
      consumeSource: rx.consumeSource || 'keep',
      consumeTarget: rx.consumeTarget || 'keep',
      heatDelta: Number(rx.heatDelta) || 0,
      reactants: rIds,
      products: pIds,
    };

    if (rule.trigger === 'on_contact' && rIds.length >= 2) {
      const a = rIds[0];
      const b = rIds[1];
      const keyAB = `${a}:${b}`;
      if (!contactRules.has(keyAB)) contactRules.set(keyAB, []);
      contactRules.get(keyAB).push(rule);
      // Mirror symmetric lookup so either cell stepping first resolves the contact
      const keyBA = `${b}:${a}`;
      if (!contactRules.has(keyBA)) contactRules.set(keyBA, []);
      contactRules.get(keyBA).push({
        ...rule,
        consumeSource: rule.consumeTarget,
        consumeTarget: rule.consumeSource,
        mirrored: true,
      });
    } else if (rule.trigger === 'temperature_threshold' && rIds.length >= 1 && pIds.length >= 1) {
      tempRules[rIds[0]].push(rule);
    } else if (rule.trigger === 'timed_decay' && rIds.length >= 1 && pIds.length >= 1) {
      if (!decayRules[rIds[0]]) decayRules[rIds[0]] = rule;
    }
  }

  return {
    boardName: doc.boardName || 'Arcane Sand v2',
    count,
    slugToId,
    idToSlug,
    idToName,
    state,
    density,
    viscosity,
    baseTemp,
    flammability,
    conductivity,
    durability,
    corrosionRes,
    lifespan,
    reactions: rawReactions,
    contactRules,
    tempRules,
    decayRules,
  };
}
