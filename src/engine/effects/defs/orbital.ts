import type { EffectDef, EffectParam } from '../types';
import { OVERLAY_COMMON } from './pack3-common';

const controls: EffectParam[] = [
  { key: 'centerX', label: 'center x', min: 0, max: 100, step: 0.1, default: 50, unit: '%' },
  { key: 'centerY', label: 'center y', min: 0, max: 100, step: 0.1, default: 50, unit: '%' },
  { key: 'hue', label: 'hue', min: 0, max: 360, step: 1, default: 224, unit: 'deg' },
  { key: 'speed', label: 'speed', min: -5, max: 5, step: 0.05, default: 1, unit: 'x' },
  { key: 'strength', label: 'strength', min: 0, max: 200, step: 1, default: 100, unit: '%' },
];

// Use the shorter edge as one unit so the same radius fits either orientation.
const SPACE = `${OVERLAY_COMMON}
vec2 positionInFrame(vec2 uv) {
  return (uv - vec2(p_centerX, p_centerY) * 0.01) * u_size / min(u_size.x, u_size.y);
}
vec3 plasmaColor() {
  return hsv2rgb(vec3(p_hue / 360.0, 0.98, 1.0));
}
vec3 coreColor() {
  float h = p_hue / 360.0;
  // Warm reds brighten to gold and deep blues brighten to cyan.
  return hsv2rgb(vec3(h + 0.082 * cos(TAU * (h - 0.12)), 0.84, 1.0));
}
float band(float d, float sharpness) {
  return exp(-abs(d) * sharpness);
}
`;

export const orbital: EffectDef[] = [
  {
    id: 'plasma-ring',
    name: 'plasma ring',
    category: 'overlay',
    description: 'a luminous ring of twisting filaments and drifting cosmic clouds',
    params: [
      { key: 'radius', label: 'radius', min: 2, max: 100, step: 0.1, default: 38, unit: '%' },
      ...controls,
    ],
    glsl: `${SPACE}
vec4 effect(vec2 uv) {
  vec3 c = tex(uv).rgb;
  vec3 base = plasmaColor();
  vec3 core = coreColor();
  float t = u_time * p_speed;
  vec2 p = positionInFrame(uv);
  float radius = p_radius * 0.01;
  float r = length(p);
  vec2 q = rot(p, t * 0.64 + u_seed * 0.07);
  vec2 curl = rot(q, -1.92 * r + 0.4 * sin(4.0 * r - 1.1 * t));
  float cloud = fbm(curl * 4.68 + vec2(-0.23 * t, u_seed * 0.13));
  float warp = fbm(curl * 8.0 + vec2(cloud * 3.0 + 0.4 * t, u_seed * 0.21));
  float dust = max(0.0, warp * 0.8 + cloud * 0.68 - 0.51);
  float scale = min(1.0, radius / 0.35);
  float dr = abs(r - radius - scale * (0.057 * (cloud - 0.5) + 0.015 * (warp - 0.5)));
  float d = dr / max(scale, 0.05);
  float corona = exp(-8.0 * d) * (0.16 + 1.25 * cloud) * (0.28 + 0.7 * warp);
  float wave = 0.5 + 0.5 * sin(340.0 * r + 21.0 * cloud + 10.0 * warp + t);
  float filament = exp(-18.0 * d) * pow(wave, 4.0);
  vec2 direction = q / max(r, 0.001);
  float ray = pow(0.48 + 0.55 * noise2(direction * 24.0 + 0.35 * t), 5.0);
  float ring = 0.98 * exp(-158.0 * d) + 0.74 * exp(-37.0 * d);
  vec3 light = mix(base, core, 0.25 * cloud) * pow(dust, 1.54) * 1.65 + base * 0.05;
  light += base * (0.68 * corona + 0.32 * filament + 0.34 * ray * exp(-4.1 * d));
  light *= mix(0.16, 1.0, smoothstep(-0.085 * scale, 0.01 * scale, r - radius));
  float hot = 0.48 + 0.62 * pow(sat(1.0 - abs(dust - 0.26)), 4.0);
  light += mix(core, vec3(1.0), ring * 0.24) * (ring * hot + 0.45 * filament);
  float flare = 0.84 * band(p.y, 268.0) + 0.33 * band(p.y, 52.0);
  light += core * flare * smoothstep(radius * 0.48, radius, abs(p.x)) * 0.45;
  light *= 1.0 - smoothstep(radius + 0.08, radius + 0.64, r);
  return vec4(mix(c, lit(c, light * (p_strength * 0.01)), u_amount), 1.0);
}`,
  },
  {
    id: 'data-tunnel',
    name: 'data tunnel',
    category: 'overlay',
    description: 'move through layers of falling code or a rotating tunnel of light',
    params: [
      { key: 'mode', label: 'mode', min: 0, max: 1, step: 1, default: 0, options: ['code rain', 'light tunnel'] },
      ...controls,
    ],
    glsl: `${SPACE}
// A 3 by 5 bitmap for each hex digit, angle bracket and square bracket.
const int glyphs[20] = int[20](
  0x7b6f, 0x2c97, 0x73e7, 0x73cf, 0x5bc9, 0x79cf, 0x79ef, 0x7249, 0x7bef, 0x7bcf,
  0x2bed, 0x6bae, 0x7927, 0x6b6e, 0x79a7, 0x79a4, 0x1511, 0x4454, 0x3493, 0x6496
);
float glyph(vec2 f, int id, float footprint) {
  vec2 grid = (f - 0.5) * vec2(4.8, 7.2) + vec2(1.5, 2.5);
  vec2 cell = clamp(floor(grid), vec2(0.0), vec2(2.0, 4.0));
  vec2 d = abs(grid - cell - 0.5);
  int bit = 14 - int(cell.y) * 3 - int(cell.x);
  float on = float((glyphs[id] >> bit) & 1);
  return on * (1.0 - smoothstep(0.46 - footprint, 0.46 + footprint, max(d.x, d.y)));
}
vec3 digital(vec2 p, float t, vec3 base, vec3 core) {
  vec3 light = vec3(0.0);
  // Each layer fades out before its depth wraps back to the far plane.
  for (int j = 0; j < 5; j++) {
    float layer = float(j);
    float z = fract(layer * 0.2 - t * 0.41);
    vec2 a = rot(p, 0.39 * (z - 0.5) + sin(t * 1.7) * 0.1) * (z + 0.11);
    a += vec2(56.25 + layer * 6.36, layer * 17.1);
    a *= vec2(32.0, 19.0);
    float lane = hash21(vec2(floor(a.x), layer + u_seed));
    a.y -= t * (3.0 + lane * 8.0) + lane * 44.0;
    vec2 cell = floor(a);
    int id = int(hash21(cell + floor(8.0 * t + lane) * 0.026) * 20.0);
    float px = 100.0 * (z + 0.11) / min(u_res.x, u_res.y);
    float ink = glyph(fract(a), id, clamp(px, 0.04, 0.46));
    float head = fract(cell.y / 24.0 + lane * 3.15 + t * 0.031);
    float fade = smoothstep(0.04, 0.27, z) * (1.0 - smoothstep(0.76, 1.0, z));
    light += (ink * 1.14 + 0.032) * pow(head, 4.0) * fade * mix(base, core, head * 0.9);
  }
  float r = length(p);
  float a = r > 0.001 ? atan(p.y, p.x) : 0.0;
  float rays = pow(0.5 + 0.5 * sin(43.0 * a), 58.0) * smoothstep(0.04, 0.25, r);
  return light + base * (0.28 * rays + 0.11) * band(r - 0.32, 3.2);
}
vec3 tunnel(vec2 p, float t, vec3 base, vec3 core) {
  p = rot(p, 0.5 * t);
  float r = length(p);
  float d = 2.0 * max(dot(abs(p), vec2(0.845, 0.389)), dot(abs(p), vec2(0.43, 0.873)));
  float a = r > 0.001 ? atan(p.y, p.x) : 0.0;
  // Logarithmic spacing keeps successive gates at a constant ratio of sizes.
  float z = log(max(d, 0.001)) * 3.2 + t * 3.3;
  float edge = abs(fract(z) - 0.5);
  float ring = band(edge, 64.0) + band(edge, 20.0) * 0.4;
  float tube = band(sin(a * 15.0), 12.0) * smoothstep(0.28, 0.4, r);
  float seg = sin(a * 24.0 + floor(z) * 4.0) * 0.5 + 0.5;
  vec3 light = base * (0.12 + 0.11 * sin(TAU * fract(z)) + 0.14 * smoothstep(0.0, 0.56, r));
  light += mix(base, core, seg * 0.86) * (ring * (0.17 + 0.56 * seg) + 0.65 * tube);
  light += core * pow(max(0.0, cos(a * 28.0 + t * 1.7)), 18.0) * band(edge - 0.066, 52.0);
  light += base * band(abs(p.x) - abs(p.y), 28.0) * 0.48;
  return light * smoothstep(0.075, 0.245, r);
}
vec4 effect(vec2 uv) {
  vec3 c = tex(uv).rgb;
  vec2 p = positionInFrame(uv);
  float t = u_time * p_speed;
  vec3 base = plasmaColor();
  vec3 core = coreColor();
  vec3 light = p_mode < 0.5 ? digital(p, t, base, core) : tunnel(p, t, base, core);
  float mist = fbm(rot(p, 0.27 * t) * 2.85 + t * 0.09 + u_seed * 0.07);
  light += base * (0.09 + pow(mist, 3.0));
  light *= (0.45 + 0.58 * smoothstep(0.24, 0.60, length(p))) * 0.82;
  light *= 1.0 - smoothstep(0.34, 1.26, length(p));
  return vec4(mix(c, lit(c, light * (p_strength * 0.01)), u_amount), 1.0);
}`,
  },
];
