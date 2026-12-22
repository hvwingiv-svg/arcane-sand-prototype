#include <stdint.h>
#include <stddef.h>

extern "C" {

static inline int32_t clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

static inline int32_t abs_i32(int32_t v) {
    return v < 0 ? -v : v;
}

static inline int32_t is_solid_mat(uint8_t m) {
    // Matches STATE.SOLID in src/materials.js
    return (m == 1 || m == 2 || m == 3 || m == 4 || m == 16 || m == 17 ||
            m == 18 || m == 19 || m == 20 || m == 21 || m == 22 || m == 23 ||
            m == 25 || m == 28 || m == 29 || m == 31 || m == 32);
}

static inline int32_t is_gas_mat(uint8_t m) {
    return (m == 11 || m == 12 || m == 13 || m == 14 || m == 15);
}

// Full-parity ABGR32 pixel packer mirroring `src/renderer.js` element shaders:
// Fire blackbody flames, Water depth absorption/caustics/velocity seafoam,
// Lava incandescent veins + slag crust, Slime glossy gel, Oil rainbow thin-film,
// Acid boiling fizz/froth, billowing dark charcoal Smoke, bright airy Steam, and Wetness.
void arcane_cpp_pack_abgr(
    const uint8_t* __restrict ids,
    const uint8_t* __restrict color_var,
    const uint8_t* __restrict life,
    const uint8_t* __restrict wet,
    const int16_t* __restrict vel_x,
    const int16_t* __restrict vel_y,
    const uint8_t* __restrict mat_r,
    const uint8_t* __restrict mat_g,
    const uint8_t* __restrict mat_b,
    const uint8_t* __restrict mat_jitter,
    const uint8_t* __restrict mat_emissive,
    const uint8_t* __restrict light_r,
    const uint8_t* __restrict light_g,
    const uint8_t* __restrict light_b,
    uint32_t world_w,
    uint32_t world_h,
    uint32_t cam_x,
    uint32_t cam_y,
    uint32_t view_w,
    uint32_t view_h,
    uint32_t light_shift,
    uint32_t light_w,
    uint32_t light_h,
    uint32_t ambient_u8,
    uint32_t tick,
    uint32_t* __restrict out_abgr
) {
    if (!ids || !out_abgr || world_w == 0 || world_h == 0) return;
    uint32_t sky_cut = world_h >> 2;
    uint32_t abyss_start = (world_h * 78u) / 100u;

    for (uint32_t vy = 0; vy < view_h; ++vy) {
        uint32_t wy = cam_y + vy;
        if (wy >= world_h) wy = world_h - 1;
        uint32_t w_row = wy * world_w;
        uint32_t o_row = vy * view_w;
        uint32_t ly = wy >> light_shift;
        if (ly >= light_h) ly = light_h - 1;
        uint32_t l_row = ly * light_w;
        bool is_sky = wy < sky_cut;
        bool is_abyss = wy > abyss_start;

        for (uint32_t vx = 0; vx < view_w; ++vx) {
            uint32_t wx = cam_x + vx;
            if (wx >= world_w) wx = world_w - 1;
            uint32_t wi = w_row + wx;
            uint8_t m = ids[wi];

            uint32_t tex = (((wx * 37u) ^ (wy * 17u)) & 7u);
            int32_t bg_r = 16 + (int32_t)tex;
            int32_t bg_g = 20 + (int32_t)tex;
            int32_t bg_b = 27 + (int32_t)tex;
            if (is_sky) { bg_r -= 2; bg_g += 4; bg_b += 12; }
            else if (is_abyss) { bg_r += 10; bg_b -= 5; }
            bg_r = clamp_i32(bg_r, 0, 255);
            bg_g = clamp_i32(bg_g, 0, 255);
            bg_b = clamp_i32(bg_b, 0, 255);

            if (m == 0) {
                out_abgr[o_row + vx] = 0xFF000000u | ((uint32_t)bg_b << 16) | ((uint32_t)bg_g << 8) | (uint32_t)bg_r;
                continue;
            }

            int32_t v = (int32_t)color_var[wi] - 128;
            int32_t j = (int32_t)mat_jitter[m];
            int32_t dv = (v * j) / 128;
            int32_t r = clamp_i32((int32_t)mat_r[m] + dv, 0, 255);
            int32_t g = clamp_i32((int32_t)mat_g[m] + dv, 0, 255);
            int32_t b = clamp_i32((int32_t)mat_b[m] + dv, 0, 255);

            bool air_up = wy > 0 && ids[wi - world_w] == 0;
            bool air_side = (wx > 0 && ids[wi - 1] == 0) || (wx + 1 < world_w && ids[wi + 1] == 0);
            uint32_t l_val = life ? life[wi] : 0u;

            if (m == 11u) {
                // FIRE: Multi-stage blackbody flame
                int32_t flick = (int32_t)((wx * 3u + wy * 5u + tick * 3u) & 7u) - 3;
                if (l_val > 34u) {
                    r = 255; g = clamp_i32(242 + flick * 3, 0, 255); b = clamp_i32(178 + flick * 8, 120, 255);
                } else if (l_val > 16u) {
                    r = 255; g = clamp_i32(146 + flick * 10, 84, 210); b = clamp_i32(36 + flick * 4, 16, 255);
                } else {
                    int32_t a = clamp_i32((int32_t)l_val * 14, 64, 230);
                    int32_t ia = 255 - a;
                    r = (224 * a + bg_r * ia) >> 8;
                    g = (56 * a + bg_g * ia) >> 8;
                    b = (18 * a + bg_b * ia) >> 8;
                }
            } else if (m == 7u) {
                // WATER: Translucent depth-shaded water + caustics + velocity-reactive seafoam!
                bool deep = !air_up && wy > 3 && ids[wi - world_w * 4u] == 7u;
                int32_t spd = 0;
                if (vel_x && vel_y) spd = abs_i32(vel_x[wi]) + abs_i32(vel_y[wi]);
                int32_t caustic = ((((wx + (tick >> 2)) ^ (wy - (tick >> 3))) & 7u) == 0u) ? 18 : 0;
                int32_t foam = spd > 220 ? clamp_i32(((spd - 210) >> 2) + (int32_t)((wx + wy + tick) & 3u) * 14, 0, 145) : 0;
                int32_t crest = air_up ? 72 : (air_side ? 36 : 0);
                int32_t depth_dark = deep ? -22 : 12;
                int32_t wr = clamp_i32(36 + depth_dark + caustic + crest + foam, 14, 255);
                int32_t wg = clamp_i32(146 + depth_dark + caustic + crest + ((foam * 5) >> 2), 68, 255);
                int32_t wb = clamp_i32(224 + (depth_dark >> 1) + (caustic >> 1) + (crest >> 1) + (foam >> 1), 140, 255);
                int32_t alpha = clamp_i32((deep ? 222 : 178) + (foam >> 1) + (crest >> 1), 0, 248);
                int32_t ia = 255 - alpha;
                r = (wr * alpha + bg_r * ia) >> 8;
                g = (wg * alpha + bg_g * ia) >> 8;
                b = (wb * alpha + bg_b * ia) >> 8;
            } else if (m == 10u) {
                // LAVA: Incandescent convective core + cooling basaltic slag crust with glowing veins
                bool air_edge = air_up || air_side;
                uint32_t vein = (wx * 2u + wy * 3u + (tick >> 3)) & 15u;
                if (air_edge) {
                    if (vein <= 2u) { r = 255; g = 186; b = 52; }
                    else { r = 104 + (v & 15); g = 26 + (v & 7); b = 18; }
                } else {
                    uint32_t pulse = ((wx >> 1) + (wy >> 1) + (tick >> 4)) & 7u;
                    bool hot = vein <= 2u || pulse == 0u;
                    r = hot ? 255 : clamp_i32(224 + (v & 15), 0, 255);
                    g = hot ? 214 : clamp_i32(86 + (int32_t)pulse * 14 + (v & 15), 48, 255);
                    b = hot ? 76 : 16 + ((int32_t)pulse << 1);
                }
            } else if (m == 30u) {
                // SLIME: Glossy translucent magenta-violet gel
                bool stick_wall = (wx > 0 && is_solid_mat(ids[wi - 1]))
                    || (wx + 1 < world_w && is_solid_mat(ids[wi + 1]))
                    || (wy > 0 && is_solid_mat(ids[wi - world_w]));
                int32_t bubble = ((((wx + (wy >> 1)) & 7u) == 1u) && (((wy - (tick >> 4)) & 7u) == 2u)) ? 62 : 0;
                int32_t spec = (air_up || stick_wall) ? 54 : 0;
                int32_t sr = clamp_i32(168 + (v >> 1) + spec + bubble, 0, 255);
                int32_t sg = clamp_i32(68 + (v >> 1) + spec + bubble, 0, 238);
                int32_t sb = clamp_i32(206 + (v >> 1) + spec + (bubble >> 1), 0, 255);
                int32_t alpha = (air_up || stick_wall) ? 228 : 186;
                int32_t ia = 255 - alpha;
                r = (sr * alpha + bg_r * ia) >> 8;
                g = (sg * alpha + bg_g * ia) >> 8;
                b = (sb * alpha + bg_b * ia) >> 8;
            } else if (m == 8u) {
                // OIL: Deep glossy petrol-black with animated rainbow thin-film iridescence
                uint32_t phase = (wx + (wy << 1) + (tick >> 2)) & 31u;
                int32_t ir_r = 0, ir_g = 0, ir_b = 0;
                if (phase < 6u) { ir_r = 14; ir_g = 58; ir_b = 72; }
                else if (phase < 12u) { ir_r = 54; ir_g = 22; ir_b = 70; }
                else if (phase < 17u) { ir_r = 68; ir_g = 52; ir_b = 18; }
                int32_t scale = air_up ? 2 : 1;
                r = clamp_i32(22 + (v & 7) + ir_r * scale + (air_up ? 18 : 0), 0, 210);
                g = clamp_i32(20 + (v & 7) + ir_g * scale + (air_up ? 16 : 0), 0, 210);
                b = clamp_i32(28 + (v & 7) + ir_b * scale + (air_up ? 20 : 0), 0, 225);
            } else if (m == 9u) {
                // ACID: Boiling neon chartreuse with rapid rising fizz & caustic froth
                bool touch_corrode = (wy + 1 < world_h && is_solid_mat(ids[wi + world_w]))
                    || (wx > 0 && is_solid_mat(ids[wi - 1]))
                    || (wx + 1 < world_w && is_solid_mat(ids[wi + 1]));
                int32_t fizz = (((wx * 5u + (wy + (tick >> 1)) * 3u) & 15u) == 0u) ? 95 : 0;
                int32_t froth = touch_corrode ? (48 + (int32_t)((wx + tick * 2u) & 3u) * 18) : 0;
                int32_t crest = air_up ? 42 : 0;
                r = clamp_i32(108 + fizz + froth + crest, 0, 248);
                g = clamp_i32(238 + (fizz >> 1) + (froth >> 2), 0, 255);
                b = clamp_i32(44 + fizz + froth + (crest >> 1), 0, 210);
            } else if (m == 13u) {
                // SMOKE: Billowing dark charcoal soot ribbons
                int32_t wave = (int32_t)(((wx * 5u + wy * 3u + (tick >> 1)) & 31u)) - 16;
                int32_t billow = (wave < 0 ? -wave : wave) - 8 + (v >> 1);
                int32_t gr = clamp_i32(42 + billow, 16, 110);
                int32_t gg = clamp_i32(44 + billow, 16, 110);
                int32_t gb = clamp_i32(52 + billow, 20, 120);
                int32_t alpha = l_val > 0 ? clamp_i32((int32_t)l_val * 2 + 40, 48, 205) : 205;
                int32_t ia = 255 - alpha;
                r = (gr * alpha + bg_r * ia) >> 8;
                g = (gg * alpha + bg_g * ia) >> 8;
                b = (gb * alpha + bg_b * ia) >> 8;
            } else if (m == 12u) {
                // STEAM: Bright, crisp, airy translucent vapor
                int32_t wisp = (((wx + (wy >> 1) - (tick >> 1)) & 7u) < 2u) ? 20 : 0;
                int32_t gr = clamp_i32(222 + (v >> 2) + wisp, 0, 255);
                int32_t gg = clamp_i32(236 + (v >> 2) + wisp, 0, 255);
                int32_t gb = clamp_i32(250 + (v >> 2) + wisp, 0, 255);
                int32_t alpha = l_val > 0 ? clamp_i32((int32_t)l_val * 3 + 22, 28, 128) : 128;
                int32_t ia = 255 - alpha;
                r = (gr * alpha + bg_r * ia) >> 8;
                g = (gg * alpha + bg_g * ia) >> 8;
                b = (gb * alpha + bg_b * ia) >> 8;
            } else {
                uint32_t lx = wx >> light_shift;
                if (lx >= light_w) lx = light_w - 1;
                uint32_t li = l_row + lx;
                uint32_t lr = light_r ? light_r[li] : 255u;
                uint32_t lg = light_g ? light_g[li] : 255u;
                uint32_t lb = light_b ? light_b[li] : 255u;
                if (lr < ambient_u8) lr = ambient_u8;
                if (lg < ambient_u8) lg = ambient_u8;
                if (lb < ambient_u8) lb = ambient_u8;
                r = (int32_t)(((uint32_t)r * lr) / 255u);
                g = (int32_t)(((uint32_t)g * lg) / 255u);
                b = (int32_t)(((uint32_t)b * lb) / 255u);
                uint32_t em = mat_emissive[m];
                if (em > 0) {
                    uint32_t boost = em * 52u;
                    r = clamp_i32(r + (int32_t)(((uint32_t)r * boost) / 255u), 0, 255);
                    g = clamp_i32(g + (int32_t)(((uint32_t)g * boost) / 255u), 0, 255);
                    b = clamp_i32(b + (int32_t)(((uint32_t)b * boost) / 255u), 0, 255);
                }
            }

            if (wet && wet[wi]) {
                int32_t wv = wet[wi];
                r = clamp_i32(r - (r * (wv * 32 / 255)) / 100, 0, 255);
                g = clamp_i32(g - (g * (wv * 20 / 255)) / 100, 0, 255);
                b = clamp_i32(b + (wv * 18 / 255) + ((((wi + tick) & 31u) == 0u) ? 20 : 0), 0, 255);
            }

            out_abgr[o_row + vx] = 0xFF000000u | ((uint32_t)b << 16) | ((uint32_t)g << 8) | (uint32_t)r;
        }
    }
}

// Fast 2-pass fake-GI diffuse bounce + temporal stabilization kernel (eliminates flicker).
void arcane_cpp_gi_blur(
    uint8_t* __restrict r,
    uint8_t* __restrict g,
    uint8_t* __restrict b,
    uint8_t* __restrict tmp_r,
    uint8_t* __restrict tmp_g,
    uint8_t* __restrict tmp_b,
    const uint8_t* __restrict solid_mask,
    uint32_t lw,
    uint32_t lh,
    uint32_t blend_prev_pct
) {
    if (lw < 3 || lh < 3) return;
    for (uint32_t y = 0; y < lh; ++y) {
        uint32_t row = y * lw;
        tmp_r[row] = r[row]; tmp_g[row] = g[row]; tmp_b[row] = b[row];
        tmp_r[row + lw - 1] = r[row + lw - 1];
        tmp_g[row + lw - 1] = g[row + lw - 1];
        tmp_b[row + lw - 1] = b[row + lw - 1];
        for (uint32_t x = 1; x + 1 < lw; ++x) {
            uint32_t i = row + x;
            if (solid_mask && solid_mask[i] >= 2) {
                tmp_r[i] = r[i]; tmp_g[i] = g[i]; tmp_b[i] = b[i];
                continue;
            }
            tmp_r[i] = (uint8_t)(((uint32_t)r[i - 1] + (uint32_t)r[i] * 2u + (uint32_t)r[i + 1]) >> 2);
            tmp_g[i] = (uint8_t)(((uint32_t)g[i - 1] + (uint32_t)g[i] * 2u + (uint32_t)g[i + 1]) >> 2);
            tmp_b[i] = (uint8_t)(((uint32_t)b[i - 1] + (uint32_t)b[i] * 2u + (uint32_t)b[i + 1]) >> 2);
        }
    }
    uint32_t keep = blend_prev_pct > 100 ? 100 : blend_prev_pct;
    uint32_t inv = 100u - keep;
    for (uint32_t y = 1; y + 1 < lh; ++y) {
        uint32_t row = y * lw;
        for (uint32_t x = 0; x < lw; ++x) {
            uint32_t i = row + x;
            uint32_t nr = ((uint32_t)tmp_r[i - lw] + (uint32_t)tmp_r[i] * 2u + (uint32_t)tmp_r[i + lw]) >> 2;
            uint32_t ng = ((uint32_t)tmp_g[i - lw] + (uint32_t)tmp_g[i] * 2u + (uint32_t)tmp_g[i + lw]) >> 2;
            uint32_t nb = ((uint32_t)tmp_b[i - lw] + (uint32_t)tmp_b[i] * 2u + (uint32_t)tmp_b[i + lw]) >> 2;
            r[i] = (uint8_t)((r[i] * keep + nr * inv) / 100u);
            g[i] = (uint8_t)((g[i] * keep + ng * inv) / 100u);
            b[i] = (uint8_t)((b[i] * keep + nb * inv) / 100u);
        }
    }
}

// Zero-gap contiguous hydrostatic leveling + waterfall abyss guard (mirrors `src/world.js` `_stepLiquid`).
int32_t arcane_cpp_hydrostatic_step(
    uint8_t* __restrict ids,
    uint8_t* __restrict color_var,
    uint8_t* __restrict stamp,
    uint32_t w,
    uint32_t h,
    uint32_t x,
    uint32_t y,
    uint8_t liquid_id,
    uint8_t cur_stamp,
    int32_t max_run,
    int32_t prefer_dir
) {
    if (y + 1 >= h) return 0;
    uint32_t idx = y * w + x;
    uint32_t below = idx + w;
    uint8_t bm = ids[below];
    if (bm == 0 || is_gas_mat(bm)) {
        ids[below] = liquid_id;
        color_var[below] = color_var[idx];
        stamp[below] = cur_stamp;
        ids[idx] = bm;
        stamp[idx] = cur_stamp;
        return 1;
    }

    bool has_fluid_above = (y > 0 && ids[idx - w] == liquid_id);
    bool on_liquid = (bm == liquid_id);
    bool allow_flat_spread = (has_fluid_above || on_liquid);

    int32_t best_x = -1;
    int32_t best_y = (int32_t)y;
    int32_t best_score = 9999;

    int32_t dirs[2] = { prefer_dir >= 0 ? 1 : -1, prefer_dir >= 0 ? -1 : 1 };
    for (int p = 0; p < 2; ++p) {
        int32_t d = dirs[p];
        int32_t first_open_x = -1;
        for (int32_t step = 1; step <= max_run; ++step) {
            int32_t tx = (int32_t)x + d * step;
            if (tx < 1 || tx >= (int32_t)w - 1) break;
            uint32_t ti = y * w + (uint32_t)tx;
            uint8_t tm = ids[ti];
            if (tm == liquid_id) {
                uint8_t btm = ids[ti + w];
                if (btm == 0 || is_gas_mat(btm)) {
                    uint8_t btm2 = (y + 2 < h) ? ids[ti + w * 2u] : 18;
                    if (btm2 == 0 || is_gas_mat(btm2)) break;
                }
                continue;
            }
            if (tm == 0 || is_gas_mat(tm)) {
                uint8_t bt = ids[ti + w];
                if (bt == 0 || is_gas_mat(bt)) {
                    int32_t score = step - 40;
                    if (score < best_score) {
                        best_score = score;
                        best_x = tx;
                        best_y = (int32_t)y + 1;
                    }
                    break;
                }
                // Guard against skimming horizontally across an unsupported waterfall column
                bool over_abyss = false;
                if (bt == liquid_id) {
                    for (uint32_t d2 = 2; d2 <= 24 && y + d2 < h; ++d2) {
                        uint8_t cm = ids[(y + d2) * w + (uint32_t)tx];
                        if (cm == 0 || is_gas_mat(cm)) {
                            uint8_t nm2 = (y + d2 + 1 < h) ? ids[(y + d2 + 1) * w + (uint32_t)tx] : 18;
                            if (nm2 == 0 || is_gas_mat(nm2)) { over_abyss = true; break; }
                            continue;
                        }
                        if (cm != liquid_id) break;
                    }
                }
                if (over_abyss) {
                    if (stamp[ti] != cur_stamp) {
                        int32_t score = step - 24;
                        if (score < best_score) {
                            best_score = score;
                            best_x = tx;
                            best_y = (int32_t)y;
                        }
                    }
                    break;
                }
                if (first_open_x < 0 && stamp[ti] != cur_stamp) {
                    first_open_x = tx;
                }
                if (on_liquid && bt == liquid_id) continue;
                if (allow_flat_spread && first_open_x >= 0) {
                    int32_t fs = abs_i32(first_open_x - (int32_t)x);
                    if (fs < best_score) {
                        best_score = fs;
                        best_x = first_open_x;
                        best_y = (int32_t)y;
                    }
                }
                break;
            }
            break;
        }
        if (best_x < 0 && first_open_x >= 0 && allow_flat_spread) {
            int32_t fs = abs_i32(first_open_x - (int32_t)x);
            if (fs < best_score) {
                best_score = fs;
                best_x = first_open_x;
                best_y = (int32_t)y;
            }
        }
    }

    if (best_x >= 0) {
        uint32_t dest = (uint32_t)best_y * w + (uint32_t)best_x;
        uint8_t dm = ids[dest];
        uint8_t dcv = color_var[dest];
        ids[dest] = liquid_id;
        color_var[dest] = color_var[idx];
        stamp[dest] = cur_stamp;
        ids[idx] = dm;
        color_var[idx] = dcv;
        stamp[idx] = cur_stamp;
        return 1;
    }
    return 0;
}

// Exact float32 4-pass Fake GI diffuse radiance bounce matching `src/lighting.js` Pass 3.
void arcane_cpp_gi_bounce_f32(
    float* __restrict gi_r,
    float* __restrict gi_g,
    float* __restrict gi_b,
    float* __restrict tmp_r,
    float* __restrict tmp_g,
    float* __restrict tmp_b,
    const float* __restrict opacity,
    uint32_t gw,
    uint32_t gh,
    uint32_t passes
) {
    if (!gi_r || !tmp_r || !opacity || gw < 3 || gh < 3) return;
    for (uint32_t pass = 0; pass < passes; ++pass) {
        const float* src_r = (pass & 1u) == 0 ? gi_r : tmp_r;
        const float* src_g = (pass & 1u) == 0 ? gi_g : tmp_g;
        const float* src_b = (pass & 1u) == 0 ? gi_b : tmp_b;
        float* dst_r = (pass & 1u) == 0 ? tmp_r : gi_r;
        float* dst_g = (pass & 1u) == 0 ? tmp_g : gi_g;
        float* dst_b = (pass & 1u) == 0 ? tmp_b : gi_b;

        for (uint32_t gy = 1; gy + 1 < gh; ++gy) {
            uint32_t row = gy * gw;
            for (uint32_t gx = 1; gx + 1 < gw; ++gx) {
                uint32_t i = row + gx;
                float transmit = opacity[i] > 0.7f ? 0.36f : 0.86f;
                float ar = (src_r[i] * 2.0f + src_r[i - 1] + src_r[i + 1] + src_r[i - gw] + src_r[i + gw]) * 0.16666667f;
                float ag = (src_g[i] * 2.0f + src_g[i - 1] + src_g[i + 1] + src_g[i - gw] + src_g[i + gw]) * 0.16666667f;
                float ab = (src_b[i] * 2.0f + src_b[i - 1] + src_b[i + 1] + src_b[i - gw] + src_b[i + gw]) * 0.16666667f;
                dst_r[i] = ar * transmit;
                dst_g[i] = ag * transmit;
                dst_b[i] = ab * transmit;
            }
        }
    }
}

} // extern "C"
