uniform float noise;
uniform float saturation;
uniform vec4 bg_color;
uniform float ascii_mix;  // below 0 = ASCII off
uniform float ascii_cell;
uniform vec4 refract;       // bend (in bands; 0 = off), band (px), light, gain
uniform float refract_step; // 8-bit stair corners, px; 0 = round (corner_radius)
uniform vec4 card_rect;     // the shape's bounds, geometry px
uniform float refract_sharpen;  // how much of the unblurred picture shows in the outer edge
uniform vec4 refract_inner;     // the film's edge: width (px; 0 = none), brightness (gain), unused, unused
uniform float refract_clear;    // 1: the edge is clear glass: sharp all the way in, and none of the frost (saturation,
                                // noise) the rest gets, the client's film of tint starting where it ends
uniform vec4 refract_tint;      // the glass's own color (the client's film), unpremultiplied; alpha 0 = clear
uniform sampler2D tex_sharp;    // the unblurred picture (same layout as tex); bound only while refracting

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

// The edge as thick glass, live: in a band along the shape's outline, what's behind is seen bent, as in
// the rounded rim of a lens. Near the edge it shows what lies further in, squeezed; light from the
// top-left catches the slope. Keep in step with ~/Projects/Glass/kit/rim-refract.frag, which draws the
// same from a still capture where this niri isn't there.
float refract_box(vec2 p, vec2 c, vec2 h) {
    vec2 d = abs(p - c) - h;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

// < 0 inside the shape; p from its top-left corner
float refract_sdf(vec2 p, vec2 sz) {
    if (refract_step > 0.0) {
        float s = min(refract_step, min(sz.x / 6.0, sz.y / 6.0));
        float d = refract_box(p, sz * 0.5, sz * 0.5 - vec2(3.0 * s, 0.0));
        d = min(d, refract_box(p, sz * 0.5, sz * 0.5 - vec2(s, s)));
        d = min(d, refract_box(p, sz * 0.5, sz * 0.5 - vec2(s, 2.0 * s)));
        d = min(d, refract_box(p, sz * 0.5, sz * 0.5 - vec2(0.0, 3.0 * s)));
        return d;
    }
    float r = min(corner_radius.x, min(sz.x, sz.y) * 0.5);
    vec2 q = abs(p - sz * 0.5) - (sz * 0.5 - vec2(r));
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// What's behind at geometry point q (px): blurred, or the unblurred picture by `sharp`
vec4 refract_sample(vec2 q, float sharp) {
    mat2 m = mat2(input_to_geo[0].xy, input_to_geo[1].xy);
    float det = m[0][0] * m[1][1] - m[1][0] * m[0][1];
    mat2 geo_to_tex = mat2(m[1][1], -m[0][1], -m[1][0], m[0][0]) / det;
    vec2 origin = input_to_geo[2].xy;
    vec2 margin = 0.5 / max(niri_scale, 1.0) * (abs(geo_to_tex[0]) / geo_size.x + abs(geo_to_tex[1]) / geo_size.y);
    vec2 uv = clamp(geo_to_tex * (q / geo_size - origin), margin, 1.0 - margin);
    vec4 c = texture2D(tex, uv);
    if (sharp > 0.0) c = mix(c, texture2D(tex_sharp, uv), sharp);
    return c;
}

// ---- the outer edge as real glass: a rounded bevel of glass with index 1.5 ----
// The bevel's surface at u (0 where the flat glass starts, 1 at the outline) is a quarter circle;
// its normal, tilted outwards (n) more and more towards the outline.
vec3 glass_normal(vec2 n, float u) {
    float s = u / sqrt(max(1.0 - u * u, 0.0025));
    return normalize(vec3(n * s, 1.0));
}

// A ray straight down into the glass, bent at the surface (Snell, 1 -> 1.5). By hand: `refract` is
// a uniform here, and hides the built-in.
vec3 glass_ray(vec3 N) {
    const float ETA = 0.6667;
    float c = N.z;
    float k = 1.0 - ETA * ETA * (1.0 - c * c);
    return vec3(0.0, 0.0, -ETA) + (ETA * c - sqrt(max(k, 0.0))) * N;
}

// How far in what's seen lies, 0 (flat) .. 1 (at the outline, where the ray goes most sideways)
float glass_shift(vec3 T) {
    return length(T.xy) / max(-T.z, 0.2) / 1.117;
}

// What a real glass surface adds: it reflects, little where it faces you and nearly all at the steep
// rim (Fresnel), a soft room lit from the top-left (so the rim is bright on top, dark below), and the
// light makes a sharp glint on the slope facing it and a weaker one where it leaves on the far side.
// No line along the outline: the reflection is taken where the slope is at most that at u 0.9 (else
// it all piles up in the last pixel, a drawn border), and the glints are broad.
vec4 glass_surface(vec4 c, vec3 N, vec2 n, float light, float reflectivity, float u) {
    vec2 Ld = normalize(vec2(-1.0, -1.3));
    vec3 Ns = glass_normal(n, min(u, 0.9));
    float F = min((0.04 + 0.96 * pow(1.0 - Ns.z, 5.0)) * reflectivity, 1.0);
    float room = mix(0.04, 0.92, smoothstep(-0.55, 0.9, dot(n, Ld)));
    c.rgb = mix(c.rgb, vec3(room) * c.a, F);
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 H1 = normalize(normalize(vec3(Ld * 0.85, 0.53)) + V);
    vec3 H2 = normalize(normalize(vec3(-Ld * 0.85, 0.53)) + V);
    float g = 1.2 * pow(max(dot(Ns, H1), 0.0), 16.0) + 0.4 * pow(max(dot(Ns, H2), 0.0), 10.0);
    c.rgb += (c.a - c.rgb) * clamp(light * g, 0.0, 1.0);
    return c;
}

// The bevel's slope: tan of its angle to the flat face (2.14 = 65 degrees: steep; was 55)
const float BEVEL_TAN = 2.14;
// A steep face is seen nearly edge-on: the picture in it is squeezed, the lip showing what lies this many bands further in
const float BEVEL_SQUEEZE = 1.5;
// The glass is thick at the crease, thin at the lip: how much darker the face is at the crease
const float BEVEL_DEPTH = 0.4;

// Light on one flat face of the bevel, by which way it faces (outward fn): the face towards the light (top-left) is
// lit evenly, the ones away from it a little darker; `reflectivity` scales both. No lines: the faces differ, that's all.
vec4 bevel_face(vec4 c, vec2 fn, float light, float reflectivity) {
    vec2 Ld = normalize(vec2(-1.0, -1.3));
    float face = dot(fn, Ld);
    c.rgb *= 1.0 - 0.45 * reflectivity * max(-face, 0.0);
    c.rgb += (c.a - c.rgb) * clamp(light * reflectivity * (0.15 + 0.85 * max(face, 0.0)), 0.0, 1.0);
    return c;
}

// brighter (a client's tint lies over it), but never past white: darks lift most, light colors
// keep their detail instead of all clipping to the same white
vec4 refract_gain(vec4 c, float gain) {
    c.rgb = c.a - pow(max(c.a - c.rgb, 0.0), vec3(gain));
    return c;
}

// The color at geometry point p (px). `weight`: how much of it replaces the pixel (0 = leave it);
// `clear`: how much of it is clear glass, which gets none of the frost.
// Two edges, as of a thick pane: the outer one (band px in from the outline), and, with refract_inner,
// the one where the client's film starts (the shape inset by band, a plain rectangle), bent the same
// way under the film, frosted.
vec4 refract_color(vec2 p, out float weight, out float clear) {
    weight = 0.0;
    clear = 0.0;
    float band = max(refract.y, 0.5);
    float inner = refract_inner.x;
    vec2 sz = card_rect.zw;
    vec2 lp = p - card_rect.xy;
    float d = refract_sdf(lp, sz);
    float inside = -d;
    if (inside < -1.0) return vec4(0.0);

    float e = 0.5;
    if (inside < band) {
        vec2 n = vec2(refract_sdf(lp + vec2(e, 0.0), sz) - refract_sdf(lp - vec2(e, 0.0), sz),
                      refract_sdf(lp + vec2(0.0, e), sz) - refract_sdf(lp - vec2(0.0, e), sz));
        n = length(n) > 1e-4 ? normalize(n) : vec2(0.0, -1.0);

        float t = clamp(inside / band, 0.0, 1.0);
        // A flat bevel cut on all four sides, as a pyramid without its apex: each slanted face is one plane, so
        // what's behind is seen shifted by one amount over all of it (a prism strip), sharp, and jumps at the
        // crease where the flat face starts. The faces meet in mitres at the corners: their slope comes from the
        // plain box, not from the stairs or the rounding.
        vec2 bc = sz * 0.5;
        vec2 fn = vec2(refract_box(lp + vec2(e, 0.0), bc, bc) - refract_box(lp - vec2(e, 0.0), bc, bc),
                       refract_box(lp + vec2(0.0, e), bc, bc) - refract_box(lp - vec2(0.0, e), bc, bc));
        fn = length(fn) > 1e-4 ? normalize(fn) : n;
        vec3 N = normalize(vec3(fn * BEVEL_TAN, 1.0));
        vec3 T = glass_ray(N);
        float shift = band * refract.x * glass_shift(T);
        float sharp = mix(refract_sharpen, 1.0, refract_clear);
        float disp = refract_inner.z;
        vec2 lo = vec2(0.5);
        vec2 hi = sz - vec2(0.5);
        float squeeze = BEVEL_SQUEEZE * (band - inside);    // seen edge-on: squeezed (no fringes: not bent light)
        vec4 c = refract_sample(clamp(lp - fn * (shift + squeeze), lo, hi) + card_rect.xy, sharp);
        if (disp > 0.0) {
            c.r = refract_sample(clamp(lp - fn * (shift * (1.0 - disp) + squeeze), lo, hi) + card_rect.xy, sharp).r;
            c.b = refract_sample(clamp(lp - fn * (shift * (1.0 + disp) + squeeze), lo, hi) + card_rect.xy, sharp).b;
        }
        c.rgb *= 1.0 - BEVEL_DEPTH * refract_inner.w * t;    // thick at the crease, thin at the lip
        c = refract_gain(c, refract.w);
        if (refract_tint.a > 0.0) {
            float ta = 1.0 - pow(1.0 - refract_tint.a, 1.0 / max(-T.z, 0.2));
            c.rgb = mix(c.rgb, refract_tint.rgb * c.a, ta);
        }
        c = bevel_face(c, fn, refract.z, refract_inner.w);
        weight = 1.0;
        clear = refract_clear;
        return c;
    }

    if (inner <= 0.0) return vec4(0.0);
    // the film's edge
    vec2 fc = sz * 0.5;
    vec2 fh = max(sz * 0.5 - vec2(band), vec2(1.0));
    float fin = -refract_box(lp, fc, fh);
    if (fin < 0.0 || fin >= inner) return vec4(0.0);
    vec2 n = vec2(refract_box(lp + vec2(e, 0.0), fc, fh) - refract_box(lp - vec2(e, 0.0), fc, fh),
                  refract_box(lp + vec2(0.0, e), fc, fh) - refract_box(lp - vec2(0.0, e), fc, fh));
    n = length(n) > 1e-4 ? normalize(n) : vec2(0.0, -1.0);
    float t = fin / inner;
    float slope = 1.0 - t;
    vec2 q = lp - n * inner * refract.x * slope * slope;
    q = clamp(q, vec2(0.5), sz - vec2(0.5)) + card_rect.xy;
    vec4 c = refract_gain(refract_sample(q, 0.0), refract_inner.y);      // bent only: lit, it read as a line
    weight = 1.0 - smoothstep(0.6, 1.0, t);
    return c;
}

// The frost: muted colors and grain
vec4 frost(vec4 color) {
    if (saturation != 1.0) {
        color.rgb = saturate(color.rgb, saturation);
    }

    if (noise > 0.0) {
        vec2 uv = gl_FragCoord.xy;
        color.rgb += (hash12(uv) - 0.5) * noise;
    }
    return color;
}

vec4 postprocess(vec4 color) {
    if (ascii_mix >= 0.0) {
        if (saturation <= 0.0) {
            return letters_postprocess();
        }
        return ascii_postprocess();
    }

    float w = 0.0;
    float clear = 0.0;
    vec4 bent = vec4(0.0);
    if (refract.x > 0.0) {
        bent = refract_color((input_to_geo * vec3(v_coords, 1.0)).xy * geo_size, w, clear);
    }
    if (w > 0.0) {
        // bent.rgb was brightened (gain) and lit; the plain pixel isn't. Clear glass has no frost.
        color = mix(frost(color), mix(frost(bent), bent, clear), w);
    } else {
        color = frost(color);
    }

    // Mix bg_color behind the texture (both premultiplied alpha).
    color = color + bg_color * (1.0 - color.a);

    return color;
}
