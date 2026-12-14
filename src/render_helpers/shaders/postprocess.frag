uniform float noise;
uniform float saturation;
uniform vec4 bg_color;
uniform float ascii_mix;  // below 0 = ASCII off
uniform float ascii_cell;

// Sin-less white noise by David Hoskins (MIT License).
// https://www.shadertoy.com/view/4djSRW
float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

vec3 saturate(vec3 color, float sat) {
    const vec3 w = vec3(0.2126, 0.7152, 0.0722);
    return mix(vec3(dot(color, w)), color, sat);
}

float ascii_luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// 5x7 procedural monospace bitmap font (GLSL ES 1.00 compatible, no bitwise ops):
//   0..9:  " .:-=+*#%@"
//   10..13: vertical, horizontal, slash, backslash
float ascii_glyph_row(int g, int r) {
    if (g == 1) {
        return (r == 5) ? 4.0 : 0.0;
    } else if (g == 2) {
        return (r == 2 || r == 5) ? 4.0 : 0.0;
    } else if (g == 3) {
        return (r == 3) ? 14.0 : 0.0;
    } else if (g == 4) {
        return (r == 2 || r == 4) ? 31.0 : 0.0;
    } else if (g == 5) {
        if (r == 3) return 31.0;
        if (r >= 1 && r <= 5) return 4.0;
        return 0.0;
    } else if (g == 6) {
        if (r == 1 || r == 5) return 21.0;
        if (r == 2 || r == 4) return 14.0;
        if (r == 3) return 31.0;
        return 0.0;
    } else if (g == 7) {
        if (r == 2 || r == 4) return 31.0;
        if (r >= 1 && r <= 5) return 10.0;
        return 0.0;
    } else if (g == 8) {
        if (r == 1) return 25.0;
        if (r == 2) return 26.0;
        if (r == 3) return 4.0;
        if (r == 4) return 11.0;
        if (r == 5) return 19.0;
        return 0.0;
    } else if (g == 9) {
        if (r == 0 || r == 6) return 14.0;
        if (r == 1) return 17.0;
        if (r == 2) return 23.0;
        if (r == 3) return 21.0;
        if (r == 4) return 22.0;
        if (r == 5) return 16.0;
        return 0.0;
    } else if (g == 10) {
        return 4.0;
    } else if (g == 11) {
        return (r == 3) ? 31.0 : 0.0;
    } else if (g == 12) {
        if (r == 0) return 1.0;
        if (r == 1) return 2.0;
        if (r == 2 || r == 3) return 4.0;
        if (r == 4) return 8.0;
        if (r == 5) return 16.0;
        return 0.0;
    } else if (g == 13) {
        if (r == 0) return 16.0;
        if (r == 1) return 8.0;
        if (r == 2 || r == 3) return 4.0;
        if (r == 4) return 2.0;
        if (r == 5) return 1.0;
        return 0.0;
    }
    return 0.0;
}

float ascii_sample_glyph(int g, vec2 cell_uv) {
    // 6x8 grid (5x7 glyph + 1-pixel right/bottom spacing)
    // Nudged: pixel centres can land right on a grid line, and rounding would then go either way.
    float gx = floor(cell_uv.x * 6.0 + 0.01);
    float gy = floor(cell_uv.y * 8.0 + 0.01);
    if (gx < 0.0 || gx >= 5.0 || gy < 0.0 || gy >= 7.0) {
        return 0.0;
    }
    float row = ascii_glyph_row(g, int(gy));
    return mod(floor(row / exp2(4.0 - gx)), 2.0);
}

// Average colour around a point given in logical px from the geometry's top left: 3x4 taps spread
// over one cell, so thin details behind (text) don't flicker when they move.
// geo_to_tex undoes input_to_geo; half a texel of margin keeps filtering from wrapping around.
vec3 ascii_cell_color(vec2 px, vec2 cell_size, mat2 geo_to_tex, vec2 origin, vec2 margin) {
    vec3 sum = vec3(0.0);
    for (int y = 0; y < 4; y++) {
        for (int x = 0; x < 3; x++) {
            vec2 tap = (vec2(float(x), float(y)) + 0.5) / vec2(3.0, 4.0) - 0.5;
            vec2 geo = clamp((px + tap * cell_size) / geo_size, 0.0, 1.0);
            sum += texture2D(tex, clamp(geo_to_tex * (geo - origin), margin, 1.0 - margin)).rgb;
        }
    }
    return sum / 12.0;
}

// Keep in step with ~/Projects/Glass/kit/ascii-backdrop.frag, which draws the same picture while
// a popup opens and closes: any difference shows as a jump when this one takes over.
vec4 ascii_postprocess() {
    float scale = max(niri_scale, 1.0);
    vec2 cell_size = vec2(max(2.0, floor(ascii_cell * scale + 0.5) / scale),
                          max(3.0, floor(ascii_cell * 1.45 * scale + 0.5) / scale));

    // Work in the geometry's space, not the texture's, so that glyphs stay upright on flipped and
    // rotated outputs. The inverse is by hand: GLSL ES 1.00 has none.
    mat2 m = mat2(input_to_geo[0].xy, input_to_geo[1].xy);
    float det = m[0][0] * m[1][1] - m[1][0] * m[0][1];
    mat2 geo_to_tex = mat2(m[1][1], -m[0][1], -m[1][0], m[0][0]) / det;
    vec2 origin = input_to_geo[2].xy;
    vec2 margin = 0.5 / scale * (abs(geo_to_tex[0]) / geo_size.x + abs(geo_to_tex[1]) / geo_size.y);

    vec2 p = (input_to_geo * vec3(v_coords, 1.0)).xy * geo_size;
    vec2 cell_origin = floor(p / cell_size) * cell_size;
    vec2 cell_uv = clamp((p - cell_origin) / cell_size, 0.0, 1.0);
    vec2 c = cell_origin + cell_size * 0.5;
    vec2 dx = vec2(cell_size.x, 0.0);
    vec2 dy = vec2(0.0, cell_size.y);

    vec3 cC = ascii_cell_color(c, cell_size, geo_to_tex, origin, margin);
    float tl = ascii_luma(ascii_cell_color(c - dx - dy, cell_size, geo_to_tex, origin, margin));
    float tc = ascii_luma(ascii_cell_color(c - dy, cell_size, geo_to_tex, origin, margin));
    float tr = ascii_luma(ascii_cell_color(c + dx - dy, cell_size, geo_to_tex, origin, margin));
    float ml = ascii_luma(ascii_cell_color(c - dx, cell_size, geo_to_tex, origin, margin));
    float mr = ascii_luma(ascii_cell_color(c + dx, cell_size, geo_to_tex, origin, margin));
    float bl = ascii_luma(ascii_cell_color(c - dx + dy, cell_size, geo_to_tex, origin, margin));
    float bc = ascii_luma(ascii_cell_color(c + dy, cell_size, geo_to_tex, origin, margin));
    float br = ascii_luma(ascii_cell_color(c + dx + dy, cell_size, geo_to_tex, origin, margin));

    float gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
    float gy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr);
    float edge_mag = length(vec2(gx, gy));

    float lum = ascii_luma(cC);
    int g_idx = 0;
    if (edge_mag > 0.24) {
        float deg = abs(atan(gy, gx) * 57.2957795);
        if (deg < 22.5 || deg > 157.5) {
            g_idx = 10;
        } else if (deg > 67.5 && deg < 112.5) {
            g_idx = 11;
        } else if ((gx * gy) > 0.0) {
            g_idx = 12;
        } else {
            g_idx = 13;
        }
    } else {
        float ramped = clamp(pow(max(lum, 0.0), 0.85), 0.0, 0.999);
        g_idx = int(floor(ramped * 10.0));
    }

    float g = ascii_sample_glyph(g_idx, cell_uv);
    vec3 base_col = vec3(0.043, 0.047, 0.063);
    vec3 scene_col = mix(vec3(lum), cC * 1.25 + 0.08, 0.82);
    vec3 tinted = vec3(0.561, 0.722, 1.0) * (0.35 + 0.85 * lum);
    vec3 glyph_col = clamp(mix(scene_col, tinted, 0.25), 0.0, 1.0);

    vec3 out_col = mix(base_col, glyph_col, clamp(g * clamp(ascii_mix, 0.0, 1.0), 0.0, 1.0));
    return vec4(out_col, 1.0);
}

// <letters>  from ~/Projects/Glass/kit/texture.py
vec2 letter_bits(float i) {
    if (i < 16.0) {
        if (i < 8.0) {
            if (i < 4.0) {
                if (i < 2.0) {
                    if (i < 1.0) {
                        return vec2(0.0, 128.0);
                    } else {
                        return vec2(0.0, 4232.0);
                    }
                } else {
                    if (i < 3.0) {
                        return vec2(135168.0, 0.0);
                    } else {
                        return vec2(266240.0, 0.0);
                    }
                }
            } else {
                if (i < 6.0) {
                    if (i < 5.0) {
                        return vec2(4096.0, 128.0);
                    } else {
                        return vec2(4096.0, 4232.0);
                    }
                } else {
                    if (i < 7.0) {
                        return vec2(14.0, 0.0);
                    } else {
                        return vec2(277.0, 2048.0);
                    }
                }
            }
        } else {
            if (i < 12.0) {
                if (i < 10.0) {
                    if (i < 9.0) {
                        return vec2(131460.0, 4238.0);
                    } else {
                        return vec2(464.0, 16942.0);
                    }
                } else {
                    if (i < 11.0) {
                        return vec2(992.0, 31744.0);
                    } else {
                        return vec2(4255.0, 4224.0);
                    }
                }
            } else {
                if (i < 14.0) {
                    if (i < 13.0) {
                        return vec2(729.0, 16912.0);
                    } else {
                        return vec2(561.0, 17732.0);
                    }
                } else {
                    if (i < 15.0) {
                        return vec2(554.0, 4433.0);
                    } else {
                        return vec2(4782.0, 21632.0);
                    }
                }
            }
        }
    } else {
        if (i < 24.0) {
            if (i < 20.0) {
                if (i < 18.0) {
                    if (i < 17.0) {
                        return vec2(465.0, 17966.0);
                    } else {
                        return vec2(496.0, 14398.0);
                    }
                } else {
                    if (i < 19.0) {
                        return vec2(271240.0, 8486.0);
                    } else {
                        return vec2(994.0, 4383.0);
                    }
                }
            } else {
                if (i < 22.0) {
                    if (i < 21.0) {
                        return vec2(449.0, 15919.0);
                    } else {
                        return vec2(465.0, 32270.0);
                    }
                } else {
                    if (i < 23.0) {
                        return vec2(729.0, 17969.0);
                    } else {
                        return vec2(541268.0, 25234.0);
                    }
                }
            }
        } else {
            if (i < 28.0) {
                if (i < 26.0) {
                    if (i < 25.0) {
                        return vec2(476735.0, 17969.0);
                    } else {
                        return vec2(476718.0, 17966.0);
                    }
                } else {
                    if (i < 27.0) {
                        return vec2(1032734.0, 16927.0);
                    } else {
                        return vec2(1001022.0, 21073.0);
                    }
                }
            } else {
                if (i < 30.0) {
                    if (i < 29.0) {
                        return vec2(338922.0, 32074.0);
                    } else {
                        return vec2(585397.0, 17969.0);
                    }
                } else {
                    if (i < 31.0) {
                        return vec2(845892.0, 8563.0);
                    } else {
                        return vec2(476917.0, 24079.0);
                    }
                }
            }
        }
    }
}
// </letters>

float letters_rnd(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}

// ASCII with saturation 0: the terminal look of ~/Projects/Glass. Nearly black, with small grey letters, heavier and brighter
// where what's behind is; one physical pixel per pixel of a letter. Colors are fixed, and dim enough to read text on.
// Keep in step with ~/Projects/Glass/kit/texture.frag (`live`) and the texture* values in its GlassTheme.qml.
vec4 letters_postprocess() {
    const float LOW = 0.05;
    const float HIGH = 0.23;
    const float COVER = 0.94;
    const float HOLE = 0.84;
    const float DETAIL = 1.6;
    const float WIDE = 64.0;
    const float SEED = 3.0;

    float scale = max(niri_scale, 0.1);
    mat2 m = mat2(input_to_geo[0].xy, input_to_geo[1].xy);
    float det = m[0][0] * m[1][1] - m[1][0] * m[0][1];
    mat2 geo_to_tex = mat2(m[1][1], -m[0][1], -m[1][0], m[0][0]) / det;
    vec2 origin = input_to_geo[2].xy;
    vec2 margin = 0.5 / scale * (abs(geo_to_tex[0]) / geo_size.x + abs(geo_to_tex[1]) / geo_size.y);

    vec2 pos = floor((input_to_geo * vec3(v_coords, 1.0)).xy * geo_size * scale + 0.01);
    vec2 n = floor(pos / vec2(6.0, 8.0));
    vec2 at = pos - n * vec2(6.0, 8.0);
    vec2 cell = vec2(6.0, 8.0) / scale;
    vec2 c = (n + 0.5) * cell;

    float l = ascii_luma(ascii_cell_color(c, cell, geo_to_tex, origin, margin));
    float around = 0.0;
    for (int y = 0; y < 6; y++) {
        for (int x = 0; x < 6; x++) {
            vec2 geo = clamp((c + (vec2(float(x), float(y)) / 5.0 - 0.5) * WIDE) / geo_size, 0.0, 1.0);
            around += ascii_luma(texture2D(tex, clamp(geo_to_tex * (geo - origin), margin, 1.0 - margin)).rgb);
        }
    }
    around /= 36.0;
    float z = pow(max(l, 0.0), 0.7) + DETAIL * (l - around) + 0.06 * (letters_rnd(n + SEED) - 0.5);
    z = clamp(z, 0.0, 0.999);

    float on = 0.0;
    if (at.x < 5.0 && at.y < 7.0) {
        vec2 bits = letter_bits(floor(z * 8.0) * 4.0 + floor(letters_rnd(n + 71.0) * 3.999));
        float bit = at.y * 5.0 + at.x;
        float row = bit < 20.0 ? bits.x / exp2(19.0 - bit) : bits.y / exp2(34.0 - bit);
        on = mod(floor(row + 0.0001), 2.0);
    }
    vec3 back = mix(vec3(l), vec3(0.04), mix(COVER, HOLE, on));
    return vec4(mix(back, vec3(0.949), mix(LOW, HIGH, z * (2.0 - z)) * on), 1.0);
}

vec4 postprocess(vec4 color) {
    if (ascii_mix >= 0.0) {
        if (saturation <= 0.0) {
            return letters_postprocess();
        }
        return ascii_postprocess();
    }

    if (saturation != 1.0) {
        color.rgb = saturate(color.rgb, saturation);
    }

    if (noise > 0.0) {
        vec2 uv = gl_FragCoord.xy;
        color.rgb += (hash12(uv) - 0.5) * noise;
    }

    // Mix bg_color behind the texture (both premultiplied alpha).
    color = color + bg_color * (1.0 - color.a);

    return color;
}
