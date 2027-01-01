import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRegistry } from '../src/registry.js';
import { SandWorld } from '../src/world.js';

const elementsDoc = JSON.parse(
  fs.readFileSync(new URL('../data/elements.json', import.meta.url), 'utf8'),
);
const reg = buildRegistry(elementsDoc);

function runSandFall(gravity) {
  const world = new SandWorld(120, 80, reg);
  world.tuning.gravity = gravity;
  const sand = reg.slugToId.sand;
  for (let x = 55; x < 65; x++) world.setCell(x, 10, sand);
  for (let i = 0; i < 30; i++) world.step();
  let sumY = 0;
  let count = 0;
  for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 120; x++) {
      if (world.getCell(x, y) === sand) {
        sumY += y;
        count++;
      }
    }
  }
  return sumY / Math.max(1, count);
}

function runWaterSpread(viscosity, dispersion) {
  const world = new SandWorld(160, 60, reg);
  world.tuning.viscosity = viscosity;
  world.tuning.dispersion = dispersion;
  const stone = reg.slugToId.stone;
  const water = reg.slugToId.water;
  for (let x = 0; x < 160; x++) world.setCell(x, 50, stone);
  for (let y = 40; y < 50; y++) {
    for (let x = 75; x < 85; x++) world.setCell(x, y, water);
  }
  for (let i = 0; i < 35; i++) world.step();
  let minX = 160;
  let maxX = 0;
  for (let y = 0; y < 60; y++) {
    for (let x = 0; x < 160; x++) {
      if (world.getCell(x, y) === water) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  return maxX - minX;
}

function runReactionCount(reactionRate) {
  const world = new SandWorld(100, 60, reg);
  world.tuning.reactionRate = reactionRate;
  const stone = reg.slugToId.stone;
  const water = reg.slugToId.water;
  const fire = reg.slugToId.fire;
  const steam = reg.slugToId.steam;
  for (let x = 0; x < 100; x++) world.setCell(x, 50, stone);
  for (let x = 40; x < 60; x++) {
    for (let y = 44; y < 50; y++) world.setCell(x, y, water);
    world.setCell(x, 43, fire);
  }
  for (let i = 0; i < 16; i++) world.step();
  let steamCount = 0;
  for (let i = 0; i < world.mat.length; i++) {
    if (world.mat[i] === steam) steamCount++;
  }
  return steamCount;
}

// 1. Default tuning values
{
  const w = new SandWorld(64, 64, reg);
  assert.deepEqual(w.tuning, { gravity: 1.0, viscosity: 1.0, dispersion: 1.0, reactionRate: 1.0 });
}

// 2. Gravity slows powder fall smoothly
{
  const lowY = runSandFall(0.25);
  const normY = runSandFall(1.0);
  assert.ok(normY > lowY + 8, `Expected normal gravity (${normY.toFixed(1)}) > low gravity (${lowY.toFixed(1)})`);
}

// 3. Viscosity & dispersion control liquid horizontal spread
{
  const thickSpan = runWaterSpread(3.0, 0.5);
  const thinSpan = runWaterSpread(0.2, 2.0);
  assert.ok(thinSpan > thickSpan + 10, `Expected thin water (${thinSpan}) to spread wider than thick (${thickSpan})`);
}

// 4. Reaction rate modulates Water + Fire -> Steam speed
{
  const slowSteam = runReactionCount(0.2);
  const fastSteam = runReactionCount(2.5);
  assert.ok(fastSteam > slowSteam, `Expected fast reactionRate (${fastSteam}) > slow (${slowSteam})`);
}

console.log('ALL V2 PHASE 6 TUNING TESTS PASSED');
