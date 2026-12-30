import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRegistry } from '../src/registry.js';
import { SandWorld } from '../src/world.js';
import { Wizard } from '../src/wizard.js';
import { SpellStackWand } from '../src/wands.js';
import { WizardAI } from '../src/ai.js';

const elementsDoc = JSON.parse(
  fs.readFileSync(new URL('../data/elements.json', import.meta.url), 'utf8'),
);
const reg = buildRegistry(elementsDoc);

function makeArena() {
  const world = new SandWorld(480, 270, reg);
  const stone = reg.slugToId.stone;
  for (let y = 215; y < 270; y++) {
    for (let x = 0; x < 480; x++) {
      world.setCell(x, y, stone);
    }
  }
  return world;
}

// 1. Symmetric classes & spawn parity
{
  const world = makeArena();
  const player = new Wizard(world, 180, 210, { facing: 1 });
  const rival = new Wizard(world, 300, 210, { facing: -1, isAI: true });
  const playerWand = new SpellStackWand(world, 5);
  const rivalWand = new SpellStackWand(world, 5);

  assert.equal(player.constructor, rival.constructor, 'AI uses exact same Wizard class');
  assert.equal(playerWand.constructor, rivalWand.constructor, 'AI uses exact same SpellStackWand class');
  assert.equal(player.maxHp, rival.maxHp, 'Matching maxHP');
  assert.equal(playerWand.slots.length, rivalWand.slots.length, 'Matching wand slot count');
  assert.equal(player.levitateMax, rival.levitateMax, 'Matching levitation budget');
  assert.equal(player.moveSpeed, rival.moveSpeed, 'Matching move speed');
}

// 2. WizardAI produces valid InputFrame, moves, aims, and casts real droplets
{
  const world = makeArena();
  const player = new Wizard(world, 140, 210, { facing: 1 });
  const rival = new Wizard(world, 330, 210, { facing: -1, isAI: true });
  const rivalWand = new SpellStackWand(world, 5);
  const ai = new WizardAI();

  const startX = rival.x;
  let sawCast = false;
  let sawMove = false;
  let maxParticles = 0;

  for (let i = 0; i < 90; i++) {
    const dt = 1 / 60;
    const frame = ai.update(dt, rival, player, world);

    assert.equal(typeof frame.moveX, 'number');
    assert.ok(frame.moveX >= -1 && frame.moveX <= 1);
    assert.equal(typeof frame.jump, 'boolean');
    assert.equal(typeof frame.aimActive, 'boolean');
    assert.equal(typeof frame.cast, 'boolean');
    assert.ok(frame.rateScale >= 0 && frame.rateScale <= 1);

    if (Math.abs(frame.moveX) > 0.1) sawMove = true;
    rival.step(dt, frame);

    const mz = rival.getMuzzle();
    rivalWand.setOrigin(mz.x, mz.y);
    rivalWand.aimAngle = rival.aimAngle;
    if (frame.cast) {
      sawCast = true;
      rivalWand.tryCast(frame.rateScale);
    }
    rivalWand.step(dt, [player]);
    if (rivalWand.particles.length > maxParticles) {
      maxParticles = rivalWand.particles.length;
    }
    world.step();
  }

  assert.ok(sawMove, 'AI must actively move');
  assert.ok(Math.abs(rival.x - startX) > 10, `AI should reposition meaningfully (dx=${(rival.x - startX).toFixed(1)})`);
  assert.ok(sawCast, 'AI must cast spells during duel');
  assert.ok(maxParticles > 0, 'AI casting must spawn real spell droplets');
}

// 3. Direct spell hit deals damage, death triggers at 0 HP, and respawn restores after 2.0s
{
  const world = makeArena();
  const shooter = new Wizard(world, 200, 210, { facing: 1 });
  const target = new Wizard(world, 232, 210, { facing: -1, isAI: true });
  const wand = new SpellStackWand(world, 5);
  wand.setOrigin(shooter.x + 8, shooter.y - 10);
  wand.aimAngle = 0;

  // Manually spawn droplets flying straight into target
  const fireId = reg.slugToId.fire;
  for (let i = 0; i < 6; i++) {
    wand.particles.push({
      x: target.x - 2,
      y: target.y - 10,
      vx: 200,
      vy: 0,
      gravity: 0,
      matId: fireId,
      life: 1.0,
      fireTrail: false,
      payload: null,
    });
  }

  const hpBefore = target.hp;
  wand.step(1 / 60, [target]);
  assert.ok(target.hp < hpBefore, `Spell hit must reduce target HP (${target.hp} < ${hpBefore})`);
  assert.ok(target.hitFlash > 0, 'Spell hit must trigger hitFlash');

  // Fatal damage & respawn on clean ground
  const air = 0;
  for (let dy = -20; dy <= 4; dy++) {
    for (let dx = -12; dx <= 12; dx++) {
      world.setCell(Math.floor(target.x) + dx, Math.floor(target.y) + dy, air);
    }
  }
  target.takeDamage(500);
  assert.equal(target.dead, true, 'Fatal damage marks wizard dead');
  assert.equal(target.hp, 0, 'HP clamps to 0');

  for (let i = 0; i < 130; i++) {
    target.step(1 / 60, { moveX: 0, jump: false, aimX: 0, aimY: 0, aimActive: false, cast: false, rateScale: 0 });
  }
  assert.equal(target.dead, false, 'Wizard respawns after ~2.0s');
  assert.equal(target.hp, target.maxHp, 'Respawn restores full HP');
}

console.log('✓ Phase 5 AI rival test passed (parity, InputFrame, movement/casting, hits, death & respawn)');
