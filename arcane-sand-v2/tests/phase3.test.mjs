import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRegistry } from '../src/registry.js';
import { SandWorld } from '../src/world.js';
import { SingleSpellSystem } from '../src/spell.js';

const elementsDoc = JSON.parse(fs.readFileSync(new URL('../data/elements.json', import.meta.url), 'utf8'));
const reg = buildRegistry(elementsDoc);
const { stone, water, steam } = reg.slugToId;

// 1. Water Jet deposits real physical water pixels into the basin
{
  const w = new SandWorld(160, 120, reg);
  for (let x = 20; x <= 140; x++) w.setCell(x, 100, stone);
  const spells = new SingleSpellSystem(w);
  spells.setOrigin(32, 48);
  spells.setSpell('water_jet');
  spells.aimAt(96, 100);

  for (let t = 0; t < 60; t++) {
    spells.tryCast(1.0);
    spells.step(1 / 60);
    w.step();
  }
  let waterCount = 0;
  for (let i = 0; i < w.size; i++) if (w.mat[i] === water) waterCount++;
  assert.ok(waterCount >= 10, `Water Jet must deposit real water pixels (got ${waterCount})`);
  console.log(`PASS: Phase 3 Water Jet deposited ${waterCount} real world pixels`);
}

// 2. Fire Jet into Water triggers Steam via elements.json on_contact rule
{
  const w = new SandWorld(160, 120, reg);
  for (let x = 20; x <= 140; x++) w.setCell(x, 100, stone);
  for (let y = 90; y < 100; y++) for (let x = 60; x <= 130; x++) w.setCell(x, y, water);
  const spells = new SingleSpellSystem(w);
  spells.setOrigin(48, 86);
  spells.setSpell('fire_bolt');
  spells.aimAt(96, 94);

  for (let t = 0; t < 50; t++) {
    spells.tryCast(1.0);
    spells.step(1 / 60);
    w.step();
  }
  let steamCount = 0;
  for (let i = 0; i < w.size; i++) if (w.mat[i] === steam) steamCount++;
  assert.ok(steamCount >= 1, `Fire Jet hitting Water must create Steam (got ${steamCount})`);
  console.log(`PASS: Phase 3 Fire Jet + Water -> Steam (${steamCount} steam pixels)`);
}

// 3. Cooldown & rateScale proportional throttling
{
  const w = new SandWorld(120, 80, reg);
  const spells = new SingleSpellSystem(w);
  assert.equal(spells.tryCast(0.22), true);
  const slowCd = spells.cooldown;
  assert.equal(spells.tryCast(1.0), false, 'Should be blocked while on cooldown');
  spells.cooldown = 0;
  assert.equal(spells.tryCast(1.0), true);
  const fastCd = spells.cooldown;
  assert.ok(slowCd > fastCd * 4.0, `Slow rate cooldown (${slowCd.toFixed(3)}s) must be ~4.5x full rate (${fastCd.toFixed(3)}s)`);
  console.log(`PASS: Phase 3 cooldown & rateScale (${slowCd.toFixed(3)}s vs ${fastCd.toFixed(3)}s = ${(slowCd / fastCd).toFixed(2)}x)`);
}

console.log('ALL V2 PHASE 3 TESTS PASSED');
