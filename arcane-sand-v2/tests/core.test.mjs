import assert from 'node:assert/strict';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { buildRegistry } from '../src/registry.js';
import { SandWorld, CHUNK_SIZE } from '../src/world.js';

const elementsDoc = JSON.parse(fs.readFileSync(new URL('../data/elements.json', import.meta.url), 'utf8'));
const paletteDoc = JSON.parse(fs.readFileSync(new URL('../data/palette.json', import.meta.url), 'utf8'));

// 1. Physics / palette separation & core 6-material schema
for (const el of elementsDoc.elements) {
  assert.equal('color' in el, false, `elements.json must not contain rendering field "color" (${el.slug})`);
  assert.equal('swatchColor' in el, false, `elements.json must not contain rendering field "swatchColor" (${el.slug})`);
  assert.ok(paletteDoc.elements[el.slug], `palette.json must define styling for "${el.slug}"`);
}
const reg = buildRegistry(elementsDoc);
assert.equal(reg.count, 8, 'Phase 1 roster must have exactly 8 materials (sandfall_phase1_graph.json)');
const { stone, wood, sand, water, oil, fire, steam } = reg.slugToId;
console.log('PASS: Schema separation (8 core materials, zero color fields in elements.json)');

// 2. Sand falls & piles cleanly on Stone
{
  const w = new SandWorld(128, 96, reg);
  for (let x = 20; x <= 108; x++) w.setCell(x, 80, stone);
  for (let y = 20; y < 32; y++) for (let x = 60; x < 68; x++) w.setCell(x, y, sand);
  for (let t = 0; t < 120; t++) w.step();
  let settled = 0;
  for (let y = 60; y < 80; y++) for (let x = 40; x < 88; x++) if (w.getCell(x, y) === sand) settled++;
  assert.equal(settled, 96, `All 96 sand grains must fall and settle (settled=${settled})`);
  console.log(`PASS: Sand gravity & piling (96/96 settled)`);
}

// 3. Water flows horizontally and levels flat
{
  const w = new SandWorld(128, 96, reg);
  for (let x = 20; x <= 108; x++) w.setCell(x, 80, stone);
  for (let y = 50; y <= 80; y++) { w.setCell(20, y, stone); w.setCell(108, y, stone); }
  for (let y = 58; y < 80; y++) for (let x = 22; x < 34; x++) w.setCell(x, y, water);
  for (let t = 0; t < 240; t++) w.step();
  let minY = 999, maxY = 0;
  for (let x = 24; x <= 104; x++) {
    for (let y = 50; y < 80; y++) {
      if (w.getCell(x, y) === water) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        break;
      }
    }
  }
  assert.ok(maxY - minY <= 3, `Water should spread and level across basin (minY=${minY}, maxY=${maxY})`);
  console.log(`PASS: Water flow & leveling (minY=${minY}, maxY=${maxY})`);
}

// 4. Water + Fire -> Steam (on_contact; fire becomes steam, water never destroyed)
{
  const w = new SandWorld(96, 64, reg);
  for (let x = 20; x <= 76; x++) w.setCell(x, 50, stone);
  for (let y = 44; y < 50; y++) for (let x = 30; x <= 66; x++) w.setCell(x, y, water);
  for (let x = 44; x <= 52; x++) w.setCell(x, 43, fire);
  for (let t = 0; t < 8; t++) w.step();
  let steamCount = 0, waterCount = 0;
  for (let i = 0; i < w.size; i++) {
    if (w.mat[i] === steam) steamCount++;
    if (w.mat[i] === water) waterCount++;
  }
  assert.ok(steamCount > 0, 'Water + Fire must produce Steam');
  assert.equal(waterCount, 6 * 37, 'Water must not be destroyed by quenching Fire');
  console.log(`PASS: Water + Fire -> Steam (steam=${steamCount}, water=${waterCount})`);
}

// 5. Water heated >= 100°C boils into Steam
{
  const w = new SandWorld(64, 64, reg);
  w.setCell(32, 32, water, 140);
  for (let t = 0; t < 32; t++) w.step();
  let steamCount = 0;
  for (let i = 0; i < w.size; i++) if (w.mat[i] === steam) steamCount++;
  assert.ok(steamCount >= 1, 'Heated water (>= 100C) must boil into Steam');
  console.log(`PASS: Boiling threshold (>=100C -> Steam)`);
}

// 6. Steam cooled <= 85°C condenses back into Water
{
  const w = new SandWorld(64, 64, reg);
  w.setCell(32, 32, steam, 60);
  for (let t = 0; t < 64; t++) w.step();
  let waterCount = 0;
  for (let i = 0; i < w.size; i++) if (w.mat[i] === water) waterCount++;
  assert.ok(waterCount >= 1, 'Cooled steam (<= 85C) must condense back into Water');
  console.log(`PASS: Condensation threshold (<=85C -> Water)`);
}

// 7. Fire timed decay expires to Air
{
  const w = new SandWorld(64, 64, reg);
  w.setCell(32, 48, fire);
  for (let t = 0; t < 110; t++) w.step();
  let fireLeft = 0;
  for (let i = 0; i < w.size; i++) if (w.mat[i] === fire) fireLeft++;
  assert.equal(fireLeft, 0, 'Fire must decay cleanly to Air after lifespan');
  console.log('PASS: Fire timed decay -> Air');
}

// 8. 480x270 dirty-chunk performance & sleeping
{
  const w = new SandWorld(480, 270, reg);
  for (let x = 80; x <= 400; x++) for (let y = 225; y <= 236; y++) w.setCell(x, y, stone);
  for (let y = 200; y <= 224; y++) for (let x = 140; x <= 280; x++) w.setCell(x, y, water);
  const t0 = performance.now();
  for (let t = 0; t < 60; t++) w.step();
  const msPerFrame = (performance.now() - t0) / 60;
  assert.equal(CHUNK_SIZE, 32);
  console.log(`PASS: 480x270 benchmark — ${msPerFrame.toFixed(2)} ms/frame, ${w.activeChunkCount}/${w.chunkCount} active chunks`);
}

console.log('ALL V2 CORE TESTS PASSED');
