import { buildRegistry } from './registry.js?v=8';
import { SandWorld } from './world.js?v=8';
import { PaletteRenderer } from './renderer.js?v=8';
import { Wizard } from './wizard.js?v=8';
import { SpellStackWand, SPELL_CARDS, SPELL_LIST } from './wands.js?v=8';
import { WizardAI } from './ai.js?v=8';

const SIM_W = 480;
const SIM_H = 270;

function seedStarterRoom(world) {
  const { stone, wood, sand, water, oil, acid } = world.registry.slugToId;
  world.clear();

  // Floor & walls (outer boundary protected from Acid corrosion)
  for (let x = 60; x <= 420; x++) {
    for (let y = 228; y <= 240; y++) world.setCell(x, y, stone);
  }
  for (let y = 170; y <= 240; y++) {
    for (let x = 60; x <= 72; x++) world.setCell(x, y, stone);
    for (let x = 408; x <= 420; x++) world.setCell(x, y, stone);
  }
  // Wooden platform bridge in the middle
  if (wood !== undefined) {
    for (let x = 185; x <= 285; x++) {
      for (let y = 178; y <= 183; y++) world.setCell(x, y, wood);
    }
  }
  // Right-side Sand slope (tests Wizard 1–2px step-up collision!)
  for (let x = 310; x <= 395; x++) {
    for (let y = 200; y <= 227; y++) {
      const slopeH = Math.floor((x - 310) * 0.25);
      if (y >= 227 - slopeH) world.setCell(x, y, sand);
    }
  }
  // Left basin: Water with floating Oil layer on top
  for (let y = 206; y <= 227; y++) {
    for (let x = 73; x <= 215; x++) world.setCell(x, y, water);
  }
  if (oil !== undefined) {
    for (let y = 201; y <= 205; y++) {
      for (let x = 80; x <= 145; x++) world.setCell(x, y, oil);
    }
  }
  // Small shallow Acid pocket beside Water for instant mixing & corrosion tests
  if (acid !== undefined) {
    for (let y = 220; y <= 227; y++) {
      for (let x = 230; x <= 258; x++) world.setCell(x, y, acid);
    }
  }
}

async function boot() {
  const canvas = document.getElementById('sim-canvas');
  const brushList = document.getElementById('brush-list');
  const brushSizeInput = document.getElementById('brush-size');
  const btnModeCast = document.getElementById('btn-mode-cast');
  const btnWandDrawer = document.getElementById('btn-wand-drawer');
  const btnCloseWand = document.getElementById('btn-close-wand');
  const btnAI = document.getElementById('btn-ai');
  const btnFly = document.getElementById('btn-fly');
  const btnTouch = document.getElementById('btn-touch');
  const btnTune = document.getElementById('btn-tune');
  const btnCloseTune = document.getElementById('btn-close-tune');
  const btnTuneReset = document.getElementById('btn-tune-reset');
  const tuneDrawer = document.getElementById('tune-drawer');
  const btnLights = document.getElementById('btn-lights');
  const btnThermal = document.getElementById('btn-thermal');
  const btnChunks = document.getElementById('btn-chunks');
  const btnPause = document.getElementById('btn-pause');
  const btnReset = document.getElementById('btn-reset');
  const tuneGravity = document.getElementById('tune-gravity');
  const tuneViscosity = document.getElementById('tune-viscosity');
  const tuneDispersion = document.getElementById('tune-dispersion');
  const tuneReaction = document.getElementById('tune-reaction');
  const valGravity = document.getElementById('val-gravity');
  const valViscosity = document.getElementById('val-viscosity');
  const valDispersion = document.getElementById('val-dispersion');
  const valReaction = document.getElementById('val-reaction');
  const flowInput = document.getElementById('flow-json-input');
  const wandDrawer = document.getElementById('wand-drawer');
  const wandSlotRow = document.getElementById('wand-slot-row');
  const spellPaletteEl = document.getElementById('spell-palette');
  const touchDeck = document.getElementById('touch-deck');
  const moveStick = document.getElementById('move-stick');
  const moveKnob = document.getElementById('move-knob');
  const aimStick = document.getElementById('aim-stick');
  const aimKnob = document.getElementById('aim-knob');
  const scoreEl = document.getElementById('score-pill');
  const statsEl = document.getElementById('stats');
  const boardEl = document.getElementById('board-name');

  const [elementsDoc, paletteDoc] = await Promise.all([
    fetch('./data/elements.json?v=8', { cache: 'no-store' }).then((r) => r.json()),
    fetch('./data/palette.json?v=8', { cache: 'no-store' }).then((r) => r.json()),
  ]);

  let p1Score = 0;
  let aiScore = 0;
  let combatTimer = 0;
  function updateScoreUI() {
    if (scoreEl) scoreEl.textContent = `P1 ${p1Score} : ${aiScore} AI`;
  }
  function handleWizardKill(victim) {
    if (victim.isAI) p1Score++;
    else aiScore++;
    combatTimer = 1.6;
    updateScoreUI();
  }

  let registry = buildRegistry(elementsDoc);
  let world = new SandWorld(SIM_W, SIM_H, registry);
  let palette = paletteDoc;
  let renderer = new PaletteRenderer(canvas, world, palette);
  let wizard = new Wizard(world, 200, 174, { facing: 1, onKill: handleWizardKill });
  let wand = new SpellStackWand(world, 5);
  let aiWizard = new Wizard(world, 345, 198, { facing: -1, isAI: true, onKill: handleWizardKill });
  let aiWand = new SpellStackWand(world, 5);
  const aiCtrl = new WizardAI();
  let aiEnabled = true;
  let flyEnabled = false;

  seedStarterRoom(world);

  let selectedId = registry.slugToId.water ?? 1;
  let brushRadius = Number(brushSizeInput.value) || 8;
  let castMode = false;
  let paused = false;
  let painting = false;
  let selectedSlotIdx = null;
  let fpsSmooth = 60;
  let lastTs = performance.now();

  // Unified InputFrame (desktop + dual touch sticks)
  const keys = { left: false, right: false, jump: false, down: false };
  const input = {
    moveX: 0,
    moveY: 0,
    jump: false,
    aimX: 1,
    aimY: 0,
    aimActive: false,
    cast: false,
    rateScale: 1.0,
  };
  let touchMoveX = 0;
  let touchMoveY = 0;
  let touchJump = false;
  let touchAimActive = false;
  let touchAimX = 1;
  let touchAimY = 0;
  let touchRateScale = 1.0;

  let touchVisible = (typeof window !== 'undefined') && (
    window.matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints || 0) > 0
  );
  function setTouchVisible(v) {
    touchVisible = !!v;
    touchDeck.hidden = !touchVisible;
    btnTouch.dataset.active = String(touchVisible);
    btnTouch.setAttribute('aria-pressed', String(touchVisible));
  }
  setTouchVisible(touchVisible);
  btnTouch.addEventListener('click', () => setTouchVisible(!touchVisible));

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = Math.max(1, window.innerWidth);
    const cssH = Math.max(1, window.innerHeight);
    const scale = Math.min(cssW / SIM_W, cssH / SIM_H);
    const fitW = Math.max(1, Math.floor(SIM_W * scale * dpr));
    const fitH = Math.max(1, Math.floor(SIM_H * scale * dpr));
    if (canvas.width !== fitW || canvas.height !== fitH) {
      canvas.width = fitW;
      canvas.height = fitH;
    }
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 120));
  resize();

  function buildBrushUI() {
    boardEl.textContent = `${registry.boardName} (${registry.count} mats)`;
    brushList.innerHTML = '';
    for (let id = 0; id < registry.count; id++) {
      const slug = registry.idToSlug[id];
      const name = registry.idToName[id];
      const color = palette.elements?.[slug]?.color || '#667788';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'brush-btn';
      btn.dataset.active = String(id === selectedId);
      btn.innerHTML = `<span class="swatch" style="background:${color}"></span>${name}`;
      btn.addEventListener('click', () => {
        selectedId = id;
        for (const el of brushList.children) el.dataset.active = 'false';
        btn.dataset.active = 'true';
      });
      brushList.appendChild(btn);
    }
  }
  buildBrushUI();

  // Smooth Animated 5-Slot Non-Shuffle Wand Editor (tap-to-select + tap-to-swap)
  function renderWandDrawer() {
    wandSlotRow.innerHTML = '';
    wand.slots.forEach((spellId, idx) => {
      const card = SPELL_CARDS[spellId];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'spell-slot';
      btn.dataset.selected = String(selectedSlotIdx === idx);
      btn.innerHTML = `
        <span class="spell-tag" style="background:${card.color}">${card.tag}</span>
        <span>${card.name}</span>
      `;
      btn.addEventListener('click', () => {
        if (selectedSlotIdx === null) {
          selectedSlotIdx = idx;
        } else if (selectedSlotIdx === idx) {
          selectedSlotIdx = null;
        } else {
          wand.swapSlots(selectedSlotIdx, idx);
          selectedSlotIdx = null;
        }
        renderWandDrawer();
      });
      wandSlotRow.appendChild(btn);
    });

    spellPaletteEl.innerHTML = '';
    for (const card of SPELL_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.innerHTML = `<span class="swatch" style="background:${card.color}"></span>${card.name}`;
      btn.addEventListener('click', () => {
        if (selectedSlotIdx !== null) {
          wand.setSlot(selectedSlotIdx, card.id);
          selectedSlotIdx = null;
          renderWandDrawer();
        }
      });
      spellPaletteEl.appendChild(btn);
    }
  }
  renderWandDrawer();

  function setWandDrawerOpen(open) {
    wandDrawer.dataset.open = String(open);
    btnWandDrawer.dataset.active = String(open);
    btnWandDrawer.setAttribute('aria-expanded', String(open));
    if (!open) selectedSlotIdx = null;
    renderWandDrawer();
  }
  btnWandDrawer.addEventListener('click', () => setWandDrawerOpen(wandDrawer.dataset.open !== 'true'));
  btnCloseWand.addEventListener('click', () => setWandDrawerOpen(false));

  function canvasToSim(e) {
    const r = canvas.getBoundingClientRect();
    const simAspect = SIM_W / SIM_H;
    const rectAspect = r.width / Math.max(1, r.height);
    let drawW = r.width;
    let drawH = r.height;
    let offX = 0;
    let offY = 0;
    if (rectAspect > simAspect) {
      drawW = r.height * simAspect;
      offX = (r.width - drawW) * 0.5;
    } else {
      drawH = r.width / simAspect;
      offY = (r.height - drawH) * 0.5;
    }
    const cx = ((e.clientX - r.left - offX) / Math.max(1, drawW)) * canvas.width;
    const cy = ((e.clientY - r.top - offY) / Math.max(1, drawH)) * canvas.height;
    const wp = renderer.canvasToWorld(cx, cy);
    return {
      x: Math.floor(wp.x),
      y: Math.floor(wp.y),
    };
  }

  let pointerSimX = wizard.x + 60;
  let pointerSimY = wizard.y - 10;

  canvas.addEventListener('pointerdown', (e) => {
    painting = true;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    const { x, y } = canvasToSim(e);
    pointerSimX = x;
    pointerSimY = y;
    if (!castMode || e.button === 2) {
      world.paintDisc(x, y, brushRadius, e.button === 2 ? 0 : selectedId);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const { x, y } = canvasToSim(e);
    pointerSimX = x;
    pointerSimY = y;
    if (painting && (!castMode || e.buttons === 2)) {
      world.paintDisc(x, y, brushRadius, e.buttons === 2 ? 0 : selectedId);
    }
  });
  const stopPaint = () => { painting = false; };
  canvas.addEventListener('pointerup', stopPaint);
  canvas.addEventListener('pointercancel', stopPaint);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // Desktop keyboard bindings
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyA' || e.code === 'ArrowLeft') keys.left = true;
    if (e.code === 'KeyD' || e.code === 'ArrowRight') keys.right = true;
    if (e.code === 'KeyW' || e.code === 'ArrowUp' || e.code === 'Space') keys.jump = true;
    if (e.code === 'KeyS' || e.code === 'ArrowDown') keys.down = true;
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'KeyA' || e.code === 'ArrowLeft') keys.left = false;
    if (e.code === 'KeyD' || e.code === 'ArrowRight') keys.right = false;
    if (e.code === 'KeyW' || e.code === 'ArrowUp' || e.code === 'Space') keys.jump = false;
    if (e.code === 'KeyS' || e.code === 'ArrowDown') keys.down = false;
  });

  // Left Touch Stick (Move + Jump/Levitate/Fly)
  let movePid = null;
  function updateMoveStick(e) {
    const rect = moveStick.getBoundingClientRect();
    const maxR = Math.max(1, rect.width * 0.36);
    const rawDx = e.clientX - (rect.left + rect.width * 0.5);
    const rawDy = e.clientY - (rect.top + rect.height * 0.5);
    const dist = Math.hypot(rawDx, rawDy);
    const clamp = dist > maxR ? maxR / dist : 1;
    moveKnob.style.transform = `translate(${(rawDx * clamp).toFixed(1)}px, ${(rawDy * clamp).toFixed(1)}px)`;
    const nx = (rawDx * clamp) / maxR;
    const ny = (rawDy * clamp) / maxR;
    touchMoveX = Math.abs(nx) < 0.14 ? 0 : nx;
    touchJump = ny < -0.45;
    touchMoveY = ny > 0.35 ? ny : 0;
  }
  function resetMoveStick() {
    movePid = null;
    touchMoveX = 0;
    touchMoveY = 0;
    touchJump = false;
    moveKnob.style.transform = 'translate(0px, 0px)';
    moveStick.dataset.active = 'false';
  }
  moveStick.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (movePid !== null) return;
    movePid = e.pointerId;
    moveStick.dataset.active = 'true';
    try { moveStick.setPointerCapture(e.pointerId); } catch {}
    updateMoveStick(e);
  });
  moveStick.addEventListener('pointermove', (e) => { if (e.pointerId === movePid) { e.preventDefault(); updateMoveStick(e); } });
  const endMove = (e) => { if (e.pointerId === movePid) resetMoveStick(); };
  moveStick.addEventListener('pointerup', endMove);
  moveStick.addEventListener('pointercancel', endMove);
  moveStick.addEventListener('lostpointercapture', resetMoveStick);

  // Right Touch Stick (Aim + Auto-Fire with dead-zone proportional fire rate)
  let aimPid = null;
  const AIM_DZ = 0.18;
  function updateAimStick(e) {
    const rect = aimStick.getBoundingClientRect();
    const maxR = Math.max(1, rect.width * 0.36);
    const rawDx = e.clientX - (rect.left + rect.width * 0.5);
    const rawDy = e.clientY - (rect.top + rect.height * 0.5);
    const dist = Math.hypot(rawDx, rawDy);
    const clamp = dist > maxR ? maxR / dist : 1;
    aimKnob.style.transform = `translate(${(rawDx * clamp).toFixed(1)}px, ${(rawDy * clamp).toFixed(1)}px)`;
    const normDist = Math.min(1, dist / maxR);
    if (normDist < AIM_DZ) {
      touchAimActive = false;
      touchRateScale = 0;
      aimStick.style.setProperty('--aim-power', '0');
      return;
    }
    const normMag = Math.min(1, (normDist - AIM_DZ) / (1 - AIM_DZ));
    touchAimActive = true;
    touchAimX = rawDx / Math.max(0.001, dist);
    touchAimY = rawDy / Math.max(0.001, dist);
    touchRateScale = 0.22 + normMag * 0.78;
    aimStick.style.setProperty('--aim-power', normMag.toFixed(2));
  }
  function resetAimStick() {
    aimPid = null;
    touchAimActive = false;
    touchRateScale = 0;
    aimKnob.style.transform = 'translate(0px, 0px)';
    aimStick.dataset.active = 'false';
    aimStick.style.setProperty('--aim-power', '0');
  }
  aimStick.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (aimPid !== null) return;
    aimPid = e.pointerId;
    aimStick.dataset.active = 'true';
    try { aimStick.setPointerCapture(e.pointerId); } catch {}
    updateAimStick(e);
  });
  aimStick.addEventListener('pointermove', (e) => { if (e.pointerId === aimPid) { e.preventDefault(); updateAimStick(e); } });
  const endAim = (e) => { if (e.pointerId === aimPid) resetAimStick(); };
  aimStick.addEventListener('pointerup', endAim);
  aimStick.addEventListener('pointercancel', endAim);
  aimStick.addEventListener('lostpointercapture', resetAimStick);

  // Toolbar controls
  brushSizeInput.addEventListener('input', () => { brushRadius = Number(brushSizeInput.value) || 8; });
  btnModeCast.addEventListener('click', () => {
    castMode = !castMode;
    btnModeCast.dataset.active = String(castMode);
    btnModeCast.setAttribute('aria-pressed', String(castMode));
    btnModeCast.textContent = castMode ? 'Cast: ON' : 'Cast';
  });
  if (btnAI) {
    btnAI.addEventListener('click', () => {
      aiEnabled = !aiEnabled;
      btnAI.dataset.active = String(aiEnabled);
      btnAI.setAttribute('aria-pressed', String(aiEnabled));
      btnAI.textContent = aiEnabled ? 'AI: ON' : 'AI';
      if (!aiEnabled) {
        aiWand.particles.length = 0;
      }
    });
  }
  if (btnFly) {
    btnFly.addEventListener('click', () => {
      flyEnabled = !flyEnabled;
      wizard.infiniteFly = flyEnabled;
      btnFly.dataset.active = String(flyEnabled);
      btnFly.setAttribute('aria-pressed', String(flyEnabled));
      btnFly.textContent = flyEnabled ? 'Fly: ON' : 'Fly';
    });
  }
  btnPause.addEventListener('click', () => {
    paused = !paused;
    btnPause.textContent = paused ? 'Play' : 'Pause';
    btnPause.dataset.active = String(paused);
  });
  btnReset.addEventListener('click', () => {
    wand.resetEconomy();
    aiWand.resetEconomy();
    p1Score = 0;
    aiScore = 0;
    combatTimer = 0;
    updateScoreUI();
    seedStarterRoom(world);
    wizard.respawn(200, 174);
    wizard.facing = 1;
    aiWizard.respawn(345, 198);
    aiWizard.facing = -1;
  });
  if (btnLights) {
    btnLights.addEventListener('click', () => {
      renderer.showLighting = !renderer.showLighting;
      btnLights.dataset.active = String(renderer.showLighting);
      btnLights.setAttribute('aria-pressed', String(renderer.showLighting));
    });
  }
  btnThermal.addEventListener('click', () => {
    renderer.showThermal = !renderer.showThermal;
    btnThermal.dataset.active = String(renderer.showThermal);
  });
  btnChunks.addEventListener('click', () => {
    renderer.showChunks = !renderer.showChunks;
    btnChunks.dataset.active = String(renderer.showChunks);
  });

  function setTuneOpen(open) {
    if (!tuneDrawer || !btnTune) return;
    tuneDrawer.dataset.open = String(open);
    btnTune.dataset.active = String(open);
    btnTune.setAttribute('aria-expanded', String(open));
    if (open && wandDrawer) {
      wandDrawer.dataset.open = 'false';
      btnWandDrawer.dataset.active = 'false';
      btnWandDrawer.setAttribute('aria-expanded', 'false');
    }
  }
  function syncTuningFromUI() {
    const g = Number(tuneGravity?.value) || 1;
    const v = Number(tuneViscosity?.value) || 1;
    const d = Number(tuneDispersion?.value) || 1;
    const r = Number(tuneReaction?.value) || 1;
    world.tuning.gravity = g;
    world.tuning.viscosity = v;
    world.tuning.dispersion = d;
    world.tuning.reactionRate = r;
    if (valGravity) valGravity.textContent = `${g.toFixed(2)}×`;
    if (valViscosity) valViscosity.textContent = `${v.toFixed(2)}×`;
    if (valDispersion) valDispersion.textContent = `${d.toFixed(2)}×`;
    if (valReaction) valReaction.textContent = `${r.toFixed(2)}×`;
  }
  if (btnTune) btnTune.addEventListener('click', () => setTuneOpen(tuneDrawer.dataset.open !== 'true'));
  if (btnCloseTune) btnCloseTune.addEventListener('click', () => setTuneOpen(false));
  for (const el of [tuneGravity, tuneViscosity, tuneDispersion, tuneReaction]) {
    if (el) el.addEventListener('input', syncTuningFromUI);
  }
  if (btnTuneReset) {
    btnTuneReset.addEventListener('click', () => {
      if (tuneGravity) tuneGravity.value = '1.0';
      if (tuneViscosity) tuneViscosity.value = '1.0';
      if (tuneDispersion) tuneDispersion.value = '1.0';
      if (tuneReaction) tuneReaction.value = '1.0';
      syncTuningFromUI();
    });
  }
  if (btnWandDrawer) {
    btnWandDrawer.addEventListener('click', () => {
      if (wandDrawer.dataset.open === 'true' && tuneDrawer) setTuneOpen(false);
    });
  }

  flowInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const doc = JSON.parse(String(reader.result));
        registry = buildRegistry(doc);
        const keepLighting = renderer.showLighting;
        world = new SandWorld(SIM_W, SIM_H, registry);
        syncTuningFromUI();
        renderer = new PaletteRenderer(canvas, world, palette);
        renderer.showLighting = keepLighting;
        wizard = new Wizard(world, 200, 174, { facing: 1, infiniteFly: flyEnabled, onKill: handleWizardKill });
        wand = new SpellStackWand(world, 5);
        aiWizard = new Wizard(world, 345, 198, { facing: -1, isAI: true, onKill: handleWizardKill });
        aiWand = new SpellStackWand(world, 5);
        selectedId = registry.slugToId.water ?? 1;
        seedStarterRoom(world);
        buildBrushUI();
        renderWandDrawer();
      } catch (err) {
        alert(`Invalid Element Flow JSON: ${err.message}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  function loop(ts) {
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    fpsSmooth = fpsSmooth * 0.9 + (1 / dt) * 0.1;

    // Build unified InputFrame every frame
    input.moveX = Math.max(-1, Math.min(1, (keys.right ? 1 : 0) - (keys.left ? 1 : 0) + touchMoveX));
    input.moveY = Math.max(0, Math.min(1, (keys.down ? 1 : 0) + touchMoveY));
    input.jump = keys.jump || touchJump;
    if (touchAimActive) {
      input.aimActive = true;
      input.aimX = touchAimX;
      input.aimY = touchAimY;
      input.cast = true;
      input.rateScale = touchRateScale;
    } else {
      input.aimActive = true;
      input.aimX = pointerSimX - wizard.x;
      input.aimY = pointerSimY - (wizard.y - wizard.h * 0.6);
      input.cast = castMode && painting;
      input.rateScale = 1.0;
    }

    if (!paused) {
      if (combatTimer > 0) combatTimer = Math.max(0, combatTimer - dt);

      wizard.step(dt, input);
      const mz = wizard.getMuzzle();
      wand.setOrigin(mz.x, mz.y);
      wand.aimAngle = wizard.aimAngle;
      if (input.cast && !wizard.dead && wand.tryCast(input.rateScale)) {
        combatTimer = 3.2;
      }
      wand.step(dt, aiEnabled ? [aiWizard] : [], wizard);

      if (aiEnabled) {
        const aiInput = aiCtrl.update(dt, aiWizard, wizard, world, aiWand);
        aiWizard.step(dt, aiInput);
        const amz = aiWizard.getMuzzle();
        aiWand.setOrigin(amz.x, amz.y);
        aiWand.aimAngle = aiWizard.aimAngle;
        if (aiInput.cast && !aiWizard.dead && aiWand.tryCast(aiInput.rateScale)) {
          combatTimer = 3.2;
        }
        aiWand.step(dt, [wizard], aiWizard);
      }

      if (wizard.hitFlash > 0 || (aiEnabled && aiWizard.hitFlash > 0)) {
        combatTimer = 3.2;
      }

      world.step(dt);
    }

    renderer.updateCamera(dt, wizard, aiEnabled ? aiWizard : null, combatTimer > 0);
    renderer.render(
      aiEnabled ? [wand, aiWand] : [wand],
      castMode,
      aiEnabled ? [wizard, aiWizard] : [wizard],
    );
    statsEl.textContent = `${Math.round(fpsSmooth)} FPS · ${renderer.camZoom.toFixed(2)}× · ${world.activeChunkCount}/${world.chunkCount}`;
    requestAnimationFrame(loop);
  }

  window.__ARCANE_V2__ = {
    world,
    renderer,
    wizard,
    wand,
    aiWizard,
    aiWand,
    aiCtrl,
    getRegistry: () => registry,
  };
  requestAnimationFrame(loop);
}

boot();
