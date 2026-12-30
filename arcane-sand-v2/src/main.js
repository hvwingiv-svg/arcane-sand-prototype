import { buildRegistry } from './registry.js';
import { SandWorld } from './world.js';
import { PaletteRenderer } from './renderer.js';
import { SingleSpellSystem } from './spell.js';

const SIM_W = 480;
const SIM_H = 270;

function seedStarterBasin(world) {
  const { slugToId } = world.registry;
  const stone = slugToId.stone;
  const water = slugToId.water;
  const sand = slugToId.sand;

  world.clear();
  // Clean muted cavern basin for immediate Phase 0-2 testing
  for (let x = 80; x <= 400; x++) {
    for (let y = 225; y <= 236; y++) world.setCell(x, y, stone);
  }
  for (let y = 178; y <= 236; y++) {
    for (let x = 80; x <= 92; x++) world.setCell(x, y, stone);
    for (let x = 388; x <= 400; x++) world.setCell(x, y, stone);
  }
  // Right-side sand shelf
  for (let x = 250; x <= 345; x++) {
    for (let y = 152; y <= 159; y++) world.setCell(x, y, stone);
  }
  for (let y = 128; y <= 151; y++) {
    for (let x = 266; x <= 328; x++) {
      if (((x + y) & 1) === 0) world.setCell(x, y, sand);
    }
  }
  // Shallow calm water pool on left side
  for (let y = 204; y <= 224; y++) {
    for (let x = 93; x <= 235; x++) world.setCell(x, y, water);
  }
}

async function boot() {
  const canvas = document.getElementById('sim-canvas');
  const brushList = document.getElementById('brush-list');
  const brushSizeInput = document.getElementById('brush-size');
  const btnPause = document.getElementById('btn-pause');
  const btnReset = document.getElementById('btn-reset');
  const btnModeCast = document.getElementById('btn-mode-cast');
  const btnSpellToggle = document.getElementById('btn-spell-toggle');
  const btnThermal = document.getElementById('btn-thermal');
  const btnChunks = document.getElementById('btn-chunks');
  const flowInput = document.getElementById('flow-json-input');
  const statsEl = document.getElementById('stats');
  const boardEl = document.getElementById('board-name');

  const [elementsDoc, paletteDoc] = await Promise.all([
    fetch('./data/elements.json').then((r) => r.json()),
    fetch('./data/palette.json').then((r) => r.json()),
  ]);

  let registry = buildRegistry(elementsDoc);
  let world = new SandWorld(SIM_W, SIM_H, registry);
  let palette = paletteDoc;
  let renderer = new PaletteRenderer(canvas, world, palette);
  let spells = new SingleSpellSystem(world);

  seedStarterBasin(world);

  let selectedId = registry.slugToId.water ?? 1;
  let brushRadius = Number(brushSizeInput.value) || 8;
  let castMode = false;
  let paused = false;
  let painting = false;
  let fpsSmooth = 60;
  let lastTs = performance.now();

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
    const x = Math.floor(((e.clientX - r.left - offX) / Math.max(1, drawW)) * SIM_W);
    const y = Math.floor(((e.clientY - r.top - offY) / Math.max(1, drawH)) * SIM_H);
    return { x, y };
  }

  let pointerSimX = SIM_W * 0.65;
  let pointerSimY = SIM_H * 0.65;

  canvas.addEventListener('pointerdown', (e) => {
    painting = true;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    const { x, y } = canvasToSim(e);
    pointerSimX = x;
    pointerSimY = y;
    if (castMode && e.button !== 2) {
      spells.aimAt(x, y);
      spells.tryCast(1.0);
    } else {
      world.paintDisc(x, y, brushRadius, e.button === 2 ? 0 : selectedId);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const { x, y } = canvasToSim(e);
    pointerSimX = x;
    pointerSimY = y;
    if (castMode) spells.aimAt(x, y);
    if (!painting) return;
    if (castMode && e.buttons !== 2) {
      spells.tryCast(1.0);
    } else {
      world.paintDisc(x, y, brushRadius, e.buttons === 2 ? 0 : selectedId);
    }
  });
  const stopPaint = () => { painting = false; };
  canvas.addEventListener('pointerup', stopPaint);
  canvas.addEventListener('pointercancel', stopPaint);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  brushSizeInput.addEventListener('input', () => {
    brushRadius = Number(brushSizeInput.value) || 8;
  });

  if (btnModeCast) {
    btnModeCast.addEventListener('click', () => {
      castMode = !castMode;
      btnModeCast.dataset.active = String(castMode);
      btnModeCast.setAttribute('aria-pressed', String(castMode));
      btnModeCast.textContent = castMode ? 'Cast: ON' : 'Cast';
      if (btnSpellToggle) btnSpellToggle.hidden = !castMode;
    });
  }
  if (btnSpellToggle) {
    btnSpellToggle.addEventListener('click', () => {
      const next = spells.activeSpellId === 'water_jet' ? 'fire_bolt' : 'water_jet';
      spells.setSpell(next);
      btnSpellToggle.textContent = spells.getActiveSpell().name;
    });
  }

  btnPause.addEventListener('click', () => {
    paused = !paused;
    btnPause.textContent = paused ? 'Play' : 'Pause';
    btnPause.dataset.active = String(paused);
  });

  btnReset.addEventListener('click', () => {
    spells.particles.length = 0;
    seedStarterBasin(world);
  });

  btnThermal.addEventListener('click', () => {
    renderer.showThermal = !renderer.showThermal;
    btnThermal.dataset.active = String(renderer.showThermal);
  });

  btnChunks.addEventListener('click', () => {
    renderer.showChunks = !renderer.showChunks;
    btnChunks.dataset.active = String(renderer.showChunks);
  });

  flowInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const doc = JSON.parse(String(reader.result));
        registry = buildRegistry(doc);
        world = new SandWorld(SIM_W, SIM_H, registry);
        renderer = new PaletteRenderer(canvas, world, palette);
        spells = new SingleSpellSystem(world);
        selectedId = registry.slugToId.water ?? 1;
        seedStarterBasin(world);
        buildBrushUI();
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

    if (!paused) {
      if (painting && castMode) {
        spells.aimAt(pointerSimX, pointerSimY);
        spells.tryCast(1.0);
      }
      spells.step(dt);
      world.step();
    }
    renderer.render(spells, castMode);
    statsEl.textContent = `${Math.round(fpsSmooth)} FPS · ${world.activeChunkCount}/${world.chunkCount} chunks`;
    requestAnimationFrame(loop);
  }

  window.__ARCANE_V2__ = { world, renderer, spells, getRegistry: () => registry };
  requestAnimationFrame(loop);
}

boot();
