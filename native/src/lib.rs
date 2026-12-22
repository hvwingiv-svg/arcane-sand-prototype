//! High-performance Rust + C++ WebAssembly simulation & rendering core
//! for Arcane Sand Prototype. Zero external crates.
//!
//! Hot loops in C++17 (`cpp/fast_kernels.cpp`):
//! - `arcane_cpp_pack_abgr`: cache-friendly ABGR32 ImageData packer
//! - `arcane_cpp_gi_blur`: separable fake-GI diffuse bounce + temporal stabilizer
//! - `arcane_cpp_hydrostatic_step`: horizontal liquid leveling run scan

use std::cell::RefCell;

extern "C" {
    fn arcane_cpp_pack_abgr(
        ids: *const u8,
        color_var: *const u8,
        life: *const u8,
        wet: *const u8,
        vel_x: *const i16,
        vel_y: *const i16,
        mat_r: *const u8,
        mat_g: *const u8,
        mat_b: *const u8,
        mat_jitter: *const u8,
        mat_emissive: *const u8,
        light_r: *const u8,
        light_g: *const u8,
        light_b: *const u8,
        world_w: u32,
        world_h: u32,
        cam_x: u32,
        cam_y: u32,
        view_w: u32,
        view_h: u32,
        light_shift: u32,
        light_w: u32,
        light_h: u32,
        ambient_u8: u32,
        tick: u32,
        out_abgr: *mut u32,
    );

    fn arcane_cpp_gi_blur(
        r: *mut u8,
        g: *mut u8,
        b: *mut u8,
        tmp_r: *mut u8,
        tmp_g: *mut u8,
        tmp_b: *mut u8,
        solid_mask: *const u8,
        lw: u32,
        lh: u32,
        blend_prev_pct: u32,
    );

    fn arcane_cpp_hydrostatic_step(
        ids: *mut u8,
        color_var: *mut u8,
        stamp: *mut u8,
        w: u32,
        h: u32,
        x: u32,
        y: u32,
        liquid_id: u8,
        cur_stamp: u8,
        max_run: i32,
        prefer_dir: i32,
    ) -> i32;

    fn arcane_cpp_gi_bounce_f32(
        gi_r: *mut f32,
        gi_g: *mut f32,
        gi_b: *mut f32,
        tmp_r: *mut f32,
        tmp_g: *mut f32,
        tmp_b: *mut f32,
        opacity: *const f32,
        gw: u32,
        gh: u32,
        passes: u32,
    );
}

pub const MAT_COUNT: usize = 42;

// Exact IDs matching `src/materials.js`
pub mod mat {
    pub const AIR: u8 = 0;
    pub const STONE: u8 = 1;
    pub const DIRT: u8 = 2;
    pub const WOOD: u8 = 3;
    pub const METAL: u8 = 4;
    pub const SAND: u8 = 5;
    pub const GUNPOWDER: u8 = 6;
    pub const WATER: u8 = 7;
    pub const OIL: u8 = 8;
    pub const ACID: u8 = 9;
    pub const LAVA: u8 = 10;
    pub const FIRE: u8 = 11;
    pub const STEAM: u8 = 12;
    pub const SMOKE: u8 = 13;
    pub const TOXIC_GAS: u8 = 14;
    pub const SPARK: u8 = 15;
    pub const EMBER: u8 = 16;
    pub const OBSIDIAN: u8 = 17;
    pub const BEDROCK: u8 = 18;
    pub const PLANT: u8 = 19;
    pub const BRICK: u8 = 20;
    pub const COPPER: u8 = 21;
    pub const COAL: u8 = 22;
    pub const ICE: u8 = 23;
    pub const MUD: u8 = 24;
    pub const CRYSTAL: u8 = 25;
    pub const SULFUR: u8 = 26;
    pub const GOLD: u8 = 27;
    pub const GLASS: u8 = 28;
    pub const DENSE_ROCK: u8 = 29;
    pub const SLIME: u8 = 30;
    pub const VAULT_STEEL: u8 = 31;
    pub const RUST: u8 = 32;
    pub const RUST_FLAKE: u8 = 33;
}

pub const STATE_EMPTY: u8 = 0;
pub const STATE_SOLID: u8 = 1;
pub const STATE_POWDER: u8 = 2;
pub const STATE_LIQUID: u8 = 3;
pub const STATE_GAS: u8 = 4;

pub struct MaterialLut {
    pub state: [u8; MAT_COUNT],
    pub density: [i16; MAT_COUNT],
    pub dispersion: [u8; MAT_COUNT],
    pub viscosity: [u8; MAT_COUNT],
    pub emissive: [u8; MAT_COUNT],
    pub opacity: [u8; MAT_COUNT],
    pub color_r: [u8; MAT_COUNT],
    pub color_g: [u8; MAT_COUNT],
    pub color_b: [u8; MAT_COUNT],
    pub jitter: [u8; MAT_COUNT],
    pub light_r: [u8; MAT_COUNT],
    pub light_g: [u8; MAT_COUNT],
    pub light_b: [u8; MAT_COUNT],
}

impl Default for MaterialLut {
    fn default() -> Self {
        let mut t = Self {
            state: [STATE_EMPTY; MAT_COUNT],
            density: [0; MAT_COUNT],
            dispersion: [0; MAT_COUNT],
            viscosity: [0; MAT_COUNT],
            emissive: [0; MAT_COUNT],
            opacity: [0; MAT_COUNT],
            color_r: [18; MAT_COUNT],
            color_g: [22; MAT_COUNT],
            color_b: [29; MAT_COUNT],
            jitter: [0; MAT_COUNT],
            light_r: [0; MAT_COUNT],
            light_g: [0; MAT_COUNT],
            light_b: [0; MAT_COUNT],
        };

        let mut set = |id: u8, st: u8, dens: i16, disp: u8, visc: u8, rgb: [u8; 3], jit: u8, em: u8, op: u8, lt: [u8; 3]| {
            let i = id as usize;
            t.state[i] = st;
            t.density[i] = dens;
            t.dispersion[i] = disp;
            t.viscosity[i] = visc;
            t.color_r[i] = rgb[0];
            t.color_g[i] = rgb[1];
            t.color_b[i] = rgb[2];
            t.jitter[i] = jit;
            t.emissive[i] = em;
            t.opacity[i] = op;
            t.light_r[i] = lt[0];
            t.light_g[i] = lt[1];
            t.light_b[i] = lt[2];
        };

        set(mat::AIR, STATE_EMPTY, 0, 0, 0, [18, 22, 29], 0, 0, 0, [0, 0, 0]);
        set(mat::STONE, STATE_SOLID, 270, 0, 0, [92, 97, 108], 14, 0, 2, [0, 0, 0]);
        set(mat::DIRT, STATE_SOLID, 145, 0, 0, [112, 82, 56], 14, 0, 2, [0, 0, 0]);
        set(mat::WOOD, STATE_SOLID, 72, 0, 0, [134, 88, 48], 12, 0, 2, [0, 0, 0]);
        set(mat::METAL, STATE_SOLID, 785, 0, 0, [138, 152, 168], 10, 0, 2, [0, 0, 0]);
        set(mat::SAND, STATE_POWDER, 160, 1, 0, [204, 174, 114], 16, 0, 2, [0, 0, 0]);
        set(mat::GUNPOWDER, STATE_POWDER, 105, 1, 0, [58, 56, 62], 10, 0, 2, [0, 0, 0]);
        set(mat::WATER, STATE_LIQUID, 100, 12, 0, [46, 134, 214], 10, 0, 1, [0, 0, 0]);
        set(mat::OIL, STATE_LIQUID, 87, 6, 30, [56, 44, 34], 8, 0, 1, [0, 0, 0]);
        set(mat::ACID, STATE_LIQUID, 145, 8, 18, [114, 232, 62], 14, 2, 1, [118, 255, 76]);
        set(mat::LAVA, STATE_LIQUID, 280, 2, 88, [242, 92, 24], 20, 3, 2, [255, 118, 36]);
        set(mat::FIRE, STATE_GAS, -40, 2, 0, [255, 148, 36], 28, 3, 0, [255, 176, 56]);
        set(mat::STEAM, STATE_GAS, -32, 4, 0, [218, 234, 248], 10, 0, 0, [0, 0, 0]);
        set(mat::SMOKE, STATE_GAS, -10, 5, 0, [42, 44, 52], 18, 0, 0, [0, 0, 0]);
        set(mat::TOXIC_GAS, STATE_GAS, -8, 3, 0, [132, 212, 82], 14, 1, 0, [128, 220, 82]);
        set(mat::SPARK, STATE_GAS, 0, 2, 0, [110, 236, 255], 18, 3, 0, [130, 240, 255]);
        set(mat::EMBER, STATE_SOLID, 65, 0, 0, [216, 76, 28], 24, 2, 2, [236, 94, 34]);
        set(mat::OBSIDIAN, STATE_SOLID, 240, 0, 0, [46, 52, 68], 10, 0, 2, [0, 0, 0]);
        set(mat::BEDROCK, STATE_SOLID, 3000, 0, 0, [34, 38, 46], 6, 0, 2, [0, 0, 0]);
        set(mat::PLANT, STATE_SOLID, 55, 0, 0, [62, 132, 68], 14, 0, 2, [0, 0, 0]);
        set(mat::BRICK, STATE_SOLID, 192, 0, 0, [118, 108, 98], 10, 0, 2, [0, 0, 0]);
        set(mat::COPPER, STATE_SOLID, 896, 0, 0, [194, 114, 68], 12, 0, 2, [0, 0, 0]);
        set(mat::COAL, STATE_SOLID, 135, 0, 0, [42, 44, 48], 10, 0, 2, [0, 0, 0]);
        set(mat::ICE, STATE_SOLID, 92, 0, 0, [136, 206, 238], 10, 0, 1, [0, 0, 0]);
        set(mat::MUD, STATE_POWDER, 182, 1, 0, [78, 60, 44], 12, 0, 2, [0, 0, 0]);
        set(mat::CRYSTAL, STATE_SOLID, 265, 0, 0, [88, 214, 198], 14, 2, 1, [84, 232, 218]);
        set(mat::SULFUR, STATE_POWDER, 135, 1, 0, [216, 198, 62], 16, 0, 2, [0, 0, 0]);
        set(mat::GOLD, STATE_POWDER, 1932, 1, 0, [232, 186, 62], 16, 0, 2, [0, 0, 0]);
        set(mat::GLASS, STATE_SOLID, 250, 0, 0, [176, 224, 232], 8, 0, 1, [0, 0, 0]);
        set(mat::DENSE_ROCK, STATE_SOLID, 305, 0, 0, [66, 72, 84], 12, 0, 2, [0, 0, 0]);
        set(mat::SLIME, STATE_LIQUID, 112, 3, 72, [162, 78, 186], 14, 1, 1, [176, 94, 222]);
        set(mat::VAULT_STEEL, STATE_SOLID, 850, 0, 0, [98, 112, 128], 8, 0, 2, [0, 0, 0]);
        set(mat::RUST, STATE_SOLID, 390, 0, 0, [72, 150, 120], 18, 0, 2, [0, 0, 0]);
        set(mat::RUST_FLAKE, STATE_POWDER, 240, 1, 0, [96, 138, 108], 20, 0, 2, [0, 0, 0]);
        t
    }
}

pub struct ArcaneCore {
    pub width: usize,
    pub height: usize,
    pub light_shift: u32,
    pub light_w: usize,
    pub light_h: usize,
    pub cur_stamp: u8,
    pub tick: u32,
    pub rng_state: u32,
    pub active_cells: u32,
    pub mats: MaterialLut,
    pub ids: Vec<u8>,
    pub color_var: Vec<u8>,
    pub wet: Vec<u8>,
    pub life: Vec<u8>,
    pub vel_x: Vec<i16>,
    pub vel_y: Vec<i16>,
    pub stamp: Vec<u8>,
    pub light_r: Vec<u8>,
    pub light_g: Vec<u8>,
    pub light_b: Vec<u8>,
    pub tmp_r: Vec<u8>,
    pub tmp_g: Vec<u8>,
    pub tmp_b: Vec<u8>,
    pub solid_mask: Vec<u8>,
    pub frame_abgr: Vec<u32>,
}

impl ArcaneCore {
    pub fn new(width: usize, height: usize, seed: u32) -> Self {
        let len = width * height;
        let light_shift = 2u32;
        let light_w = (width + 3) >> light_shift;
        let light_h = (height + 3) >> light_shift;
        let l_len = light_w * light_h;
        Self {
            width,
            height,
            light_shift,
            light_w,
            light_h,
            cur_stamp: 1,
            tick: 0,
            rng_state: seed.max(1),
            active_cells: 0,
            mats: MaterialLut::default(),
            ids: vec![0; len],
            color_var: vec![128; len],
            wet: vec![0; len],
            life: vec![0; len],
            vel_x: vec![0; len],
            vel_y: vec![0; len],
            stamp: vec![0; len],
            light_r: vec![180; l_len],
            light_g: vec![186; l_len],
            light_b: vec![200; l_len],
            tmp_r: vec![0; l_len],
            tmp_g: vec![0; l_len],
            tmp_b: vec![0; l_len],
            solid_mask: vec![0; l_len],
            frame_abgr: vec![0xFF00_0000; 720 * 432],
        }
    }

    #[inline]
    fn rand(&mut self) -> u32 {
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng_state = x;
        x
    }

    pub fn paint(&mut self, cx: i32, cy: i32, radius: i32, mat_id: u8) {
        let r2 = radius * radius;
        for dy in -radius..=radius {
            let y = cy + dy;
            if y < 0 || y >= self.height as i32 { continue; }
            for dx in -radius..=radius {
                if dx * dx + dy * dy > r2 { continue; }
                let x = cx + dx;
                if x < 0 || x >= self.width as i32 { continue; }
                let idx = (y as usize) * self.width + (x as usize);
                self.ids[idx] = mat_id;
                self.color_var[idx] = (self.rand() & 255) as u8;
                self.life[idx] = match mat_id {
                    mat::FIRE => 35 + (self.rand() % 30) as u8,
                    mat::STEAM => 55 + (self.rand() % 32) as u8,
                    mat::SMOKE => 160 + (self.rand() % 64) as u8,
                    _ => 0,
                };
            }
        }
    }

    pub fn step(&mut self) {
        self.step_region(0, 0, self.width as i32, self.height as i32);
    }

    pub fn step_region(&mut self, rx0: i32, ry0: i32, rx1: i32, ry1: i32) {
        self.tick = self.tick.wrapping_add(1);
        self.cur_stamp = self.cur_stamp.wrapping_add(1);
        if self.cur_stamp == 0 {
            self.stamp.fill(0);
            self.cur_stamp = 1;
        }
        let cs = self.cur_stamp;
        let w = self.width;
        let h = self.height;
        let x0 = rx0.max(0).min(w as i32) as usize;
        let x1 = rx1.max(x0 as i32).min(w as i32) as usize;
        let y0 = ry0.max(0).min(h.saturating_sub(1) as i32) as usize;
        let y1 = ry1.max(y0 as i32).min(h.saturating_sub(1) as i32) as usize;
        if x1 <= x0 || y1 <= y0 {
            self.active_cells = 0;
            return;
        }
        let span_w = x1 - x0;
        let flip = (self.tick & 1) == 1;
        let mut moved: u32 = 0;

        for y in (y0..y1).rev() {
            let row = y * w;
            for xi in 0..span_w {
                let x = if flip { x1 - 1 - xi } else { x0 + xi };
                let idx = row + x;
                if self.stamp[idx] == cs { continue; }
                let id = self.ids[idx];
                if id == mat::AIR { continue; }
                let st = self.mats.state[id as usize];
                if st == STATE_SOLID { continue; }

                // Elemental reactions
                if id == mat::FIRE {
                    if self.life[idx] <= 1 {
                        self.ids[idx] = if (self.rand() & 3) == 0 { mat::SMOKE } else { mat::AIR };
                        self.life[idx] = 28;
                        self.stamp[idx] = cs;
                        moved += 1;
                        continue;
                    }
                    self.life[idx] -= 1;
                    // Water + Fire -> Steam
                    let below = idx + w;
                    if self.ids[below] == mat::WATER {
                        self.ids[idx] = mat::STEAM;
                        self.ids[below] = mat::STEAM;
                        self.life[idx] = 60;
                        self.stamp[idx] = cs;
                        self.stamp[below] = cs;
                        moved += 1;
                        continue;
                    }
                } else if id == mat::LAVA {
                    let below = idx + w;
                    if self.ids[below] == mat::SAND && (self.rand() & 7) == 0 {
                        self.ids[below] = mat::GLASS;
                        self.stamp[below] = cs;
                        moved += 1;
                    } else if self.ids[below] == mat::WATER {
                        self.ids[below] = mat::STEAM;
                        self.ids[idx] = mat::OBSIDIAN;
                        self.stamp[idx] = cs;
                        self.stamp[below] = cs;
                        moved += 1;
                        continue;
                    }
                } else if id == mat::WATER {
                    let below = idx + w;
                    if self.ids[below] == mat::COPPER && (self.rand() & 31) == 0 {
                        self.ids[below] = mat::RUST;
                        self.stamp[below] = cs;
                    }
                } else if id == mat::ACID {
                    let below = idx + w;
                    let bid = self.ids[below];
                    if bid != mat::AIR && bid != mat::ACID && bid != mat::BEDROCK && bid != mat::GLASS && (self.rand() & 15) == 0 {
                        self.ids[below] = mat::TOXIC_GAS;
                        self.ids[idx] = mat::AIR;
                        self.stamp[idx] = cs;
                        self.stamp[below] = cs;
                        moved += 1;
                        continue;
                    }
                }

                if st == STATE_POWDER {
                    let below = idx + w;
                    if self.ids[below] == mat::AIR || self.mats.state[self.ids[below] as usize] == STATE_LIQUID {
                        let tmp = self.ids[below];
                        let cv = self.color_var[below];
                        self.ids[below] = id;
                        self.color_var[below] = self.color_var[idx];
                        self.ids[idx] = tmp;
                        self.color_var[idx] = cv;
                        self.stamp[below] = cs;
                        self.stamp[idx] = cs;
                        moved += 1;
                    } else {
                        let dir: isize = if ((x as u32 ^ self.tick) & 1) == 0 { -1 } else { 1 };
                        let nx = (x as isize) + dir;
                        if nx >= 0 && nx < w as isize {
                            let diag = below - x + (nx as usize);
                            if self.ids[diag] == mat::AIR {
                                self.ids[diag] = id;
                                self.color_var[diag] = self.color_var[idx];
                                self.ids[idx] = mat::AIR;
                                self.stamp[diag] = cs;
                                self.stamp[idx] = cs;
                                moved += 1;
                            }
                        }
                    }
                } else if st == STATE_LIQUID {
                    // Isolated droplet soaking: lone 1-2px water drops soak into solid surfaces as wetness
                    if id == mat::WATER && y + 1 < h {
                        let bm = self.ids[idx + w];
                        if self.mats.state[bm as usize] == STATE_SOLID {
                            let mut wn = 0u8;
                            if x > 0 && self.ids[idx - 1] == mat::WATER { wn += 1; }
                            if x + 1 < w && self.ids[idx + 1] == mat::WATER { wn += 1; }
                            if y > 0 && self.ids[idx - w] == mat::WATER { wn += 1; }
                            if wn == 0 {
                                self.wet[idx + w] = self.wet[idx + w].saturating_add(160);
                                self.ids[idx] = mat::AIR;
                                self.stamp[idx] = cs;
                                moved += 1;
                                continue;
                            }
                        }
                    }
                    let visc = self.mats.viscosity[id as usize];
                    if visc > 0 && ((self.rand() % 100) as u8) < visc {
                        continue;
                    }
                    let max_run = self.mats.dispersion[id as usize] as i32;
                    let prefer_dir: i32 = if ((x as u32 + self.tick) & 1) == 0 { 1 } else { -1 };
                    let did = unsafe {
                        arcane_cpp_hydrostatic_step(
                            self.ids.as_mut_ptr(),
                            self.color_var.as_mut_ptr(),
                            self.stamp.as_mut_ptr(),
                            w as u32,
                            h as u32,
                            x as u32,
                            y as u32,
                            id,
                            cs,
                            max_run,
                            prefer_dir,
                        )
                    };
                    if did != 0 {
                        moved += 1;
                    }
                } else if st == STATE_GAS {
                    if id == mat::SMOKE {
                        // Smoke lingers much longer and decays slowly
                        if self.life[idx] > 0 && (self.tick & 1) == 0 {
                            self.life[idx] -= 1;
                            if self.life[idx] == 0 {
                                self.ids[idx] = mat::AIR;
                                self.stamp[idx] = cs;
                                moved += 1;
                                continue;
                            }
                        }
                        // Sinusoidal curl/vortex field so plumes twirl, swirl, and eddy
                        let t = (self.tick as f32) * 0.05;
                        let fx = x as f32;
                        let fy = y as f32;
                        let curl_x = (fx * 0.09 + fy * 0.07 + t).sin() + 0.65 * (fy * 0.12 - t * 1.15).cos();
                        let curl_y = (fx * 0.10 - fy * 0.08 + t * 0.9).cos();
                        let drift_x: isize = if curl_x > 0.22 {
                            1
                        } else if curl_x < -0.22 {
                            -1
                        } else if (self.rand() & 3) == 0 {
                            if (self.rand() & 1) == 0 { 1 } else { -1 }
                        } else {
                            0
                        };
                        let step_y: isize = if curl_y < -0.58 && (self.rand() & 3) == 0 {
                            -1
                        } else if curl_y > 0.68 && (self.rand() & 7) == 0 {
                            1
                        } else if (self.rand() & 7) == 0 {
                            -1
                        } else {
                            0
                        };
                        let nx = (x as isize + drift_x).max(1).min((w - 2) as isize) as usize;
                        let ny = (y as isize + step_y).max(2).min((h - 2) as isize) as usize;
                        let ni = ny * w + nx;
                        if ni != idx && (self.ids[ni] == mat::AIR || (self.ids[ni] == mat::STEAM && (self.rand() & 3) == 0)) {
                            let swap_id = self.ids[ni];
                            let swap_cv = self.color_var[ni];
                            let swap_lf = self.life[ni];
                            self.ids[ni] = id;
                            self.color_var[ni] = self.color_var[idx];
                            self.life[ni] = self.life[idx];
                            self.ids[idx] = swap_id;
                            self.color_var[idx] = swap_cv;
                            self.life[idx] = swap_lf;
                            self.stamp[ni] = cs;
                            self.stamp[idx] = cs;
                            moved += 1;
                        } else if drift_x != 0 {
                            let sx = (x as isize + drift_x).max(1).min((w - 2) as isize) as usize;
                            let si = y * w + sx;
                            if self.ids[si] == mat::AIR {
                                self.ids[si] = id;
                                self.color_var[si] = self.color_var[idx];
                                self.life[si] = self.life[idx];
                                self.ids[idx] = mat::AIR;
                                self.stamp[si] = cs;
                                self.stamp[idx] = cs;
                                moved += 1;
                            }
                        }
                    } else if y > 0 {
                        // Steam and other gases rise briskly upward
                        if id == mat::STEAM && self.life[idx] > 0 {
                            self.life[idx] -= 1;
                            if self.life[idx] == 0 {
                                self.ids[idx] = mat::AIR;
                                self.stamp[idx] = cs;
                                moved += 1;
                                continue;
                            }
                        }
                        let above = idx - w;
                        if self.ids[above] == mat::AIR {
                            self.ids[above] = id;
                            self.color_var[above] = self.color_var[idx];
                            self.life[above] = self.life[idx];
                            self.ids[idx] = mat::AIR;
                            self.stamp[above] = cs;
                            self.stamp[idx] = cs;
                            moved += 1;
                        } else if id == mat::STEAM && self.mats.state[self.ids[above] as usize] == STATE_SOLID && (self.rand() & 31) == 0 {
                            self.ids[idx] = mat::WATER;
                            self.stamp[idx] = cs;
                            moved += 1;
                        }
                    }
                }
            }
        }
        self.active_cells = moved;
    }

    pub fn update_lighting(&mut self, ambient_u8: u8) {
        let lw = self.light_w;
        let lh = self.light_h;
        let sh = self.light_shift as usize;
        for ly in 0..lh {
            let wy = (ly << sh).min(self.height - 1);
            for lx in 0..lw {
                let wx = (lx << sh).min(self.width - 1);
                let id = self.ids[wy * self.width + wx] as usize;
                let li = ly * lw + lx;
                self.solid_mask[li] = self.mats.opacity[id];
                let em = self.mats.emissive[id];
                if em > 0 {
                    self.light_r[li] = self.light_r[li].max(self.mats.light_r[id]);
                    self.light_g[li] = self.light_g[li].max(self.mats.light_g[id]);
                    self.light_b[li] = self.light_b[li].max(self.mats.light_b[id]);
                } else {
                    self.light_r[li] = self.light_r[li].max(ambient_u8);
                    self.light_g[li] = self.light_g[li].max(ambient_u8);
                    self.light_b[li] = self.light_b[li].max(ambient_u8);
                }
            }
        }
        unsafe {
            arcane_cpp_gi_blur(
                self.light_r.as_mut_ptr(),
                self.light_g.as_mut_ptr(),
                self.light_b.as_mut_ptr(),
                self.tmp_r.as_mut_ptr(),
                self.tmp_g.as_mut_ptr(),
                self.tmp_b.as_mut_ptr(),
                self.solid_mask.as_ptr(),
                lw as u32,
                lh as u32,
                65,
            );
        }
    }

    pub fn pack_frame(&mut self, cam_x: u32, cam_y: u32, view_w: u32, view_h: u32, ambient_u8: u32) {
        let need = (view_w as usize) * (view_h as usize);
        if self.frame_abgr.len() != need {
            self.frame_abgr.resize(need, 0xFF00_0000);
        }
        unsafe {
            arcane_cpp_pack_abgr(
                self.ids.as_ptr(),
                self.color_var.as_ptr(),
                self.life.as_ptr(),
                self.wet.as_ptr(),
                self.vel_x.as_ptr(),
                self.vel_y.as_ptr(),
                self.mats.color_r.as_ptr(),
                self.mats.color_g.as_ptr(),
                self.mats.color_b.as_ptr(),
                self.mats.jitter.as_ptr(),
                self.mats.emissive.as_ptr(),
                self.light_r.as_ptr(),
                self.light_g.as_ptr(),
                self.light_b.as_ptr(),
                self.width as u32,
                self.height as u32,
                cam_x,
                cam_y,
                view_w,
                view_h,
                self.light_shift,
                self.light_w as u32,
                self.light_h as u32,
                ambient_u8,
                self.tick,
                self.frame_abgr.as_mut_ptr(),
            );
        }
    }
}

thread_local! {
    static CORE: RefCell<Option<ArcaneCore>> = const { RefCell::new(None) };
}

#[no_mangle]
pub extern "C" fn arcane_init(width: u32, height: u32, seed: u32) {
    CORE.with(|c| {
        *c.borrow_mut() = Some(ArcaneCore::new(width as usize, height as usize, seed));
    });
}

#[no_mangle]
pub extern "C" fn arcane_paint(x: i32, y: i32, radius: i32, mat_id: u8) {
    CORE.with(|c| {
        if let Some(core) = c.borrow_mut().as_mut() {
            core.paint(x, y, radius, mat_id);
        }
    });
}

#[no_mangle]
pub extern "C" fn arcane_step() -> u32 {
    CORE.with(|c| {
        if let Some(core) = c.borrow_mut().as_mut() {
            core.step();
            core.active_cells
        } else {
            0
        }
    })
}

#[no_mangle]
pub extern "C" fn arcane_step_region(x0: i32, y0: i32, x1: i32, y1: i32) -> u32 {
    CORE.with(|c| {
        if let Some(core) = c.borrow_mut().as_mut() {
            core.step_region(x0, y0, x1, y1);
            core.active_cells
        } else {
            0
        }
    })
}

#[no_mangle]
pub extern "C" fn arcane_update_lighting(ambient_u8: u32) {
    CORE.with(|c| {
        if let Some(core) = c.borrow_mut().as_mut() {
            core.update_lighting(ambient_u8.min(255) as u8);
        }
    });
}

#[no_mangle]
pub extern "C" fn arcane_pack_frame(cam_x: u32, cam_y: u32, view_w: u32, view_h: u32, ambient_u8: u32) {
    CORE.with(|c| {
        if let Some(core) = c.borrow_mut().as_mut() {
            core.pack_frame(cam_x, cam_y, view_w, view_h, ambient_u8);
        }
    });
}

thread_local! {
    static GI_ARENA: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
}

/// Ensures the float32 GI arena holds `7 * gw * gh` floats laid out as:
/// `[giR, giG, giB, tmpR, tmpG, tmpB, opacity]` and returns its raw pointer.
#[no_mangle]
pub extern "C" fn arcane_gi_arena_ptr(gw: u32, gh: u32) -> *mut f32 {
    let need = (gw as usize) * (gh as usize) * 7;
    GI_ARENA.with(|a| {
        let mut buf = a.borrow_mut();
        if buf.len() < need {
            buf.resize(need, 0.0);
        }
        buf.as_mut_ptr()
    })
}

/// Runs `passes` ping-pong Fake GI diffuse radiance bounces in C++17 directly over the GI arena.
#[no_mangle]
pub extern "C" fn arcane_gi_bounce_f32(gw: u32, gh: u32, passes: u32) {
    let n = (gw as usize) * (gh as usize);
    GI_ARENA.with(|a| {
        let mut buf = a.borrow_mut();
        if buf.len() < n * 7 {
            return;
        }
        let ptr = buf.as_mut_ptr();
        unsafe {
            arcane_cpp_gi_bounce_f32(
                ptr,
                ptr.add(n),
                ptr.add(n * 2),
                ptr.add(n * 3),
                ptr.add(n * 4),
                ptr.add(n * 5),
                ptr.add(n * 6),
                gw,
                gh,
                passes,
            );
        }
    });
}

#[no_mangle]
pub extern "C" fn arcane_ids_ptr() -> *mut u8 {
    CORE.with(|c| {
        c.borrow_mut()
            .as_mut()
            .map(|core| core.ids.as_mut_ptr())
            .unwrap_or(std::ptr::null_mut())
    })
}

#[no_mangle]
pub extern "C" fn arcane_life_ptr() -> *mut u8 {
    CORE.with(|c| {
        c.borrow_mut()
            .as_mut()
            .map(|core| core.life.as_mut_ptr())
            .unwrap_or(std::ptr::null_mut())
    })
}

#[no_mangle]
pub extern "C" fn arcane_color_var_ptr() -> *mut u8 {
    CORE.with(|c| {
        c.borrow_mut()
            .as_mut()
            .map(|core| core.color_var.as_mut_ptr())
            .unwrap_or(std::ptr::null_mut())
    })
}

#[no_mangle]
pub extern "C" fn arcane_wet_ptr() -> *mut u8 {
    CORE.with(|c| {
        c.borrow_mut()
            .as_mut()
            .map(|core| core.wet.as_mut_ptr())
            .unwrap_or(std::ptr::null_mut())
    })
}

#[no_mangle]
pub extern "C" fn arcane_vel_x_ptr() -> *mut i16 {
    CORE.with(|c| {
        c.borrow_mut()
            .as_mut()
            .map(|core| core.vel_x.as_mut_ptr())
            .unwrap_or(std::ptr::null_mut())
    })
}

#[no_mangle]
pub extern "C" fn arcane_vel_y_ptr() -> *mut i16 {
    CORE.with(|c| {
        c.borrow_mut()
            .as_mut()
            .map(|core| core.vel_y.as_mut_ptr())
            .unwrap_or(std::ptr::null_mut())
    })
}

#[no_mangle]
pub extern "C" fn arcane_set_tick(tick: u32) {
    CORE.with(|c| {
        if let Some(core) = c.borrow_mut().as_mut() {
            core.tick = tick;
        }
    });
}

#[no_mangle]
pub extern "C" fn arcane_frame_ptr() -> *const u32 {
    CORE.with(|c| {
        c.borrow()
            .as_ref()
            .map(|core| core.frame_abgr.as_ptr())
            .unwrap_or(std::ptr::null())
    })
}

#[no_mangle]
pub extern "C" fn arcane_frame_len() -> u32 {
    CORE.with(|c| {
        c.borrow()
            .as_ref()
            .map(|core| core.frame_abgr.len() as u32)
            .unwrap_or(0)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpp_kernels_and_reactions_work() {
        let mut core = ArcaneCore::new(128, 96, 42);
        // Stone floor
        for x in 0..128 {
            core.ids[80 * 128 + x] = mat::STONE;
        }
        // Water pillar -> must level out via C++ hydrostatic kernel
        for y in 40..80 {
            core.ids[y * 128 + 64] = mat::WATER;
        }
        for _ in 0..30 {
            core.step();
        }
        let spread = (0..128).filter(|&x| core.ids[79 * 128 + x] == mat::WATER).count();
        assert!(spread > 5, "water should level out horizontally, spread={spread}");

        // Lava resting directly on sand supported by stone -> glass
        core.ids[79 * 128 + 20] = mat::SAND;
        core.ids[78 * 128 + 20] = mat::LAVA;
        for _ in 0..96 {
            core.step();
        }
        let has_glass = core.ids.iter().any(|&id| id == mat::GLASS);
        assert!(has_glass, "lava over sand should convert sand into glass");

        // C++ lighting blur + ABGR pack
        core.update_lighting(32);
        core.pack_frame(0, 0, 128, 96, 32);
        assert!(core.frame_abgr.iter().any(|&p| (p & 0x00FF_FFFF) != 0));
    }

    #[test]
    fn smoke_and_steam_are_distinct() {
        let mut core = ArcaneCore::new(128, 96, 7);
        core.paint(40, 60, 2, mat::STEAM);
        core.paint(88, 60, 2, mat::SMOKE);

        // Compare rendered colors immediately
        core.pack_frame(0, 0, 128, 96, 255);
        let steam_px = core.frame_abgr[60 * 128 + 40];
        let smoke_px = core.frame_abgr[60 * 128 + 88];
        let steam_luma = (steam_px & 0xFF) + ((steam_px >> 8) & 0xFF) + ((steam_px >> 16) & 0xFF);
        let smoke_luma = (smoke_px & 0xFF) + ((smoke_px >> 8) & 0xFF) + ((smoke_px >> 16) & 0xFF);
        assert!(steam_luma > smoke_luma + 180, "steam ({steam_luma}) must be much brighter than smoke ({smoke_luma})");

        // Step 40 ticks: smoke must linger and curl sideways while steam rises briskly
        for _ in 0..40 {
            core.step();
        }
        let mut smoke_xs = Vec::new();
        let mut smoke_ys = Vec::new();
        let mut steam_ys = Vec::new();
        for y in 0..96 {
            for x in 0..128 {
                let id = core.ids[y * 128 + x];
                if id == mat::SMOKE {
                    smoke_xs.push(x as i32);
                    smoke_ys.push(y as i32);
                } else if id == mat::STEAM {
                    steam_ys.push(y as i32);
                }
            }
        }
        assert!(!smoke_ys.is_empty(), "smoke should linger after 40 ticks");
        let avg_smoke_y = smoke_ys.iter().sum::<i32>() as f32 / smoke_ys.len() as f32;
        if !steam_ys.is_empty() {
            let avg_steam_y = steam_ys.iter().sum::<i32>() as f32 / steam_ys.len() as f32;
            assert!(avg_smoke_y > avg_steam_y + 10.0, "smoke ({avg_smoke_y}) should linger lower than briskly rising steam ({avg_steam_y})");
        }
        let min_x = *smoke_xs.iter().min().unwrap();
        let max_x = *smoke_xs.iter().max().unwrap();
        assert!(max_x - min_x >= 4, "smoke should curl and swirl sideways (spread={})", max_x - min_x);
    }

    #[test]
    fn water_matches_prototype_physics() {
        let mut core = ArcaneCore::new(64, 64, 99);
        // Stone floor at y=50
        for x in 0..64 {
            core.ids[50 * 64 + x] = mat::STONE;
        }
        // 1. Single isolated drop must soak into stone floor as wetness instead of staying/bouncing
        core.ids[49 * 64 + 16] = mat::WATER;
        core.step();
        assert_eq!(core.ids[49 * 64 + 16], mat::AIR, "isolated water drop should soak into floor");
        assert!(core.wet[50 * 64 + 16] >= 120, "stone floor under soaked drop should become wet");

        // 2. Water depth/crest shading: surface crest must be brighter than deep interior
        for y in 40..50 {
            for x in 30..40 {
                core.ids[y * 64 + x] = mat::WATER;
            }
        }
        core.pack_frame(0, 0, 64, 64, 255);
        let crest_px = core.frame_abgr[40 * 64 + 35];
        let deep_px = core.frame_abgr[48 * 64 + 35];
        let crest_luma = (crest_px & 0xFF) + ((crest_px >> 8) & 0xFF) + ((crest_px >> 16) & 0xFF);
        let deep_luma = (deep_px & 0xFF) + ((deep_px >> 8) & 0xFF) + ((deep_px >> 16) & 0xFF);
        assert!(crest_luma > deep_luma + 80, "water crest ({crest_luma}) must be brighter than deep pool ({deep_luma})");
    }
}
