// Interactive "Edit UI" mode: free drag-to-move & corner/edge resize transform tools
// for HUD cards, drawers, wand hotbar, and touch controls, persisted in localStorage.

const STORAGE_KEY = 'arcane-sand-ui-layout-v1';

const EDITABLE_SPECS = [
  { id: 'vitals', selector: '.vital-card', label: 'Vitals', mode: 'scale', minScale: 0.55, maxScale: 2.2 },
  { id: 'biome', selector: '#biome-chip', label: 'Biome', mode: 'scale', minScale: 0.55, maxScale: 2.0 },
  { id: 'probe-stack', selector: '.probe-stack', label: 'FPS / Probe', mode: 'scale', minScale: 0.6, maxScale: 2.0 },
  { id: 'wand-slots', selector: '#wand-slots', label: 'Wand Bar', mode: 'scale-or-box', minScale: 0.55, maxScale: 2.0, minW: 120, minH: 34 },
  { id: 'brush-drawer', selector: '#brush-drawer', label: 'Brush', mode: 'box', minW: 140, minH: 110 },
  { id: 'ingame-menu', selector: '#ingame-menu', label: 'Menu', mode: 'box', minW: 180, minH: 140 },
  { id: 'beta-lab', selector: '#beta-lab-drawer', label: 'Beta Lab', mode: 'box', minW: 200, minH: 150 },
  { id: 'touch-stick', selector: '#touch-stick', label: 'Joystick', mode: 'scale', minScale: 0.5, maxScale: 2.4 },
  { id: 'touch-aim-stick', selector: '#touch-aim-stick', label: 'Aim Stick', mode: 'scale', minScale: 0.5, maxScale: 2.4 },
  { id: 'touch-actions', selector: '.touch-actions', label: 'Fly / Cast', mode: 'scale', minScale: 0.5, maxScale: 2.4 },
  { id: 'touch-equip', selector: '#touch-equip', label: 'Equip', mode: 'scale', minScale: 0.55, maxScale: 2.2 },
];

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function loadLayout() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveLayout(layout) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Ignore storage quota errors
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function initUiEditor(stage, { onToggleChange } = {}) {
  const toggleBtn = stage.querySelector('#toggle-ui-edit');
  const toolbar = stage.querySelector('#ui-edit-toolbar');
  const doneBtn = stage.querySelector('#ui-edit-done');
  const resetBtn = stage.querySelector('#ui-edit-reset');
  const touchPreviewBtn = stage.querySelector('#ui-edit-touch-preview');
  const hiddenBtn = stage.querySelector('#ui-edit-hidden-btn');
  const removedTray = stage.querySelector('#ui-edit-removed-tray');
  const touchDeck = stage.querySelector('#touch-deck');
  const layer = stage.querySelector('#ui-edit-overlay');

  if (!toggleBtn || !layer || !toolbar) {
    return { isEditing: () => false, setEditing: () => {}, refresh: () => {} };
  }

  let editing = false;
  let forcedTouchPreview = false;
  let layout = loadLayout();
  let activeDrag = null;
  let rafId = 0;

  const entries = EDITABLE_SPECS.map((spec) => ({
    spec,
    el: stage.querySelector(spec.selector),
    box: null,
  })).filter((e) => e.el);

  function applyEntryLayout(entry) {
    const { spec, el } = entry;
    const saved = layout[spec.id];
    if (saved && saved.removed) {
      el.dataset.uiRemoved = 'true';
      return;
    }
    delete el.dataset.uiRemoved;

    if (!saved || (saved.x === undefined && saved.y === undefined && saved.scale === undefined && saved.w === undefined && saved.h === undefined)) {
      el.style.position = '';
      el.style.left = '';
      el.style.top = '';
      el.style.right = '';
      el.style.bottom = '';
      el.style.width = '';
      el.style.height = '';
      el.style.maxWidth = '';
      el.style.maxHeight = '';
      el.style.margin = '';
      el.style.transform = '';
      el.style.transformOrigin = '';
      el.style.zIndex = '';
      return;
    }

    const stageRect = stage.getBoundingClientRect();
    el.style.position = 'fixed';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.margin = '0';

    if (typeof saved.scale === 'number' && saved.scale !== 1) {
      el.style.transformOrigin = 'top left';
      el.style.transform = `scale(${saved.scale.toFixed(3)})`;
    } else {
      el.style.transform = '';
      el.style.transformOrigin = '';
    }

    if (typeof saved.w === 'number') {
      el.style.width = `${Math.round(saved.w)}px`;
      el.style.maxWidth = 'none';
    }
    if (typeof saved.h === 'number') {
      el.style.height = `${Math.round(saved.h)}px`;
      el.style.maxHeight = 'none';
    }

    const maxX = Math.max(0, stageRect.width - 28);
    const maxY = Math.max(0, stageRect.height - 24);
    const x = clamp(saved.x ?? 8, 0, maxX);
    const y = clamp(saved.y ?? 8, 0, maxY);
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;

    // Keep moved HUD cards above canvas & touch overlay
    if (spec.id === 'vitals' || spec.id === 'biome' || spec.id === 'probe-stack' || spec.id === 'wand-slots') {
      el.style.zIndex = '20';
    }
  }

  function applyAllLayouts() {
    for (const entry of entries) applyEntryLayout(entry);
  }

  function isElementVisible(el) {
    if (!el || el.hidden) return false;
    // Check ancestors for hidden (e.g., #touch-deck)
    let cur = el;
    while (cur && cur !== stage) {
      if (cur.hidden) return false;
      const cs = getComputedStyle(cur);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      cur = cur.parentElement;
    }
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }

  function syncOverlayBox(entry) {
    if (!entry.box) return;
    if (!editing || !isElementVisible(entry.el)) {
      entry.box.hidden = true;
      return;
    }
    const stageRect = stage.getBoundingClientRect();
    const r = entry.el.getBoundingClientRect();
    entry.box.hidden = false;
    entry.box.style.left = `${r.left}px`;
    entry.box.style.top = `${r.top}px`;
    entry.box.style.width = `${r.width}px`;
    entry.box.style.height = `${r.height}px`;

    const nearTop = r.top < 30;
    const nearBottom = stageRect.height - r.bottom < 30;
    entry.box.dataset.nearTop = String(nearTop && !nearBottom);
    entry.box.dataset.nearBoth = String(nearTop && nearBottom);
  }

  function syncAllOverlays() {
    for (const entry of entries) syncOverlayBox(entry);
  }

  function scheduleSync() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      syncAllOverlays();
    });
  }

  function ensureSavedOrigin(entry) {
    const { spec, el } = entry;
    const r = el.getBoundingClientRect();
    const existing = layout[spec.id] || {};
    const curScale = typeof existing.scale === 'number' ? existing.scale : 1;
    const baseW = r.width / curScale;
    const baseH = r.height / curScale;
    layout[spec.id] = {
      x: r.left,
      y: r.top,
      scale: curScale,
      ...(spec.mode === 'box' || (spec.mode === 'scale-or-box' && typeof existing.w === 'number')
        ? { w: existing.w ?? r.width, h: existing.h ?? r.height }
        : {}),
    };
    return { r, curScale, baseW, baseH };
  }

  function startTransform(e, entry, handle) {
    if (!editing) return;
    e.preventDefault();
    e.stopPropagation();

    const origin = ensureSavedOrigin(entry);
    const saved = layout[entry.spec.id];
    applyEntryLayout(entry);

    activeDrag = {
      pointerId: e.pointerId,
      entry,
      handle, // 'move' or one of HANDLES
      startX: e.clientX,
      startY: e.clientY,
      origLeft: saved.x,
      origTop: saved.y,
      origRectW: origin.r.width,
      origRectH: origin.r.height,
      origScale: origin.curScale,
      baseW: origin.baseW,
      baseH: origin.baseH,
      origW: saved.w ?? origin.r.width,
      origH: saved.h ?? origin.r.height,
    };

    entry.box.dataset.active = 'true';
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on synthetic events
    }
  }

  function onPointerMove(e) {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    e.preventDefault();
    const d = activeDrag;
    const { spec } = d.entry;
    const stageRect = stage.getBoundingClientRect();
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const cur = layout[spec.id];

    if (d.handle === 'move') {
      const maxX = Math.max(0, stageRect.width - Math.min(d.origRectW, 40));
      const maxY = Math.max(0, stageRect.height - Math.min(d.origRectH, 32));
      cur.x = clamp(d.origLeft + dx, 0, maxX);
      cur.y = clamp(d.origTop + dy, 0, maxY);
    } else if (spec.mode === 'box') {
      const minW = spec.minW ?? 100;
      const minH = spec.minH ?? 80;
      let newX = d.origLeft;
      let newY = d.origTop;
      let newW = d.origW;
      let newH = d.origH;

      if (d.handle.includes('e')) newW = clamp(d.origW + dx, minW, stageRect.width - d.origLeft);
      if (d.handle.includes('s')) newH = clamp(d.origH + dy, minH, stageRect.height - d.origTop);
      if (d.handle.includes('w')) {
        const right = d.origLeft + d.origW;
        newW = clamp(d.origW - dx, minW, right);
        newX = right - newW;
      }
      if (d.handle.includes('n')) {
        const bottom = d.origTop + d.origH;
        newH = clamp(d.origH - dy, minH, bottom);
        newY = bottom - newH;
      }
      cur.x = newX;
      cur.y = newY;
      cur.w = newW;
      cur.h = newH;
    } else {
      // Scale-based proportional resize for crisp bars, buttons, chips, joystick, wand bar
      const minS = spec.minScale ?? 0.5;
      const maxS = spec.maxScale ?? 2.4;
      const anchorRight = d.handle.includes('w');
      const anchorBottom = d.handle.includes('n');

      const signedDx = anchorRight ? -dx : dx;
      const signedDy = anchorBottom ? -dy : dy;

      let scaleFactor = 1;
      if (d.handle === 'e' || d.handle === 'w') {
        scaleFactor = (d.origRectW + signedDx) / Math.max(20, d.origRectW);
      } else if (d.handle === 'n' || d.handle === 's') {
        scaleFactor = (d.origRectH + signedDy) / Math.max(20, d.origRectH);
      } else {
        const fx = (d.origRectW + signedDx) / Math.max(20, d.origRectW);
        const fy = (d.origRectH + signedDy) / Math.max(20, d.origRectH);
        scaleFactor = (fx + fy) * 0.5;
      }

      const nextScale = clamp(d.origScale * scaleFactor, minS, maxS);
      const nextW = d.baseW * nextScale;
      const nextH = d.baseH * nextScale;

      cur.scale = nextScale;
      if (anchorRight) cur.x = clamp(d.origLeft + (d.origRectW - nextW), 0, stageRect.width - 28);
      if (anchorBottom) cur.y = clamp(d.origTop + (d.origRectH - nextH), 0, stageRect.height - 24);
    }

    applyEntryLayout(d.entry);
    syncOverlayBox(d.entry);
  }

  function onPointerUp(e) {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    activeDrag.entry.box.dataset.active = 'false';
    activeDrag = null;
    saveLayout(layout);
  }

  // Build transform box + handles for each editable widget
  for (const entry of entries) {
    const box = document.createElement('div');
    box.className = 'ui-edit-box';
    box.dataset.uiTarget = entry.spec.id;
    box.dataset.active = 'false';
    box.hidden = true;

    const tag = document.createElement('span');
    tag.className = 'ui-edit-tag';
    tag.textContent = entry.spec.label;
    box.appendChild(tag);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'ui-edit-remove';
    removeBtn.textContent = '×';
    removeBtn.title = `Remove ${entry.spec.label}`;
    removeBtn.setAttribute('aria-label', `Remove ${entry.spec.label}`);
    removeBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    removeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      removeEntry(entry);
    });
    box.appendChild(removeBtn);

    box.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ui-edit-handle') || e.target.closest('.ui-edit-remove')) return;
      startTransform(e, entry, 'move');
    });

    for (const h of HANDLES) {
      const handleEl = document.createElement('div');
      handleEl.className = `ui-edit-handle h-${h}`;
      handleEl.dataset.handle = h;
      handleEl.title = `Resize ${entry.spec.label}`;
      handleEl.addEventListener('pointerdown', (e) => startTransform(e, entry, h));
      box.appendChild(handleEl);
    }

    layer.appendChild(box);
    entry.box = box;
  }

  function renderRemovedTray() {
    if (!hiddenBtn || !removedTray) return;
    const removed = entries.filter((e) => layout[e.spec.id] && layout[e.spec.id].removed);
    hiddenBtn.textContent = `Hidden (${removed.length})`;
    hiddenBtn.hidden = removed.length === 0;
    if (removed.length === 0) {
      removedTray.hidden = true;
      hiddenBtn.dataset.active = 'false';
      removedTray.innerHTML = '';
      return;
    }
    removedTray.innerHTML = '';
    for (const entry of removed) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-btn';
      btn.textContent = `+ ${entry.spec.label}`;
      btn.title = `Restore ${entry.spec.label}`;
      btn.addEventListener('click', () => restoreEntry(entry));
      removedTray.appendChild(btn);
    }
  }

  function removeEntry(entry) {
    const existing = layout[entry.spec.id] || {};
    layout[entry.spec.id] = { ...existing, removed: true };
    saveLayout(layout);
    applyEntryLayout(entry);
    if (entry.box) {
      entry.box.hidden = true;
      entry.box.dataset.active = 'false';
    }
    renderRemovedTray();
  }

  function restoreEntry(entry) {
    if (layout[entry.spec.id]) {
      delete layout[entry.spec.id].removed;
    }
    saveLayout(layout);
    applyEntryLayout(entry);
    renderRemovedTray();
    scheduleSync();
  }

  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('resize', () => {
    applyAllLayouts();
    if (editing) scheduleSync();
  });
  window.addEventListener('orientationchange', () => {
    setTimeout(() => {
      applyAllLayouts();
      if (editing) scheduleSync();
    }, 120);
  });

  if (typeof MutationObserver === 'function') {
    const obs = new MutationObserver(() => {
      if (editing) scheduleSync();
    });
    for (const entry of entries) {
      obs.observe(entry.el, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    }
    if (touchDeck) {
      obs.observe(touchDeck, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    }
  }

  function setEditing(next) {
    editing = !!next;
    stage.classList.toggle('ui-edit-mode', editing);
    toggleBtn.dataset.active = String(editing);
    toggleBtn.setAttribute('aria-pressed', String(editing));
    toolbar.hidden = !editing;
    layer.hidden = !editing;
    if (removedTray) removedTray.hidden = true;
    if (hiddenBtn) hiddenBtn.dataset.active = 'false';

    if (!editing && forcedTouchPreview && touchDeck) {
      touchDeck.hidden = true;
      forcedTouchPreview = false;
      if (touchPreviewBtn) touchPreviewBtn.dataset.active = 'false';
    }

    if (editing) {
      applyAllLayouts();
      renderRemovedTray();
      scheduleSync();
    } else {
      activeDrag = null;
      for (const entry of entries) {
        if (entry.box) {
          entry.box.hidden = true;
          entry.box.dataset.active = 'false';
        }
      }
    }

    if (typeof onToggleChange === 'function') onToggleChange(editing);
  }

  function resetLayout() {
    layout = {};
    saveLayout(layout);
    applyAllLayouts();
    renderRemovedTray();
    if (editing) scheduleSync();
  }

  toggleBtn.addEventListener('click', () => setEditing(!editing));
  if (doneBtn) doneBtn.addEventListener('click', () => setEditing(false));
  if (resetBtn) resetBtn.addEventListener('click', resetLayout);
  if (hiddenBtn && removedTray) {
    hiddenBtn.addEventListener('click', () => {
      renderRemovedTray();
      const opening = removedTray.hidden;
      removedTray.hidden = !opening;
      hiddenBtn.dataset.active = String(opening);
    });
  }
  if (touchPreviewBtn && touchDeck) {
    touchPreviewBtn.addEventListener('click', () => {
      if (touchDeck.hidden) {
        touchDeck.hidden = false;
        forcedTouchPreview = true;
        touchPreviewBtn.dataset.active = 'true';
      } else {
        touchDeck.hidden = true;
        forcedTouchPreview = false;
        touchPreviewBtn.dataset.active = 'false';
      }
      scheduleSync();
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && editing) {
      setEditing(false);
    }
  });

  // Apply persisted custom positions, sizes & removed elements on startup
  applyAllLayouts();
  renderRemovedTray();

  return {
    isEditing: () => editing,
    setEditing,
    resetLayout,
    refresh: scheduleSync,
  };
}
