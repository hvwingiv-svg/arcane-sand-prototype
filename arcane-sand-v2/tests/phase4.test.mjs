import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRegistry } from '../src/registry.js';
import { SandWorld } from '../src/world.js';
import { Wizard } from '../src/wizard.js';
import { SpellStackWand } from '../src/wands.js';

const elementsDoc = JSON.parse(fs.readFileSync(new URL('../data/elements.json', import.meta.url), 'utf8'));
const reg = buildRegistry(elementsDoc);
const { stone, wood, sand, water, oil, fire } = reg.slugToId;

// 1. Oil floats on Water (density 87 < 100)
{
  const w = new SandWorld(80, 64, reg);
  for (let x = 20; x <= 60; x++) w.setCell(x, 54, stone);
  for (let y = 36; y <= 54; y++) { w.setCell(20, y, stone); w.setCell(60, y, stone); }
  // Place Oil UNDER Water intentionally
  for (let y = 48; y <= 53; y++) for (let x = 25; x <= 55; x++) w.setCell(x, y, oil);
  for (let y = 40; y <= 47; y++) for (let x = 25; x <= 55; x++) w.setCell(x, y, water);
  for (let t = 0; t < 180; t++) w.step();
  let oilSumY = 0, oilN = 0, waterSumY = 0, waterN = 0;
  for (let y = 30; y < 54; y++) {
    for (let x = 21; x < 60; x++) {
      const m = w.getCell(x, y);
      if (m === oil) { oilSumY += y; oilN++; }
      else if (m === water) { waterSumY += y; waterN++; }
    }
  }
  const oilAvgY = oilSumY / Math.max(1, oilN);
  const waterAvgY = waterSumY / Math.max(1, waterN);
  assert.ok(oilAvgY < waterAvgY, `Oil must float above Water (oilAvgY=${oilAvgY.toFixed(1)}, waterAvgY=${waterAvgY.toFixed(1)})`);
  console.log(`PASS: Oil floats on Water (oilAvgY=${oilAvgY.toFixed(1)} < waterAvgY=${waterAvgY.toFixed(1)})`);
}

// 2. Wood & Oil ignite from Fire
{
  const w = new SandWorld(64, 48, reg);
  for (let x = 20; x <= 44; x++) w.setCell(x, 36, wood);
  for (let x = 26; x <= 38; x++) w.setCell(x, 35, fire);
  for (let t = 0; t < 35; t++) w.step();
  let woodLeft = 0;
  for (let x = 20; x <= 44; x++) if (w.getCell(x, 36) === wood) woodLeft++;
  assert.ok(woodLeft < 25, `Wood must ignite and burn on contact with Fire (woodLeft=${woodLeft}/25)`);
  console.log(`PASS: Wood ignition (burned ${25 - woodLeft}/25 wood cells)`);
}

// 3. Wizard 1–2px step-up over Sand slope & wet coating
{
  const w = new SandWorld(120, 80, reg);
  for (let x = 0; x < 120; x++) w.setCell(x, 60, stone);
  // 1px step slope of Sand
  for (let x = 40; x < 70; x++) w.setCell(x, 59, sand);
  for (let x = 44; x < 70; x++) w.setCell(x, 58, sand);
  const wiz = new Wizard(w, 25, 59);
  for (let t = 0; t < 50; t++) wiz.step(1 / 60, { moveX: 1, jump: false, aimActive: false, aimX: 1, aimY: 0 });
  assert.ok(wiz.x > 46, `Wizard must glide cleanly up 1–2px Sand steps (x=${wiz.x.toFixed(1)})`);
  console.log(`PASS: Wizard 1–2px Sand step-up (x=25 -> ${wiz.x.toFixed(1)}, y=${wiz.y.toFixed(1)})`);

  // Wet coating check
  for (let y = 50; y <= 59; y++) for (let x = 75; x <= 95; x++) w.setCell(x, y, water);
  wiz.x = 85;
  wiz.y = 58;
  for (let t = 0; t < 15; t++) wiz.step(1 / 60, { moveX: 0, jump: false, aimActive: false, aimX: 1, aimY: 0 });
  assert.ok(wiz.wet > 10, `Wizard standing in Water must get wet coating (wet=${wiz.wet.toFixed(1)})`);
  console.log(`PASS: Wizard wet coating (${wiz.wet.toFixed(1)}%)`);
}

// 4. Phase 4 Noita-style 5-slot non-shuffle wand evaluator + swap
{
  const w = new SandWorld(120, 80, reg);
  const wand = new SpellStackWand(w, 5);
  // Default: ['speed_up', 'water_jet', 'fire_trail', 'trigger', 'fire_bolt']
  const res1 = wand.evaluateCast();
  assert.ok(res1 && res1.actions.length >= 1, 'Non-shuffle stack must evaluate actions');
  assert.ok(res1.actions[0].mods.speedMul > 1.2, 'Speed Up modifier must apply to next projectile');
  wand.swapSlots(0, 1);
  assert.equal(wand.slots[0], 'water_jet', 'Tap-to-swap must exchange slot contents');
  assert.equal(wand.slots[1], 'speed_up');
  console.log('PASS: Phase 4 5-slot non-shuffle spell stack (Modifier + Swap verified)');
}

console.log('ALL V2 PHASE 4 TESTS PASSED');
