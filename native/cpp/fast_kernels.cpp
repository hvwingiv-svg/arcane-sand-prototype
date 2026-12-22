#include <stdint.h>
#include <stddef.h>

extern "C" {

// Fast cache-friendly ABGR32 pixel packer (matches HTML5 Canvas ImageData little-endian layout: 0xAABBGGRR).
void arcane_cpp_pack_abgr(
    const uint8_t* __restrict ids,
    const uint8_t* __restrict color_var,
    const uint8_t* __restrict wet,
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

            if (m == 0) {
                uint32_t tex = (((wx * 37u) ^ (wy * 17u)) & 7u);
                int32_t br = 16 + (int32_t)tex;
                int32_t bg = 20 + (int32_t)tex;
                int32_t bb = 27 + (int32_t)tex;
                if (is_sky) { br -= 2; bg += 4; bb += 12; }
                else if (is_abyss) { br += 10; bb -= 5; }
                if (br < 0) br = 0; else if (br > 255) br = 255;
                if (bg < 0) bg = 0; else if (bg > 255) bg = 255;
                if (bb < 0) bb = 0; else if (bb > 255) bb = 255;
                out_abgr[o_row + vx] = 0xFF000000u | ((uint32_t)bb << 16) | ((uint32_t)bg << 8) | (uint32_t)br;
                continue;
            }

            int32_t j = (int32_t)mat_jitter[m];
            int32_t dv = ((int32_t)color_var[wi] - 128) * j / 128;

            int32_t br = (int32_t)mat_r[m] + dv;
            int32_t bg = (int32_t)mat_g[m] + dv;
            int32_t bb = (int32_t)mat_b[m] + dv;
            if (br < 0) br = 0; else if (br > 255) br = 255;
            if (bg < 0) bg = 0; else if (bg > 255) bg = 255;
            if (bb < 0) bb = 0; else if (bb > 255) bb = 255;

            if (wet && wet[wi]) {
                uint32_t wv = wet[wi];
                br -= (br * (int32_t)(wv * 32u / 255u)) / 100;
                bg -= (bg * (int32_t)(wv * 20u / 255u)) / 100;
                bb += (int32_t)(wv * 18u / 255u);
                if (br < 0) br = 0;
                if (bg < 0) bg = 0;
                if (bb > 255) bb = 255;
            }

            // Distinct billowing dark charcoal SMOKE (13) vs bright crisp translucent STEAM (12)
            if (m == 13u || m == 12u) {
                uint32_t tex = (((wx * 37u) ^ (wy * 17u)) & 7u);
                int32_t bg_r = 16 + (int32_t)tex + (is_abyss ? 10 : (is_sky ? -2 : 0));
                int32_t bg_g = 20 + (int32_t)tex + (is_sky ? 4 : 0);
                int32_t bg_b = 27 + (int32_t)tex + (is_sky ? 12 : (is_abyss ? -5 : 0));
                if (m == 13u) {
                    // Billowing soot ribbons driven by coordinate wave
                    int32_t wave = (int32_t)(((wx * 5u + wy * 3u) & 31u)) - 16;
                    int32_t billow = (wave < 0 ? -wave : wave) - 8;
                    int32_t gr = 38 + billow + (dv >> 1);
                    int32_t gg = 40 + billow + (dv >> 1);
                    int32_t gb = 48 + billow + (dv >> 1);
                    if (gr < 16) gr = 16; if (gg < 16) gg = 16; if (gb < 20) gb = 20;
                    const int32_t a = 208;
                    const int32_t ia = 255 - a;
                    br = (gr * a + bg_r * ia) >> 8;
                    bg = (gg * a + bg_g * ia) >> 8;
                    bb = (gb * a + bg_b * ia) >> 8;
                } else {
                    // Bright, crisp, airy translucent steam vapor
                    int32_t wisp = (((wx + (wy >> 1)) & 7u) < 2u) ? 20 : 0;
                    int32_t gr = 220 + (dv >> 2) + wisp;
                    int32_t gg = 236 + (dv >> 2) + wisp;
                    int32_t gb = 250 + (dv >> 2) + wisp;
                    if (gr > 255) gr = 255; if (gg > 255) gg = 255; if (gb > 255) gb = 255;
                    const int32_t a = 128;
                    const int32_t ia = 255 - a;
                    br = (gr * a + bg_r * ia) >> 8;
                    bg = (gg * a + bg_g * ia) >> 8;
                    bb = (gb * a + bg_b * ia) >> 8;
                }
            }

            uint32_t lx = wx >> light_shift;
            if (lx >= light_w) lx = light_w - 1;
            uint32_t li = l_row + lx;

            uint32_t lr = light_r ? light_r[li] : 255u;
            uint32_t lg = light_g ? light_g[li] : 255u;
            uint32_t lb = light_b ? light_b[li] : 255u;
            if (lr < ambient_u8) lr = ambient_u8;
            if (lg < ambient_u8) lg = ambient_u8;
            if (lb < ambient_u8) lb = ambient_u8;

            uint32_t em = mat_emissive[m];
            uint32_t r = ((uint32_t)br * lr) / 255u;
            uint32_t g = ((uint32_t)bg * lg) / 255u;
            uint32_t b = ((uint32_t)bb * lb) / 255u;
            if (em > 0) {
                uint32_t boost = em * 52u;
                r += ((uint32_t)br * boost) / 255u;
                g += ((uint32_t)bg * boost) / 255u;
                b += ((uint32_t)bb * boost) / 255u;
                if (r > 255u) r = 255u;
                if (g > 255u) g = 255u;
                if (b > 255u) b = 255u;
            }

            out_abgr[o_row + vx] = 0xFF000000u | (b << 16) | (g << 8) | r;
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
    // Horizontal pass (3-tap weighted)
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
    // Vertical pass + temporal blend with previous frame buffer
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

// Fast horizontal hydrostatic leveling pass for a single liquid cell at (x, y).
// Scans up to `max_run` pixels left/right to immediately drop liquid into lower basins.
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
    if (ids[below] == 0) {
        ids[below] = liquid_id;
        color_var[below] = color_var[idx];
        stamp[below] = cur_stamp;
        ids[idx] = 0;
        stamp[idx] = cur_stamp;
        return 1;
    }

    int32_t dirs[2] = { prefer_dir >= 0 ? 1 : -1, prefer_dir >= 0 ? -1 : 1 };
    for (int d = 0; d < 2; ++d) {
        int32_t dir = dirs[d];
        for (int32_t dist = 1; dist <= max_run; ++dist) {
            int32_t nx = (int32_t)x + dir * dist;
            if (nx < 0 || nx >= (int32_t)w) break;
            uint32_t side = y * w + (uint32_t)nx;
            uint8_t sid = ids[side];
            if (sid == 0) {
                uint32_t side_below = side + w;
                if (ids[side_below] == 0 || dist == max_run) {
                    ids[side] = liquid_id;
                    color_var[side] = color_var[idx];
                    stamp[side] = cur_stamp;
                    ids[idx] = 0;
                    stamp[idx] = cur_stamp;
                    return 1;
                }
            } else if (sid != liquid_id) {
                break;
            }
        }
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
