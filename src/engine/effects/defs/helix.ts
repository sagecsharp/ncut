import type { EffectDef } from '../types';
import { OVERLAY_COMMON } from './pack3-common';

/** Project both strands analytically so the overlay takes a single pass even on a long clip. */
export const helix: EffectDef = {
  id: 'helix',
  name: 'dna helix',
  category: 'overlay',
  description: 'a rotating double helix of glowing filaments and drifting particles',
  posterTime: 0.42,
  params: [
    { key: 'speed', label: 'speed', min: -5, max: 5, step: 0.05, default: 1, unit: 'x' },
    { key: 'angle', label: 'angle', min: -180, max: 180, step: 1, default: 17, unit: 'deg' },
    { key: 'size', label: 'size', min: 0.2, max: 4, step: 0.05, default: 1, unit: 'x' },
    { key: 'hue', label: 'hue', min: 0, max: 360, step: 1, default: 208, unit: 'deg' },
    { key: 'intensity', label: 'intensity', min: 0, max: 300, step: 1, default: 100, unit: '%' },
    { key: 'particles', label: 'particles', min: 0, max: 200, step: 1, default: 100, unit: '%' },
    { key: 'centerFade', label: 'center fade', min: 0, max: 100, step: 1, default: 70, unit: '%' },
    { key: 'pulse', label: 'pulse', min: 0, max: 100, step: 1, default: 0, unit: '%' },
  ],
  glsl: `${OVERLAY_COMMON}
const float pitch = 74.25;
const float twist = TAU / (16.0 * pitch);

// Small points stay inside their own cells, even with the drift of the surrounding field.
float dust(vec2 q, float seed, float px) {
  vec3 h = crand(floor(q), seed);
  vec2 off = fract(q) - 0.2 - 0.6 * h.xy;
  float r = 0.025 + 0.06 * h.z * h.z;
  float r2 = r * r + px * px * 0.16;
  float d2 = dot(off, off) / r2;
  return (exp(-d2) + 0.12 * exp(-0.15 * d2)) * (r * r / r2) * (0.2 + h.z);
}

vec4 effect(vec2 uv) {
  vec3 c = tex(uv).rgb;
  float t = u_time * p_speed;
  float kick = p_pulse * 0.01;
  float scale = 1920.0 / max(0.01, p_size * (1.0 + 0.035 * kick));
  float px = scale / max(1.0, u_res.y);
  vec2 p = rot((uv - 0.5) * vec2(aspect(), 1.0), radians(p_angle) + 0.052 * sin(2.4 * t)) * scale;
  float scroll = 162.0 * t;
  float phase = 0.63 - 3.15 * t;
  float tilt = 46.0 + 16.0 * sin(1.65 * t);
  float hue = p_hue / 360.0;
  vec3 nearCol = hsv2rgb(vec3(hue - 0.023, 0.97, 1.0));
  vec3 farCol = hsv2rgb(vec3(hue + 0.06, 0.955, 1.0));
  vec3 light = vec3(0.0);
  float thin = sqrt(1.0 + 0.21 * px * px);

  // Solve the tilted projection y = s - scroll - tilt * sin(twist * s + phase)
  // for each backbone. The tangent converts the horizontal gap to a normal distance.
  for (int i = 0; i < 2; i++) {
    float side = 1.0 - 2.0 * float(i);
    float row = p.y + scroll;
    float s = row;
    for (int j = 0; j < 2; j++) {
      float a = s * twist + phase;
      s -= (s - row - tilt * side * sin(a)) / (1.0 - tilt * side * twist * cos(a));
    }
    float a = s * twist + phase;
    float depth = side * sin(a);
    float x = side * cos(a);
    float bend = 0.003 * (s - scroll) + 1.5 * t;
    float slope = (0.171 * cos(bend) - 296.0 * twist * depth) / (1.0 - tilt * twist * x);
    float d = (p.x - 57.0 * sin(bend) - 296.0 * x) * inversesqrt(1.0 + slope * slope);
    float front = 0.5 + 0.5 * depth;
    float wave = pow(0.5 + 0.5 * cos(0.006 * (s - 1470.0 * t) + side), 11.0);
    vec3 tint = mix(farCol, nearCol, front * (0.84 + 0.16 * side));
    float core = exp(-d * d / (1.75 * thin * thin)) / thin;
    float braid = abs(d) - 7.0 * (1.0 + 0.5 * sin(0.03 * s + side));
    float wire = exp(-braid * braid / (1.5 * thin * thin)) / thin;
    float haze = 0.28 * exp(-0.062 * abs(d)) + 0.085 * exp(-0.014 * abs(d));
    float motes = dust(vec2(d, s) / 10.0, side, px / 10.0) * 2.3 * exp(-0.052 * abs(d));
    motes += dust(vec2(d + 18.0 * sin(bend + t), s + 43.0 * t) / 26.0, side + 5.0, px / 26.0)
      * 0.86 * exp(-0.012 * abs(d));
    vec3 strand = tint * (0.95 * core + 0.25 * wire + haze)
      + (tint + 0.22) * motes * (p_particles * 0.01);
    light += strand * (0.29 + 0.86 * front) * (0.9 + 0.94 * wave);
  }

  // A tilted rung can only reach an adjacent row. Project the three candidates,
  // then shade the paired nodes and the chain of beads on each projected segment.
  float nearest = floor((p.y + scroll) / pitch + 0.5);
  for (int i = 0; i < 3; i++) {
    float s = (nearest + float(i) - 1.0) * pitch;
    float a = s * twist + phase;
    float y = s - scroll;
    vec2 q = p - vec2(57.0 * sin(0.003 * y + 1.5 * t), y);
    vec2 v = vec2(296.0 * cos(a), -tilt * sin(a));
    float len = length(v);
    float f = clamp(dot(q, v) / dot(v, v), -1.0, 1.0);
    float front = 0.5 + 0.5 * f * sin(a);
    vec3 tint = mix(farCol, nearCol, front);
    vec2 delta = q - f * v;
    float dist2 = dot(delta, delta);
    float dx = (fract(f * 18.0 + 0.5) - 0.5) * len / 18.0;
    float bead = exp(-(dist2 + dx * dx) / (4.0 + 0.23 * px * px)) / thin;
    float rod = 0.38 * exp(-dist2 / (1.9 * thin * thin)) / thin + 0.085 * exp(-0.025 * dist2);
    vec2 node = q - (f < 0.0 ? -v : v);
    float d2 = dot(node, node);
    float glint = exp(-0.0005 * d2) * 0.26 + exp(-0.006 * d2) * 0.63;
    light += (0.33 + 0.88 * front) * (tint * (rod + glint)
      + (tint + 0.24) * bead + vec3(1.35) * exp(-0.032 * d2));
  }
  float fade = 1.0 - 0.01 * p_centerFade * (1.0 - smoothstep(0.115, 0.32, abs(uv.y - 0.5)));
  light *= fade * (1.0 + 0.48 * kick) * (p_intensity * 0.01);
  return vec4(mix(c, lit(c, light), u_amount), 1.0);
}`,
};
