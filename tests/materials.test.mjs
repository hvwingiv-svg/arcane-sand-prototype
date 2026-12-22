import assert from 'node:assert/strict';
import {
  MAT,
  MAT_DENSITY,
  MAT_VISCOSITY,
  MAT_STICKY,
  STATE,
  ACTIVE_ELEMENT_IDS,
  BRUSH_MATERIALS,
  registerCustomMaterial,
  updateMaterialProperties,
} from '../src/materials.js';
import { PixelWorld } from '../src/world.js';
import { createCustomGunsmithWand, createStarterWands, generateProceduralWand } from '../src/wands.js';
import { GameSimulation } from '../src/entities.js';

function box(w, W, H) {
  for (let x = 0; x < W; x++) { w.setCell(x, H - 1, MAT.BEDROCK); }
  for (let y = 0; y < H; y++) { w.setCell(0, y, MAT.BEDROCK); w.setCell(W - 1, y, MAT.BEDROCK); }
}
function count(w, m) { let n = 0; for (let i = 0; i < w.mat.length; i++) if (w.mat[i] === m) n++; return n; }
function run(w, n) { for (let t = 0; t < n; t++) w.step(); }

// 1. Single droplet soaks in
{
  const w = new PixelWorld(64, 64); box(w, 64, 64);
  for (let x = 1; x < 63; x++) w.setCell(x, 50, MAT.STONE);
  w.setCell(30, 20, MAT.WATER);
  run(w, 120);
  assert.equal(count(w, MAT.WATER), 0, 'droplet should soak in');
  let wetN = 0; for (let x = 26; x <= 34; x++) if (w.wet && w.wet[51 * 0 + 50 * 64 + x] > 0) wetN++;
  assert.ok(wetN > 0, 'stone under drop should be wet');
  console.log(`PASS: 1px drop soaked in (0 water left), ${wetN} wet stone px near impact`);
}

// 2. Viscosity: spread width per liquid
function spread(m, ticks) {
  const w = new PixelWorld(160, 64); box(w, 160, 64);
  for (let y = 33; y < 63; y++) for (let x = 78; x < 82; x++) w.setCell(x, y, m);
  run(w, ticks);
  let minX = 999, maxX = -1, top = 999;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 160; x++) if (w.mat[y * 160 + x] === m) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); top = Math.min(top, y); }
  return { width: maxX - minX + 1, height: 63 - top };
}
{
  const r = {}; for (const [k, m] of [['water', MAT.WATER], ['acid', MAT.ACID], ['oil', MAT.OIL], ['slime', MAT.SLIME], ['lava', MAT.LAVA]]) r[k] = spread(m, 90);
  console.log('spread@90t', JSON.stringify(r));
  assert.ok(r.water.width > r.slime.width && r.slime.width > r.lava.width, 'water > slime > lava spread');
  assert.ok(r.lava.height > r.water.height + 3, 'lava mounds');
  console.log('PASS: distinct viscosities');
}

// 3. Powder repose: mud steepest, gunpowder flattest
function pile(m) {
  const w = new PixelWorld(160, 80); box(w, 160, 80);
  for (let k = 0; k < 400; k++) { if (w.mat[5 * 160 + 80] === MAT.AIR) w.setCell(80, 5, m); w.step(); }
  run(w, 200);
  let minX = 999, maxX = -1, top = 999, n = 0;
  for (let y = 0; y < 80; y++) for (let x = 0; x < 160; x++) if (w.mat[y * 160 + x] === m) { n++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); top = Math.min(top, y); }
  return { width: maxX - minX + 1, height: 79 - top, n };
}
{
  const r = { gunpowder: pile(MAT.GUNPOWDER), sand: pile(MAT.SAND), mud: pile(MAT.MUD) };
  console.log('piles', JSON.stringify(r));
  const slope = (p) => p.height / p.width;
  assert.ok(slope(r.mud) >= slope(r.sand) && slope(r.sand) >= slope(r.gunpowder), 'mud steepest, gunpowder flattest');
  console.log('PASS: powder friction / angle of repose');
}

// 4. Deep vitrification
{
  const w = new PixelWorld(80, 80); box(w, 80, 80);
  for (let y = 40; y < 79; y++) for (let x = 1; x < 79; x++) w.setCell(x, y, MAT.SAND);
  for (let y = 25; y < 40; y++) for (let x = 30; x < 50; x++) w.setCell(x, y, MAT.LAVA);
  run(w, 600);
  let deep = 0; for (let y = 50; y < 79; y++) for (let x = 1; x < 79; x++) if (w.mat[y * 80 + x] === MAT.GLASS) deep++;
  console.log(`glass total=${count(w, MAT.GLASS)} deep(>=10px down)=${deep} sandLeft=${count(w, MAT.SAND)}`);
  assert.ok(deep > 20, 'glass should form deep inside sand body');
  console.log('PASS: deep vitrification');
}

// 5. Copper rusts and crumbles
{
  const w = new PixelWorld(64, 64); box(w, 64, 64);
  for (let x = 10; x < 54; x++) w.setCell(x, 50, MAT.COPPER);
  for (let y = 40; y < 50; y++) for (let x = 10; x < 54; x++) w.setCell(x, y, MAT.WATER);
  run(w, 1500);
  const rust = count(w, MAT.RUST), flakes = count(w, MAT.RUST_FLAKE), cu = count(w, MAT.COPPER);
  console.log(`copper=${cu} rust=${rust} flakes=${flakes}`);
  assert.ok(rust + flakes > 5 && flakes > 0, 'copper rusts and crumbles');
  console.log('PASS: copper rust -> brittle -> crumbles');
}

// 6. Element weight breaks thin unsupported bridge under heavy load
{
  const w = new PixelWorld(64, 64); box(w, 64, 64);
  // 2px thin Glass bridge across x=20..44 at y=40..41 (open air below y=42..62)
  for (let x = 20; x <= 44; x++) { w.setCell(x, 40, MAT.GLASS); w.setCell(x, 41, MAT.GLASS); }
  for (let y = 10; y <= 41; y++) { w.setCell(19, y, MAT.BEDROCK); w.setCell(45, y, MAT.BEDROCK); }
  // Pile heavy Gold Ore (density=130) on top of the bridge
  for (let y = 30; y < 40; y++) for (let x = 22; x <= 42; x++) w.setCell(x, y, MAT.GOLD);
  run(w, 220);
  let goldBelow = 0;
  for (let y = 44; y < 63; y++) for (let x = 1; x < 63; x++) if (w.mat[y * 64 + x] === MAT.GOLD) goldBelow++;
  assert.ok(goldBelow > 10, `Heavy Gold weight should crack & collapse thin Glass bridge (goldBelow=${goldBelow})`);
  console.log(`PASS: Element weight collapsed thin Glass bridge (${goldBelow}px Gold poured through)`);
}

// 7. Fire propagates along dry Wood
{
  const w = new PixelWorld(64, 64); box(w, 64, 64);
  for (let x = 20; x <= 44; x++) for (let y = 40; y <= 43; y++) w.setCell(x, y, MAT.WOOD);
  for (let x = 28; x <= 34; x++) w.setCell(x, 39, MAT.FIRE, 45);
  run(w, 90);
  const embers = count(w, MAT.EMBER);
  const woodLeft = count(w, MAT.WOOD);
  assert.ok(embers > 0 || woodLeft < 100, `Fire should propagate into dry wood (embers=${embers}, woodLeft=${woodLeft})`);
  console.log(`PASS: Fire propagation ignited dry Wood (embers=${embers}, wood=${woodLeft}/100)`);
}

// 8. Real-world density calibration (0.01 g/cm^3 scale: Water = 100 = 1.00 g/cm^3)
{
  const order = [
    MAT.GOLD, MAT.COPPER, MAT.METAL, MAT.LAVA, MAT.STONE, MAT.GLASS,
    MAT.SAND, MAT.ACID, MAT.SLIME, MAT.WATER, MAT.OIL, MAT.WOOD, MAT.AIR, MAT.STEAM,
  ];
  for (let i = 0; i < order.length - 1; i++) {
    const a = order[i], b = order[i + 1];
    assert.ok(
      MAT_DENSITY[a] > MAT_DENSITY[b],
      `Real-world density order violated: mat ${a} (${MAT_DENSITY[a]}) must exceed mat ${b} (${MAT_DENSITY[b]})`
    );
  }
  assert.equal(MAT_DENSITY[MAT.WATER], 100, 'Water must be calibrated to 1.00 g/cm^3 (100)');
  assert.equal(MAT_DENSITY[MAT.OIL], 87, 'Oil must be calibrated to 0.87 g/cm^3 (87)');
  assert.equal(MAT_DENSITY[MAT.LAVA], 280, 'Lava must be calibrated to 2.80 g/cm^3 (280)');
  console.log(`PASS: Real-world density scale verified (Gold=${MAT_DENSITY[MAT.GOLD]/100} > Lava=${MAT_DENSITY[MAT.LAVA]/100} > Water=${MAT_DENSITY[MAT.WATER]/100} > Oil=${MAT_DENSITY[MAT.OIL]/100} g/cm³)`);
}

// 9. Volume-scaled weight: small puddle holds on 1px Glass bridge; large water body collapses it!
{
  const makeGlassBridge = () => {
    const w = new PixelWorld(64, 64); box(w, 64, 64);
    for (let x = 20; x <= 44; x++) w.setCell(x, 42, MAT.GLASS);
    for (let y = 10; y <= 42; y++) { w.setCell(19, y, MAT.BEDROCK); w.setCell(45, y, MAT.BEDROCK); }
    return w;
  };
  // Small puddle: 16px of Water (16 * 100 = 1,600 mass) -> bridge holds!
  const wSmall = makeGlassBridge();
  for (let x = 24; x < 40; x++) wSmall.setCell(x, 41, MAT.WATER);
  run(wSmall, 160);
  let smallBelow = 0;
  for (let y = 44; y < 63; y++) for (let x = 1; x < 63; x++) if (wSmall.mat[y * 64 + x] === MAT.WATER) smallBelow++;
  assert.equal(smallBelow, 0, `Small water puddle should NOT collapse Glass bridge (fell=${smallBelow})`);

  // Large reservoir: 25x22 = 550px of Water (550 * 100 = 55,000 mass) -> bridge collapses!
  const wLarge = makeGlassBridge();
  for (let y = 20; y < 42; y++) for (let x = 20; x <= 44; x++) wLarge.setCell(x, y, MAT.WATER);
  run(wLarge, 220);
  let largeBelow = 0;
  for (let y = 44; y < 63; y++) for (let x = 1; x < 63; x++) if (wLarge.mat[y * 64 + x] === MAT.WATER) largeBelow++;
  assert.ok(largeBelow > 40, `Large water reservoir must weigh enough to collapse Glass bridge (fell=${largeBelow})`);

  // Compact Gold pile: only 48px of Gold (48 * 1932 = 92,736 mass) collapses the same bridge!
  const wGold = makeGlassBridge();
  for (let y = 36; y < 42; y++) for (let x = 28; x < 36; x++) wGold.setCell(x, y, MAT.GOLD);
  run(wGold, 160);
  let goldBelow = 0;
  for (let y = 44; y < 63; y++) for (let x = 1; x < 63; x++) if (wGold.mat[y * 64 + x] === MAT.GOLD) goldBelow++;
  assert.ok(goldBelow > 15, `Small high-density Gold volume must collapse Glass bridge (fell=${goldBelow})`);
  console.log(`PASS: Volume × Density weight — 16px Water held (0 fell), 550px Water collapsed (${largeBelow}px fell), 48px Gold collapsed (${goldBelow}px fell)`);
}

// 10. Custom Gas persists > 10 ticks instead of vanishing on tick 1
{
  const gas = registerCustomMaterial({
    name: 'Neon Mist',
    state: STATE.GAS,
    color: [120, 255, 220],
    density: -15,
    emissive: 2,
  });
  assert.ok(gas && gas.id >= 34, 'Custom gas should register cleanly');
  const w = new PixelWorld(64, 64); box(w, 64, 64);
  for (let x = 28; x < 36; x++) w.setCell(x, 40, gas.id);
  run(w, 20);
  const alive = count(w, gas.id);
  assert.ok(alive >= 4, `Custom gas must persist after 20 ticks (alive=${alive})`);
  console.log(`PASS: Custom Gas "${gas.name}" persisted (${alive}/8 cells alive after 20 ticks)`);
}

// 11. Slime clings to vertical walls and falls far slower than Water
{
  const runWall = (m) => {
    const w = new PixelWorld(64, 96); box(w, 64, 96);
    for (let y = 5; y < 95; y++) w.setCell(20, y, MAT.STONE);
    for (let y = 12; y < 20; y++) w.setCell(21, y, m); // touching vertical stone wall at x=20
    run(w, 35);
    let avgY = 0, n = 0;
    for (let y = 0; y < 96; y++) for (let x = 0; x < 64; x++) if (w.mat[y * 64 + x] === m) { avgY += y; n++; }
    return avgY / Math.max(1, n);
  };
  const waterY = runWall(MAT.WATER);
  const slimeY = runWall(MAT.SLIME);
  assert.ok(slimeY < waterY - 12, `Slime must cling to walls & descend much slower than Water (slimeY=${slimeY.toFixed(1)}, waterY=${waterY.toFixed(1)})`);
  console.log(`PASS: Slime wall adhesion (slime avgY=${slimeY.toFixed(1)} vs water avgY=${waterY.toFixed(1)})`);
}

// 12. Electric Spark actively arcs across open air into a nearby Copper conductor
{
  const w = new PixelWorld(64, 64); box(w, 64, 64);
  for (let y = 26; y <= 38; y++) w.setCell(34, y, MAT.COPPER);
  w.setCell(30, 32, MAT.SPARK, 18); // 4px away in open air
  let peakCharged = 0;
  for (let t = 0; t < 12; t++) {
    w.step();
    let cur = 0;
    for (let y = 26; y <= 38; y++) if (w.charge[y * 64 + 34] >= 8) cur++;
    if (cur > peakCharged) peakCharged = cur;
  }
  assert.ok(peakCharged >= 6, `Electric spark should arc 4px into Copper bar and electrify it (peakCharged=${peakCharged})`);
  console.log(`PASS: Electric conductor-seeking arc energized ${peakCharged}/13 Copper cells`);
}

// 13. Water + Fire -> Steam, and Electricity turns Steam into an Electrified Storm Cloud!
{
  const w = new PixelWorld(64, 64); box(w, 64, 64);
  // Create a steam cloud (as produced when Fire boils Water) and strike it with Electricity
  for (let y = 28; y <= 36; y++) for (let x = 24; x <= 40; x++) w.setCell(x, y, MAT.STEAM, 90);
  w.setCell(32, 32, MAT.SPARK, 18);
  run(w, 10);
  let chargedSteam = 0;
  for (let i = 0; i < w.mat.length; i++) {
    if (w.mat[i] === MAT.STEAM && w.charge[i] >= 8) chargedSteam++;
  }
  assert.ok(chargedSteam >= 15, `Electricity must electrify a Steam cloud (chargedSteam=${chargedSteam})`);
  console.log(`PASS: Electrified Steam Storm Cloud (${chargedSteam} charged steam cells crackling)`);
}

// 14. Wandsmith ("Gunsmith for Wands"): custom Stormcloud Orb + Magma Scattergun wands fire distinct payloads!
{
  const w = new PixelWorld(128, 128); box(w, 128, 128);
  for (let x = 1; x < 127; x++) w.setCell(x, 100, MAT.STONE);
  for (let y = 20; y < 100; y++) w.setCell(96, y, MAT.STONE);

  const stormWand = createCustomGunsmithWand({
    name: 'Stormcloud Cannon',
    chassis: 'orb',
    coreMat: MAT.STEAM,
    coreName: 'Steam',
    trailMat: MAT.SPARK,
    trailName: 'Electric',
    impactMod: 'electrify',
    speed: 280,
    gravity: 0,
    radius: 7,
    pellets: 1,
    castDelay: 0.14,
  });
  const magmaShotgun = createCustomGunsmithWand({
    name: 'Magma Scattergun',
    chassis: 'shotgun',
    coreMat: MAT.LAVA,
    coreName: 'Lava',
    trailMat: MAT.FIRE,
    trailName: 'Fire',
    impactMod: 'ignite',
    speed: 320,
    gravity: 60,
    radius: 4,
    pellets: 5,
    castDelay: 0.22,
    spreadDeg: 14,
  });

  const sim = new GameSimulation(
    w,
    { spawn: { x: 30, y: 99 }, pedestals: [] },
    [stormWand, magmaShotgun],
    () => generateProceduralWand(),
    128,
    128
  );
  sim.wizard.aimAngle = 0;
  assert.equal(sim.tryCastActiveWand(), true, 'Stormcloud custom wand should fire');
  assert.equal(sim.projectiles.length, 1, 'Stormcloud Orb fires 1 projectile');
  // Step until orb impacts stone wall at x=96 and releases electrified steam cloud
  for (let k = 0; k < 35; k++) {
    sim.step(1 / 60, {});
    w.step();
  }
  let chargedSteam = 0;
  for (let i = 0; i < w.mat.length; i++) if (w.mat[i] === MAT.STEAM && w.charge[i] >= 6) chargedSteam++;
  assert.ok(chargedSteam >= 8, `Stormcloud Orb should create an electrified Steam cloud on impact (chargedSteam=${chargedSteam})`);

  // Switch to Magma Scattergun -> fires 5 fanned projectiles that splash Lava on impact!
  sim.wizard.activeWandIdx = 1;
  sim.wizard.aimAngle = 0;
  assert.equal(sim.tryCastActiveWand(), true, 'Magma Scattergun should fire');
  assert.equal(sim.projectiles.length, 5, 'Magma Scattergun should spawn 5 pellets');
  for (let k = 0; k < 40; k++) {
    sim.step(1 / 60, {});
    w.step();
  }
  const lavaN = count(w, MAT.LAVA);
  assert.ok(lavaN >= 15, `Magma Scattergun pellets should splash Lava on impact (lava=${lavaN})`);
  console.log(`PASS: Wandsmith custom wands verified (Stormcloud=${chargedSteam} electrified steam px, Magma Shotgun=5 pellets -> ${lavaN}px Lava)`);
}

// 15. Player falling into Water creates physical splash droplets above surface & conserves water mass
{
  const w = new PixelWorld(160, 120); box(w, 160, 120);
  for (let x = 1; x < 159; x++) w.setCell(x, 110, MAT.STONE);
  for (let y = 84; y < 110; y++) for (let x = 20; x <= 140; x++) w.setCell(x, y, MAT.WATER);
  const initialWater = count(w, MAT.WATER);

  let splashEvents = 0;
  const sim = new GameSimulation(
    w,
    { spawn: { x: 80, y: 40 }, pedestals: [] },
    createStarterWands(),
    () => generateProceduralWand(),
    160,
    120
  );
  w.splashCallbacks.push(() => { splashEvents++; });

  let peakSplashPx = 0;
  for (let t = 0; t < 55; t++) {
    sim.step(1 / 60, {});
    w.step();
    let above = 0;
    for (let y = 40; y < 82; y++) {
      for (let x = 20; x <= 140; x++) {
        if (w.mat[y * 160 + x] === MAT.WATER) above++;
      }
    }
    if (above > peakSplashPx) peakSplashPx = above;
  }
  const finalWater = count(w, MAT.WATER);
  assert.ok(peakSplashPx >= 8, `Player plunging into water must launch real water droplets above surface (peak=${peakSplashPx})`);
  assert.ok(splashEvents >= 1, `Player plunging into water must emit splash events (events=${splashEvents})`);
  assert.ok(finalWater >= initialWater - 12, `Player splash must conserve water mass (${finalWater}/${initialWater})`);
  console.log(`PASS: Player plunge splash (peak=${peakSplashPx}px launched above surface, ${splashEvents} splash events, mass=${finalWater}/${initialWater})`);
}

// 16. Player walking through Water parts & raises a foaming moving wake
{
  const w = new PixelWorld(160, 100); box(w, 160, 100);
  for (let x = 1; x < 159; x++) w.setCell(x, 86, MAT.STONE);
  for (let y = 74; y < 86; y++) for (let x = 15; x <= 145; x++) w.setCell(x, y, MAT.WATER);

  const sim = new GameSimulation(
    w,
    { spawn: { x: 40, y: 86 }, pedestals: [] },
    createStarterWands(),
    () => generateProceduralWand(),
    160,
    100
  );

  let peakWakeMoving = 0;
  let peakCrestAbove = 0;
  for (let t = 0; t < 45; t++) {
    sim.step(1 / 60, { right: true });
    w.step();
    let moving = 0;
    let crest = 0;
    for (let y = 62; y < 86; y++) {
      for (let x = 15; x <= 145; x++) {
        const i = y * 160 + x;
        if (w.mat[i] === MAT.WATER) {
          if (Math.abs(w.velX[i]) + Math.abs(w.velY[i]) >= 140) moving++;
          if (y < 73) crest++;
        }
      }
    }
    if (moving > peakWakeMoving) peakWakeMoving = moving;
    if (crest > peakCrestAbove) peakCrestAbove = crest;
  }
  assert.ok(peakWakeMoving >= 20, `Walking through water must accelerate a hydrodynamic wake (moving=${peakWakeMoving})`);
  assert.ok(peakCrestAbove >= 3, `Walking through water must raise bow-wave droplets above waterline (crest=${peakCrestAbove})`);
  console.log(`PASS: Player wading wake (peak ${peakWakeMoving}px moving water, ${peakCrestAbove}px bow-wave crest above waterline)`);
}

// 17. Player sprinting kicks loose Sand grains & hard landing shatters brittle Glass
{
  const w = new PixelWorld(128, 96); box(w, 128, 96);
  for (let x = 1; x < 127; x++) w.setCell(x, 80, MAT.STONE);
  for (let y = 74; y < 80; y++) for (let x = 15; x <= 110; x++) w.setCell(x, y, MAT.SAND);

  const sim = new GameSimulation(
    w,
    { spawn: { x: 30, y: 74 }, pedestals: [] },
    createStarterWands(),
    () => generateProceduralWand(),
    128,
    96
  );

  let peakKicked = 0;
  for (let t = 0; t < 40; t++) {
    sim.step(1 / 60, { right: true });
    w.step();
    let airborneSand = 0;
    for (let y = 55; y < 73; y++) {
      for (let x = 15; x <= 110; x++) {
        if (w.mat[y * 128 + x] === MAT.SAND) airborneSand++;
      }
    }
    if (airborneSand > peakKicked) peakKicked = airborneSand;
  }
  assert.ok(peakKicked >= 3, `Sprinting across loose Sand must kick real sand grains into the air (peak=${peakKicked})`);

  // Hard landing on brittle 1px Glass bridge shatters panes underfoot
  const wg = new PixelWorld(96, 96); box(wg, 96, 96);
  for (let x = 20; x <= 75; x++) wg.setCell(x, 76, MAT.GLASS);
  const initialGlass = count(wg, MAT.GLASS);
  const simG = new GameSimulation(
    wg,
    { spawn: { x: 48, y: 20 }, pedestals: [] },
    createStarterWands(),
    () => generateProceduralWand(),
    96,
    96
  );
  simG.wizard.vy = 230;
  for (let t = 0; t < 25; t++) {
    simG.step(1 / 60, {});
    wg.step();
  }
  const glassLeft = count(wg, MAT.GLASS);
  assert.ok(glassLeft < initialGlass, `Hard stomp onto brittle Glass must shatter panes (${glassLeft}/${initialGlass})`);
  console.log(`PASS: Player solid/powder interaction (kicked ${peakKicked}px Sand while sprinting; stomped ${initialGlass - glassLeft}px Glass)`);
}

// 18. Wandsmith Continuous Stream fires far-reaching continuous jets for Liquids, Gases (Electrified Steam), and Fire!
{
  // A. Continuous Liquid Stream (Water)
  const wL = new PixelWorld(140, 96); box(wL, 140, 96);
  for (let x = 1; x < 139; x++) wL.setCell(x, 86, MAT.STONE);
  const waterJet = createCustomGunsmithWand({
    name: 'Hydro Jet', chassis: 'stream', coreMat: MAT.WATER, coreName: 'Water',
    trailMat: 0, impactMod: 'splash', speed: 270, radius: 6, pellets: 1, castDelay: 0.03,
  });
  const simL = new GameSimulation(wL, { spawn: { x: 24, y: 85 }, pedestals: [] }, [waterJet], () => generateProceduralWand(), 140, 96);
  simL.wizard.aimAngle = 0;
  for (let t = 0; t < 30; t++) { simL.step(1 / 60, { casting: true, mouseWorldX: 120, mouseWorldY: 75 }); wL.step(); }
  let farWater = 0;
  for (let y = 10; y < 86; y++) for (let x = 60; x < 138; x++) if (wL.mat[y * 140 + x] === MAT.WATER) farWater++;
  assert.ok(farWater >= 40, `Continuous Water Stream must project water far downrange (farWater=${farWater})`);

  // B. Continuous Gas Stream (Electrified Steam Beam!)
  const wG = new PixelWorld(140, 96); box(wG, 140, 96);
  for (let x = 1; x < 139; x++) wG.setCell(x, 86, MAT.STONE);
  const stormBeam = createCustomGunsmithWand({
    name: 'Storm Hose', chassis: 'stream', coreMat: MAT.STEAM, coreName: 'Steam',
    trailMat: MAT.SPARK, trailName: 'Electric', impactMod: 'electrify', speed: 280, radius: 6, pellets: 1, castDelay: 0.03,
  });
  const simG = new GameSimulation(wG, { spawn: { x: 24, y: 85 }, pedestals: [] }, [stormBeam], () => generateProceduralWand(), 140, 96);
  for (let t = 0; t < 28; t++) { simG.step(1 / 60, { casting: true, mouseWorldX: 120, mouseWorldY: 75 }); wG.step(); }
  let farChargedSteam = 0;
  for (let y = 10; y < 86; y++) for (let x = 55; x < 138; x++) {
    const idx = y * 140 + x;
    if (wG.mat[idx] === MAT.STEAM && wG.charge[idx] >= 6) farChargedSteam++;
  }
  assert.ok(farChargedSteam >= 25, `Continuous Steam+Electric Stream must project an electrified steam beam downrange (farChargedSteam=${farChargedSteam})`);
  assert.ok(stormBeam.mana > 50, `Continuous Stream wand must sustain mana while firing (mana=${stormBeam.mana.toFixed(1)})`);
  console.log(`PASS: Wandsmith Continuous Stream (Water far=${farWater}px, Electrified Steam Beam far=${farChargedSteam}px, remaining mana=${stormBeam.mana.toFixed(0)}/${stormBeam.manaMax})`);
}

// 19. Temporary Wands & Ammo Counter: counts down per cast and shatters cleanly at 0 ammo!
{
  const w = new PixelWorld(96, 96); box(w, 96, 96);
  for (let x = 1; x < 95; x++) w.setCell(x, 86, MAT.STONE);
  const permWand = createCustomGunsmithWand({
    name: 'Permanent Staff', chassis: 'bolt', coreMat: MAT.WATER, coreName: 'Water',
    temporary: false,
  });
  const tempWand = createCustomGunsmithWand({
    name: 'Glass Cannon', chassis: 'orb', coreMat: MAT.FIRE, coreName: 'Fire',
    temporary: true, maxAmmo: 3, castDelay: 0.01,
  });
  assert.equal(permWand.temporary, false, 'Permanent wand should have temporary=false');
  assert.equal(permWand.ammo, null, 'Permanent wand should have null ammo');
  assert.equal(tempWand.temporary, true, 'Temporary wand should have temporary=true');
  assert.equal(tempWand.ammo, 3, 'Temporary wand should start with ammo=3');
  assert.equal(tempWand.maxAmmo, 3, 'Temporary wand should store maxAmmo=3');

  const sim = new GameSimulation(w, { spawn: { x: 32, y: 85 }, pedestals: [] }, [permWand, tempWand], () => generateProceduralWand(), 96, 96);
  let brokenName = null;
  sim.onWandBroken = (broken) => { brokenName = broken.name; };
  sim.wizard.activeWandIdx = 1;

  // Cast 1 -> ammo 2
  assert.equal(sim.tryCastActiveWand(), true);
  assert.equal(tempWand.ammo, 2, 'Ammo should decrement 3 -> 2');
  assert.equal(sim.wizard.wands.length, 2, 'Wand should still exist at 2 ammo');

  // Step cooldown & Cast 2 -> ammo 1
  for (let t = 0; t < 20; t++) sim.step(1 / 60, {});
  assert.equal(sim.tryCastActiveWand(), true);
  assert.equal(tempWand.ammo, 1, 'Ammo should decrement 2 -> 1');

  // Step cooldown & Cast 3 -> ammo 0 & SHATTERS!
  for (let t = 0; t < 20; t++) sim.step(1 / 60, {});
  assert.equal(sim.tryCastActiveWand(), true);
  assert.equal(tempWand.ammo, 0, 'Final cast should deplete ammo to 0');
  assert.equal(sim.wizard.wands.length, 1, 'Temporary wand should be removed from hotbar upon breaking');
  assert.equal(brokenName, 'Glass Cannon', 'onWandBroken hook must fire with shattered wand');
  console.log('PASS: Temporary Wand ammo counter (3 -> 2 -> 1 -> 0 -> shattered & removed)');
}

// 20. Branching Lightning Bolts: air-gap conductor-to-conductor jumping AND projectile pass-by arcing!
{
  // A. Two Copper bars separated by an 11px air gap -> lightning jumps across air gap!
  const w = new PixelWorld(96, 64); box(w, 96, 64);
  for (let y = 26; y <= 38; y++) {
    for (let x = 22; x <= 26; x++) w.setCell(x, y, MAT.COPPER);
    for (let x = 37; x <= 41; x++) w.setCell(x, y, MAT.COPPER);
  }
  w.electrify(24, 32, 800, 0);
  let bar2Peak = 0;
  for (let y = 26; y <= 38; y++) {
    for (let x = 37; x <= 41; x++) {
      if (w.charge[y * 96 + x] > bar2Peak) bar2Peak = w.charge[y * 96 + x];
    }
  }
  assert.ok(bar2Peak >= 8, `Electricity must jump across 11px air gap to second Copper bar (bar2Peak=${bar2Peak})`);
  assert.ok(w.arcs.length > 0, `Jumping lightning must emit visible bolt arcs (arcs=${w.arcs.length})`);

  // B. Lightning projectile passing 10px above a Copper bar arcs sideways into it!
  const w2 = new PixelWorld(120, 80); box(w2, 120, 80);
  for (let x = 1; x < 119; x++) w2.setCell(x, 72, MAT.STONE);
  for (let y = 50; y <= 62; y++) {
    for (let x = 52; x <= 68; x++) w2.setCell(x, y, MAT.COPPER);
  }
  const sim = new GameSimulation(w2, { spawn: { x: 18, y: 71 }, pedestals: [] }, createStarterWands(), () => generateProceduralWand(), 120, 80);
  sim.spawnSpellProjectile('LIGHTNING', 20, 40, 0, { scatter: 1 }, null, 'player');
  let passByCharge = 0;
  let peakArcs = 0;
  for (let t = 0; t < 18; t++) {
    sim.step(1 / 60, {});
    if (w2.arcs.length > peakArcs) peakArcs = w2.arcs.length;
    for (let y = 50; y <= 62; y++) {
      for (let x = 52; x <= 68; x++) {
        if (w2.charge[y * 120 + x] > passByCharge) passByCharge = w2.charge[y * 120 + x];
      }
    }
    w2.step();
  }
  assert.ok(passByCharge >= 8, `Passing Lightning bolt must arc sideways into Copper bar 10px below (charge=${passByCharge})`);
  assert.ok(peakArcs >= 2, `Passing Lightning bolt must generate visible branching bolt arcs (peakArcs=${peakArcs})`);
  console.log(`PASS: Lightning air-gap jumping (bar2 charge=${bar2Peak}, arcs=${w.arcs.length}) & pass-by arcing (bar charge=${passByCharge}, peakArcs=${peakArcs})`);
}

// 21. Selective Sticky Elements & Elastic Spider-Web Strands!
{
  // A. Non-sticky Water (MAT_STICKY=0) attaches ZERO strands!
  const wW = new PixelWorld(96, 96); box(wW, 96, 96);
  for (let x = 1; x < 95; x++) wW.setCell(x, 82, MAT.STONE);
  for (let y = 72; y <= 81; y++) for (let x = 28; x <= 68; x++) wW.setCell(x, y, MAT.WATER);
  const simW = new GameSimulation(wW, { spawn: { x: 48, y: 81 }, pedestals: [] }, createStarterWands(), () => generateProceduralWand(), 96, 96);
  for (let t = 0; t < 10; t++) { simW.step(1 / 60, { right: true }); wW.step(); }
  assert.equal(simW.wizard.stickyStrands.length, 0, 'Non-sticky Water must attach 0 sticky strands');

  // B. Sticky Slime (MAT_STICKY=85) attaches elastic web strands that stretch with tension when jumping out and snap cleanly!
  const wS = new PixelWorld(96, 96); box(wS, 96, 96);
  for (let x = 1; x < 95; x++) wS.setCell(x, 82, MAT.STONE);
  for (let y = 70; y <= 81; y++) for (let x = 28; x <= 68; x++) wS.setCell(x, y, MAT.SLIME);
  const simS = new GameSimulation(wS, { spawn: { x: 48, y: 81 }, pedestals: [] }, createStarterWands(), () => generateProceduralWand(), 96, 96);
  for (let t = 0; t < 6; t++) { simS.step(1 / 60, {}); wS.step(); }
  const attached = simS.wizard.stickyStrands.length;
  assert.ok(attached >= 3, `Standing in sticky Slime must attach multiple spider-web strands (got ${attached})`);

  // Jump upward out of the Slime -> strands stretch taut (high tension), then snap once pulled far away!
  let peakTension = 0;
  for (let t = 0; t < 85; t++) {
    simS.step(1 / 60, { jump: true });
    for (const s of simS.wizard.stickyStrands) {
      if (s.tension > peakTension) peakTension = s.tension;
    }
    wS.step();
  }
  assert.ok(peakTension > 0.7, `Jumping out of sticky Slime must stretch web strands taut before snapping (peakTension=${peakTension.toFixed(2)})`);
  assert.equal(simS.wizard.stickyStrands.length, 0, 'Pulling far away from sticky Slime must snap all strands cleanly');

  // C. Toggling Acid sticky on/off live via updateMaterialProperties controls stickiness selectively!
  assert.equal(MAT_STICKY[MAT.ACID], 0, 'Acid defaults to non-sticky (0)');
  updateMaterialProperties(MAT.ACID, { sticky: 75 });
  assert.equal(MAT_STICKY[MAT.ACID], 75, 'updateMaterialProperties must enable sticky on selected element');
  updateMaterialProperties(MAT.ACID, { sticky: 0 });
  assert.equal(MAT_STICKY[MAT.ACID], 0, 'updateMaterialProperties must restore Acid to non-sticky');
  console.log(`PASS: Selective Sticky Web Strands (Water=0 strands, Slime=${attached} strands, peakTension=${peakTension.toFixed(2)}, snapped free cleanly)`);
}

// 22. Trimmed 6-Element Core Roster & Granular 0-100 Viscosity Control!
{
  const expectedCore = [MAT.WATER, MAT.FIRE, MAT.SPARK, MAT.STEAM, MAT.SMOKE, MAT.ACID];
  assert.deepEqual(ACTIVE_ELEMENT_IDS, expectedCore, 'ACTIVE_ELEMENT_IDS must be exactly Water, Fire, Electric, Steam, Smoke, Acid');
  const builtInBrush = BRUSH_MATERIALS.filter((b) => !b.custom && b.id !== MAT.AIR).map((b) => b.id);
  assert.deepEqual(builtInBrush, expectedCore, 'BRUSH_MATERIALS built-ins must match the trimmed 6-element roster');

  // Verify granular 0..100 viscosity produces distinct flow rates between fine increments (e.g. 12% vs 48% vs 86%)
  const thinId = registerCustomMaterial({ name: 'Thin12', state: STATE.LIQUID, color: [80, 180, 255], viscosity: 12, density: 100 }).id;
  const midId = registerCustomMaterial({ name: 'Mid48', state: STATE.LIQUID, color: [80, 220, 180], viscosity: 48, density: 100 }).id;
  const thickId = registerCustomMaterial({ name: 'Thick86', state: STATE.LIQUID, color: [220, 120, 80], viscosity: 86, density: 100 }).id;
  assert.equal(MAT_VISCOSITY[thinId], 12);
  assert.equal(MAT_VISCOSITY[midId], 48);
  assert.equal(MAT_VISCOSITY[thickId], 86);

  const measureSpread = (matId) => {
    const w = new PixelWorld(96, 48); box(w, 96, 48);
    for (let x = 1; x < 95; x++) w.setCell(x, 42, MAT.STONE);
    for (let y = 32; y <= 41; y++) for (let x = 44; x <= 51; x++) w.setCell(x, y, matId);
    run(w, 40);
    let minX = 96, maxX = 0;
    for (let y = 0; y < 42; y++) for (let x = 1; x < 95; x++) {
      if (w.mat[y * 96 + x] === matId) { if (x < minX) minX = x; if (x > maxX) maxX = x; }
    }
    return maxX - minX;
  };
  const sThin = measureSpread(thinId);
  const sMid = measureSpread(midId);
  const sThick = measureSpread(thickId);
  assert.ok(sThin > sMid && sMid > sThick, `Granular viscosity must strictly reduce spread: 12%=${sThin} > 48%=${sMid} > 86%=${sThick}`);
  console.log(`PASS: Trimmed 6-element roster & Granular 0-100 viscosity (spread: 12%=${sThin}px > 48%=${sMid}px > 86%=${sThick}px)`);
}

// 23. Competitive Precision & Timed Multi-Element Combos (Zero Auto-Combo Barrages!)
{
  const starters = createStarterWands();
  assert.equal(starters.length, 4);
  for (const wand of starters) {
    assert.equal(wand.spells.length, 1, `${wand.name} must hold a single pure element spell (got ${wand.spells.join(',')})`);
    assert.equal(wand.spreadDeg, 0, `${wand.name} must have 0° pinpoint spread (got ${wand.spreadDeg})`);
    assert.ok(wand.castDelay >= 0.28, `${wand.name} must require deliberate shot cadence (castDelay=${wand.castDelay})`);
    assert.equal(wand.multicast, 1, `${wand.name} must fire 1 precision shot per cast`);
  }

  // A. Near-miss discipline: firing Voltaic Bolt 18px above a Water puddle must NOT accidentally electrify it!
  const wMiss = new PixelWorld(140, 96); box(wMiss, 140, 96);
  for (let x = 1; x < 139; x++) wMiss.setCell(x, 82, MAT.STONE);
  for (let y = 76; y <= 81; y++) for (let x = 58; x <= 92; x++) wMiss.setCell(x, y, MAT.WATER);
  const simMiss = new GameSimulation(wMiss, { spawn: { x: 20, y: 81 }, pedestals: [] }, createStarterWands(), () => generateProceduralWand(), 140, 96);
  simMiss.spawnSpellProjectile('LIGHTNING', 24, 56, 0, { scatter: 1 }, null, 'player');
  let missCharged = 0;
  for (let t = 0; t < 20; t++) {
    simMiss.step(1 / 60, {});
    wMiss.step();
    for (let y = 75; y <= 81; y++) for (let x = 58; x <= 92; x++) {
      if (wMiss.charge[y * 140 + x] > 0) missCharged++;
    }
  }
  assert.equal(missCharged, 0, `Near-miss Lightning 18px above water must cause 0 accidental reactions (got ${missCharged})`);

  // B. Deliberate aimed & timed 3-step combo: Slot 1 (Water) -> Slot 2 (Fire) -> Slot 3 (Electric)!
  const wCombo = new PixelWorld(140, 96); box(wCombo, 140, 96);
  for (let x = 1; x < 139; x++) wCombo.setCell(x, 82, MAT.STONE);
  // Low 2px catch curb on the floor so line of sight is unobstructed and aimed Water pools cleanly
  for (let y = 80; y <= 81; y++) { wCombo.setCell(54, y, MAT.STONE); wCombo.setCell(110, y, MAT.STONE); }
  const simC = new GameSimulation(wCombo, { spawn: { x: 24, y: 81 }, pedestals: [] }, createStarterWands(), () => generateProceduralWand(), 140, 96);

  // Step 1: Aim & fire ONE pure Water shot (Slot 1: Hydro Lance)
  simC.wizard.activeWandIdx = 0;
  simC.wizard.aimAngle = -0.18;
  assert.equal(simC.tryCastActiveWand(), true);
  for (let t = 0; t < 28; t++) { simC.step(1 / 60, { mouseWorldX: 74, mouseWorldY: 74 }); wCombo.step(); }
  const waterAfterShot1 = count(wCombo, MAT.WATER);
  const steamAfterShot1 = count(wCombo, MAT.STEAM);
  assert.ok(waterAfterShot1 >= 30, `Single Water shot must place a clean readable water body (got ${waterAfterShot1}px)`);
  assert.equal(steamAfterShot1, 0, `Pure Water shot must cause 0 self-reactions (steam=${steamAfterShot1})`);

  // Locate where the aimed Water shot pooled so the player's Fire shot aims right at it
  let wxSum = 0, wySum = 0, wN = 0;
  for (let y = 20; y < 82; y++) for (let x = 20; x < 135; x++) {
    if (wCombo.mat[y * 140 + x] === MAT.WATER) { wxSum += x; wySum += y; wN++; }
  }
  const poolX = wxSum / Math.max(1, wN);
  const poolY = wySum / Math.max(1, wN);

  // Step 2: Swap to Slot 2 (Ember Lance) and aim directly into the Water pool -> Steam plume!
  simC.wizard.activeWandIdx = 1;
  simC.wizard.aimAngle = Math.atan2(poolY - (simC.wizard.y - simC.wizard.h * 0.55), poolX - simC.wizard.x);
  assert.equal(simC.tryCastActiveWand(), true);
  let peakSteam = 0;
  let steamSumX = 0, steamSumY = 0, steamSamples = 0;
  for (let t = 0; t < 18; t++) {
    simC.step(1 / 60, { mouseWorldX: poolX, mouseWorldY: poolY });
    wCombo.step();
    const s = count(wCombo, MAT.STEAM);
    if (s > peakSteam) peakSteam = s;
  }
  for (let y = 10; y < 82; y++) for (let x = 20; x < 135; x++) {
    if (wCombo.mat[y * 140 + x] === MAT.STEAM) { steamSumX += x; steamSumY += y; steamSamples++; }
  }
  assert.ok(peakSteam >= 8 && steamSamples >= 4, `Aimed Fire shot into Water must flash a localized Steam plume (peak=${peakSteam}, live=${steamSamples})`);

  // Step 3: Swap to Slot 3 (Voltaic Bolt) and snipe the rising Steam cloud -> Electrified Stormcloud!
  const targetX = steamSumX / steamSamples;
  const targetY = steamSumY / steamSamples;
  simC.wizard.activeWandIdx = 2;
  simC.wizard.aimAngle = Math.atan2(targetY - (simC.wizard.y - simC.wizard.h * 0.55), targetX - simC.wizard.x);
  assert.equal(simC.tryCastActiveWand(), true);
  let peakChargedCombo = 0;
  for (let t = 0; t < 14; t++) {
    simC.step(1 / 60, { mouseWorldX: targetX, mouseWorldY: targetY });
    wCombo.step();
    let ch = 0;
    for (let i = 0; i < wCombo.size; i++) {
      if ((wCombo.mat[i] === MAT.STEAM || wCombo.mat[i] === MAT.WATER) && wCombo.charge[i] >= 6) ch++;
    }
    if (ch > peakChargedCombo) peakChargedCombo = ch;
  }
  assert.ok(peakChargedCombo >= 6, `Sniping the Steam/Water with Voltaic Bolt must electrify the reaction (charged=${peakChargedCombo})`);
  console.log(`PASS: Competitive precision & timed 3-step combo (near-miss=0, Water=${waterAfterShot1}px -> Fire=Steam(${peakSteam}px) -> Electric=Charged(${peakChargedCombo}px))`);
}





