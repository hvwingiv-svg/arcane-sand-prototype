# Native Engine Porting Blueprint (Rust / C++ · PvP Arena Architecture)

Every subsystem in `arcane-sand-prototype/src/` is designed using flat Structure-of-Arrays (SoA) data layouts and deterministic fixed-point cellular math so the exact simulation core ports 1-to-1 into a native custom PvP engine (e.g., Rust + `wgpu`/`sdl2` or C++20 + `SDL2`/Vulkan).

## 1-to-1 Data Layout Mapping

| Web Prototype (`src/`) | Native Rust Equivalent | Native C++20 Equivalent |
| :--- | :--- | :--- |
| `PixelWorld.mat: Uint8Array` (32 elements) | `Vec<u8>` (1 byte/cell) | `std::vector<uint8_t>` |
| `PixelWorld.life/charge/stepStamp/subX/subY: Uint8Array` (`life[]` doubles as progressive solid fracture HP vs `MAT_HARDNESS`) | `Vec<u8>` per channel | `std::vector<uint8_t>` |
| `PixelWorld.velX/velY: Int16Array` (1/256 px/tick 2D ballistic + hydraulic outflow) | `Vec<i16>` per axis (2 bytes/cell) | `std::vector<int16_t>` |
| `PixelWorld.colorVar: Int8Array` | `Vec<i8>` | `std::vector<int8_t>` |
| `MAT_STATE / MAT_DENSITY / MAT_CONDUCTIVE / MAT_HARDNESS` | `const [u8; 32]` LUTs | `constexpr std::array<uint8_t, 32>` |
| `CHUNK_SIZE = 32` camera-culled dirty rects (`56×56` chunks for `1792×1792` symmetric world) | `struct ChunkDirty { active: bool, min: [i16; 2], max: [i16; 2] }` | `struct ChunkDirty { bool active; int16_t minX, minY, maxX, maxY; }` |
| `GameSimulation.wizards` + `step(dt, inputMap)` | `SlotMap<PlayerId, Wizard>` + `HashMap<PlayerId, InputFrame>` | `std::unordered_map<PlayerId, Wizard>` |
| `PixelRenderer.pixels32: Uint32Array` (dynamic aspect viewport slice) | GPU staging RGBA8 texture (`wgpu::Queue::write_texture`) | `SDL_UpdateTexture` / `glTexSubImage2D` PBO |

## Depth-Based Material Hardness & Elemental Alchemy
- **Symmetric `1792×1792` Branching World**: Centered at `(896, 896)` with equal exploration distance UP, DOWN, LEFT, and RIGHT across a randomized 7×7 branching cavern graph (`35–42` chambers, staggered flight ledges in vertical chimneys, shortcut loops, and diagonal bypasses).
- **Noita-Style Hardness Progression (`MAT_HARDNESS`)**: Sky Crown & Upper Highlands use brittle `GLASS` (H=1), `ICE` (H=1), `WOOD` (H=1), `DIRT` (H=1), `STONE` (H=3), and `CRYSTAL` (H=3); Mid Belt adds `COAL` (H=2), `BRICK` (H=5), `COPPER` (H=6), `OIL`, `SAND`, `SULFUR`, and `SLIME`; Deep Vaults escalate to `DENSE_ROCK` (H=6), `METAL` (H=7), `VAULT_STEEL` (H=10), and `ACID`; Abyssal Magma Forge peaks at `OBSIDIAN` (H=12), `GOLD`, and `LAVA`.
- **Hydrostatic Liquid Leveling**: `_stepLiquid` pairs dam-break horizontal outflow velocity with connected-surface pass-through scanning so water levels flat immediately instead of stacking like sand.
- **Alchemy Interactions**: `LAVA + SAND -> GLASS` (brittle H=1, shatters on `FORCE_PULSE`/breach, immune to `ACID`), `LAVA + MUD -> STONE + STEAM`, `LAVA + SLIME -> DENSE_ROCK + TOXIC_GAS`, `ACID + SLIME -> TOXIC_GAS + STEAM`, and viscous `SLIME` drag on wizards.

## PvP Multiplayer Networking Architecture (Planned Future Phase)

Networking 2+ million simulated pixels in real-time PvP is the defining systems challenge of this engine. Two complementary strategies fit our SoA layout, and **selective terrain destruction** (keeping combat spells like `Spark Bolt`, `Force Pulse`, and `Lightning` non-destructive while reserving terrain edits for `Excavator`, `Acid Glob`, and `Crater Bomb`) keeps dirty-chunk churn dramatically bounded:

### Option A: Deterministic Fixed-Point Rollback (GGPO-style) — *Recommended for 1v1 to 4P Competitive Duels*
1. **Zero-Float Simulation Core**: The cellular grid already uses integer fixed-point velocities (`i16` + `u8` subpixels) and a seeded `xorshift32` PRNG (`world.rng`). Porting `Wizard` & `Projectile` positions/aim angles to `Q16.16` fixed-point (`i32`) makes the entire 60Hz tick bit-identical across x86_64 and ARM64 clients.
2. **Tiny Wire Bandwidth**: Peers exchange only compact player input frames (~24 bytes/tick: move axis, jump/fly bit, aim Q16 angle, active wand slot, cast trigger) — **~1.5 KB/s per player** regardless of how many liquids or explosions are active.
3. **Chunk-Level Copy-on-Write Snapshots**: For 4–8 frame rollback windows, snapshot only chunks touched during the rollback window (`curActive` dirty chunks — typically 10–40 chunks of `32×32×9B` ≈ 90–360 KB) rather than copying the full 2.2M-pixel world.
4. **Desync Detection**: Exchange a rolling `xxHash32` of updated chunks every 60 ticks to catch any divergence immediately during native development.

### Option B: Server-Authoritative Simulation + Dirty-Chunk Delta Streaming — *Recommended for 6–32P Drop-In / Battle-Royale Arenas*
1. **Authoritative Dedicated Server**: Runs the full headless SoA simulation at 60Hz (zero renderer overhead) and enforces anti-cheat hit validation, spell cooldowns, and wand drops.
2. **Dual-Stream Replication**:
   - **Entities & Projectiles (60Hz UDP)**: Replicated with client-side movement prediction + lag compensation.
   - **Pixel World Sync (15–20Hz Reliable/Delta)**: Replicate high-level causal mutations (`SpawnBlob`, `PaintCircle`, `Explode`, `Electrify`) immediately so clients predict fluid splashes locally, paired with RLE + Zstd compressed `32×32` dirty-chunk reconciliation keyframes strictly inside each player's Area of Interest (AOI).
3. **Why Selective Terrain Destruction Matters for PvP Netcode**: When routine firefights don't shred stone walls on every bolt, 85–95% of chunks remain sleeping (`curActive == 0`), slashing both server CPU and chunk-delta bandwidth so explosions, trap drops, and escape tunnels stay crisp at 60Hz.

## Native Scaling Upgrades (Next Phase)

1. **Checkerboard Multithreaded Chunks**: Split the `64×64` chunk grid into 4 non-adjacent phase passes `(cx % 2, cy % 2)` and run each pass in parallel with Rayon (Rust) or a lock-free thread pool (C++) — deterministic per-chunk RNG seeds guarantee bit-exact parity for PvP rollback!
2. **Arena Symmetry & Hazard Seeding**: Seed mirrored or rotationally symmetric PvP arenas with guaranteed sightlines, escape-shaft flanks, and contested tier-2/tier-3 wand shrines.
3. **Rigid-Body Pixel Islands**: Run Marching Squares + Douglas-Peucker simplification on detached solid pixel islands and feed polygons into Rapier2D / Box2D so sabotaged bridges and ceilings collapse onto rival wizards before re-rasterizing back into the grid.
4. **GPU Emissive Lighting Pass**: Upload the `emissive` channel (`FIRE`, `LAVA`, `SPARK`, `ACID`, `charge >= 8`) to a half-resolution 2D radiance cascades / flood-fill lighting shader for dynamic subterranean combat visibility.
