/**
 * Main entry controller for the Standalone Fullscreen Arcane Sand Engine.
 * - Symmetric World: 1792x1792 (3.21M simulated pixels, equal distance UP/DOWN/LEFT/RIGHT from center).
 * - Dynamic Device Viewport Scaling: ResizeObserver + orientationchange automatically matches
 *   the device's exact aspect ratio & pixel density so landscape and portrait fill 100% of the screen.
 * - All menus, wand hotbar, element brush drawer, and touch controls live cleanly INSIDE the game window.
 */

import {
  MAT,
  STATE,
  MAT_INFO,
  MAT_STATE,
  MAT_VISCOSITY,
  MAT_FRICTION,
  MAT_OPACITY,
  MAT_STICKY,
  ACTIVE_ELEMENT_IDS,
  BRUSH_MATERIALS,
  registerCustomMaterial,
  updateMaterialProperties,
  getRemainingCustomSlots,
} from './materials.js';
import { PixelWorld } from './world.js';
import { generateCavern, getBiomeName } from './worldgen.js';
import { SPELLS, getSpell, createStarterWands, generateProceduralWand, createCustomGunsmithWand } from './wands.js';
import { RivalWizardAI, RIVAL_PALETTE } from './ai.js';
import { GameSimulation } from './entities.js';
import { PixelRenderer } from './renderer.js';
import { initWasmAccelerator } from './wasm-bridge.js';
import { initUiEditor } from './ui-editor.js';
import {
  loadElementFlow,
  applyElementFlow,
  saveElementFlowOverride,
  clearElementFlowOverride,
} from './element-flow.js';

export function bootArcaneSandApp(root = document) {
  const WORLD_W = 1792;
  const WORLD_H = 1792;

  const canvas = root.getElementById('sim-canvas');
  const stageEl = root.getElementById('sim-stage');
  const wandSlotsEl = root.getElementById('wand-slots');
  const brushDrawerEl = root.getElementById('brush-drawer');
  const brushBarEl = root.getElementById('brush-bar');
  const coatingsEl = root.getElementById('coatings-hud');
  const hpFillEl = root.getElementById('hp-fill');
  const hpTextEl = root.getElementById('hp-text');
  const levFillEl = root.getElementById('lev-fill');
  const hudStatsEl = root.getElementById('hud-stats');
  const hoverProbeEl = root.getElementById('hover-probe');
  const biomeChipEl = root.getElementById('biome-chip');
  const modePlayBtn = root.getElementById('mode-play');
  const modeBrushBtn = root.getElementById('mode-brush');
  const menuBrushBtn = root.getElementById('menu-brush');
  const menuToggleBtn = root.getElementById('toggle-menu');
  const menuCloseBtn = root.getElementById('close-menu');
  const ingameMenuEl = root.getElementById('ingame-menu');
  const fullscreenBtn = root.getElementById('toggle-fullscreen');
  const brushSizeInput = root.getElementById('brush-size');
  const chunkToggleBtn = root.getElementById('toggle-chunks');
  const mapToggleBtn = root.getElementById('toggle-map');
  const forgeWandBtn = root.getElementById('forge-wand');
  const inspectWandBtn = root.getElementById('inspect-wand');
  const resetWorldBtn = root.getElementById('reset-world');
  const wandDialog = root.getElementById('wand-dialog');
  const wandDialogBody = root.getElementById('wand-dialog-body');
  const wandDialogClose = root.getElementById('wand-dialog-close');
  const toastEl = root.getElementById('status-toast');
  const touchToggleBtn = root.getElementById('toggle-touch');
  const touchDeckEl = root.getElementById('touch-deck');
  const touchStickEl = root.getElementById('touch-stick');
  const touchKnobEl = root.getElementById('touch-knob');
  const touchAimStickEl = root.getElementById('touch-aim-stick');
  const touchAimKnobEl = root.getElementById('touch-aim-knob');
  const touchFlyBtn = root.getElementById('touch-fly');
  const touchCastBtn = root.getElementById('touch-cast');
  const touchEquipBtn = root.getElementById('touch-equip');

  const uiEditor = stageEl ? initUiEditor(stageEl) : null;
  if (uiEditor) window.__arcaneUiEditor = uiEditor;

  if (wandDialog && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = wandDialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    wandDialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    wandDialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e)) wandDialog.close();
    });
  }

  function computeViewportMetrics() {
    const rect = stageEl ? stageEl.getBoundingClientRect() : { width: window.innerWidth, height: window.innerHeight };
    const cssW = Math.max(320, Math.round(rect.width || window.innerWidth || 960));
    const cssH = Math.max(240, Math.round(rect.height || window.innerHeight || 540));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const backingW = Math.round(cssW * dpr);
    const backingH = Math.round(cssH * dpr);

    // Keep crisp pixel-art scale across phones (landscape/portrait), tablets & wide monitors
    // without letterboxing or stretching: match exact device aspect ratio!
    const shortCss = Math.min(cssW, cssH);
    const shortSim = Math.max(280, Math.min(380, Math.round(shortCss * 0.68)));
    let viewW, viewH;
    if (cssW >= cssH) {
      viewH = shortSim;
      viewW = Math.min(WORLD_W, Math.round(shortSim * (cssW / cssH)));
    } else {
      viewW = shortSim;
      viewH = Math.min(WORLD_H, Math.round(shortSim * (cssH / cssW)));
    }
    return { cssW, cssH, backingW, backingH, viewW, viewH };
  }

  let metrics = computeViewportMetrics();
  canvas.width = metrics.backingW;
  canvas.height = metrics.backingH;

  let worldSeed = 1337;
  const world = new PixelWorld(WORLD_W, WORLD_H);
  let layout = generateCavern(world, worldSeed);
  let sim = new GameSimulation(
    world,
    layout,
    createStarterWands(),
    (tier = 1) => generateProceduralWand(Math.random, tier),
    metrics.viewW,
    metrics.viewH
  );
  const renderer = new PixelRenderer(canvas, world, metrics.viewW, metrics.viewH);
  const rivalAI = new RivalWizardAI();
  let rivalEnabled = true;
  function spawnRivalInArena() {
    if (!rivalEnabled) return null;
    const rx = Math.max(32, Math.min(world.width - 32, sim.wizard.x + 125));
    const ry = sim.wizard.y;
    return sim.addRivalWizard(rx, ry, createStarterWands(), {
      id: 'rival',
      name: 'Rival',
      palette: RIVAL_PALETTE,
    });
  }
  spawnRivalInArena();
  const toggleAiBtn = document.getElementById('toggle-ai');
  if (toggleAiBtn) {
    toggleAiBtn.addEventListener('click', () => {
      rivalEnabled = !rivalEnabled;
      toggleAiBtn.dataset.active = String(rivalEnabled);
      toggleAiBtn.setAttribute('aria-pressed', String(rivalEnabled));
      toggleAiBtn.textContent = rivalEnabled ? 'AI: ON' : 'AI';
      if (rivalEnabled) {
        spawnRivalInArena();
        showToast('AI Rival spawned (same wands & physics)');
      } else {
        sim.removeRivalWizard('rival');
        showToast('AI Rival disabled');
      }
    });
  }
  initWasmAccelerator(world).then((wasmCore) => {
    if (wasmCore) {
      console.info('[Arcane] Rust+C++17 WASM Fake-GI active (JS exact water/sim/shaders)');
    }
  });

  const input = {
    left: false,
    right: false,
    jump: false,
    casting: false,
    painting: false,
    touchMoveX: 0,
    touchJump: false,
    touchCast: false,
    touchVisible: false,
    mouseNormX: 0.62,
    mouseNormY: 0.48,
    mouseWorldX: layout.spawn.x + 80,
    mouseWorldY: layout.spawn.y - 10,
    mode: 'play',
    brushMat: MAT.WATER,
    brushSize: Number(brushSizeInput ? brushSizeInput.value : 10),
  };

  function handleViewportResize() {
    metrics = computeViewportMetrics();
    if (canvas.width !== metrics.backingW || canvas.height !== metrics.backingH) {
      canvas.width = metrics.backingW;
      canvas.height = metrics.backingH;
    }
    renderer.resize(metrics.viewW, metrics.viewH);
    sim.setViewport(metrics.viewW, metrics.viewH);
    syncMouseWorld();
  }

  if (typeof ResizeObserver !== 'undefined' && stageEl) {
    new ResizeObserver(handleViewportResize).observe(stageEl);
  }
  window.addEventListener('resize', handleViewportResize);
  window.addEventListener('orientationchange', () => setTimeout(handleViewportResize, 80));

  function syncMouseWorld() {
    input.mouseWorldX = Math.max(0, Math.min(WORLD_W - 1, sim.camX + input.mouseNormX * sim.viewW));
    input.mouseWorldY = Math.max(0, Math.min(WORLD_H - 1, sim.camY + input.mouseNormY * sim.viewH));
  }

  let toastTimeout = null;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.dataset.visible = 'true';
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      toastEl.dataset.visible = 'false';
    }, 2400);
  }

  function setMenuOpen(open) {
    if (!ingameMenuEl) return;
    ingameMenuEl.hidden = !open;
    if (menuToggleBtn) {
      menuToggleBtn.dataset.active = String(open);
      menuToggleBtn.setAttribute('aria-expanded', String(open));
    }
    if (open) setBrushMenuOpen(false);
  }
  if (menuToggleBtn) menuToggleBtn.addEventListener('click', () => setMenuOpen(ingameMenuEl.hidden));
  if (menuCloseBtn) menuCloseBtn.addEventListener('click', () => setMenuOpen(false));

  const brushSwatchEl = root.getElementById('brush-active-swatch');
  const brushCloseBtn = root.getElementById('close-brush');
  const brushCastBtn = root.getElementById('brush-cast-btn');

  function setBrushMenuOpen(open) {
    if (!brushDrawerEl) return;
    brushDrawerEl.hidden = !open;
    if (modeBrushBtn) modeBrushBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      if (ingameMenuEl && !ingameMenuEl.hidden) setMenuOpen(false);
      if (betaLabEl && !betaLabEl.hidden) setLabOpen(false);
    }
  }

  function updateBrushSwatch() {
    const item = BRUSH_MATERIALS.find((b) => b.id === input.brushMat);
    const info = MAT_INFO[input.brushMat];
    const swatch = item?.swatch || (info ? `rgb(${info.color.join(',')})` : '#3890ec');
    const label = item?.label || info?.name || 'Element';
    if (brushSwatchEl) brushSwatchEl.style.background = swatch;
    if (modeBrushBtn) modeBrushBtn.title = `Element Brush (B) — ${label}`;
  }

  if (fullscreenBtn) {
    const syncFs = () => {
      const isFs = Boolean(document.fullscreenElement);
      fullscreenBtn.dataset.active = String(isFs);
      fullscreenBtn.textContent = isFs ? 'Exit Full' : 'Fullscreen';
    };
    fullscreenBtn.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        (stageEl?.requestFullscreen?.() || document.documentElement.requestFullscreen?.())?.catch?.(() => {});
      } else {
        document.exitFullscreen?.().catch?.(() => {});
      }
      setMenuOpen(false);
    });
    document.addEventListener('fullscreenchange', () => { syncFs(); handleViewportResize(); });
  }

  function buildBrushPalette() {
    brushBarEl.innerHTML = '';
    for (const item of BRUSH_MATERIALS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.mat = String(item.id);
      btn.className = 'brush-chip';
      const prefix = item.custom ? '★ ' : '';
      btn.title = `${item.label}${item.custom ? ' (Custom)' : ''}`;
      btn.innerHTML = `<span class="swatch" style="background:${item.swatch}"></span><span>${prefix}${item.label}</span>`;
      btn.addEventListener('click', () => {
        input.brushMat = item.id;
        setLightTool(null);
        setMode('brush');
        updateBrushSwatch();
        updateBrushHighlight();
        setBrushMenuOpen(false);
        showToast(`Brush: ${item.label}`);
      });
      brushBarEl.appendChild(btn);
    }
    updateBrushSwatch();
    updateBrushHighlight();
  }

  function updateBrushHighlight() {
    for (const btn of brushBarEl.querySelectorAll('.brush-chip')) {
      const active = Number(btn.dataset.mat) === input.brushMat;
      btn.dataset.active = active ? 'true' : 'false';
    }
  }

  function setMode(nextMode) {
    input.mode = nextMode;
    const isBrush = nextMode === 'brush';
    if (modePlayBtn) modePlayBtn.dataset.active = String(!isBrush);
    if (modeBrushBtn) modeBrushBtn.dataset.active = String(isBrush);
    if (menuBrushBtn) menuBrushBtn.dataset.active = String(isBrush);
    if (!isBrush) setBrushMenuOpen(false);
    updateBrushHighlight();
  }

  function renderWandSlots() {
    const w = sim.wizard;
    wandSlotsEl.innerHTML = '';
    w.wands.forEach((wand, idx) => {
      const active = idx === w.activeWandIdx;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wand-slot';
      btn.dataset.active = active ? 'true' : 'false';
      btn.dataset.idx = String(idx);

      const spellBadges = wand.spells
        .map((id) => {
          const sp = getSpell(id);
          return `<span class="spell-dot" style="background:${sp ? sp.color : '#aaa'}" title="${sp ? sp.name : id}"></span>`;
        })
        .join('');

      const ammoHtml = wand.temporary && wand.maxAmmo
        ? `<span class="wand-ammo" data-ammo-idx="${idx}" data-low="${wand.ammo <= Math.max(2, Math.ceil(wand.maxAmmo * 0.25)) ? 'true' : 'false'}" title="Temporary wand — breaks at 0 ammo">${wand.ammo}/${wand.maxAmmo}</span>`
        : `<span class="wand-meta">${wand.shuffle ? 'SHF' : 'ORD'} · ${wand.multicast}x</span>`;

      btn.innerHTML = `
        <div class="wand-slot-top">
          <span class="wand-key">${idx + 1}</span>
          <span class="wand-name">${wand.name}</span>
          <span class="wand-gem" style="background:${wand.palette.gem}"></span>
        </div>
        <div class="wand-slot-mid">
          <div class="wand-spells">${spellBadges}</div>
          ${ammoHtml}
        </div>
        <div class="wand-mana-track"><div class="wand-mana-fill" data-mana-idx="${idx}"></div></div>
      `;
      btn.addEventListener('click', () => {
        w.activeWandIdx = idx;
        setMode('play');
        renderWandSlots();
      });
      wandSlotsEl.appendChild(btn);
    });
  }

  function updateWandBars() {
    const w = sim.wizard;
    w.wands.forEach((wand, idx) => {
      const el = wandSlotsEl.querySelector(`[data-mana-idx="${idx}"]`);
      if (el) {
        const pct = Math.max(0, Math.min(100, (wand.mana / wand.manaMax) * 100));
        el.style.width = `${pct.toFixed(1)}%`;
        el.dataset.recharging = wand.recharging ? 'true' : 'false';
      }
      if (wand.temporary && wand.maxAmmo) {
        const aEl = wandSlotsEl.querySelector(`[data-ammo-idx="${idx}"]`);
        if (aEl) {
          aEl.textContent = `${wand.ammo}/${wand.maxAmmo}`;
          aEl.dataset.low = wand.ammo <= Math.max(2, Math.ceil(wand.maxAmmo * 0.25)) ? 'true' : 'false';
        }
      }
    });
  }

  function getDepthTier(y) {
    const ny = y / WORLD_H;
    return (ny < 0.25 || ny > 0.78) ? 3 : ((ny < 0.40 || ny > 0.64) ? 2 : 1);
  }

  function openWandInspector() {
    if (!wandDialog || !wandDialogBody) return;
    setMenuOpen(false);
    const wand = sim.wizard.activeWand;
    if (!wand) return;

    const spellRows = wand.spells.map((id, i) => {
      const sp = getSpell(id);
      if (!sp) return '';
      const tdLabel = sp.terrainDamage === 'none'
        ? 'No Rock Dmg'
        : (sp.terrainDamage === 'soft' ? 'Ignites Wood/Oil' : 'Breaches Terrain');
      return `
        <div class="insp-spell">
          <span class="insp-badge" style="border-color:${sp.color};color:${sp.color}">${sp.badge}</span>
          <div class="insp-spell-info">
            <div class="insp-spell-name">${i + 1}. ${sp.name} <span class="insp-mana">(${sp.mana} mana · ${tdLabel})</span></div>
            <div class="insp-spell-desc">${sp.desc}</div>
          </div>
        </div>
      `;
    }).join('');

    wandDialogBody.innerHTML = `
      <div class="insp-header">
        <div>
          <h1 id="wand-dialog-title" class="insp-title">${wand.name}</h1>
          <div class="insp-sub">Slot ${sim.wizard.activeWandIdx + 1} · ${wand.temporary ? `Temporary (${wand.ammo}/${wand.maxAmmo} ammo)` : 'Permanent'} · ${wand.multicast}x Multicast</div>
        </div>
        <button type="button" id="insp-reroll-btn" class="hud-btn">Reroll Wand</button>
      </div>
      <div class="insp-stats">
        <div><span>Mana Pool</span><strong>${Math.round(wand.manaMax)}</strong></div>
        <div><span>Mana Regen</span><strong>${Math.round(wand.manaRegen)}/s</strong></div>
        <div><span>Cast Delay</span><strong>${wand.castDelay.toFixed(2)}s</strong></div>
        <div><span>Recharge</span><strong>${wand.rechargeTime.toFixed(2)}s</strong></div>
        <div><span>Spread</span><strong>${wand.spreadDeg}°</strong></div>
        <div><span>Ammo</span><strong>${wand.temporary ? `${wand.ammo} / ${wand.maxAmmo}` : 'Unlimited'}</strong></div>
      </div>
      <div class="insp-list-title">Spell Stack Evaluation Order</div>
      <div class="insp-spells">${spellRows}</div>
    `;

    const rerollBtn = wandDialogBody.querySelector('#insp-reroll-btn');
    if (rerollBtn) {
      rerollBtn.addEventListener('click', () => {
        const fresh = generateProceduralWand(Math.random, getDepthTier(sim.wizard.y));
        sim.wizard.wands[sim.wizard.activeWandIdx] = fresh;
        renderWandSlots();
        openWandInspector();
        showToast(`Forged ${fresh.name}`);
      });
    }

    if (!wandDialog.open) wandDialog.showModal();
  }

  function updateCoatingsHud() {
    const c = sim.wizard.coatings;
    const badges = [];
    if (c.oil > 12) {
      badges.push({
        label: c.shedTimer > 0 ? `Oiled ${Math.round(c.oil)}% · Water Slips Off` : `Oiled ${Math.round(c.oil)}%`,
        cls: 'coat-oil',
      });
    }
    if (c.water > 12) badges.push({ label: `Wet ${Math.round(c.water)}%`, cls: 'coat-water' });
    if (c.fire > 6) badges.push({ label: `Burning ${Math.round(c.fire)}%`, cls: 'coat-fire' });
    if (c.acid > 6) badges.push({ label: `Acid ${Math.round(c.acid)}%`, cls: 'coat-acid' });
    if (c.shock > 12) badges.push({ label: 'Electrified!', cls: 'coat-shock' });

    if (badges.length === 0) {
      coatingsEl.innerHTML = '';
    } else {
      coatingsEl.innerHTML = badges.map((b) => `<span class="coat-pill ${b.cls}">${b.label}</span>`).join('');
    }
  }

  // Pointer & Multi-Touch Canvas Input
  let canvasPointerId = null;
  let lastBrushX = null;
  let lastBrushY = null;
  let brushVx = 0;
  let brushVy = 0;

  function applyBrushStroke() {
    const m = input.brushMat;
    const st = MAT_STATE[m];
    if (m === MAT.WATER || m === MAT.OIL) {
      const r = Math.max(2.2, Math.min(input.brushSize, 7));
      const x1 = input.mouseWorldX;
      const y1 = input.mouseWorldY;
      const x0 = lastBrushX !== null ? lastBrushX : x1;
      const y0 = lastBrushY !== null ? lastBrushY : y1;
      // When holding stationary in air, gently feed downward so it pours as one unbroken stream
      const feedVy = Math.abs(brushVy) < 12 && Math.abs(brushVx) < 12 ? 36 : brushVy;
      world.spawnStreamSegment(x0, y0, x1, y1, r, m, brushVx, feedVy, false);
    } else if (st === STATE.LIQUID || st === STATE.POWDER) {
      const r = Math.max(2.0, Math.min(input.brushSize, 7));
      world.spawnBlob(input.mouseWorldX, input.mouseWorldY, r, m, brushVx, brushVy, false);
    } else {
      world.paintCircle(input.mouseWorldX, input.mouseWorldY, input.brushSize, m, true);
    }
  }

  function updateMouseCoords(e) {
    const rect = canvas.getBoundingClientRect();
    input.mouseNormX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    input.mouseNormY = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    syncMouseWorld();
    if (lastBrushX !== null) {
      const dx = input.mouseWorldX - lastBrushX;
      const dy = input.mouseWorldY - lastBrushY;
      brushVx = Math.max(-300, Math.min(300, brushVx * 0.55 + dx * 24));
      brushVy = Math.max(-300, Math.min(300, brushVy * 0.55 + dy * 24));
    }
    lastBrushX = input.mouseWorldX;
    lastBrushY = input.mouseWorldY;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (ingameMenuEl && !ingameMenuEl.hidden) setMenuOpen(false);
    if (brushDrawerEl && !brushDrawerEl.hidden) setBrushMenuOpen(false);
    if (e.pointerType === 'touch') setTouchVisible(true, false);
    if (canvasPointerId !== null && canvasPointerId !== e.pointerId) return;
    canvasPointerId = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    lastBrushX = null;
    lastBrushY = null;
    brushVx = 0;
    brushVy = 0;
    updateMouseCoords(e);
    if (input.lightTool) {
      if (e.button === 2 || input.lightTool === 'erase') {
        const rem = renderer.lighting.removeLightNear(input.mouseWorldX, input.mouseWorldY, 24);
        if (rem) { updateLightCountNote(); showToast(`Removed ${rem.type} light`); }
      } else {
        const lColor = root.getElementById('light-color')?.value || '#ffdfa0';
        const lRadius = Number(root.getElementById('light-radius')?.value || 180);
        const lInt = Number(root.getElementById('light-intensity')?.value || 150) / 100;
        const lArea = Number(root.getElementById('light-area')?.value || 28) / 10;
        renderer.lighting.addLight({
          type: input.lightTool,
          x: input.mouseWorldX,
          y: input.mouseWorldY,
          color: lColor,
          radius: lRadius,
          intensity: lInt,
          area: lArea,
        });
        updateLightCountNote();
        showToast(`Placed ${input.lightTool === 'area' ? 'Area' : 'Point'} Light`);
      }
      return;
    }
    if (e.button === 2 || input.mode === 'brush') {
      input.painting = true;
      applyBrushStroke();
    } else {
      input.casting = true;
      sim.tryCastActiveWand();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (canvasPointerId !== null && e.pointerId !== canvasPointerId) return;
    updateMouseCoords(e);
    if (input.painting) applyBrushStroke();
  });

  const endPointer = (e) => {
    if (canvasPointerId !== null && e.pointerId !== canvasPointerId) return;
    canvasPointerId = null;
    input.casting = false;
    input.painting = false;
    brushVx = 0;
    brushVy = 0;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('lostpointercapture', () => {
    canvasPointerId = null;
    input.casting = false;
    input.painting = false;
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  let prevWandIdx = 1;
  canvas.addEventListener('wheel', (e) => {
    if (input.mode !== 'play') return;
    const n = sim.wizard.wands.length;
    if (n <= 1) return;
    e.preventDefault();
    const cur = sim.wizard.activeWandIdx;
    const dir = e.deltaY > 0 ? 1 : -1;
    const next = (cur + dir + n) % n;
    prevWandIdx = cur;
    sim.wizard.activeWandIdx = next;
    setLightTool(null);
    renderWandSlots();
  }, { passive: false });

  // Multi-Touch Gamepad Overlay
  let touchManualOverride = false;
  let touchVisible = (typeof window !== 'undefined') && (
    window.matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints || 0) > 0
  );

  function setTouchVisible(next, isManual = true) {
    if (isManual) touchManualOverride = true;
    else if (touchManualOverride) return;
    touchVisible = next;
    input.touchVisible = next;
    if (touchDeckEl) touchDeckEl.hidden = !touchVisible;
    if (touchToggleBtn) {
      touchToggleBtn.dataset.active = touchVisible ? 'true' : 'false';
      touchToggleBtn.setAttribute('aria-pressed', String(touchVisible));
    }
  }
  setTouchVisible(touchVisible, false);

  if (touchToggleBtn) touchToggleBtn.addEventListener('click', () => setTouchVisible(!touchVisible, true));
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') setTouchVisible(true, false);
  }, { passive: true });

  let stickPointerId = null;
  let stickJump = false;
  const flyPointers = new Set();
  const castPointers = new Set();

  function syncTouchButtons() {
    input.touchJump = stickJump || flyPointers.size > 0;
    input.touchCast = castPointers.size > 0;
    if (touchFlyBtn) touchFlyBtn.dataset.pressed = flyPointers.size > 0 ? 'true' : 'false';
    if (touchCastBtn) touchCastBtn.dataset.pressed = castPointers.size > 0 ? 'true' : 'false';
  }

  function updateStickFromEvent(e) {
    if (!touchStickEl || !touchKnobEl) return;
    const rect = touchStickEl.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const maxR = rect.width * 0.36;
    const rawDx = e.clientX - cx;
    const rawDy = e.clientY - cy;
    const dist = Math.hypot(rawDx, rawDy);
    const clamped = dist > maxR ? maxR / dist : 1;
    const kx = rawDx * clamped;
    const ky = rawDy * clamped;

    touchKnobEl.style.transform = `translate(${kx.toFixed(1)}px, ${ky.toFixed(1)}px)`;
    const normX = kx / Math.max(1, maxR);
    input.touchMoveX = Math.abs(normX) < 0.14 ? 0 : normX;
    stickJump = ky < -maxR * 0.48;
    syncTouchButtons();
  }

  function resetStick() {
    stickPointerId = null;
    input.touchMoveX = 0;
    stickJump = false;
    if (touchKnobEl) touchKnobEl.style.transform = 'translate(0px, 0px)';
    if (touchStickEl) touchStickEl.dataset.active = 'false';
    syncTouchButtons();
  }

  if (touchStickEl) {
    touchStickEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (stickPointerId !== null) return;
      stickPointerId = e.pointerId;
      touchStickEl.dataset.active = 'true';
      try { touchStickEl.setPointerCapture(e.pointerId); } catch (_) {}
      updateStickFromEvent(e);
    });
    touchStickEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== stickPointerId) return;
      e.preventDefault();
      updateStickFromEvent(e);
    });
    const endStick = (e) => { if (e.pointerId === stickPointerId) resetStick(); };
    touchStickEl.addEventListener('pointerup', endStick);
    touchStickEl.addEventListener('pointercancel', endStick);
    touchStickEl.addEventListener('lostpointercapture', resetStick);
  }

  let aimStickPointerId = null;
  const AIM_DEAD_ZONE = 0.18;

  function updateAimStickFromEvent(e) {
    if (!touchAimStickEl || !touchAimKnobEl) return;
    const rect = touchAimStickEl.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const maxR = Math.max(1, rect.width * 0.36);
    const rawDx = e.clientX - cx;
    const rawDy = e.clientY - cy;
    const dist = Math.hypot(rawDx, rawDy);
    const clamped = dist > maxR ? maxR / dist : 1;
    const kx = rawDx * clamped;
    const ky = rawDy * clamped;

    touchAimKnobEl.style.transform = `translate(${kx.toFixed(1)}px, ${ky.toFixed(1)}px)`;

    const normDist = Math.min(1, dist / maxR);
    if (normDist < AIM_DEAD_ZONE) {
      input.touchAimActive = false;
      input.touchAimRateScale = 0;
      touchAimStickEl.style.setProperty('--aim-power', '0');
      return;
    }

    const dirX = rawDx / Math.max(0.001, dist);
    const dirY = rawDy / Math.max(0.001, dist);
    const normMag = Math.min(1, (normDist - AIM_DEAD_ZONE) / (1 - AIM_DEAD_ZONE));
    // Smoothly scale from 22% of max fire rate barely past dead zone up to 100% at outer edge
    const rateScale = 0.22 + normMag * 0.78;

    input.touchAimX = dirX;
    input.touchAimY = dirY;
    input.touchAimActive = true;
    input.touchAimRateScale = rateScale;
    touchAimStickEl.style.setProperty('--aim-power', normMag.toFixed(2));

    // Keep world crosshair aligned with the right stick aim direction
    input.mouseWorldX = sim.wizard.x + dirX * 92;
    input.mouseWorldY = sim.wizard.y - sim.wizard.h * 0.55 + dirY * 92;
    setMode('play');
  }

  function resetAimStick() {
    aimStickPointerId = null;
    input.touchAimActive = false;
    input.touchAimX = 0;
    input.touchAimY = 0;
    input.touchAimRateScale = 0;
    if (touchAimKnobEl) touchAimKnobEl.style.transform = 'translate(0px, 0px)';
    if (touchAimStickEl) {
      touchAimStickEl.dataset.active = 'false';
      touchAimStickEl.style.setProperty('--aim-power', '0');
    }
  }

  if (touchAimStickEl) {
    touchAimStickEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (aimStickPointerId !== null) return;
      aimStickPointerId = e.pointerId;
      touchAimStickEl.dataset.active = 'true';
      try { touchAimStickEl.setPointerCapture(e.pointerId); } catch (_) {}
      updateAimStickFromEvent(e);
    });
    touchAimStickEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== aimStickPointerId) return;
      e.preventDefault();
      updateAimStickFromEvent(e);
    });
    const endAimStick = (e) => { if (e.pointerId === aimStickPointerId) resetAimStick(); };
    touchAimStickEl.addEventListener('pointerup', endAimStick);
    touchAimStickEl.addEventListener('pointercancel', endAimStick);
    touchAimStickEl.addEventListener('lostpointercapture', resetAimStick);
  }

  function bindHoldButton(btn, pointerSet, onPress) {
    if (!btn) return;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pointerSet.add(e.pointerId);
      try { btn.setPointerCapture(e.pointerId); } catch (_) {}
      syncTouchButtons();
      if (onPress) onPress();
    });
    const release = (e) => { pointerSet.delete(e.pointerId); syncTouchButtons(); };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', () => { pointerSet.clear(); syncTouchButtons(); });
  }
  bindHoldButton(touchFlyBtn, flyPointers);
  bindHoldButton(touchCastBtn, castPointers, () => {
    setMode('play');
    sim.tryCastActiveWand();
  });

  if (touchEquipBtn) {
    touchEquipBtn.addEventListener('click', () => {
      const picked = sim.tryPickupNearbyWand();
      if (picked) {
        renderWandSlots();
        showToast(`Equipped ${picked.name}`);
      } else {
        showToast('Move close to a pedestal wand to equip it');
      }
    });
  }

  window.addEventListener('keydown', (e) => {
    if (wandDialog && wandDialog.open) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.key === 'Escape') {
      if (brushDrawerEl && !brushDrawerEl.hidden) { setBrushMenuOpen(false); return; }
      if (betaLabEl && !betaLabEl.hidden) { setLabOpen(false); return; }
      if (ingameMenuEl) setMenuOpen(ingameMenuEl.hidden);
      return;
    }
    const k = e.key.toLowerCase();
    if (k === 'a' || k === 'arrowleft') input.left = true;
    else if (k === 'd' || k === 'arrowright') input.right = true;
    else if (k === 'w' || k === ' ' || k === 'arrowup') {
      input.jump = true;
      if (k === ' ') e.preventDefault();
    } else if (k >= '1' && k <= '6') {
      const idx = Number(k) - 1;
      if (idx < sim.wizard.wands.length) {
        if (idx !== sim.wizard.activeWandIdx) prevWandIdx = sim.wizard.activeWandIdx;
        sim.wizard.activeWandIdx = idx;
        setLightTool(null);
        setMode('play');
        renderWandSlots();
      }
    } else if (k === 'q') {
      const n = sim.wizard.wands.length;
      if (n > 1) {
        const cur = sim.wizard.activeWandIdx;
        const next = (prevWandIdx >= 0 && prevWandIdx < n && prevWandIdx !== cur) ? prevWandIdx : ((cur + 1) % n);
        prevWandIdx = cur;
        sim.wizard.activeWandIdx = next;
        setLightTool(null);
        setMode('play');
        renderWandSlots();
      }
    } else if (k === 'g') {
      const opening = betaLabEl ? (betaLabEl.hidden || root.getElementById('lab-pane-wandsmith')?.hidden) : false;
      setLabOpen(opening, 'wandsmith');
    } else if (k === 'e') {
      const picked = sim.tryPickupNearbyWand();
      if (picked) {
        renderWandSlots();
        showToast(`Equipped ${picked.name}`);
      }
    } else if (k === 'b') {
      setLightTool(null);
      if (input.mode === 'brush' && brushDrawerEl && !brushDrawerEl.hidden) {
        setMode('play');
      } else {
        setMode('brush');
        setBrushMenuOpen(true);
      }
    } else if (k === 'l') {
      setLabOpen(betaLabEl ? betaLabEl.hidden : false);
    } else if (k === 'c') {
      renderer.showChunks = !renderer.showChunks;
      if (chunkToggleBtn) chunkToggleBtn.dataset.active = String(renderer.showChunks);
    } else if (k === 'm') {
      renderer.showMinimap = !renderer.showMinimap;
      if (mapToggleBtn) mapToggleBtn.dataset.active = String(renderer.showMinimap);
    }
  });

  window.addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'a' || k === 'arrowleft') input.left = false;
    else if (k === 'd' || k === 'arrowright') input.right = false;
    else if (k === 'w' || k === ' ' || k === 'arrowup') input.jump = false;
  });

  // =========================================================================
  // BETA LAB DRAWER: POINT/AREA LIGHTS, WATER CLUMPING & ELEMENT CREATOR
  // =========================================================================
  const betaLabEl = root.getElementById('beta-lab-drawer');
  const toggleLabBtn = root.getElementById('toggle-lab');
  const toggleWandsmithBtn = root.getElementById('toggle-wandsmith');
  const toggleLightsBtn = root.getElementById('toggle-lights');
  const menuLabBtn = root.getElementById('menu-lab');
  const closeLabBtn = root.getElementById('close-lab');
  const lightCountNote = root.getElementById('light-count-note');

  function updateLightCountNote() {
    if (!lightCountNote || !renderer.lighting) return;
    const n = renderer.lighting.placedLights.length;
    lightCountNote.textContent = n === 0
      ? '0 lights placed (darkroom — click canvas to place!)'
      : `${n} placed ${n === 1 ? 'light' : 'lights'} active`;
  }

  function seedStarterLight() {
    if (!renderer.lighting) return;
    renderer.lighting.clearLights();
    renderer.lighting.addLight({
      type: 'area',
      x: layout.spawnX + 12,
      y: layout.spawnY - 40,
      color: '#ffdfa0',
      radius: 210,
      intensity: 1.55,
      area: 3.0,
    });
    updateLightCountNote();
  }
  seedStarterLight();

  function setLightTool(tool) {
    input.lightTool = tool;
    const map = {
      point: root.getElementById('light-mode-point'),
      area: root.getElementById('light-mode-area'),
      erase: root.getElementById('light-mode-erase'),
      done: root.getElementById('light-mode-done'),
    };
    if (map.point) map.point.dataset.active = String(tool === 'point');
    if (map.area) map.area.dataset.active = String(tool === 'area');
    if (map.erase) map.erase.dataset.active = String(tool === 'erase');
    if (map.done) map.done.dataset.active = String(!tool);
    if (toggleLightsBtn) toggleLightsBtn.dataset.active = String(Boolean(tool));
    if (tool) setMode('play');
  }

  function setLabTab(tabName) {
    for (const btn of root.querySelectorAll('[data-lab-tab]')) {
      btn.dataset.active = String(btn.dataset.labTab === tabName);
    }
    const panes = {
      wandsmith: root.getElementById('lab-pane-wandsmith'),
      lights: root.getElementById('lab-pane-lights'),
      physics: root.getElementById('lab-pane-physics'),
      elements: root.getElementById('lab-pane-elements'),
    };
    for (const [k, el] of Object.entries(panes)) {
      if (el) el.hidden = k !== tabName;
    }
    if (toggleWandsmithBtn) {
      toggleWandsmithBtn.dataset.active = String(!betaLabEl?.hidden && tabName === 'wandsmith');
    }
  }

  function setLabOpen(open, tabName = null) {
    if (!betaLabEl) return;
    betaLabEl.hidden = !open;
    if (toggleLabBtn) toggleLabBtn.dataset.active = String(open);
    if (menuLabBtn) menuLabBtn.dataset.active = String(open);
    if (open) {
      setMenuOpen(false);
      setBrushMenuOpen(false);
      if (tabName) setLabTab(tabName);
    } else if (toggleWandsmithBtn) {
      toggleWandsmithBtn.dataset.active = 'false';
    }
  }

  if (toggleLabBtn) toggleLabBtn.addEventListener('click', () => setLabOpen(betaLabEl.hidden));
  if (toggleWandsmithBtn) {
    toggleWandsmithBtn.addEventListener('click', () => {
      const opening = betaLabEl.hidden || root.getElementById('lab-pane-wandsmith')?.hidden;
      setLightTool(null);
      setLabOpen(opening, 'wandsmith');
    });
  }
  if (menuLabBtn) menuLabBtn.addEventListener('click', () => setLabOpen(true));
  if (closeLabBtn) closeLabBtn.addEventListener('click', () => { setLabOpen(false); setLightTool(null); });
  if (toggleLightsBtn) {
    toggleLightsBtn.addEventListener('click', () => {
      const opening = betaLabEl.hidden || root.getElementById('lab-pane-lights')?.hidden;
      setLabOpen(opening, 'lights');
      if (opening && !input.lightTool) setLightTool('point');
      else if (!opening) setLightTool(null);
    });
  }
  for (const btn of root.querySelectorAll('[data-lab-tab]')) {
    btn.addEventListener('click', () => setLabTab(btn.dataset.labTab));
  }

  // Lights Tab bindings
  const bindBtn = (id, fn) => { const el = root.getElementById(id); if (el) el.addEventListener('click', fn); };
  bindBtn('light-mode-point', () => { setLightTool('point'); showToast('Point Light tool — click canvas to place'); });
  bindBtn('light-mode-area', () => { setLightTool('area'); showToast('Area Light tool — click canvas to place'); });
  bindBtn('light-mode-erase', () => { setLightTool('erase'); showToast('Erase Light tool — click near a light'); });
  bindBtn('light-mode-done', () => setLightTool(null));
  bindBtn('light-clear-all', () => { renderer.lighting.clearLights(); updateLightCountNote(); showToast('Cleared all lights — cavern is dark!'); });
  bindBtn('light-add-spawn', () => {
    const lColor = root.getElementById('light-color')?.value || '#ffdfa0';
    const lRadius = Number(root.getElementById('light-radius')?.value || 180);
    const lInt = Number(root.getElementById('light-intensity')?.value || 150) / 100;
    const lArea = Number(root.getElementById('light-area')?.value || 28) / 10;
    renderer.lighting.addLight({
      type: input.lightTool === 'point' ? 'point' : 'area',
      x: sim.wizard.x,
      y: sim.wizard.y - 24,
      color: lColor,
      radius: lRadius,
      intensity: lInt,
      area: lArea,
    });
    updateLightCountNote();
    showToast('Placed light above player');
  });

  const bindRange = (id, valId, fmt, onVal) => {
    const el = root.getElementById(id);
    const vEl = root.getElementById(valId);
    if (!el) return;
    const apply = () => {
      const v = Number(el.value);
      if (vEl) vEl.textContent = fmt(v);
      if (onVal) onVal(v);
    };
    el.addEventListener('input', apply);
    apply();
  };
  bindRange('light-radius', 'light-radius-val', (v) => String(v));
  bindRange('light-intensity', 'light-intensity-val', (v) => (v / 100).toFixed(1));
  bindRange('light-area', 'light-area-val', (v) => (v / 10).toFixed(1));
  bindRange('light-gi', 'light-gi-val', (v) => `${v}%`, (v) => { renderer.lighting.giStrength = v / 100; });
  bindRange('light-darkness', 'light-darkness-val', (v) => `${v}%`, (v) => { renderer.lighting.ambientDarkness = v / 100; });

  const lightEnabledCb = root.getElementById('light-enabled');
  if (lightEnabledCb) lightEnabledCb.addEventListener('change', () => { renderer.lighting.enabled = lightEnabledCb.checked; });
  const lightEmissivesCb = root.getElementById('light-emissives');
  if (lightEmissivesCb) lightEmissivesCb.addEventListener('change', () => { renderer.lighting.includeEmissives = lightEmissivesCb.checked; });

  // Physics Sliders Tab bindings (Water Clumping + Droplet Soak)
  bindRange('slider-clumping', 'slider-clumping-val', (v) => `${v}%`, (v) => { world.waterClumping = v / 100; });
  bindRange('slider-soak', 'slider-soak-val', (v) => (v === 0 ? 'Off' : `${v} px`), (v) => { world.dropletSoakThreshold = v; });

  // Element Property Editor & Custom Element Creator Tab bindings
  const matSelectEl = root.getElementById('mat-select');
  const matNameEl = root.getElementById('mat-name');
  const matColorEl = root.getElementById('mat-color');
  const matStateEl = root.getElementById('mat-state');
  const matViscEl = root.getElementById('mat-visc');
  const matStickyEl = root.getElementById('mat-sticky');
  const matWeightEl = root.getElementById('mat-weight');
  const matDensityNote = root.getElementById('mat-density-note');
  const matHardEl = root.getElementById('mat-hard');
  const matEmissiveEl = root.getElementById('mat-emissive');
  const matFlammableEl = root.getElementById('mat-flammable');
  const matConductiveEl = root.getElementById('mat-conductive');
  const matTranslucentEl = root.getElementById('mat-translucent');
  const matApplyBtn = root.getElementById('mat-apply-btn');
  const matSlotsNote = root.getElementById('mat-slots-note');

  const EMISSIVE_LABELS = ['None', 'Faint', 'Med', 'Bright'];
  const formatViscLabel = (v) => {
    const tier = v <= 10 ? 'Watery' : v <= 28 ? 'Light' : v <= 52 ? 'Syrupy' : v <= 74 ? 'Gooey' : v <= 89 ? 'Thick' : 'Pitch';
    return `${v}% · ${tier}`;
  };
  bindRange('mat-visc', 'mat-visc-val', formatViscLabel);
  bindRange('mat-sticky', 'mat-sticky-val', (v) => (v <= 0 ? 'Off' : `${v}%`));
  bindRange(
    'mat-weight',
    'mat-weight-val',
    (v) => (v <= 0 ? `${(v / 100).toFixed(2)} gas` : `${(v / 100).toFixed(2)} g/cm³`),
    (v) => {
      if (!matDensityNote) return;
      if (v <= 0) {
        matDensityNote.textContent = 'Buoyant gas (lighter than air, rises upward)';
      } else {
        const gPerCup = Math.round(v * 2.36588);
        matDensityNote.textContent = `≈ ${gPerCup.toLocaleString()} g per US cup (Water = 1.00 g/cm³ · 237 g/cup)`;
      }
    }
  );
  bindRange('mat-hard', 'mat-hard-val', (v) => String(v));
  bindRange('mat-emissive', 'mat-emissive-val', (v) => EMISSIVE_LABELS[v] || String(v));

  function getSelectableElements() {
    const out = [];
    for (const id of ACTIVE_ELEMENT_IDS) {
      if (MAT_INFO[id]) out.push(MAT_INFO[id]);
    }
    for (const info of MAT_INFO) {
      if (info && info.custom) out.push(info);
    }
    return out;
  }

  function populateMaterialSelect(selectedVal = 'new') {
    if (!matSelectEl) return;
    matSelectEl.innerHTML = '';
    const optNew = document.createElement('option');
    optNew.value = 'new';
    optNew.textContent = '+ Create New Custom Element';
    matSelectEl.appendChild(optNew);
    for (const info of getSelectableElements()) {
      const opt = document.createElement('option');
      opt.value = String(info.id);
      opt.textContent = `${info.name}${info.custom ? ' (Custom)' : ''}`;
      matSelectEl.appendChild(opt);
    }
    matSelectEl.value = String(selectedVal);
    if (matSlotsNote) {
      const rem = getRemainingCustomSlots();
      matSlotsNote.textContent = `${rem} custom element ${rem === 1 ? 'slot' : 'slots'} available`;
    }
  }

  function loadMaterialIntoEditor() {
    if (!matSelectEl) return;
    const val = matSelectEl.value;
    if (val === 'new') {
      if (matNameEl) { matNameEl.disabled = false; matNameEl.value = 'Web Goo'; }
      if (matColorEl) matColorEl.value = '#a24eba';
      if (matStateEl) matStateEl.value = String(STATE.LIQUID);
      if (matViscEl) { matViscEl.value = '66'; matViscEl.dispatchEvent(new Event('input')); }
      if (matStickyEl) { matStickyEl.value = '85'; matStickyEl.dispatchEvent(new Event('input')); }
      if (matWeightEl) { matWeightEl.value = '112'; matWeightEl.dispatchEvent(new Event('input')); }
      if (matHardEl) { matHardEl.value = '0'; matHardEl.dispatchEvent(new Event('input')); }
      if (matEmissiveEl) { matEmissiveEl.value = '1'; matEmissiveEl.dispatchEvent(new Event('input')); }
      if (matFlammableEl) matFlammableEl.checked = false;
      if (matConductiveEl) matConductiveEl.checked = false;
      if (matTranslucentEl) matTranslucentEl.checked = true;
      if (matApplyBtn) matApplyBtn.textContent = 'Create & Equip Element';
      return;
    }
    const id = Number(val);
    const info = MAT_INFO[id];
    if (!info) return;
    if (matNameEl) { matNameEl.disabled = true; matNameEl.value = info.name; }
    if (matColorEl) {
      matColorEl.value = '#' + info.color.map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('');
    }
    if (matStateEl) matStateEl.value = String(info.state);
    const viscPct = info.state === STATE.LIQUID
      ? (MAT_VISCOSITY[id] || 0)
      : (info.state === STATE.POWDER ? Math.round(((8 - (MAT_FRICTION[id] || 8)) / 7) * 100) : 0);
    if (matViscEl) { matViscEl.value = String(Math.max(0, Math.min(100, viscPct))); matViscEl.dispatchEvent(new Event('input')); }
    if (matStickyEl) { matStickyEl.value = String(MAT_STICKY[id] || 0); matStickyEl.dispatchEvent(new Event('input')); }
    if (matWeightEl) { matWeightEl.value = String(Math.max(-50, Math.min(2500, info.density))); matWeightEl.dispatchEvent(new Event('input')); }
    if (matHardEl) { matHardEl.value = String(Math.min(12, info.hardness)); matHardEl.dispatchEvent(new Event('input')); }
    if (matEmissiveEl) { matEmissiveEl.value = String(info.emissive || 0); matEmissiveEl.dispatchEvent(new Event('input')); }
    if (matFlammableEl) matFlammableEl.checked = info.flammable > 0;
    if (matConductiveEl) matConductiveEl.checked = info.conductive > 0;
    if (matTranslucentEl) matTranslucentEl.checked = MAT_OPACITY[id] === 1;
    if (matApplyBtn) matApplyBtn.textContent = `Save ${info.name} Properties`;
  }

  if (matSelectEl) {
    populateMaterialSelect('new');
    loadMaterialIntoEditor();
    matSelectEl.addEventListener('change', loadMaterialIntoEditor);
  }

  if (matApplyBtn) {
    matApplyBtn.addEventListener('click', () => {
      const hex = (matColorEl?.value || '#9cc6e8').replace('#', '');
      const color = [
        parseInt(hex.slice(0, 2), 16) || 160,
        parseInt(hex.slice(2, 4), 16) || 190,
        parseInt(hex.slice(4, 6), 16) || 230,
      ];
      const spec = {
        name: matNameEl?.value || 'Custom',
        color,
        state: Number(matStateEl?.value ?? STATE.LIQUID),
        viscosity: Number(matViscEl?.value ?? 0),
        sticky: Number(matStickyEl?.value ?? 0),
        density: Number(matWeightEl?.value ?? 100),
        hardness: Number(matHardEl?.value ?? 1),
        emissive: Number(matEmissiveEl?.value ?? 0),
        flammable: Boolean(matFlammableEl?.checked),
        conductive: Boolean(matConductiveEl?.checked),
        translucent: Boolean(matTranslucentEl?.checked),
      };
      if (matSelectEl?.value === 'new') {
        const created = registerCustomMaterial(spec);
        if (!created) {
          showToast('All 8 custom element slots are full');
          return;
        }
        input.brushMat = created.id;
        buildBrushPalette();
        populateMaterialSelect(created.id);
        populateWandsmithSelects(created.id);
        loadMaterialIntoEditor();
        setLightTool(null);
        setLabOpen(false);
        setMode('brush');
        setBrushMenuOpen(true);
        showToast(`Created & equipped ${created.name} — click canvas to paint!`);
      } else {
        const id = Number(matSelectEl.value);
        const updated = updateMaterialProperties(id, spec);
        if (updated) {
          buildBrushPalette();
          populateWandsmithSelects();
          world.wakeAll();
          showToast(`Updated ${updated.name} properties live!`);
        }
      }
    });
  }

  // =========================================================================
  // WANDSMITH ("GUNSMITH FOR WANDS") CONTROLLER
  // =========================================================================
  const wsNameEl = root.getElementById('ws-name');
  const wsGemEl = root.getElementById('ws-gem');
  const wsChassisEl = root.getElementById('ws-chassis');
  const wsCoreEl = root.getElementById('ws-core');
  const wsTrailEl = root.getElementById('ws-trail');
  const wsImpactEl = root.getElementById('ws-impact');
  const wsSpeedEl = root.getElementById('ws-speed');
  const wsGravityEl = root.getElementById('ws-gravity');
  const wsRadiusEl = root.getElementById('ws-radius');
  const wsPelletsEl = root.getElementById('ws-pellets');
  const wsDelayEl = root.getElementById('ws-delay');
  const wsSpreadEl = root.getElementById('ws-spread');
  const wsTempEl = root.getElementById('ws-temporary');
  const wsAmmoRowEl = root.getElementById('ws-ammo-row');
  const wsAmmoEl = root.getElementById('ws-ammo');
  const wsAmmoValEl = root.getElementById('ws-ammo-val');
  const wsSummaryEl = root.getElementById('ws-summary');
  const wsForgeBtn = root.getElementById('ws-forge-btn');

  function bindWandBrokenHook(targetSim) {
    targetSim.onWandBroken = (brokenWand) => {
      renderWandSlots();
      showToast(`${brokenWand.name} broke (0 ammo left)!`);
    };
  }
  bindWandBrokenHook(sim);

  function syncWsTempUi() {
    const isTemp = Boolean(wsTempEl?.checked);
    if (wsAmmoEl) wsAmmoEl.disabled = !isTemp;
    if (wsAmmoRowEl) wsAmmoRowEl.style.opacity = isTemp ? '1' : '0.45';
    if (wsAmmoValEl) wsAmmoValEl.textContent = isTemp ? `${wsAmmoEl?.value || 12} shots` : 'Unlimited';
    updateWandsmithSummary();
  }

  function matHex(id) {
    const info = MAT_INFO[id];
    if (!info) return '#6eecff';
    return '#' + info.color.map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('');
  }

  function updateWandsmithSummary() {
    if (!wsSummaryEl) return;
    const chLabel = wsChassisEl?.options?.[wsChassisEl.selectedIndex]?.textContent?.split(' (')[0] || 'Orb';
    const coreInfo = MAT_INFO[Number(wsCoreEl?.value || MAT.STEAM)];
    const trailId = Number(wsTrailEl?.value || 0);
    const trailInfo = trailId > 0 ? MAT_INFO[trailId] : null;
    const impLabel = wsImpactEl?.options?.[wsImpactEl.selectedIndex]?.textContent?.split(' (')[0] || 'Burst';
    const pellets = Number(wsPelletsEl?.value || 1);
    const ammoTag = wsTempEl?.checked ? ` · ${wsAmmoEl?.value || 12} ammo (breaks)` : ' · Permanent';
    wsSummaryEl.textContent = `${chLabel}${pellets > 1 ? ` (${pellets}x)` : ''} · ${coreInfo?.name || 'Water'}${trailInfo ? ` + ${trailInfo.name}` : ''} · ${impLabel}${ammoTag}`;
  }

  function populateWandsmithSelects(preferredCore = null) {
    if (!wsCoreEl || !wsTrailEl) return;
    const prevCore = preferredCore !== null ? String(preferredCore) : (wsCoreEl.value || String(MAT.WATER));
    const prevTrail = wsTrailEl.value || '0';
    wsCoreEl.innerHTML = '';
    wsTrailEl.innerHTML = '';

    const optNone = document.createElement('option');
    optNone.value = '0';
    optNone.textContent = 'None';
    wsTrailEl.appendChild(optNone);

    for (const info of getSelectableElements()) {
      const label = `${info.name}${info.custom ? ' (Custom)' : ''}`;
      const o1 = document.createElement('option');
      o1.value = String(info.id);
      o1.textContent = label;
      wsCoreEl.appendChild(o1);

      const o2 = document.createElement('option');
      o2.value = String(info.id);
      o2.textContent = label;
      wsTrailEl.appendChild(o2);
    }

    wsCoreEl.value = prevCore;
    if (!wsCoreEl.value) wsCoreEl.value = String(MAT.WATER);
    wsTrailEl.value = prevTrail;
    if (!wsTrailEl.value) wsTrailEl.value = '0';
    updateWandsmithSummary();
  }

  bindRange('ws-speed', 'ws-speed-val', (v) => String(v), updateWandsmithSummary);
  bindRange('ws-gravity', 'ws-gravity-val', (v) => String(v), updateWandsmithSummary);
  bindRange('ws-radius', 'ws-radius-val', (v) => `${v} px`, updateWandsmithSummary);
  bindRange('ws-pellets', 'ws-pellets-val', (v) => `${v}x`, updateWandsmithSummary);
  bindRange('ws-delay', 'ws-delay-val', (v) => `${(v / 100).toFixed(2)}s`, updateWandsmithSummary);
  bindRange('ws-spread', 'ws-spread-val', (v) => `${v}°`, updateWandsmithSummary);
  if (wsAmmoEl) wsAmmoEl.addEventListener('input', syncWsTempUi);
  if (wsTempEl) wsTempEl.addEventListener('change', syncWsTempUi);

  const WS_CHASSIS_DEFAULTS = {
    bolt:    { speed: 460, gravity: 0,   radius: 4, pellets: 1, delay: 32, spread: 0 },
    orb:     { speed: 275, gravity: 200, radius: 5, pellets: 1, delay: 36, spread: 1 },
    stream:  { speed: 290, gravity: 0,   radius: 4, pellets: 1, delay: 28, spread: 1 },
    shotgun: { speed: 340, gravity: 85,  radius: 3, pellets: 3, delay: 42, spread: 10 },
    bouncer: { speed: 310, gravity: 280, radius: 5, pellets: 1, delay: 36, spread: 2 },
    cluster: { speed: 255, gravity: 240, radius: 5, pellets: 1, delay: 44, spread: 2 },
  };

  function applyWandsmithValues(cfg) {
    if (wsNameEl && cfg.name) wsNameEl.value = cfg.name;
    if (wsGemEl && cfg.gem) wsGemEl.value = cfg.gem;
    if (wsChassisEl && cfg.chassis) wsChassisEl.value = cfg.chassis;
    if (wsCoreEl && cfg.coreMat !== undefined) wsCoreEl.value = String(cfg.coreMat);
    if (wsTrailEl && cfg.trailMat !== undefined) wsTrailEl.value = String(cfg.trailMat);
    if (wsImpactEl && cfg.impactMod) wsImpactEl.value = cfg.impactMod;
    const setR = (el, val) => { if (el && val !== undefined) { el.value = String(val); el.dispatchEvent(new Event('input')); } };
    setR(wsSpeedEl, cfg.speed);
    setR(wsGravityEl, cfg.gravity);
    setR(wsRadiusEl, cfg.radius);
    setR(wsPelletsEl, cfg.pellets);
    setR(wsDelayEl, cfg.delay);
    setR(wsSpreadEl, cfg.spread);
    if (wsTempEl && cfg.temporary !== undefined) wsTempEl.checked = Boolean(cfg.temporary);
    if (wsAmmoEl && cfg.maxAmmo !== undefined) wsAmmoEl.value = String(cfg.maxAmmo);
    syncWsTempUi();
  }

  const WS_PRESETS = {
    storm: {
      name: 'Hydro Precision', gem: '#2e9bff', chassis: 'stream',
      coreMat: MAT.WATER, trailMat: 0, impactMod: 'splash',
      speed: 290, gravity: 0, radius: 4, pellets: 1, delay: 28, spread: 1,
    },
    magma: {
      name: 'Ember Lance', gem: '#ff8a24', chassis: 'stream',
      coreMat: MAT.FIRE, trailMat: 0, impactMod: 'ignite',
      speed: 320, gravity: 0, radius: 4, pellets: 1, delay: 32, spread: 1,
    },
    acidbore: {
      name: 'Acid Lancet', gem: '#7ae83e', chassis: 'stream',
      coreMat: MAT.ACID, trailMat: 0, impactMod: 'bore',
      speed: 280, gravity: 0, radius: 4, pellets: 1, delay: 38, spread: 1,
    },
    napalm: {
      name: 'Steam Cloud', gem: '#c4e6f5', chassis: 'stream',
      coreMat: MAT.STEAM, trailMat: 0, impactMod: 'splash',
      speed: 260, gravity: 0, radius: 5, pellets: 1, delay: 34, spread: 2,
    },
  };

  populateWandsmithSelects(MAT.WATER);
  applyWandsmithValues(WS_PRESETS.storm);

  if (wsChassisEl) {
    wsChassisEl.addEventListener('change', () => {
      const def = WS_CHASSIS_DEFAULTS[wsChassisEl.value];
      if (def) applyWandsmithValues(def);
    });
  }
  if (wsCoreEl) {
    wsCoreEl.addEventListener('change', () => {
      const id = Number(wsCoreEl.value);
      if (wsGemEl) wsGemEl.value = matHex(id);
      updateWandsmithSummary();
    });
  }
  if (wsTrailEl) wsTrailEl.addEventListener('change', updateWandsmithSummary);
  if (wsImpactEl) wsImpactEl.addEventListener('change', updateWandsmithSummary);

  for (const btn of root.querySelectorAll('.ws-preset')) {
    btn.addEventListener('click', () => {
      const preset = WS_PRESETS[btn.dataset.preset];
      if (preset) applyWandsmithValues(preset);
    });
  }

  if (wsForgeBtn) {
    wsForgeBtn.addEventListener('click', () => {
      const coreMat = Number(wsCoreEl?.value || MAT.WATER);
      const trailMat = Number(wsTrailEl?.value || 0);
      const coreInfo = MAT_INFO[coreMat];
      const trailInfo = trailMat > 0 ? MAT_INFO[trailMat] : null;
      const chassis = wsChassisEl?.value || 'orb';
      const temporary = Boolean(wsTempEl?.checked);
      const maxAmmo = temporary ? Number(wsAmmoEl?.value || 12) : null;
      const customWand = createCustomGunsmithWand({
        name: wsNameEl?.value || `${coreInfo?.name || 'Arcane'} Wand`,
        gem: wsGemEl?.value || matHex(coreMat),
        color: wsGemEl?.value || matHex(coreMat),
        chassis,
        coreMat,
        coreName: coreInfo?.name || `Element #${coreMat}`,
        trailMat,
        trailName: trailInfo?.name || null,
        impactMod: wsImpactEl?.value || 'splash',
        speed: Number(wsSpeedEl?.value || 280),
        gravity: Number(wsGravityEl?.value || 180),
        radius: Number(wsRadiusEl?.value || 6),
        pellets: Number(wsPelletsEl?.value || 1),
        castDelay: Number(wsDelayEl?.value || 16) / 100,
        spreadDeg: Number(wsSpreadEl?.value || 3),
        bounces: chassis === 'bouncer' ? 4 : (chassis === 'cluster' ? 1 : 0),
        temporary,
        maxAmmo,
      });
      if (sim.wizard.wands.length < 6) {
        sim.wizard.wands.push(customWand);
        sim.wizard.activeWandIdx = sim.wizard.wands.length - 1;
      } else {
        sim.wizard.wands[sim.wizard.activeWandIdx] = customWand;
      }
      setLightTool(null);
      setLabOpen(false);
      setMode('play');
      renderWandSlots();
      showToast(`Forged ${customWand.name}${temporary ? ` (${maxAmmo} ammo)` : ''} — left-click to fire!`);
    });
  }

  if (modePlayBtn) modePlayBtn.addEventListener('click', () => { setLightTool(null); setMode('play'); setMenuOpen(false); });
  if (modeBrushBtn) {
    modeBrushBtn.addEventListener('click', () => {
      setLightTool(null);
      const willOpen = brushDrawerEl ? brushDrawerEl.hidden : true;
      setBrushMenuOpen(willOpen);
      if (willOpen) setMode('brush');
    });
  }
  if (brushCloseBtn) brushCloseBtn.addEventListener('click', () => setBrushMenuOpen(false));
  if (brushCastBtn) brushCastBtn.addEventListener('click', () => { setLightTool(null); setMode('play'); showToast('Switched to Cast Wands'); });
  if (menuBrushBtn) menuBrushBtn.addEventListener('click', () => { setLightTool(null); setMenuOpen(false); setMode('brush'); setBrushMenuOpen(true); });
  if (brushSizeInput) brushSizeInput.addEventListener('input', () => { input.brushSize = Number(brushSizeInput.value); });
  if (chunkToggleBtn) {
    chunkToggleBtn.addEventListener('click', () => {
      renderer.showChunks = !renderer.showChunks;
      chunkToggleBtn.dataset.active = String(renderer.showChunks);
    });
  }
  if (mapToggleBtn) {
    mapToggleBtn.addEventListener('click', () => {
      renderer.showMinimap = !renderer.showMinimap;
      mapToggleBtn.dataset.active = String(renderer.showMinimap);
    });
  }
  if (forgeWandBtn) {
    forgeWandBtn.addEventListener('click', () => {
      setLightTool(null);
      setLabOpen(true, 'wandsmith');
    });
  }
  if (inspectWandBtn) inspectWandBtn.addEventListener('click', openWandInspector);
  if (wandDialogClose) wandDialogClose.addEventListener('click', () => wandDialog.close());

  function rebuildWorld(newSeed = false) {
    if (newSeed) worldSeed = (worldSeed + 97 + Math.floor(Math.random() * 13)) % 99999;
    layout = generateCavern(world, worldSeed);
    sim = new GameSimulation(
      world,
      layout,
      createStarterWands(),
      (tier = 1) => generateProceduralWand(Math.random, tier),
      metrics.viewW,
      metrics.viewH
    );
    bindWandBrokenHook(sim);
    spawnRivalInArena();
    seedStarterLight();
    if (window.__ARCANE_SAND__) window.__ARCANE_SAND__.sim = sim;
    renderWandSlots();
    setMenuOpen(false);
    showToast(`World #${worldSeed} · ${layout.roomCount} Open PvP Caverns`);
  }

  if (resetWorldBtn) resetWorldBtn.addEventListener('click', () => rebuildWorld(true));

  window.addEventListener('themechange', () => {
    renderer.syncTheme();
    renderer.render(sim, input);
  });

  let paused = false;
  let rafId = 0;
  let lastTs = 0;
  let fpsSmooth = 60;
  let hudAccum = 0;
  let simAccum = 0;
  const FIXED_DT = 1 / 60;

  function setPaused(next) {
    if (paused === next) return;
    paused = next;
    if (!paused) {
      lastTs = performance.now();
      simAccum = 0;
      rafId = requestAnimationFrame(loop);
    } else {
      cancelAnimationFrame(rafId);
    }
  }

  document.addEventListener('visibilitychange', () => setPaused(document.hidden));

  function loop(ts) {
    if (paused) return;
    const rawDt = lastTs ? (ts - lastTs) / 1000 : FIXED_DT;
    lastTs = ts;
    const clampedDt = Math.min(0.05, Math.max(0.001, rawDt));
    simAccum += clampedDt;

    let subSteps = 0;
    while (simAccum >= FIXED_DT && subSteps < 3) {
      syncMouseWorld();
      if (input.painting) {
        applyBrushStroke();
        brushVx *= 0.82;
        brushVy *= 0.82;
      }
      const rx0 = sim.camX - 48;
      const ry0 = sim.camY - 48;
      const rx1 = sim.camX + sim.viewW + 48;
      const ry1 = sim.camY + sim.viewH + 48;
      const wasmState = window.__arcaneWasm;
      if (wasmState && wasmState.active && wasmState.simEnabled && wasmState.core) {
        wasmState.core.stepRegion(world, rx0, ry0, rx1, ry1);
      } else {
        world.step(rx0, ry0, rx1, ry1);
      }
      const rival = rivalEnabled ? sim.wizardById.get('rival') : null;
      if (rival) {
        const rivalInput = rivalAI.update(FIXED_DT, rival, sim.wizard, world);
        sim.step(FIXED_DT, { player: input, rival: rivalInput });
      } else {
        sim.step(FIXED_DT, input);
      }
      simAccum -= FIXED_DT;
      subSteps++;
    }
    syncMouseWorld();
    renderer.render(sim, input);

    fpsSmooth = fpsSmooth * 0.9 + (1 / Math.max(0.001, rawDt)) * 0.1;
    hudAccum += clampedDt;
    if (hudAccum >= 0.08) {
      hudAccum = 0;
      hpFillEl.style.width = `${Math.max(0, sim.wizard.hp)}%`;
      hpTextEl.textContent = sim.wizard.dead
        ? `${sim.wizard.respawnTimer.toFixed(1)}s`
        : `${Math.round(sim.wizard.hp)}`;
      levFillEl.style.width = `${Math.max(0, sim.wizard.levitation)}%`;
      updateWandBars();
      updateCoatingsHud();

      const px = Math.floor(input.mouseWorldX);
      const py = Math.floor(input.mouseWorldY);
      const cellMat = world.getCell(px, py);
      const cellInfo = MAT_INFO[cellMat];
      const ch = world.inBounds(px, py) ? world.charge[world.idx(px, py)] : 0;
      hoverProbeEl.textContent = `${cellInfo ? cellInfo.name : 'Air'}${ch >= 8 ? ' (Electrified)' : ''} · (${px}, ${py})`;
      hudStatsEl.textContent = `${Math.round(fpsSmooth)} FPS · ${world.activeChunkCount}/${world.chunkCount} chunks`;
      if (biomeChipEl) {
        biomeChipEl.textContent = getBiomeName(sim.wizard.x, sim.wizard.y, WORLD_W, WORLD_H);
      }
      if (touchEquipBtn) {
        const near = sim.getNearestPickup();
        touchEquipBtn.dataset.ready = near ? 'true' : 'false';
        touchEquipBtn.textContent = near ? `Equip: ${near.wand.name}` : 'Equip Wand';
      }
    }

    rafId = requestAnimationFrame(loop);
  }

  buildBrushPalette();
  renderWandSlots();

  // Element Flow JSON Single Source of Truth (auto-loads ./data/elements.json or local override)
  const flowStatusNote = root.getElementById('flow-status-note');
  const flowFileInput = root.getElementById('flow-file-input');
  const flowResetBtn = root.getElementById('flow-reset-btn');

  function updateFlowStatus(res) {
    if (!flowStatusNote) return;
    if (!res || !res.ok) {
      flowStatusNote.textContent = res?.errors?.[0]
        ? `Flowchart error: ${res.errors[0]}`
        : 'Flowchart: using built-in defaults';
      return;
    }
    const warnText = res.warnings?.length ? ` · ${res.warnings.length} warn` : '';
    const srcText = res.source === 'local-override' ? ' [local override]' : '';
    flowStatusNote.textContent = `${res.boardName}: ${res.elementCount} elements, ${res.reactionCount} reactions${warnText}${srcText}`;
  }

  loadElementFlow('./data/elements.json').then((res) => {
    if (res && res.ok) {
      buildBrushPalette();
      if (typeof populateMatSelect === 'function') populateMatSelect();
    }
    updateFlowStatus(res);
  });

  if (flowFileInput) {
    flowFileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          const res = applyElementFlow(parsed);
          if (res.ok) {
            saveElementFlowOverride(parsed);
            buildBrushPalette();
            if (typeof populateMatSelect === 'function') populateMatSelect();
            showToast(`Loaded "${res.boardName}" (${res.elementCount} elements)`);
          } else {
            showToast(`Flowchart invalid: ${res.errors[0] || 'check console'}`);
          }
          updateFlowStatus({ ...res, source: res.ok ? 'local-override' : undefined });
        } catch {
          showToast('Invalid JSON file');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });
  }

  if (flowResetBtn) {
    flowResetBtn.addEventListener('click', async () => {
      clearElementFlowOverride();
      const res = await loadElementFlow('./data/elements.json');
      if (res && res.ok) {
        buildBrushPalette();
        if (typeof populateMatSelect === 'function') populateMatSelect();
        showToast('Reloaded repo data/elements.json');
      }
      updateFlowStatus(res);
    });
  }

  lastTs = performance.now();
  rafId = requestAnimationFrame(loop);

  window.__ARCANE_SAND__ = { world, sim, renderer, input, MAT, handleViewportResize };
}

if (typeof document !== 'undefined' && document.getElementById('sim-canvas')) {
  bootArcaneSandApp(document);
}
