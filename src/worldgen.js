/**
 * Symmetric Branching Noita-Style World Generator (1792x1792 · 32 Simulated Elements).
 *
 * Key properties:
 * 1. Equal exploration radius in ALL 4 directions (UP, DOWN, LEFT, RIGHT) from the
 *    Central Nexus Sanctuary at (W/2, H/2).
 * 2. True seed-driven procedural topology: randomized branching 7x7 cavern graph
 *    with vertical chimneys, horizontal galleries, diagonal bypass tunnels, loops,
 *    and distinct room shapes so every seed produces a genuinely new map layout.
 * 3. Depth-based material hardness progression (inspired by Noita):
 *    - Sky Crown & Upper Highlands (UP): brittle Glass, Ice, Wood, Dirt, Moss, Stone, Crystal (H=1..3)
 *    - Mid Belt (Center/West/East): Stone, Coal, Brick, Copper, Slime, Oil, Sand, Sulfur (H=1..6)
 *    - Deep Vaults (DOWN): Dense Rock (H=6), Metal (H=7), Vault Steel (H=10), Acid Crucibles
 *    - Abyssal Forge (DEEPEST): Dense Rock, Vault Steel, Obsidian (H=12), Gold, Lava + Sand shelves
 */

import { MAT, STATE, MAT_STATE } from './materials.js';

function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2d(x, y, seed) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x, y, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2d(xi, yi, seed);
  const b = hash2d(xi + 1, yi, seed);
  const c = hash2d(xi, yi + 1, seed);
  const d = hash2d(xi + 1, yi + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x, y, seed) {
  return (
    valueNoise(x * 0.018, y * 0.018, seed) * 0.52 +
    valueNoise(x * 0.052, y * 0.052, seed + 31) * 0.31 +
    valueNoise(x * 0.135, y * 0.135, seed + 67) * 0.17
  );
}

export function getBiomeName(x, y, worldW = 1792, worldH = 1792) {
  const nx = x / worldW;
  const ny = y / worldH;
  const elev = Math.round(((worldH * 0.5 - y) / 4));
  const elevTag = elev >= 0 ? `+${elev}m` : `${elev}m`;

  if (ny < 0.22) return `Glacial Crystal Crown · ${elevTag}`;
  if (ny < 0.39) return nx < 0.5 ? `Hanging Moss Spires · ${elevTag}` : `Sky Conduit Ruin · ${elevTag}`;
  if (ny >= 0.82) return `Abyssal Magma Forge · ${elevTag}`;
  if (ny >= 0.65) return nx < 0.5 ? `Dense Rock Vaults · ${elevTag}` : `Acid & Slime Crucible · ${elevTag}`;
  if (nx < 0.36) return `Alchemist Mines & Dunes · ${elevTag}`;
  if (nx > 0.64) return `Voltaic Flooded Cisterns · ${elevTag}`;
  return `Central Nexus Sanctuary · ${elevTag}`;
}

export function generateCavern(world, seed = 1337) {
  world.clear();
  const W = world.width;
  const H = world.height;
  const rng = mulberry32(seed ^ 0x9e3779b9);

  // =========================================================================
  // PASS 1: DEPTH-TIERED GEOLOGY (HARDER ROCK DEEPER UNDERGROUND + VEINS)
  // =========================================================================
  for (let y = 0; y < H; y++) {
    const rowOff = y * W;
    const ny = y / H;
    for (let x = 0; x < W; x++) {
      if (x <= 5 || x >= W - 6 || y <= 5 || y >= H - 6) {
        world.mat[rowOff + x] = MAT.BEDROCK;
        world.colorVar[rowOff + x] = ((world.rand() & 15) - 8);
        continue;
      }

      const nx = x / W;
      const n = fbm(x, y, seed);
      const ridgeA = Math.abs(valueNoise(x * 0.048, y * 0.048, seed + 211) - 0.5);
      const ridgeB = Math.abs(valueNoise(x * 0.075, y * 0.075, seed + 409) - 0.5);
      const micro = valueNoise(x * 0.14, y * 0.14, seed + 733);
      const strata = Math.sin(y * 0.08 + x * 0.016 + n * 5.2);

      let m = MAT.STONE;

      if (ny < 0.22) {
        // SKY CROWN (soft/brittle/crystalline: Ice, Glass, Crystal, Stone, Copper)
        if (ridgeA < 0.032) m = MAT.CRYSTAL;
        else if (ridgeB < 0.026 && micro > 0.45) m = MAT.COPPER;
        else if (n < 0.34) m = MAT.ICE;
        else if (n > 0.74 && strata > 0.1) m = MAT.GLASS;
        else if (n > 0.64) m = MAT.BRICK;
        else m = MAT.STONE;
      } else if (ny < 0.39) {
        // UPPER HIGHLANDS (Mossy Spires West / Sky Conduits East — hardness 1..5)
        if (nx < 0.5) {
          if (ridgeA < 0.028) m = MAT.COAL;
          else if (n < 0.38) m = MAT.DIRT;
          else if (n > 0.72) m = MAT.BRICK;
          else if (micro > 0.83) m = MAT.CRYSTAL;
          else m = MAT.STONE;
        } else {
          if (ridgeA < 0.034) m = MAT.COPPER;
          else if (ridgeB < 0.024 && micro > 0.5) m = MAT.ICE;
          else if (n > 0.70) m = MAT.BRICK;
          else if (n < 0.26) m = MAT.GLASS;
          else m = MAT.STONE;
        }
      } else if (ny < 0.65) {
        // EQUATORIAL BELT (Alchemist West / Nexus Center / Voltaic East — hardness 2..7)
        if (nx < 0.36) {
          if (ridgeA < 0.034 && strata > -0.2) m = MAT.COAL;
          else if (ridgeB < 0.026 && micro > 0.48) m = MAT.SULFUR;
          else if (n > 0.72) m = MAT.BRICK;
          else if (n < 0.28) m = MAT.DIRT;
          else if (micro > 0.84) m = MAT.COPPER;
          else m = MAT.STONE;
        } else if (nx > 0.64) {
          if (ridgeA < 0.034) m = MAT.COPPER;
          else if (n > 0.64) m = MAT.METAL;
          else if (ridgeB < 0.025 && micro > 0.5) m = MAT.CRYSTAL;
          else if (n < 0.28) m = MAT.BRICK;
          else m = MAT.STONE;
        } else {
          if (ridgeA < 0.026) m = MAT.COPPER;
          else if (ridgeB < 0.022 && strata > 0.3) m = MAT.COAL;
          else if (n > 0.68) m = MAT.BRICK;
          else if (n < 0.26) m = MAT.DIRT;
          else if (micro > 0.84) m = MAT.CRYSTAL;
          else m = MAT.STONE;
        }
      } else if (ny < 0.82) {
        // DEEP VAULTS (Dense Rock H=6 dominates, reinforced by Metal H=7 & Vault Steel H=10!)
        if (ridgeA < 0.028) m = MAT.COPPER;
        else if (ridgeB < 0.024 && micro > 0.5) m = MAT.SULFUR;
        else if (n > 0.74) m = MAT.VAULT_STEEL;
        else if (n > 0.60) m = MAT.METAL;
        else if (n < 0.22) m = MAT.BRICK;
        else if (micro > 0.82 && strata > 0.2) m = MAT.CRYSTAL;
        else m = MAT.DENSE_ROCK;
      } else {
        // ABYSSAL MAGMA FORGE (Hardest tier: Dense Rock H=6, Vault Steel H=10, Obsidian H=12, Gold & Copper)
        if (ridgeA < 0.026 && micro > 0.42) m = MAT.GOLD;
        else if (ridgeB < 0.026 && strata > 0.2) m = MAT.COPPER;
        else if (n > 0.60) m = MAT.OBSIDIAN;
        else if (n < 0.24) m = MAT.VAULT_STEEL;
        else if (micro > 0.80 && n < 0.48) m = MAT.CRYSTAL;
        else m = MAT.DENSE_ROCK;
      }

      world.mat[rowOff + x] = m;
      world.colorVar[rowOff + x] = ((world.rand() & 31) - 16);
    }
  }

  // Helper painters
  const carveEllipse = (cx, cy, rx, ry, fill = MAT.AIR) => {
    const x0 = Math.max(6, Math.floor(cx - rx - 10));
    const x1 = Math.min(W - 7, Math.ceil(cx + rx + 10));
    const y0 = Math.max(6, Math.floor(cy - ry - 10));
    const y1 = Math.min(H - 7, Math.ceil(cy + ry + 10));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const wobble = (valueNoise(x * 0.055, y * 0.055, seed + 101) - 0.5) * 0.34;
        if (nx * nx + ny * ny + wobble <= 1.0) {
          world.setCell(x, y, fill);
        }
      }
    }
  };

  const carveTunnel = (x0, y0, x1, y1, radius, wiggle = 0.35) => {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(8, Math.ceil(dist / Math.max(4, radius * 0.45)));
    const phase = rng() * Math.PI * 2;
    const perpX = dist > 1 ? -(y1 - y0) / dist : 0;
    const perpY = dist > 1 ? (x1 - x0) / dist : 1;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const sway = Math.sin(t * Math.PI * 2 + phase) * radius * wiggle * Math.sin(t * Math.PI);
      const mx = x0 + (x1 - x0) * t + perpX * sway;
      const my = y0 + (y1 - y0) * t + perpY * sway;
      carveEllipse(mx, my, radius, radius * 0.88, MAT.AIR);
    }
  };

  const fillRect = (x0, y0, x1, y1, mat, onlyAir = false) => {
    const lx0 = Math.max(6, Math.floor(x0));
    const lx1 = Math.min(W - 7, Math.floor(x1));
    const ly0 = Math.max(6, Math.floor(y0));
    const ly1 = Math.min(H - 7, Math.floor(y1));
    for (let y = ly0; y <= ly1; y++) {
      for (let x = lx0; x <= lx1; x++) {
        if (onlyAir && world.getCell(x, y) !== MAT.AIR) continue;
        world.setCell(x, y, mat);
      }
    }
  };

  const drawPipe = (x0, y0, x1, y1, thickness, mat) => {
    const steps = Math.max(4, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const px = Math.round(x0 + (x1 - x0) * t);
      const py = Math.round(y0 + (y1 - y0) * t);
      fillRect(px - thickness, py - thickness, px + thickness, py + thickness, mat);
    }
  };

  // =========================================================================
  // PASS 2: SEED-DRIVEN SYMMETRIC BRANCHING 7x7 CAVERN GRAPH
  // =========================================================================
  const COLS = 7;
  const ROWS = 7;
  const CENTER_C = 3;
  const CENTER_R = 3;
  const cellW = (W - 120) / COLS;
  const cellH = (H - 120) / ROWS;

  // Build jittered node coordinates for every macro-sector (except center hub which stays dead-center!)
  const nodes = [];
  for (let r = 0; r < ROWS; r++) {
    nodes[r] = [];
    for (let c = 0; c < COLS; c++) {
      const isCenter = r === CENTER_R && c === CENTER_C;
      const jx = isCenter ? 0 : (rng() - 0.5) * cellW * 0.44;
      const jy = isCenter ? 0 : (rng() - 0.5) * cellH * 0.44;
      const x = Math.round(60 + (c + 0.5) * cellW + jx);
      const y = Math.round(60 + (r + 0.5) * cellH + jy);
      nodes[r][c] = {
        r, c, x, y,
        active: isCenter,
        shape: isCenter ? 'nexus' : 'hall',
        rx: 76,
        ry: 62,
        edges: [],
      };
    }
  }

  const addEdge = (a, b) => {
    if (a.edges.includes(b)) return;
    a.edges.push(b);
    b.edges.push(a);
  };

  // Guarantee 4 immediate cardinal branches out from the Central Nexus (UP, DOWN, LEFT, RIGHT)
  const cardinals = [
    [CENTER_R - 1, CENTER_C], // UP
    [CENTER_R + 1, CENTER_C], // DOWN
    [CENTER_R, CENTER_C - 1], // LEFT
    [CENTER_R, CENTER_C + 1], // RIGHT
  ];
  const frontier = [];
  for (const [nr, nc] of cardinals) {
    nodes[nr][nc].active = true;
    addEdge(nodes[CENTER_R][CENTER_C], nodes[nr][nc]);
    frontier.push(nodes[nr][nc]);
  }

  // Grow a rich randomized branching tree outward until we reach all 4 edges + ~36 chambers
  let activeCount = 5;
  const targetRooms = 35 + Math.floor(rng() * 7);
  const dirs4 = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  while (frontier.length > 0 && activeCount < targetRooms) {
    // Mix DFS (long winding paths) and BFS (broad branching) per seed
    const pickIdx = rng() < 0.65 ? frontier.length - 1 : Math.floor(rng() * frontier.length);
    const cur = frontier[pickIdx];
    const candidates = [];
    for (const [dr, dc] of dirs4) {
      const nr = cur.r + dr;
      const nc = cur.c + dc;
      if (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS && !nodes[nr][nc].active) {
        candidates.push(nodes[nr][nc]);
      }
    }
    if (candidates.length === 0) {
      frontier.splice(pickIdx, 1);
      continue;
    }
    const next = candidates[Math.floor(rng() * candidates.length)];
    next.active = true;
    addEdge(cur, next);
    frontier.push(next);
    activeCount++;
  }

  // Guarantee at least one deep/high/far-left/far-right expedition node reaches every outer border!
  const ensureBorderReach = (targetR, targetC) => {
    if (nodes[targetR][targetC].active) return;
    let r = targetR, c = targetC;
    nodes[r][c].active = true;
    while (true) {
      const dr = Math.sign(CENTER_R - r);
      const dc = Math.sign(CENTER_C - c);
      const nr = r + (dr !== 0 && (dc === 0 || rng() < 0.5) ? dr : 0);
      const nc = c + (nr === r ? dc : 0);
      const wasActive = nodes[nr][nc].active;
      nodes[nr][nc].active = true;
      addEdge(nodes[r][c], nodes[nr][nc]);
      r = nr; c = nc;
      if (wasActive) break;
    }
  };
  ensureBorderReach(0, 1 + Math.floor(rng() * 5));       // Far UP (Sky Crown)
  ensureBorderReach(ROWS - 1, 1 + Math.floor(rng() * 5)); // Far DOWN (Abyssal Forge)
  ensureBorderReach(1 + Math.floor(rng() * 5), 0);       // Far LEFT (Alchemist Mines)
  ensureBorderReach(1 + Math.floor(rng() * 5), COLS - 1); // Far RIGHT (Voltaic Cisterns)

  // Add randomized shortcut loops & diagonal bypass tunnels so pathways fork and reconnect!
  const activeNodes = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (nodes[r][c].active) activeNodes.push(nodes[r][c]);
    }
  }
  for (const node of activeNodes) {
    for (const [dr, dc] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      const nr = node.r + dr;
      const nc = node.c + dc;
      if (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS && nodes[nr][nc].active) {
        const isDiag = dr !== 0 && dc !== 0;
        if (rng() < (isDiag ? 0.24 : 0.44)) {
          addEdge(node, nodes[nr][nc]);
        }
      }
    }
  }

  // Assign diverse, open PvP-friendly room silhouettes & carve every arena + wide branching corridors
  for (const node of activeNodes) {
    if (node.shape === 'nexus') {
      node.rx = 132;
      node.ry = 108;
      carveEllipse(node.x, node.y, node.rx, node.ry, MAT.AIR);
      continue;
    }

    const roll = rng();
    const hasVerticalEdge = node.edges.some((e) => e.r !== node.r);
    if (hasVerticalEdge && roll < 0.30) {
      node.shape = 'chimney';
      node.rx = 76 + Math.floor(rng() * 26);
      node.ry = 108 + Math.floor(rng() * 26);
    } else if (roll < 0.64) {
      node.shape = 'wide_hall';
      node.rx = 122 + Math.floor(rng() * 34);
      node.ry = 76 + Math.floor(rng() * 22);
    } else if (roll < 0.84) {
      node.shape = 'terraced';
      node.rx = 104 + Math.floor(rng() * 28);
      node.ry = 90 + Math.floor(rng() * 22);
    } else {
      node.shape = 'grotto';
      node.rx = 98 + Math.floor(rng() * 28);
      node.ry = 86 + Math.floor(rng() * 24);
    }

    carveEllipse(node.x, node.y, node.rx, node.ry, MAT.AIR);
    // Secondary lobe for organic asymmetrical cavern chambers & sightlines
    if (rng() < 0.70) {
      const ox = (rng() - 0.5) * node.rx * 0.85;
      const oy = (rng() - 0.5) * node.ry * 0.65;
      carveEllipse(node.x + ox, node.y + oy, node.rx * 0.58, node.ry * 0.58, MAT.AIR);
    }
  }

  // Carve wide high-mobility branching corridors + spaced flight ledges in vertical shafts!
  const carvedPairs = new Set();
  for (const a of activeNodes) {
    for (const b of a.edges) {
      const key = a.r * 100 + a.c < b.r * 100 + b.c
        ? `${a.r},${a.c}-${b.r},${b.c}`
        : `${b.r},${b.c}-${a.r},${a.c}`;
      if (carvedPairs.has(key)) continue;
      carvedPairs.add(key);

      const isVertical = Math.abs(a.y - b.y) > Math.abs(a.x - b.x);
      const rad = isVertical ? (38 + Math.floor(rng() * 14)) : (36 + Math.floor(rng() * 14));
      carveTunnel(a.x, a.y, b.x, b.y, rad, 0.22 + rng() * 0.16);

      // Add spaced wall-mounted stepping ledges inside vertical shafts so flying UP is effortless without blocking dives!
      if (isVertical) {
        const topY = Math.min(a.y, b.y) + 40;
        const botY = Math.max(a.y, b.y) - 40;
        const nyMid = ((a.y + b.y) * 0.5) / H;
        const ledgeMat = nyMid < 0.25 ? MAT.ICE : (nyMid > 0.72 ? MAT.METAL : MAT.WOOD);
        let side = rng() < 0.5 ? -1 : 1;
        for (let ly = botY; ly >= topY; ly -= 64) {
          const t = (ly - a.y) / Math.max(1, b.y - a.y);
          const cx = Math.round(a.x + (b.x - a.x) * t) + side * Math.round(rad * 0.68);
          fillRect(cx - 12, ly, cx + 12, ly + 3, ledgeMat);
          side = -side;
        }
      }
    }
  }

  // =========================================================================
  // PASS 3: DEPTH-TIERED EMBEDDED MICRO-POCKETS INSIDE SOLID WALLS
  // =========================================================================
  const isEnclosedSolid = (cx, cy, r) => {
    for (let dy = -r - 3; dy <= r + 3; dy += 4) {
      for (let dx = -r - 3; dx <= r + 3; dx += 4) {
        const px = cx + dx;
        const py = cy + dy;
        if (px < 12 || px >= W - 12 || py < 12 || py >= H - 12) return false;
        if (MAT_STATE[world.getCell(px, py)] !== STATE.SOLID) return false;
      }
    }
    return true;
  };

  for (let gy = 56; gy < H - 56; gy += 64) {
    for (let gx = 56; gx < W - 56; gx += 72) {
      if (hash2d(gx, gy, seed + 517) > 0.70) continue;
      const px = gx + Math.floor((hash2d(gx, gy, seed + 521) - 0.5) * 30);
      const py = gy + Math.floor((hash2d(gx, gy, seed + 523) - 0.5) * 26);
      const rx = 7 + Math.floor(hash2d(gx, gy, seed + 541) * 7);
      const ry = 5 + Math.floor(hash2d(gx, gy, seed + 547) * 5);
      if (!isEnclosedSolid(px, py, Math.max(rx, ry))) continue;

      const ny = py / H;
      const nx = px / W;
      const pick = hash2d(px, py, seed + 557);
      let pocketMat = MAT.WATER;
      let shellMat = null;

      if (ny < 0.28) {
        if (pick < 0.36) { pocketMat = MAT.WATER; shellMat = MAT.GLASS; }
        else if (pick < 0.68) pocketMat = MAT.ICE;
        else pocketMat = MAT.CRYSTAL;
      } else if (ny >= 0.80) {
        if (pick < 0.36) { pocketMat = MAT.LAVA; shellMat = MAT.OBSIDIAN; }
        else if (pick < 0.62) pocketMat = MAT.GOLD;
        else if (pick < 0.84) pocketMat = MAT.SULFUR;
        else pocketMat = MAT.SAND;
      } else if (ny >= 0.64) {
        if (pick < 0.34) { pocketMat = MAT.ACID; shellMat = MAT.OBSIDIAN; }
        else if (pick < 0.64) { pocketMat = MAT.SLIME; shellMat = MAT.DENSE_ROCK; }
        else if (pick < 0.84) pocketMat = MAT.MUD;
        else pocketMat = MAT.GOLD;
      } else if (nx < 0.45) {
        if (pick < 0.34) { pocketMat = MAT.OIL; shellMat = MAT.BRICK; }
        else if (pick < 0.62) pocketMat = MAT.GUNPOWDER;
        else if (pick < 0.84) pocketMat = MAT.SULFUR;
        else pocketMat = MAT.COAL;
      } else {
        if (pick < 0.38) { pocketMat = MAT.WATER; shellMat = MAT.COPPER; }
        else if (pick < 0.65) pocketMat = MAT.SLIME;
        else if (pick < 0.85) pocketMat = MAT.OIL;
        else pocketMat = MAT.CRYSTAL;
      }

      if (shellMat !== null) {
        if (pocketMat === MAT.ACID || pocketMat === MAT.LAVA) {
          // Non-wobbly airtight Obsidian shell so buried Acid & Lava pockets never leak on startup!
          const sx0 = Math.max(6, Math.floor(px - rx - 4));
          const sx1 = Math.min(W - 7, Math.ceil(px + rx + 4));
          const sy0 = Math.max(6, Math.floor(py - ry - 4));
          const sy1 = Math.min(H - 7, Math.ceil(py + ry + 4));
          for (let y = sy0; y <= sy1; y++) {
            for (let x = sx0; x <= sx1; x++) {
              const ex = (x - px) / (rx + 3.5);
              const ey = (y - py) / (ry + 3.5);
              if (ex * ex + ey * ey <= 1.0) world.setCell(x, y, MAT.OBSIDIAN);
            }
          }
          const ix0 = Math.max(6, Math.floor(px - rx));
          const ix1 = Math.min(W - 7, Math.ceil(px + rx));
          const iy0 = Math.max(6, Math.floor(py - ry));
          const iy1 = Math.min(H - 7, Math.ceil(py + ry));
          for (let y = iy0; y <= iy1; y++) {
            for (let x = ix0; x <= ix1; x++) {
              const ex = (x - px) / rx;
              const ey = (y - py) / ry;
              if (ex * ex + ey * ey <= 1.0) world.setCell(x, y, pocketMat);
            }
          }
          continue;
        }
        carveEllipse(px, py, rx + 2.5, ry + 2.5, shellMat);
      }
      carveEllipse(px, py, rx, ry, pocketMat);
    }
  }

  // =========================================================================
  // PASS 4: COMPOSABLE TACTICAL MICRO-PREFABS & BIOME SETPIECES PER CHAMBER
  // =========================================================================
  const stampOilLantern = (cx, topY, chainLen = 18) => {
    fillRect(cx - 1, topY, cx + 1, topY + chainLen, MAT.WOOD);
    const by = topY + chainLen;
    fillRect(cx - 10, by, cx + 10, by + 12, MAT.GLASS); // brittle glass oil lantern!
    fillRect(cx - 7, by + 2, cx + 7, by + 9, MAT.OIL);
    fillRect(cx - 11, by + 1, cx + 11, by + 2, MAT.COPPER);
  };

  const stampIceDam = (cx, topY, halfW = 28, depth = 26) => {
    fillRect(cx - halfW, topY, cx + halfW, topY + depth, MAT.BRICK);
    fillRect(cx - halfW + 4, topY + 1, cx + halfW - 4, topY + depth - 4, MAT.WATER);
    fillRect(cx - halfW + 9, topY + depth - 4, cx + halfW - 9, topY + depth + 1, MAT.ICE);
  };

  const stampSandTrap = (cx, topY, halfW = 26, depth = 22) => {
    fillRect(cx - halfW, topY, cx + halfW, topY + depth, MAT.BRICK);
    fillRect(cx - halfW + 4, topY + 2, cx + halfW - 4, topY + depth - 3, MAT.SAND);
    fillRect(cx - halfW + 4, topY + depth - 3, cx + halfW - 4, topY + depth, MAT.WOOD);
  };

  const stampCrystalCluster = (cx, cy, dirY = 1) => {
    for (let k = -4; k <= 4; k++) {
      const len = Math.max(3, 12 - Math.abs(k) * 2 + (Math.abs(k) & 1) * 2);
      for (let step = 0; step < len; step++) {
        const y = cy + step * dirY;
        if (world.getCell(cx + k, y) === MAT.AIR) world.setCell(cx + k, y, MAT.CRYSTAL);
      }
    }
  };

  const pedestals = [];
  const spawnPoints = [];

  // Decorate every active chamber according to its depth, quadrant & procedural roll!
  for (const node of activeNodes) {
    const { x: cx, y: cy, rx, ry } = node;
    const ny = cy / H;
    const nx = cx / W;
    const floorY = Math.min(H - 22, cy + Math.round(ry * 0.56));
    const ceilY = Math.max(18, cy - Math.round(ry * 0.72));

    spawnPoints.push({ x: cx, y: floorY - 4, biome: getBiomeName(cx, cy, W, H) });

    if (node.shape === 'nexus') {
      // CENTRAL NEXUS SANCTUARY (wide-open PvP 4-way hub: UP chimney, DOWN shaft, LEFT mine, RIGHT cistern)
      fillRect(cx - 98, floorY, cx - 22, floorY + 9, MAT.BRICK);
      fillRect(cx + 22, floorY, cx + 98, floorY + 9, MAT.BRICK);
      fillRect(cx - 24, floorY + 2, cx + 24, floorY + 6, MAT.WOOD);
      // Low flank cover pedestals at arena wings (central combat lane stays wide open!)
      fillRect(cx - 84, floorY - 12, cx - 76, floorY, MAT.BRICK);
      fillRect(cx + 76, floorY - 12, cx + 84, floorY, MAT.BRICK);
      fillRect(cx - 32, ceilY + 8, cx + 32, ceilY + 11, MAT.GLASS);
      fillRect(cx - 74, floorY - 5, cx - 58, floorY - 1, MAT.COAL);
      fillRect(cx - 76, floorY - 1, cx - 56, floorY + 2, MAT.COPPER);
      stampOilLantern(cx + 56, ceilY + 4, 16);
      fillRect(cx + 54, floorY - 10, cx + 74, floorY - 1, MAT.SAND, true);
      stampCrystalCluster(cx - 52, ceilY + 4, 1);
      pedestals.push({ x: cx - 72, y: floorY - 2, tier: 1 });
      continue;
    }

    const tier = (ny < 0.25 || ny > 0.78 || nx < 0.18 || nx > 0.82) ? 3 : ((Math.abs(nx - 0.5) > 0.22 || Math.abs(ny - 0.5) > 0.22) ? 2 : 1);

    if (ny < 0.25) {
      fillRect(cx - Math.round(rx * 0.65), floorY, cx + Math.round(rx * 0.65), floorY + 7, rng() < 0.5 ? MAT.GLASS : MAT.ICE);
      if (rng() < 0.7) stampIceDam(cx + Math.round((rng() - 0.5) * 30), ceilY, 26, 22);
      stampCrystalCluster(cx - 26, ceilY + 4, 1);
      stampCrystalCluster(cx + 26, ceilY + 4, 1);
      drawPipe(cx, floorY, cx, floorY + 26, 2, MAT.COPPER);
    } else if (ny < 0.42) {
      fillRect(cx - Math.round(rx * 0.68), floorY, cx + Math.round(rx * 0.68), floorY + 8, MAT.WOOD);
      if (rng() < 0.65) stampOilLantern(cx + 18, ceilY, 18);
      else stampIceDam(cx, ceilY, 28, 22);
      if (rng() < 0.55) {
        fillRect(cx - 38, floorY + 14, cx + 38, floorY + 34, MAT.BRICK);
        fillRect(cx - 32, floorY + 12, cx + 32, floorY + 28, MAT.WATER);
      }
    } else if (ny >= 0.80) {
      for (let y = floorY + 8; y <= Math.min(H - 12, floorY + 46); y++) {
        for (let x = cx - rx; x <= cx + rx; x++) {
          if (world.inBounds(x, y) && world.getCell(x, y) === MAT.AIR) world.setCell(x, y, MAT.LAVA);
        }
      }
      fillRect(cx - Math.round(rx * 0.66), floorY - 4, cx + Math.round(rx * 0.66), floorY + 4, rng() < 0.5 ? MAT.OBSIDIAN : MAT.VAULT_STEEL);
      fillRect(cx - 28, floorY - 16, cx + 8, floorY - 5, MAT.SAND, true);
      fillRect(cx + 16, floorY - 9, cx + 44, floorY - 5, MAT.GOLD, true);
      if (rng() < 0.55) stampCrystalCluster(cx, ceilY + 2, 1);
    } else if (ny >= 0.64) {
      fillRect(cx - Math.round(rx * 0.68), floorY, cx + Math.round(rx * 0.68), floorY + 9, rng() < 0.5 ? MAT.VAULT_STEEL : MAT.METAL);
      if (rng() < 0.55) {
        // Sealed Obsidian Acid Crucible with acid-proof brittle GLASS drain plug!
        // Never self-destructs on startup; shatters only when a player breaks the Glass plug!
        fillRect(cx - 34, ceilY + 6, cx + 34, ceilY + 34, MAT.OBSIDIAN);
        fillRect(cx - 28, ceilY + 10, cx + 28, ceilY + 13, MAT.AIR);
        fillRect(cx - 28, ceilY + 14, cx + 28, ceilY + 27, MAT.ACID);
        fillRect(cx - 10, ceilY + 28, cx + 10, ceilY + 34, MAT.GLASS);
      } else {
        fillRect(cx - 48, floorY + 12, cx + 48, floorY + 38, MAT.DENSE_ROCK);
        fillRect(cx - 40, floorY + 12, cx + 40, floorY + 30, MAT.SLIME);
        fillRect(cx - 40, floorY + 28, cx + 40, floorY + 34, MAT.MUD);
      }
      if (rng() < 0.5) drawPipe(cx - 26, floorY, cx - 26, floorY + 28, 2, MAT.COPPER);
    } else if (nx < 0.42) {
      fillRect(cx - Math.round(rx * 0.65), floorY, cx + Math.round(rx * 0.65), floorY + 8, MAT.WOOD);
      if (rng() < 0.5) {
        stampSandTrap(cx - 12, ceilY, 28, 22);
        fillRect(cx + 18, floorY - 18, cx + 48, floorY - 1, MAT.WOOD);
        fillRect(cx + 22, floorY - 14, cx + 44, floorY - 5, MAT.GUNPOWDER);
        fillRect(cx + 22, floorY - 5, cx + 44, floorY - 2, MAT.SULFUR);
      } else {
        stampOilLantern(cx, ceilY, 18);
        fillRect(cx - 42, floorY + 10, cx + 42, floorY + 34, MAT.BRICK);
        fillRect(cx - 36, floorY + 10, cx + 36, floorY + 28, MAT.OIL);
      }
    } else {
      fillRect(cx - Math.round(rx * 0.68), floorY, cx + Math.round(rx * 0.68), floorY + 7, MAT.METAL);
      fillRect(cx - 52, floorY + 10, cx + 52, floorY + 40, MAT.BRICK);
      fillRect(cx - 46, floorY + 10, cx + 46, floorY + 34, rng() < 0.35 ? MAT.SLIME : MAT.WATER);
      drawPipe(cx - 24, floorY, cx - 24, floorY + 30, 2, MAT.COPPER);
      drawPipe(cx + 24, floorY, cx + 24, floorY + 30, 2, MAT.COPPER);
      if (rng() < 0.6) stampIceDam(cx, ceilY, 28, 22);
    }

    if (rng() < 0.42 && pedestals.length < 18) {
      pedestals.push({ x: cx, y: floorY - 2, tier });
    }
  }

  // =========================================================================
  // PASS 5: BIOME-SPECIFIC CEILING MOSS, ICICLES & CRYSTAL SPIKES (high clearance)
  // =========================================================================
  for (let x = 40; x < W - 40; x += 4) {
    for (let y = 36; y < H - 70; y++) {
      const cur = world.getCell(x, y);
      const above = world.getCell(x, y - 1);
      if (cur === MAT.AIR && MAT_STATE[above] === STATE.SOLID && above !== MAT.WOOD && above !== MAT.ICE && above !== MAT.GLASS) {
        const h = hash2d(x, y, seed + 19);
        const ny = y / H;
        if (ny < 0.26 && h < 0.26) {
          const len = 4 + Math.floor(hash2d(x, y, seed + 29) * 11);
          for (let k = 0; k < len; k++) if (world.getCell(x, y + k) === MAT.AIR) world.setCell(x, y + k, MAT.ICE);
        } else if (ny >= 0.22 && ny < 0.56 && x < W * 0.55 && h < 0.28) {
          const len = 5 + Math.floor(hash2d(x, y, seed + 23) * 12);
          for (let k = 0; k < len; k++) {
            if (world.getCell(x, y + k) === MAT.AIR) {
              world.setCell(x, y + k, MAT.PLANT);
              if (k < len - 4 && world.getCell(x + 1, y + k) === MAT.AIR) world.setCell(x + 1, y + k, MAT.PLANT);
            }
          }
        } else if (h > 0.945) {
          const len = 4 + Math.floor(hash2d(x, y, seed + 37) * 8);
          for (let k = 0; k < len; k++) if (world.getCell(x, y + k) === MAT.AIR) world.setCell(x, y + k, MAT.CRYSTAL);
        }
        y += 48;
      }
    }
  }

  // =========================================================================
  // PASS 6: SAFE CENTER SPAWN, WAND PEDESTALS & STARTUP STABILITY SANITIZER
  // =========================================================================
  const nexus = nodes[CENTER_R][CENTER_C];
  const spawnX = nexus.x - 36;
  const spawnY = Math.min(H - 22, nexus.y + Math.round(nexus.ry * 0.56)) - 4;
  carveEllipse(spawnX, spawnY - 14, 24, 22, MAT.AIR);
  fillRect(spawnX - 20, spawnY + 4, spawnX + 20, spawnY + 10, MAT.BRICK);

  for (const p of pedestals) {
    fillRect(p.x - 12, p.y - 26, p.x + 12, p.y - 1, MAT.AIR);
    fillRect(p.x - 10, p.y, p.x + 10, p.y + 4, MAT.OBSIDIAN);
  }

  // Startup Containment Sanitizer:
  // Guarantees ZERO initial Acid corrosion or Lava ignition on game start — the environment
  // stays 100% intact on its own until a player deliberately triggers a trap or breaches a vat!
  const isAcidSafe = (m) => (
    m === MAT.AIR || m === MAT.ACID || m === MAT.OBSIDIAN || m === MAT.GLASS ||
    m === MAT.CRYSTAL || m === MAT.GOLD || m === MAT.BEDROCK
  );
  const isLavaReactive = (m) => (
    m === MAT.WATER || m === MAT.ICE || m === MAT.SAND || m === MAT.MUD || m === MAT.SLIME ||
    m === MAT.OIL || m === MAT.GUNPOWDER || m === MAT.SULFUR || m === MAT.COAL || m === MAT.WOOD || m === MAT.PLANT
  );

  for (let y = 7; y < H - 7; y++) {
    const rowOff = y * W;
    for (let x = 7; x < W - 7; x++) {
      const m = world.mat[rowOff + x];
      if (m === MAT.ACID) {
        // Line any non-inert solid/powder/liquid within 2px of Acid with Obsidian
        for (let dy = -2; dy <= 2; dy++) {
          const nr = (y + dy) * W;
          for (let dx = -2; dx <= 2; dx++) {
            const ni = nr + x + dx;
            const nm = world.mat[ni];
            if (!isAcidSafe(nm)) {
              world.mat[ni] = MAT.OBSIDIAN;
              world.life[ni] = 0;
            }
          }
        }
      } else if (m === MAT.LAVA) {
        for (let dy = -2; dy <= 2; dy++) {
          const nr = (y + dy) * W;
          for (let dx = -2; dx <= 2; dx++) {
            const ni = nr + x + dx;
            const nm = world.mat[ni];
            if (isLavaReactive(nm)) {
              world.mat[ni] = MAT.OBSIDIAN;
              world.life[ni] = 0;
            }
          }
        }
        // Also clear flammable/sulfur veins within rising ambient magma flicker reach above the lava surface
        if (y > 20 && world.mat[(y - 1) * W + x] === MAT.AIR) {
          for (let dy = -12; dy <= 0; dy++) {
            const nr = (y + dy) * W;
            for (let dx = -4; dx <= 4; dx++) {
              const ni = nr + x + dx;
              const nm = world.mat[ni];
              if (nm === MAT.SULFUR || nm === MAT.GUNPOWDER || nm === MAT.COAL || nm === MAT.OIL || nm === MAT.WOOD || nm === MAT.PLANT) {
                world.mat[ni] = MAT.OBSIDIAN;
                world.life[ni] = 0;
              }
            }
          }
        }
      }
    }
  }

  world.wakeAll();

  return {
    spawn: { x: spawnX, y: spawnY },
    pedestals,
    spawnPoints,
    roomCount: activeNodes.length,
  };
}
