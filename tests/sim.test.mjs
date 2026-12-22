/**
 * Deterministic headless physics & chemistry verification tests.
 * Validates every core elemental reaction and entity coating rule.
 */

import assert from 'node:assert/strict';
import { MAT, MAT_HARDNESS } from '../src/materials.js';
import { PixelWorld } from '../src/world.js';
import { generateCavern } from '../src/worldgen.js';
import { Wizard, GameSimulation, updateEntityCoatings } from '../src/entities.js';
import { createStarterWands, generateProceduralWand, evaluateWandCast } from '../src/wands.js';

function testOilFloatsOnWater() {
  const w = new PixelWorld(64, 64);
  // Build stone cup
  for (let x = 20; x <= 40; x++) w.setCell(x, 55, MAT.STONE);
  for (let y = 30; y <= 55; y++) {
    w.setCell(20, y, MAT.STONE);
    w.setCell(40, y, MAT.STONE);
  }
  // Pour oil on bottom and water on top!
  for (let y = 48; y <= 54; y++) {
    for (let x = 22; x <= 38; x++) w.setCell(x, y, MAT.OIL);
  }
  for (let y = 40; y <= 46; y++) {
    for (let x = 22; x <= 38; x++) w.setCell(x, y, MAT.WATER);
  }

  for (let t = 0; t < 160; t++) w.step();

  let oilY = 0, oilN = 0, waterY = 0, waterN = 0;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const m = w.getCell(x, y);
      if (m === MAT.OIL) { oilY += y; oilN++; }
      if (m === MAT.WATER) { waterY += y; waterN++; }
    }
  }
  assert.ok(oilN > 50 && waterN > 50, 'Both liquids preserved');
  assert.ok(oilY / oilN < waterY / waterN, `Expected oil (avgY=${(oilY/oilN).toFixed(1)}) to float above water (avgY=${(waterY/waterN).toFixed(1)})`);
  console.log('PASS: Oil floats on Water');
}

function testWaterExtinguishesFireToSteam() {
  const w = new PixelWorld(48, 48);
  for (let x = 15; x <= 30; x++) w.setCell(x, 35, MAT.STONE);
  for (let x = 18; x <= 27; x++) {
    w.setCell(x, 34, MAT.FIRE, 60);
    w.setCell(x, 30, MAT.WATER);
    w.setCell(x, 31, MAT.WATER);
  }
  let sawSteam = false;
  for (let t = 0; t < 35; t++) {
    w.step();
    for (let i = 0; i < w.size; i++) {
      if (w.mat[i] === MAT.STEAM) sawSteam = true;
    }
  }
  assert.ok(sawSteam, 'Water contacting fire must produce steam');
  console.log('PASS: Water extinguishes Fire into Steam');
}

function testElectricityConductsThroughWaterAndMetal() {
  const w = new PixelWorld(80, 48);
  // Metal rod bridging into a water pool
  for (let x = 10; x <= 25; x++) w.setCell(x, 24, MAT.METAL);
  for (let y = 24; y <= 34; y++) w.setCell(25, y, MAT.METAL);
  for (let x = 26; x <= 60; x++) {
    w.setCell(x, 36, MAT.STONE);
    w.setCell(x, 34, MAT.WATER);
    w.setCell(x, 35, MAT.WATER);
  }
  const shocked = w.electrify(10, 24, 500);
  assert.ok(shocked > 40, `Expected electricity to surge across metal & water (got ${shocked} cells)`);
  assert.ok(w.charge[w.idx(55, 34)] >= 8, 'Far side of water pool should be electrified');
  console.log(`PASS: Electricity conducts across Metal + Water (${shocked} cells energized)`);
}

function testOilAcceleratesFireAndHydrophobicCoating() {
  const w = new PixelWorld(64, 64);
  const wiz = new Wizard(32, 40, createStarterWands());

  // Coat wizard in oil first
  for (let y = 30; y <= 40; y++) {
    for (let x = 28; x <= 36; x++) w.setCell(x, y, MAT.OIL);
  }
  for (let i = 0; i < 12; i++) updateEntityCoatings(wiz, w, 1 / 60, []);
  assert.ok(wiz.coatings.oil > 40, `Wizard should be heavily oiled (got ${wiz.coatings.oil})`);

  // Now surround oiled wizard with water -> water must slip right off!
  w.clear();
  for (let y = 30; y <= 40; y++) {
    for (let x = 28; x <= 36; x++) w.setCell(x, y, MAT.WATER);
  }
  for (let i = 0; i < 20; i++) updateEntityCoatings(wiz, w, 1 / 60, []);
  assert.ok(wiz.coatings.water <= 10, `Oiled wizard must repel water (got water=${wiz.coatings.water})`);
  assert.ok(wiz.coatings.shedTimer > 0, 'Oiled wizard in water must trigger hydrophobic shedding');

  // Now expose oiled wizard to fire -> instant violent ignition!
  w.clear();
  w.setCell(32, 35, MAT.FIRE, 50);
  const events = {};
  updateEntityCoatings(wiz, w, 1 / 60, [], events);
  assert.equal(wiz.coatings.fire, 100, 'Oiled wizard touching fire must ignite explosively to 100');
  assert.equal(events.oilIgnited, true, 'Oil ignition event triggered');
  console.log('PASS: Hydrophobic Oil Coating repels Water & accelerates Fire');
}

function testAcidCorrodesStoneAndProceduralWands() {
  const w = new PixelWorld(48, 48);
  for (let x = 15; x <= 30; x++) {
    for (let y = 30; y <= 36; y++) w.setCell(x, y, MAT.STONE);
  }
  for (let x = 20; x <= 25; x++) {
    for (let y = 25; y <= 29; y++) w.setCell(x, y, MAT.ACID);
  }
  const initialStone = w.mat.filter((m) => m === MAT.STONE).length;
  for (let t = 0; t < 90; t++) w.step();
  const remainingStone = w.mat.filter((m) => m === MAT.STONE).length;
  assert.ok(remainingStone < initialStone - 8, `Acid should corrode stone (${initialStone} -> ${remainingStone})`);

  // Test 25 procedural wands cast cleanly
  for (let i = 0; i < 25; i++) {
    const wand = generateProceduralWand();
    assert.ok(wand.spells.length >= 2);
    const cast = evaluateWandCast(wand);
    assert.ok(cast && cast.draws.length >= 1, `Wand ${wand.name} should cast at least one projectile`);
  }
  console.log(`PASS: Acid corrodes Stone (${initialStone} -> ${remainingStone}) & 25 procedural wands cast cleanly`);
}

function testGalileoSimultaneousFreefall() {
  const w = new PixelWorld(256, 224);
  for (let x = 0; x < 256; x++) {
    w.setCell(x, 200, MAT.STONE);
    w.setCell(x, 201, MAT.STONE);
  }
  const sim = new GameSimulation(
    w,
    { spawn: { x: 40, y: 40 }, pedestals: [], arenaSpawns: [{ x: 40, y: 40 }], rivalSpawns: [] },
    createStarterWands(),
    () => generateProceduralWand(),
    256,
    224
  );
  // Flick the wizard horizontally off the table (vx = 140 px/s, vy = 0)!
  sim.wizard.vx = 140;
  sim.wizard.vy = 0;
  // Drop a sand grain and a water droplet straight off the same table height (y = 39)
  w.setCell(140, 39, MAT.SAND);
  w.setCell(165, 39, MAT.WATER);

  let wizTick = -1;
  let sandTick = -1;
  let waterTick = -1;
  const idleInput = {
    left: false, right: false, jump: false, casting: false,
    touchMoveX: 0, touchJump: false, touchCast: false,
    mouseWorldX: 120, mouseWorldY: 40,
  };

  for (let t = 1; t <= 120; t++) {
    w.step();
    sim.step(1 / 60, idleInput);

    if (wizTick < 0 && sim.wizard.grounded) wizTick = t;
    if (sandTick < 0 && w.getCell(140, 199) === MAT.SAND) sandTick = t;
    if (waterTick < 0) {
      for (let x = 155; x <= 175; x++) {
        if (w.getCell(x, 199) === MAT.WATER) { waterTick = t; break; }
      }
    }
    if (wizTick > 0 && sandTick > 0 && waterTick > 0) break;
  }

  assert.ok(wizTick > 0 && sandTick > 0 && waterTick > 0, `All bodies must land (wiz=${wizTick}, sand=${sandTick}, water=${waterTick})`);
  assert.ok(Math.abs(wizTick - sandTick) <= 2, `Expected wizard (${wizTick}) and sand (${sandTick}) to hit floor together`);
  assert.ok(Math.abs(wizTick - waterTick) <= 2, `Expected wizard (${wizTick}) and water (${waterTick}) to hit floor together`);
  console.log(`PASS: Galileo freefall parity — flicked Wizard (${wizTick}t), Sand (${sandTick}t), Water (${waterTick}t) all landed together`);
}

function testCohesiveBallisticWaterBlob() {
  const w = new PixelWorld(320, 224);
  for (let x = 0; x < 320; x++) {
    w.setCell(x, 200, MAT.STONE);
    w.setCell(x, 201, MAT.STONE);
  }
  // Launch a cohesive 4x4 water blob horizontally (vx = +200 px/s, vy = 0)
  // alongside a straight-dropped reference droplet at x = 280!
  w.spawnBlob(30, 40, 2.2, MAT.WATER, 200, 0, false);
  w.setCell(280, 40, MAT.WATER);

  // Mid-flight snapshot at tick 25: blob should have arced far right while staying compactly clustered!
  for (let t = 0; t < 25; t++) w.step();
  let minX = 999, maxX = -1, minY = 999, maxY = -1, count = 0;
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 260; x++) {
      if (w.getCell(x, y) === MAT.WATER) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        count++;
      }
    }
  }
  const avgX = (minX + maxX) * 0.5;
  const spreadX = maxX - minX;
  const spreadY = maxY - minY;
  assert.ok(count >= 12, `Expected intact 4x4 water blob (got ${count}px)`);
  assert.ok(avgX > 95, `Expected water blob to arc forward horizontally (avgX=${avgX.toFixed(1)})`);
  assert.ok(spreadX <= 12 && spreadY <= 12, `Expected cohesive blob rather than vertical curtain (spread=${spreadX}x${spreadY})`);

  // Continue until landing — verify flicked blob hits floor right around tick 52-54!
  let blobLandTick = -1, refLandTick = -1;
  for (let t = 26; t <= 80; t++) {
    w.step();
    if (blobLandTick < 0) {
      for (let x = 0; x < 260; x++) if (w.getCell(x, 199) === MAT.WATER) { blobLandTick = t; break; }
    }
    if (refLandTick < 0) {
      for (let x = 265; x < 315; x++) {
        if (w.getCell(x, 199) === MAT.WATER || (w.wet && w.wet[200 * w.width + x] > 0)) { refLandTick = t; break; }
      }
    }
  }
  assert.ok(blobLandTick > 0 && refLandTick > 0, `Both blob (${blobLandTick}) and ref (${refLandTick}) must land`);
  assert.ok(Math.abs(blobLandTick - refLandTick) <= 3, `Flicked blob (${blobLandTick}t) and straight drop (${refLandTick}t) should land together`);
  console.log(`PASS: Cohesive 4x4 water blob arced to x=${avgX.toFixed(0)} (spread ${spreadX}x${spreadY}px) & landed with Galileo parity (${blobLandTick}t vs ${refLandTick}t)`);
}

function testSelectiveTerrainDestruction() {
  const w = new PixelWorld(160, 128);
  // Build thick solid stone wall in the center (x = 70..100, y = 20..105)
  for (let y = 20; y <= 105; y++) {
    for (let x = 70; x <= 100; x++) w.setCell(x, y, MAT.STONE);
  }
  const countStone = () => {
    let n = 0;
    for (let i = 0; i < w.size; i++) if (w.mat[i] === MAT.STONE) n++;
    return n;
  };
  const initialStone = countStone();
  const sim = new GameSimulation(
    w,
    { spawn: { x: 24, y: 70 }, pedestals: [], arenaSpawns: [{ x: 24, y: 70 }], rivalSpawns: [] },
    createStarterWands(),
    () => generateProceduralWand(),
    160,
    128
  );
  const idleInput = { left: false, right: false, jump: false, casting: false, mouseWorldX: 85, mouseWorldY: 60 };
  const noMods = { oilTrail: false, waterTrail: false, fireTrail: false, electricArc: false, explosive: false, piercingDig: false, scatter: 1 };

  // Fire non-destructive combat & trap spells directly into the stone wall
  const safeSpells = ['SPARK_BOLT', 'FORCE_PULSE', 'LIGHTNING', 'FIREBALL', 'WATER_ORB', 'OIL_FLASK'];
  for (const sp of safeSpells) {
    sim.spawnSpellProjectile(sp, 40, 60, 0, noMods, null, 'player');
  }
  for (let t = 0; t < 45; t++) {
    w.step();
    sim.step(1 / 60, idleInput);
  }
  const afterCombatStone = countStone();
  assert.equal(afterCombatStone, initialStone, `Combat & trap spells must NOT destroy solid stone (${initialStone} -> ${afterCombatStone})`);

  // Now fire dedicated tactical breach spells (multiple DIG_BEAM chips + BOMB) -> stone cracks progressively then carves!
  for (let shot = 0; shot < 4; shot++) {
    sim.spawnSpellProjectile('DIG_BEAM', 45, 60, 0, noMods, null, 'player');
  }
  sim.spawnSpellProjectile('BOMB', 55, 60, 0, noMods, null, 'player');
  for (let t = 0; t < 95; t++) {
    w.step();
    sim.step(1 / 60, idleInput);
  }
  const afterBreachStone = countStone();
  assert.ok(afterBreachStone < initialStone - 100, `Tactical breach spells must carve stone (${initialStone} -> ${afterBreachStone})`);
  console.log(`PASS: Selective terrain destruction — 6 combat/trap spells preserved 100% stone (${afterCombatStone}/${initialStone}), while Excavator/Bomb carved ${initialStone - afterBreachStone}px`);
}

function testProgressiveHardnessAndCracking() {
  const w = new PixelWorld(96, 64);
  for (let y = 20; y <= 44; y++) {
    for (let x = 40; x <= 60; x++) w.setCell(x, y, MAT.BRICK);
  }
  const brickHardness = MAT_HARDNESS[MAT.BRICK];
  assert.ok(brickHardness >= 5, `Brick hardness should be >= 5 (got ${brickHardness})`);

  // Single power-1 Excavator hit must crack brick (accumulate life[] damage) without instantly deleting it
  w.damageCircle(45, 32, 4, 1);
  assert.equal(w.getCell(45, 32), MAT.BRICK, 'First chip should crack brick rather than vaporizing it');
  assert.ok(w.life[w.idx(45, 32)] >= 1, 'Cracked brick should record structural damage in life[]');

  // Repeated hits reaching hardness must finally breach the cell
  for (let hit = 0; hit < brickHardness; hit++) w.damageCircle(45, 32, 4, 1);
  assert.equal(w.getCell(45, 32), MAT.AIR, 'Sustained excavation must eventually breach brick');
  console.log(`PASS: Progressive terrain hardness — Brick (H=${brickHardness}) cracks on first hit and breaches after sustained excavation`);
}

function testWaterLevelsFlatImmediately() {
  const w = new PixelWorld(128, 80);
  // Build a 90px-wide flat stone trough (x = 18..108, floor y = 66)
  for (let x = 18; x <= 108; x++) {
    w.setCell(x, 66, MAT.STONE);
    w.setCell(x, 67, MAT.STONE);
  }
  for (let y = 24; y <= 66; y++) {
    w.setCell(18, y, MAT.STONE);
    w.setCell(108, y, MAT.STONE);
  }
  // Stack a tall narrow column of water ONLY on the far left (x = 20..36, y = 36..65 -> 30px tall!)
  for (let y = 36; y <= 65; y++) {
    for (let x = 20; x <= 36; x++) w.setCell(x, y, MAT.WATER);
  }

  for (let t = 0; t < 65; t++) w.step();

  // Measure highest water pixel in left third vs right third of the trough
  let leftTop = 999, rightTop = 999;
  for (let y = 24; y < 66; y++) {
    for (let x = 22; x <= 48; x++) if (w.getCell(x, y) === MAT.WATER && y < leftTop) leftTop = y;
    for (let x = 76; x <= 104; x++) if (w.getCell(x, y) === MAT.WATER && y < rightTop) rightTop = y;
  }
  assert.ok(leftTop < 66 && rightTop < 66, `Water must spread across entire trough (leftTop=${leftTop}, rightTop=${rightTop})`);
  assert.ok(Math.abs(leftTop - rightTop) <= 2, `Water must level flat like real water instead of piling like sand (leftTop=${leftTop}, rightTop=${rightTop})`);
  console.log(`PASS: Hydrostatic water leveling — 30px column flattened to level surface (leftTop=${leftTop}, rightTop=${rightTop})`);
}

function testLavaVitrifiesSandToBreakableGlass() {
  const w = new PixelWorld(96, 64);
  for (let x = 20; x <= 70; x++) w.setCell(x, 52, MAT.OBSIDIAN);
  for (let y = 44; y <= 51; y++) {
    for (let x = 28; x <= 62; x++) w.setCell(x, y, MAT.SAND);
  }
  for (let y = 37; y <= 43; y++) {
    for (let x = 36; x <= 54; x++) w.setCell(x, y, MAT.LAVA);
  }
  for (let t = 0; t < 40; t++) w.step();

  let glassCount = 0;
  let sampleX = -1, sampleY = -1;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 96; x++) {
      if (w.getCell(x, y) === MAT.GLASS) {
        glassCount++;
        if (sampleX < 0) { sampleX = x; sampleY = y; }
      }
    }
  }
  assert.ok(glassCount >= 20, `Lava + Sand must vitrify into breakable Glass (got ${glassCount}px)`);

  // Verify glass is brittle (hardness 1) and breaks cleanly via damageCircle / Force Pulse
  assert.equal(MAT_HARDNESS[MAT.GLASS], 1, 'Glass must be brittle (hardness 1)');
  w.damageCircle(sampleX, sampleY, 4, 1);
  assert.equal(w.getCell(sampleX, sampleY), MAT.AIR, 'Brittle Glass must shatter on a single chip');
  console.log(`PASS: Elemental Vitrification — Lava + Sand created ${glassCount}px of brittle Glass (H=1)`);
}

function testSymmetricWorldDepthHardnessAndSeedDiversity() {
  const w1 = new PixelWorld(1792, 1792);
  const layout1 = generateCavern(w1, 1337);
  assert.equal(layout1.rivalSpawns, undefined, 'No active PvP rival spawns should exist');
  assert.ok(Array.isArray(layout1.spawnPoints) && layout1.spawnPoints.length >= 12, 'Worldgen should provide rich spawnPoints for future multiplayer');

  // Verify symmetric center spawn (~equal room UP, DOWN, LEFT, RIGHT)
  assert.ok(Math.abs(layout1.spawn.x - 896) <= 120, `Spawn X (${layout1.spawn.x}) must be near center 896`);
  assert.ok(Math.abs(layout1.spawn.y - 896) <= 120, `Spawn Y (${layout1.spawn.y}) must be near center 896`);

  // Verify depth-based material hardness progression (deep underground harder than upper sky!)
  let upperSum = 0, upperN = 0, deepSum = 0, deepN = 0;
  const globalMats = new Set();
  for (let y = 20; y < w1.height - 20; y += 2) {
    const row = y * w1.width;
    for (let x = 20; x < w1.width - 20; x += 2) {
      const m = w1.mat[row + x];
      globalMats.add(m);
      const h = MAT_HARDNESS[m];
      if (h > 0 && h < 200) {
        if (y < 420) { upperSum += h; upperN++; }
        else if (y > 1280) { deepSum += h; deepN++; }
      }
    }
  }
  const upperAvgH = upperSum / Math.max(1, upperN);
  const deepAvgH = deepSum / Math.max(1, deepN);
  assert.ok(globalMats.size >= 20, `Expected rich material diversity across 1792x1792 world (got ${globalMats.size})`);
  assert.ok(deepAvgH > upperAvgH + 2.0, `Deep underground solids (avgH=${deepAvgH.toFixed(2)}) must be much harder than upper sky strata (avgH=${upperAvgH.toFixed(2)})`);

  // Verify genuine seed topology diversity (air cavern layout differs strongly between seeds!)
  const w2 = new PixelWorld(1792, 1792);
  generateCavern(w2, 4242);
  let diffAir = 0, totalSamples = 0;
  for (let y = 64; y < 1728; y += 16) {
    for (let x = 64; x < 1728; x += 16) {
      totalSamples++;
      if ((w1.getCell(x, y) === MAT.AIR) !== (w2.getCell(x, y) === MAT.AIR)) diffAir++;
    }
  }
  const diffPct = (diffAir / totalSamples) * 100;
  assert.ok(diffPct >= 18, `Different seeds must produce genuinely different branching cavern layouts (diff=${diffPct.toFixed(1)}%)`);

  // Verify solo startup has 1 wizard, and multiplayer-ready Map input stepping + dynamic viewport resize work
  const sim = new GameSimulation(w1, layout1, createStarterWands(), (tier) => generateProceduralWand(Math.random, tier), 720, 405);
  assert.equal(sim.wizards.length, 1, 'Solo mode should start with only the local player wizard');
  sim.setViewport(584, 270);
  assert.equal(sim.viewW, 584);
  assert.equal(sim.viewH, 270);
  const startX = sim.wizard.x;
  const inputMap = new Map([[sim.wizard.id, { left: false, right: true, jump: false, casting: false, mouseWorldX: startX + 80, mouseWorldY: sim.wizard.y - 10 }]]);
  for (let t = 0; t < 15; t++) sim.step(1 / 60, inputMap);
  assert.ok(sim.wizard.x > startX + 5, 'Input-map stepping must drive player deterministically');
  console.log(`PASS: Symmetric 1792x1792 world (${globalMats.size} mats, upperAvgH=${upperAvgH.toFixed(2)} -> deepAvgH=${deepAvgH.toFixed(2)}, seed diff=${diffPct.toFixed(1)}%) & multiplayer-ready hooks`);
}

function testAllWandsAndSpellsZeroFreeze() {
  const w = new PixelWorld(320, 240);
  // Build a dense mixed-material test chamber (stone, brick, gunpowder, oil, water, sand, lava, glass)
  for (let x = 0; x < 320; x++) {
    for (let y = 180; y < 236; y++) w.setCell(x, y, y < 192 ? MAT.BRICK : MAT.STONE);
  }
  for (let y = 100; y < 180; y++) {
    for (let x = 180; x < 230; x++) w.setCell(x, y, MAT.STONE);
  }
  for (let y = 160; y < 180; y++) {
    for (let x = 120; x < 160; x++) w.setCell(x, y, MAT.GUNPOWDER);
    for (let x = 80; x < 118; x++) w.setCell(x, y, MAT.WATER);
  }
  const sim = new GameSimulation(
    w,
    { spawn: { x: 60, y: 174 }, pedestals: [], spawnPoints: [{ x: 60, y: 174 }] },
    createStarterWands(),
    (tier) => generateProceduralWand(Math.random, tier),
    320,
    240
  );

  // Fire all 4 starter wands (including Tactical Breacher!) repeatedly across multiple aim angles
  for (let slot = 0; slot < sim.wizard.wands.length; slot++) {
    sim.wizard.activeWandIdx = slot;
    for (let t = 0; t < 120; t++) {
      const a = (t % 5) * 0.25 - 0.3;
      const inp = { left: false, right: false, jump: false, casting: true, mouseWorldX: sim.wizard.x + Math.cos(a) * 90, mouseWorldY: sim.wizard.y - 8 + Math.sin(a) * 90 };
      w.step();
      sim.step(1 / 60, inp);
      assert.ok(Number.isFinite(sim.wizard.x) && Number.isFinite(sim.wizard.y), `Wizard coords must remain finite on wand slot ${slot + 1}`);
    }
  }

  // Exercise 100 procedural wands cleanly
  for (let i = 0; i < 100; i++) {
    const wand = generateProceduralWand(Math.random, (i % 3) + 1);
    for (let c = 0; c < 6; c++) {
      wand.cooldown = 0;
      wand.mana = wand.manaMax;
      const res = evaluateWandCast(wand);
      assert.ok(res && res.draws.length >= 1, `Procedural wand ${wand.name} stalled on cast ${c + 1}`);
    }
  }
  console.log('PASS: All 4 starter wands (incl. Tactical Breacher) & 100 procedural wands ran with zero hangs/exceptions');
}

function testContinuousWaterStreamAndImpactSplash() {
  const w = new PixelWorld(240, 160);
  // Floor + vertical stone wall at x = 185
  for (let x = 0; x < 240; x++) {
    w.setCell(x, 148, MAT.STONE);
    w.setCell(x, 149, MAT.STONE);
  }
  for (let y = 10; y <= 148; y++) {
    w.setCell(185, y, MAT.STONE);
    w.setCell(186, y, MAT.STONE);
  }
  const splashLog = [];
  w.splashCallbacks.push((ev) => splashLog.push(ev));

  // Emit a continuous horizontal water stream from (24, 48) for 10 ticks
  for (let t = 0; t < 10; t++) {
    w.spawnStreamSegment(24, 48, 35, 48, 2.5, MAT.WATER, 250, 0, false);
    w.step();
  }
  // Let it fly mid-air for 8 more ticks (still well before hitting the wall at x = 185)
  for (let t = 0; t < 8; t++) w.step();

  // Measure largest 8-connected water body in mid-flight (should behave as ONE unified stream!)
  const seen = new Uint8Array(w.size);
  let totalWater = 0;
  let largestComp = 0;
  const q = [];
  for (let y = 10; y < 140; y++) {
    for (let x = 10; x < 184; x++) {
      const idx = y * w.width + x;
      if (w.mat[idx] !== MAT.WATER) continue;
      totalWater++;
      if (seen[idx]) continue;
      seen[idx] = 1;
      q.length = 0;
      q.push(idx);
      let comp = 0;
      while (q.length > 0) {
        const cur = q.pop();
        comp++;
        const cx = cur % w.width;
        const cy = (cur / w.width) | 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx, ny = cy + dy;
            if (nx < 1 || nx >= w.width - 1 || ny < 1 || ny >= w.height - 1) continue;
            const ni = ny * w.width + nx;
            if (!seen[ni] && w.mat[ni] === MAT.WATER) {
              seen[ni] = 1;
              q.push(ni);
            }
          }
        }
      }
      if (comp > largestComp) largestComp = comp;
    }
  }
  const unifiedPct = (largestComp / Math.max(1, totalWater)) * 100;
  assert.ok(totalWater >= 120, `Expected substantial continuous stream (got ${totalWater}px)`);
  assert.ok(unifiedPct >= 82, `Airborne stream must remain ONE unified body before impact (got ${unifiedPct.toFixed(1)}% unified)`);

  // Continue until the stream slams into the wall at x = 185 and breaks apart / splashes!
  let peakSplashSpan = 0;
  let brokenCount = 0;
  for (let t = 0; t < 40; t++) {
    w.step();
    let minY = 999, maxY = -1, broken = 0;
    for (let y = 10; y < 148; y++) {
      for (let x = 120; x < 185; x++) {
        const idx = y * w.width + x;
        if (w.mat[idx] === MAT.WATER) {
          if (w.life[idx] === 0) broken++;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (broken > brokenCount) brokenCount = broken;
    if (maxY >= minY && maxY - minY > peakSplashSpan) peakSplashSpan = maxY - minY;
  }
  const impactEvents = splashLog.filter((e) => e.type === 'impact').length;
  assert.ok(brokenCount >= 40, `Stream must break apart on solid wall impact (broken=${brokenCount}px)`);
  assert.ok(peakSplashSpan >= 24, `Wall impact must splash vertically (peakSpan=${peakSplashSpan}px)`);
  assert.ok(impactEvents >= 1, `Expected impact splash events on wall hit (got ${impactEvents})`);
  console.log(`PASS: Continuous water stream — ${unifiedPct.toFixed(1)}% unified in flight (${totalWater}px), then broke apart & splashed on wall (${peakSplashSpan}px peak spray, ${impactEvents} events)`);
}

function testWaterDropSplashBackCrownAndWorthingtonJet() {
  const w = new PixelWorld(128, 96);
  // Calm resting water basin (x = 18..110, floor y = 80, water surface y = 66)
  for (let x = 18; x <= 110; x++) {
    w.setCell(x, 80, MAT.STONE);
    w.setCell(x, 81, MAT.STONE);
  }
  for (let y = 30; y <= 80; y++) {
    w.setCell(18, y, MAT.STONE);
    w.setCell(110, y, MAT.STONE);
  }
  for (let y = 66; y <= 79; y++) {
    for (let x = 19; x <= 109; x++) w.setCell(x, y, MAT.WATER); // resting pool (life = 0)
  }
  const splashLog = [];
  w.splashCallbacks.push((ev) => splashLog.push(ev));

  // Case A: Single 1px water drop hitting the large pool must NOT splash!
  w.setCell(64, 20, MAT.WATER, 1);
  for (let t = 0; t < 45; t++) w.step();
  assert.equal(splashLog.length, 0, `Single 1px water drop must NOT trigger splash-back (got ${splashLog.length} events)`);

  // Case B: Decent blob hitting a tiny shallow 2px puddle must NOT splash!
  const wp = new PixelWorld(96, 80);
  for (let x = 10; x <= 80; x++) wp.setCell(x, 66, MAT.STONE);
  for (let x = 35; x <= 55; x++) { wp.setCell(x, 64, MAT.WATER); wp.setCell(x, 65, MAT.WATER); } // only 2px deep!
  const puddleLog = [];
  wp.splashCallbacks.push((ev) => puddleLog.push(ev));
  wp.spawnBlob(45, 20, 2.2, MAT.WATER, 0, 0, false);
  for (let t = 0; t < 45; t++) wp.step();
  assert.equal(puddleLog.filter((e) => e.type === 'crown' || e.type === 'bloop').length, 0, 'Tiny 2px shallow puddle must NOT trigger pool splash-back');

  // Case C: Decent 3x3+ blob hitting the LARGE body of water triggers ONE clean Crown + Worthington jet!
  w.spawnBlob(64, 20, 2.2, MAT.WATER, 0, 0, false);

  let impactTick = -1;
  let highestReboundY = 999;
  for (let t = 1; t <= 85; t++) {
    w.step();
    if (impactTick < 0 && splashLog.some((e) => e.type === 'crown')) {
      impactTick = t;
    }
    if (impactTick > 0 && t >= impactTick + 3 && t <= impactTick + 28) {
      for (let y = 25; y < 64; y++) {
        for (let x = 44; x <= 84; x++) {
          if (w.getCell(x, y) === MAT.WATER && y < highestReboundY) {
            highestReboundY = y;
          }
        }
      }
    }
  }

  const crowns = splashLog.filter((e) => e.type === 'crown').length;
  const bloops = splashLog.filter((e) => e.type === 'bloop').length;
  const reboundHeight = 66 - highestReboundY;
  assert.equal(crowns, 1, `Expected exactly 1 crown splash (no infinite bounce chains; got ${crowns})`);
  assert.equal(bloops, 1, `Expected exactly 1 Worthington rebound jet (got ${bloops})`);
  assert.ok(reboundHeight >= 6, `Expected visible splash-back rising >= 6px above pool surface (got ${reboundHeight}px)`);

  // Verify pool re-levels completely flat after splash settles
  for (let t = 0; t < 70; t++) w.step();
  let leftTop = 999, rightTop = 999;
  for (let y = 50; y < 80; y++) {
    if (w.getCell(30, y) === MAT.WATER && y < leftTop) leftTop = y;
    if (w.getCell(96, y) === MAT.WATER && y < rightTop) rightTop = y;
  }
  assert.ok(Math.abs(leftTop - rightTop) <= 2, `Pool must re-level flat after splash-back (leftTop=${leftTop}, rightTop=${rightTop})`);
  console.log(`PASS: Water drop splash-back — 1px drop & 2px puddle silent (0 splashes); decent blob -> 1 Crown + 1 Worthington jet (rose ${reboundHeight}px) & re-leveled flat (${leftTop}/${rightTop})`);
}

function testWorldStartsIntactWithoutSelfDestruction() {
  for (const seed of [1337, 4242]) {
    const w = new PixelWorld(1792, 1792);
    generateCavern(w, seed);

    let acidBefore = 0;
    for (let i = 0; i < w.size; i++) if (w.mat[i] === MAT.ACID) acidBefore++;
    assert.ok(acidBefore > 200, `Expected sealed acid traps/pockets in deep vaults for seed ${seed} (got ${acidBefore})`);

    // Step the ENTIRE 1792x1792 world for 24 ticks with ZERO player input
    for (let t = 0; t < 24; t++) w.step(0, 0, w.width - 1, w.height - 1);

    let acidAfter = 0, toxicGas = 0, ember = 0;
    for (let i = 0; i < w.size; i++) {
      const m = w.mat[i];
      if (m === MAT.ACID) acidAfter++;
      else if (m === MAT.TOXIC_GAS) toxicGas++;
      else if (m === MAT.EMBER) ember++;
    }
    assert.equal(acidAfter, acidBefore, `Seed ${seed}: Acid must NOT corrode terrain on startup (${acidBefore} -> ${acidAfter})`);
    assert.equal(toxicGas, 0, `Seed ${seed}: Zero toxic gas should spawn on startup (got ${toxicGas})`);
    assert.equal(ember, 0, `Seed ${seed}: Zero embers/burning terrain should self-ignite on startup (got ${ember})`);
  }
  console.log('PASS: World startup stability — 1792x1792 seeds 1337 & 4242 stay 100% intact with zero self-destruction (0 acid corrosion, 0 toxic gas, 0 embers)');
}

function testRoofPourWindBreakupAndPotRePooling() {
  const countWaterComps = (w, minX, maxX, minY, maxY) => {
    const seen = new Uint8Array(w.size);
    let total = 0, comps = 0, largest = 0;
    const q = [];
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const idx = y * w.width + x;
        if (w.mat[idx] !== MAT.WATER) continue;
        total++;
        if (seen[idx]) continue;
        seen[idx] = 1;
        q.length = 0;
        q.push(idx);
        let c = 0;
        while (q.length) {
          const cur = q.pop();
          c++;
          const cx = cur % w.width, cy = (cur / w.width) | 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const nx = cx + dx, ny = cy + dy;
              if (nx < minX || nx > maxX || ny < minY || ny > maxY) continue;
              const ni = ny * w.width + nx;
              if (!seen[ni] && w.mat[ni] === MAT.WATER) {
                seen[ni] = 1;
                q.push(ni);
              }
            }
          }
        }
        comps++;
        if (c > largest) largest = c;
      }
    }
    return { total, comps, largest };
  };

  // Part A: Pour a pot of water off a roof (y=26) into a pot far below (y=178)
  const w = new PixelWorld(160, 200);
  for (let x = 12; x <= 54; x++) { w.setCell(x, 26, MAT.STONE); w.setCell(x, 27, MAT.STONE); }
  for (let y = 10; y <= 26; y++) w.setCell(12, y, MAT.STONE);
  for (let x = 34; x <= 116; x++) { w.setCell(x, 178, MAT.STONE); w.setCell(x, 179, MAT.STONE); }
  for (let y = 152; y <= 178; y++) { w.setCell(34, y, MAT.STONE); w.setCell(116, y, MAT.STONE); }

  w.spawnBlob(58, 22, 7.5, MAT.WATER, 42, 0, false);

  let earlyStats = null;
  let peakMidAirComps = 0;
  for (let t = 1; t <= 140; t++) {
    w.step();
    if (t === 8) earlyStats = countWaterComps(w, 13, 150, 10, 177);
    if (t >= 24 && t <= 46) {
      const mid = countWaterComps(w, 13, 150, 10, 177);
      if (mid.comps > peakMidAirComps) peakMidAirComps = mid.comps;
    }
  }
  const potStats = countWaterComps(w, 35, 115, 152, 177);
  assert.equal(earlyStats.comps, 1, `Water leaving roof must start as ONE unified body (got ${earlyStats.comps} comps)`);
  assert.ok(peakMidAirComps >= 6, `Falling water must break apart in mid-air from gravity & wind resistance (peakComps=${peakMidAirComps})`);
  assert.equal(potStats.comps, 1, `Water landing in ground pot must re-pool into ONE unified body (got ${potStats.comps} comps)`);
  assert.ok(potStats.largest >= Math.floor(earlyStats.total * 0.90), `Expected >= 90% of poured water (${earlyStats.total}px) to reunite into 1 body in pot (got ${potStats.largest}px)`);

  // Part B: Drop a water blob onto a wide open flat floor (no pot walls!) — must re-pool cleanly with zero 1px scatter
  const wf = new PixelWorld(160, 100);
  for (let x = 5; x <= 154; x++) { wf.setCell(x, 82, MAT.STONE); wf.setCell(x, 83, MAT.STONE); }
  wf.spawnBlob(80, 22, 4.5, MAT.WATER, 0, 0, false);
  for (let t = 1; t <= 120; t++) wf.step();
  const floorStats = countWaterComps(wf, 6, 153, 10, 81);
  assert.equal(floorStats.comps, 1, `Blob landing on open flat floor must pool back into ONE continuous body (got ${floorStats.comps} comps)`);
  console.log(`PASS: Roof-to-pot water lifecycle — 1 unified body off roof -> broke into ${peakMidAirComps} mid-air clumps -> reunited into 1/1 body in pot (${potStats.largest}px) & 1/1 continuous puddle on open floor (${floorStats.largest}px)`);
}

function testMassiveWaterOverflowDoesNotTreatAirAsLedge() {
  const w = new PixelWorld(180, 120);
  for (let x = 0; x < 180; x++) w.setCell(x, 119, MAT.BEDROCK);
  for (let y = 0; y < 120; y++) { w.setCell(0, y, MAT.BEDROCK); w.setCell(179, y, MAT.BEDROCK); }
  // Flat stone ledge x=1..80 at y=50..54, wide open chasm x=81..178
  for (let y = 50; y <= 54; y++) for (let x = 1; x <= 80; x++) w.setCell(x, y, MAT.STONE);
  // Massive 78x35 = 2,730px volume of water rushing over the cliff edge
  for (let y = 15; y < 50; y++) for (let x = 2; x <= 79; x++) w.setCell(x, y, MAT.WATER);

  let maxFarShelf = 0;
  let peakStuckOverAir = 0;
  for (let t = 1; t <= 120; t++) {
    w.step();
    if (t === 30 || t === 60 || t === 120) {
      let farShelf = 0;
      let stuckOverAir = 0;
      for (let y = 10; y <= 50; y++) {
        for (let x = 128; x < 178; x++) {
          if (w.mat[y * 180 + x] === MAT.WATER) farShelf++;
        }
        for (let x = 84; x < 178; x++) {
          const i = y * 180 + x;
          if (w.mat[i] === MAT.WATER && w.velY[i] === 0 && w.mat[(y + 1) * 180 + x] === MAT.AIR) stuckOverAir++;
        }
      }
      if (farShelf > maxFarShelf) maxFarShelf = farShelf;
      if (stuckOverAir > peakStuckOverAir) peakStuckOverAir = stuckOverAir;
    }
  }
  let pouredBelow = 0;
  for (let y = 51; y < 119; y++) {
    for (let x = 81; x < 178; x++) {
      if (w.mat[y * 180 + x] === MAT.WATER) pouredBelow++;
    }
  }
  assert.equal(maxFarShelf, 0, `Massive water rushing over cliff must NOT build a far horizontal shelf over empty air (farShelf=${maxFarShelf})`);
  assert.ok(peakStuckOverAir <= 6, `Water over empty space must fall under gravity instead of stalling at velY=0 (stuckOverAir=${peakStuckOverAir})`);
  assert.ok(pouredBelow >= 800, `Massive reservoir must pour rapidly down into the chasm (pouredBelow=${pouredBelow})`);
  console.log(`PASS: Cliff-edge overflow — 2,730px reservoir poured ${pouredBelow}px cleanly into chasm (farShelf=${maxFarShelf}, stuckOverAir=${peakStuckOverAir})`);
}

testOilFloatsOnWater();
testWaterExtinguishesFireToSteam();
testElectricityConductsThroughWaterAndMetal();
testOilAcceleratesFireAndHydrophobicCoating();
testAcidCorrodesStoneAndProceduralWands();
testGalileoSimultaneousFreefall();
testCohesiveBallisticWaterBlob();
testSelectiveTerrainDestruction();
testProgressiveHardnessAndCracking();
testWaterLevelsFlatImmediately();
testLavaVitrifiesSandToBreakableGlass();
testSymmetricWorldDepthHardnessAndSeedDiversity();
testAllWandsAndSpellsZeroFreeze();
testContinuousWaterStreamAndImpactSplash();
testWaterDropSplashBackCrownAndWorthingtonJet();
testWorldStartsIntactWithoutSelfDestruction();
testRoofPourWindBreakupAndPotRePooling();
testMassiveWaterOverflowDoesNotTreatAirAsLedge();
console.log('ALL SIMULATION TESTS PASSED');
