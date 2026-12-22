import assert from 'node:assert/strict';
import { MAT, registerCustomMaterial, STATE } from '../src/materials.js';
import { PixelWorld } from '../src/world.js';
import { LightingEngine, LIGHT_TILE } from '../src/lighting.js';

function tileIdx(le, wx, wy) {
  const gx = Math.floor((wx - le.originX) / LIGHT_TILE);
  const gy = Math.floor((wy - le.originY) / LIGHT_TILE);
  return gy * le.gw + gx;
}

// 1. Wood emits ZERO light; Electric Spark emits bright cyan light
{
  const w = new PixelWorld(128, 128);
  const le = new LightingEngine();
  le.ambientDarkness = 0.80;
  for (let y = 50; y < 70; y++) for (let x = 50; x < 70; x++) w.setCell(x, y, MAT.WOOD);
  le.compute(w, null, 0, 0, 128, 128);
  const idx = tileIdx(le, 60, 60);
  assert.equal(le.emR[idx], 0, 'Wood must emit 0 red light');
  assert.equal(le.emG[idx], 0, 'Wood must emit 0 green light');
  assert.equal(le.emB[idx], 0, 'Wood must emit 0 blue light');

  // Now put an electric spark cluster + opaque stone wall to test umbra, penumbra, and fake GI bounce
  for (let y = 56; y < 64; y++) for (let x = 24; x < 32; x++) w.setCell(x, y, MAT.SPARK, 20);
  // Thick stone blocker between x=48..57, y=40..84
  for (let y = 40; y < 84; y++) for (let x = 48; x < 58; x++) w.setCell(x, y, MAT.STONE);

  le.giStrength = 0;
  le.resetTemporal();
  le.compute(w, null, 0, 0, 128, 128);
  const litIdx = tileIdx(le, 40, 60);
  const umbraIdx = tileIdx(le, 70, 60);
  const penumbraIdx = tileIdx(le, 70, 20);
  const litB = le.finalB[litIdx];
  const umbraB_noGI = le.finalB[umbraIdx];
  const penumbraB = le.finalB[penumbraIdx];
  assert.ok(litB > umbraB_noGI + 60, `Lit side (${litB}) must be much brighter than umbra (${umbraB_noGI})`);
  assert.ok(penumbraB > umbraB_noGI, `Penumbra edge (${penumbraB}) must be brighter than umbra core (${umbraB_noGI})`);

  // Turn Fake GI ON: bounced light leaks around corners into shadow!
  le.giStrength = 0.85;
  le.resetTemporal();
  le.compute(w, null, 0, 0, 128, 128);
  const cornerIdx = tileIdx(le, 60, 44);
  assert.ok(le.giB[cornerIdx] > 0.01, `Fake GI must bounce cyan light around corners (got ${le.giB[cornerIdx]})`);
  console.log(`PASS: Lighting — Wood=0 emit, Spark lit=${litB} > penumbra=${penumbraB} > umbra=${umbraB_noGI}, GI corner bounce=${le.giB[cornerIdx].toFixed(3)}`);
}

// 2. Custom Element Creator registration works natively in LUTs
{
  const custom = registerCustomMaterial({
    name: 'Plasma Gel',
    state: STATE.LIQUID,
    color: [255, 64, 210],
    viscosity: 66,
    density: 120,
    emissive: 3,
    conductive: true,
  });
  assert.ok(custom && custom.id >= 34, 'Custom element should allocate native LUT slot');
  const w = new PixelWorld(64, 64);
  w.setCell(32, 20, custom.id);
  for (let t = 0; t < 30; t++) w.step();
  let found = false;
  for (let i = 0; i < w.size; i++) if (w.mat[i] === custom.id) { found = true; break; }
  assert.ok(found, 'Custom element should simulate natively in PixelWorld');
  console.log(`PASS: Custom Element Creator registered "${custom.name}" in native slot #${custom.id}`);
}

// 3. Darkroom stays dark with 0 lights; placed Point & Area lights illuminate with distinct penumbra
{
  const w = new PixelWorld(128, 128);
  const le = new LightingEngine();
  le.includeEmissives = false;
  le.ambientDarkness = 0.92;
  le.compute(w, null, 0, 0, 128, 128);
  const sampleIdx = tileIdx(le, 64, 64);
  const darkVal = le.finalR[sampleIdx];
  assert.ok(darkVal < 35, `Unlit darkroom should stay dark (got ${darkVal})`);

  le.addLight({ type: 'point', x: 64, y: 64, color: '#ffe0a0', radius: 140, intensity: 1.6 });
  le.compute(w, null, 0, 0, 128, 128);
  const litVal = le.finalR[sampleIdx];
  assert.ok(litVal > 200, `Placed Point Light must illuminate cavern (got ${litVal})`);

  le.clearLights();
  le.addLight({ type: 'area', x: 64, y: 64, color: '#80e0ff', radius: 160, intensity: 1.6, area: 3.4 });
  le.compute(w, null, 0, 0, 128, 128);
  assert.ok(le.finalB[sampleIdx] > 200, `Placed Area Light must illuminate cavern (got ${le.finalB[sampleIdx]})`);
  console.log(`PASS: Placed Lights — Darkroom=${darkVal} -> Point=${litVal} / AreaB=${le.finalB[sampleIdx]}`);
}

// 4. Anti-flicker temporal & 1px camera-pan stability
{
  const w = new PixelWorld(256, 256);
  // Build static cavern walls + emissive crystal + placed Area Light
  for (let y = 80; y < 140; y++) for (let x = 110; x < 120; x++) w.setCell(x, y, MAT.STONE);
  for (let y = 95; y < 110; y++) for (let x = 75; x < 90; x++) w.setCell(x, y, MAT.CRYSTAL);
  const le = new LightingEngine();
  le.addLight({ type: 'area', x: 90, y: 100, color: '#ffdfa0', radius: 180, intensity: 1.5, area: 2.8 });

  let prevA = null;
  let prevB = null;
  let maxDelta = 0;
  for (let f = 0; f < 10; f++) {
    w.tick = f;
    // Pan camera 1 pixel per frame across tile boundaries (0..9)
    le.compute(w, null, 20 + f, 20 + (f % 3), 160, 140);
    const valA = le.finalR[tileIdx(le, 95, 100)];
    const valB = le.finalR[tileIdx(le, 130, 100)]; // shadowed side
    if (prevA !== null) {
      maxDelta = Math.max(maxDelta, Math.abs(valA - prevA), Math.abs(valB - prevB));
    }
    prevA = valA;
    prevB = valB;
  }
  assert.ok(maxDelta <= 2, `Lighting must stay rock-steady during 1px panning (maxDelta=${maxDelta})`);
  console.log(`PASS: Anti-flicker lighting stability during 1px pan (max frame-to-frame delta = ${maxDelta}/255)`);
}
