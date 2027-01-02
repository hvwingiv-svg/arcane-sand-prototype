import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRegistry } from '../src/registry.js';
import { SandWorld } from '../src/world.js';
import { Wizard } from '../src/wizard.js';
import { SpellStackWand, SPELL_CARDS } from '../src/wands.js';
import { PaletteRenderer } from '../src/renderer.js';

const elementsDoc = JSON.parse(
  fs.readFileSync(new URL('../data/elements.json', import.meta.url), 'utf8'),
);
const paletteDoc = JSON.parse(
  fs.readFileSync(new URL('../data/palette.json', import.meta.url), 'utf8'),
);
const reg = buildRegistry(elementsDoc);

// 1. 11 pure materials + all 11 castable as spell cards
assert.equal(reg.count, 11, 'Expected 11 core materials');
const spellElements = new Set(Object.values(SPELL_CARDS).filter((c) => c.kind === 'projectile').map((c) => c.element));
for (const slug of reg.idToSlug) {
  assert.ok(spellElements.has(slug), `Missing castable spell card for material "${slug}"`);
}
console.log('PASS: 11 pure materials & all 11 castable spell cards verified');

// 2. Acid dissolves Wood into Smoke, mixes into Water, protects outer Stone wall
{
  const w = new SandWorld(120, 80, reg);
  const { acid, wood, water, stone, smoke } = reg.slugToId;
  // Outer wall at x=2 (protected)
  for (let y = 30; y < 50; y++) w.setCell(2, y, stone);
  w.setCell(3, 40, acid);
  // Interior Wood patch
  for (let x = 30; x < 38; x++) {
    for (let y = 36; y < 40; y++) w.setCell(x, y, wood);
    w.setCell(x, 35, acid);
  }
  // Water + Acid mixing
  for (let x = 60; x < 72; x++) {
    for (let y = 40; y < 46; y++) w.setCell(x, y, water);
    w.setCell(x, 39, acid);
  }
  for (let i = 0; i < 40; i++) w.step(1 / 60);

  assert.equal(w.getCell(2, 40), stone, 'Outer stone boundary must never be dissolved by Acid');
  let woodLeft = 0;
  let smokeCount = 0;
  let mixedWater = 0;
  for (let i = 0; i < w.mat.length; i++) {
    if (w.mat[i] === wood) woodLeft++;
    if (w.mat[i] === smoke) smokeCount++;
    if (w.mat[i] === water && w.mixAcid[i] > 0) mixedWater++;
  }
  assert.ok(woodLeft < 32, `Acid should corrode wood (${woodLeft}/32 remaining)`);
  assert.ok(smokeCount > 0, 'Acid corrosion should vent Smoke');
  assert.ok(mixedWater > 0, 'Acid should visually contaminate adjacent Water');
  console.log(`PASS: Acid corrosion, wall protection & Water mixing (woodLeft=${woodLeft}, smoke=${smokeCount}, mixed=${mixedWater})`);
}

// 3. Electricity conducts through Water and sparks Oil into Fire
{
  const w = new SandWorld(100, 60, reg);
  const { stone, water, oil, electricity, fire } = reg.slugToId;
  for (let x = 18; x < 72; x++) w.setCell(x, 31, stone);
  for (let x = 20; x < 40; x++) w.setCell(x, 30, water);
  w.setCell(20, 29, electricity);
  w.electrify(20, 30, 240, 0);
  // Oil + Electricity ignition
  for (let x = 60; x < 68; x++) w.setCell(x, 30, oil);
  w.setCell(60, 29, electricity);

  for (let i = 0; i < 8; i++) w.step(1 / 60);

  let chargedWater = 0;
  let fireCount = 0;
  for (let x = 21; x < 35; x++) {
    if (w.charge[30 * w.width + x] > 0) chargedWater++;
  }
  for (let i = 0; i < w.mat.length; i++) {
    if (w.mat[i] === fire) fireCount++;
  }
  assert.ok(chargedWater > 0, 'Electricity must conduct charge across adjacent Water cells');
  assert.ok(fireCount > 0, 'Electricity must spark Oil into Fire');
  console.log(`PASS: Electricity conduction & Oil ignition (chargedWater=${chargedWater}, fire=${fireCount})`);
}

// 4. Smoke lingers horizontally vs Steam rising faster
{
  const w = new SandWorld(120, 80, reg);
  const { smoke, steam } = reg.slugToId;
  w.setCell(30, 50, smoke);
  w.setCell(80, 50, steam);
  for (let i = 0; i < 24; i++) w.step(1 / 60);

  let smokeY = 50;
  let steamY = 50;
  for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 60; x++) if (w.getCell(x, y) === smoke) smokeY = y;
    for (let x = 60; x < 120; x++) if (w.getCell(x, y) === steam) steamY = y;
  }
  assert.ok(smokeY >= steamY, `Expected Smoke (y=${smokeY}) to linger lower than rising Steam (y=${steamY})`);
  console.log(`PASS: Smoke lingers vs Steam (smokeY=${smokeY}, steamY=${steamY})`);
}

// 5. Real mana/recharge economy + amplified wet shock + onKill attribution
{
  const w = new SandWorld(160, 100, reg);
  const wand = new SpellStackWand(w, 5);
  const startMana = wand.mana;
  assert.equal(wand.tryCast(1.0), true);
  assert.ok(wand.mana < startMana, 'Casting must drain real mana pool');

  let killEvent = null;
  const attacker = new Wizard(w, 40, 80, { facing: 1 });
  const dry = new Wizard(w, 80, 80, { facing: -1 });
  const wet = new Wizard(w, 120, 80, { facing: -1, isAI: true, onKill: (v, a) => { killEvent = { v, a }; } });
  wet.wet = 80;

  const dryWand = new SpellStackWand(w, 5);
  const wetWand = new SpellStackWand(w, 5);
  const elecId = reg.slugToId.electricity;
  dryWand.particles.push({ x: dry.x - 1, y: dry.y - 6, vx: 120, vy: 0, gravity: 0, life: 0.5, matId: elecId, fireTrail: false, payload: null });
  wetWand.particles.push({ x: wet.x - 1, y: wet.y - 6, vx: 120, vy: 0, gravity: 0, life: 0.5, matId: elecId, fireTrail: false, payload: null });
  dryWand.step(1 / 60, [dry], attacker);
  wetWand.step(1 / 60, [wet], attacker);
  const dryDmg = 100 - dry.hp;
  const wetDmg = 100 - wet.hp;
  assert.ok(wetDmg > dryDmg * 1.5, `Wet wizard should take amplified shock damage (wet=${wetDmg.toFixed(1)} vs dry=${dryDmg.toFixed(1)})`);

  wet.takeDamage(500, attacker);
  assert.equal(killEvent?.v, wet, 'onKill reports victim');
  assert.equal(killEvent?.a, attacker, 'onKill reports attacker');
  console.log(`PASS: Mana economy, wet shock amplification (${wetDmg.toFixed(1)} vs ${dryDmg.toFixed(1)}) & kill attribution`);
}

// 6. Dynamic follow + combat-zoom camera (closer when calm, looser in combat)
{
  const w = new SandWorld(480, 270, reg);
  const fakeCanvas = { width: 960, height: 540, getContext: () => ({ imageSmoothingEnabled: false }) };
  // Minimal stub so PaletteRenderer constructor works in Node
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        createImageData: (cw, ch) => ({ data: new Uint8ClampedArray(cw * ch * 4) }),
      }),
    }),
  };
  try {
    const renderer = new PaletteRenderer(fakeCanvas, w, paletteDoc);
    const p1 = new Wizard(w, 120, 200, { facing: 1 });
    const ai = new Wizard(w, 340, 200, { facing: -1, isAI: true });

    // Calm (AI dead): zooms close for tense framing
    ai.dead = true;
    for (let i = 0; i < 180; i++) renderer.updateCamera(1 / 60, p1, ai, false);
    const calmZoom = renderer.camZoom;

    // Combat (AI alive & distant): zooms out loosely to keep both in frame
    ai.dead = false;
    for (let i = 0; i < 120; i++) renderer.updateCamera(1 / 60, p1, ai, true);
    const combatZoom = renderer.camZoom;

    assert.ok(calmZoom > 1.5, `Calm camera should zoom in tightly (${calmZoom.toFixed(2)})`);
    assert.ok(combatZoom < calmZoom - 0.15, `Combat camera should zoom out (${combatZoom.toFixed(2)} < ${calmZoom.toFixed(2)})`);
    console.log(`PASS: Dynamic camera zoom (calm=${calmZoom.toFixed(2)}x, combat=${combatZoom.toFixed(2)}x)`);
  } finally {
    globalThis.document = origDoc;
  }
}

console.log('ALL V2 PHASE 7 TESTS PASSED');
