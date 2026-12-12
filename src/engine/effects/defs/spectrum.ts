import type { EffectDef } from '../types';

// The band levels are ordinary effect parameters. Analysis runs once when the user
// asks for it. Scrubbing, retiming and export only need the stored keyframes.
export const spectrumRing: EffectDef = {
  id: 'spectrum-ring',
  name: 'spectrum ring',
  category: 'overlay',
  description: 'a rotating light ring driven by eight editable frequency bands',
  params: [
    { key: 'centerX', label: 'center x', min: 0, max: 100, step: 0.1, default: 50, unit: '%' },
    { key: 'centerY', label: 'center y', min: 0, max: 100, step: 0.1, default: 50, unit: '%' },
    { key: 'radius', label: 'radius', min: 2, max: 100, step: 0.1, default: 31, unit: '%' },
    { key: 'height', label: 'bar height', min: 0, max: 100, step: 1, default: 36, unit: '%' },
    { key: 'bars', label: 'bars', min: 16, max: 360, step: 1, default: 192 },
    { key: 'hue', label: 'hue', min: 0, max: 360, step: 1, default: 209, unit: 'deg' },
    { key: 'speed', label: 'rotation', min: -360, max: 360, step: 1, default: 36, unit: 'deg' },
    ...['sub bass', 'bass', 'low mids', 'mids', 'upper mids', 'presence', 'highs', 'air'].map((label, i) => ({
      key: 'band' + i, label, min: 0, max: 100, step: 1, default: [89, 46, 68, 30, 64, 40, 66, 23][i]!, unit: '%',
    })),
  ],
  glsl: `
vec4 effect(vec2 uv) {
  vec3 c = tex(uv).rgb;
  vec2 p = (uv - vec2(p_centerX, p_centerY) * 0.01) * u_size / min(u_size.x, u_size.y);
  float radius = max(p_radius, 2.0) * .01;
  float r = length(p) / radius;
  if (r < .36 || r > 2.1) return vec4(c, 1.);
  float a = atan(p.y, p.x) - radians(p_speed) * u_time;
  float n = max(16., floor(p_bars + .5));
  float cell = (a / TAU + .5) * n;
  float theta = (floor(cell) + .5) * TAU / n;
  // Two mirrored copies around the circumference, bass opposite bass.
  float f = abs(fract(theta / PI) * 2. - 1.) * 7.;
  int i = min(6, int(floor(f)));
  float levels[8] = float[8](p_band0,p_band1,p_band2,p_band3,p_band4,p_band5,p_band6,p_band7);
  float amp = .01 * mix(levels[i], levels[i+1], f-float(i));
  float jitter = hash11(mod(floor(cell), n) + u_seed);
  float size = .017 + amp * amp * p_height * .01 * (.54 + .46 * jitter);
  float aa = clamp(.85 / (radius * min(u_res.x, u_res.y)), .001, .05);
  float d = abs(r-1.);
  float edge = clamp(aa*n/TAU, .04, .24);
  float bar = 1. - smoothstep(.237-edge,.237+edge, abs(fract(cell)-.5));
  float stripes = bar * (1.-smoothstep(size-aa, size+aa, d));
  float tick = pow(.5 + .5*cos(a * 72.), 9.);
  float inner = (1.-smoothstep(.003, .003+aa, abs(r-.946)))*smoothstep(.22,.48,sin(a*3.-u_time*2.));
  float outer = (1.-smoothstep(.002,.002+aa, abs(r-1.235)))*smoothstep(.58,.73,sin(a*4.+u_time*4.));
  float detail = tick * (exp(-abs(r-1.265)*95.) + .6*exp(-abs(r-.89)*69.));
  vec3 hue = hsv2rgb(vec3(p_hue/360., .96, 1.));
  vec3 hot = mix(hue, vec3(1.), .35+.40*amp);
  vec3 light = hue * ( (.12+.43*amp)*exp(-d*11.) + .49*exp(-d*94.) );
  light += hot * (stripes*(.54+.62*amp) + .73*inner + .51*outer + .61*detail);
  return vec4(mix(c, min(c + light, vec3(1.)), u_amount), 1.);
}`,
};
