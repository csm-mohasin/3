/* ───────────────────────────────────────────────────────────────
   CSM D54+ — scroll-driven dive.
   Sky → fall → splash → sink → seabed. Pure WebGL2, no dependencies.
   Scroll position is the single source of truth for where the phone is;
   splashes, ripples, droplets and bubbles are time-based events fired
   when the phone crosses the water line.
   ─────────────────────────────────────────────────────────────── */
'use strict';

const MODEL = './model.glb';
const WATER_Y = 0, FLOOR_Y = -24, PHONE_H = 2.3;
const TAU = Math.PI * 2;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const $ = (id) => document.getElementById(id);
const canvas = $('scene'), loaderEl = $('loader'), barEl = $('bar'), depthEl = $('depth'), depthNum = $('depth-num');

/* ───────────── small helpers ───────────── */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const bn = (n) => String(n).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);

/* monotone cubic keyframes: no overshoot, so the phone never "bounces" off a keyframe */
function curve(pts) {
  const n = pts.length, xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), d = [], m = [];
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

/* the whole choreography lives here: p = scroll progress 0..1 */
const K = {
  phoneY: curve([[0, 24], [.2, 19], [.4, 12], [.5, 6.5], [.56, 3], [.6, 1.0], [.64, -3.2], [.7, -8], [.8, -15], [.9, -21], [1, -23.2]]),
  camY:   curve([[0, 21], [.2, 16], [.4, 9.5], [.5, 5.5], [.58, 2.6], [.6, 2.2], [.62, .1], [.64, -2.0], [.7, -6.8], [.8, -13.8], [.9, -19.8], [1, -21.8]]),
  shift:  curve([[0, .97], [.28, .85], [.45, .30], [.55, -.2], [.6, -.3], [.64, -.1], [.68, 0], [1, 0]]),
  camZ:   curve([[0, 7.6], [.5, 7.2], [.6, 6.2], [.7, 6.8], [1, 7.4]]),
  yaw:    curve([[0, 0], [.5, 2.2 * TAU], [.62, 2.6 * TAU], [.8, 2.9 * TAU + .3], [1, 3 * TAU + .5]]),
  roll:   curve([[0, 0], [.2, .25], [.4, -.2], [.52, .5], [.6, Math.PI], [.75, Math.PI + 1.4], [.9, TAU - .2], [1, TAU]]),
  pitch:  curve([[0, 0], [.5, 0], [.6, .1], [.8, -.4], [1, -.95]]),
};

/* ───────────── GL setup ───────────── */
const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true, powerPreference: 'high-performance' });
if (!gl) {
  loaderEl.querySelector('p').textContent = 'এই ডিভাইসে WebGL2 নেই — 3D দৃশ্য দেখানো যাচ্ছে না।';
  throw new Error('WebGL2 unavailable');
}

function shader(type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src.split('\n').map((l, i) => (i + 1) + ': ' + l).join('\n'));
  return s;
}
function program(vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vs)); gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const cache = {};
  p.u = (n) => (n in cache ? cache[n] : (cache[n] = gl.getUniformLocation(p, n)));
  return p;
}

/* ───────────── shared GLSL ───────────── */
const COMMON = `#version 300 es
precision highp float;
uniform float uT;
uniform vec3 uCam;
uniform vec4 uEv[8];
const float PI = 3.14159265;
const vec3 SUN = normalize(vec3(-.34, .06, -1.));
const vec3 MOON = normalize(vec3(.22, .75, -1.));

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3. - 2.*f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for(int i = 0; i < 4; i++){ s += a * noise(p); p = p * 2.03 + 7.1; a *= .5; } return s; }

vec3 horizonColor(vec3 d){
  vec3 h = normalize(vec3(d.x, 0., d.z));
  float s = max(dot(h, SUN), 0.);
  return vec3(.20,.105,.14) + vec3(.40,.19,.10) * (pow(s, 3.) * .8 + pow(s, 24.) * .5);
}
vec3 sky(vec3 d){
  float y = d.y;
  vec3 hor = vec3(.26,.135,.17), mid = vec3(.03,.055,.15), zen = vec3(.006,.013,.048);
  vec3 c = mix(hor, mid, smoothstep(0., .22, y));
  c = mix(c, zen, smoothstep(.18, .9, y));
  float s = max(dot(d, SUN), 0.);
  c += vec3(1., .52, .30) * (pow(s, 5.) * .30 + pow(s, 50.) * .8 + pow(s, 900.) * 6.);
  vec2 uv = d.xz / (abs(y) + .35) * 70.;
  vec2 id = floor(uv), f = fract(uv) - .5;
  float h = hash(id);
  float star = step(.991, h) * smoothstep(.28, 0., length(f - (vec2(hash(id + 1.), hash(id + 2.)) - .5) * .5)) * (.55 + .45 * sin(uT * 2. + h * 60.));
  c += star * vec3(.9,.95,1.) * smoothstep(.12, .45, y) * 1.4;
  float m = dot(d, MOON);
  c += vec3(.86,.92,1.) * smoothstep(.99965, .99978, m) * 1.8 + vec3(.25,.38,.65) * pow(max(m, 0.), 160.) * .30;
  return c;
}
vec3 envMap(vec3 d){ return d.y >= 0. ? sky(d) : horizonColor(d) * (.55 + .45 * smoothstep(-.6, 0., d.y)); }

vec3 tone(vec3 c){
  c *= .78;
  c = (c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14);
  return pow(clamp(c, 0., 1.), vec3(1. / 2.2));
}

/* ── water volume ── */
vec3 fogCol(float y){
  float k = 1. - exp(-max(0., -y) * .045);
  return mix(vec3(.10,.42,.52), vec3(.006,.042,.078), k);
}
float waterPath(vec3 a, vec3 b){
  float L = length(b - a), da = a.y, db = b.y;
  if(da < 0. && db < 0.) return L;
  if(da >= 0. && db >= 0.) return 0.;
  return L * abs(min(da, db)) / abs(da - db);
}
vec3 applyWater(vec3 col, vec3 wp){
  float pl = waterPath(uCam, wp);
  if(pl <= 0.) return col;
  col *= exp(-pl * vec3(.115,.042,.028));
  return mix(col, fogCol(uCam.y) * .725, 1. - exp(-pl * .05));
}
float caustic(vec2 uv, float t){
  vec2 p = mod(uv * 6.28318, 6.28318) - 250.; vec2 i = p; float c = 1.; float inten = .005;
  for(int n = 0; n < 5; n++){
    float tt = t * (1. - (3.5 / float(n + 1)));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1. / length(vec2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten)));
  }
  c /= 5.; c = 1.17 - pow(c, 1.4);
  return pow(abs(c), 8.);
}

/* ── surface height: calm swell + expanding splash rings ── */
float swell(vec2 p){
  float t = uT;
  return sin(dot(p, vec2(.8,.6)) * .9 + t * 1.1) * .10 + sin(dot(p, vec2(-.5,.85)) * 1.7 + t * 1.5) * .055
       + sin(dot(p, vec2(.2,-1.)) * 3.3 + t * 2.1) * .025 + sin(dot(p, vec2(-.9,-.3)) * 5.9 + t * 2.9) * .012;
}
float pow2(float x){ return x * x; }
float ripples(vec2 p, out float foam){
  float h = 0.; foam = 0.;
  for(int i = 0; i < 8; i++){
    vec4 e = uEv[i]; float age = uT - e.z;
    if(e.z < 0. || age < 0. || age > 7.) continue;
    float r = length(p - e.xy), A = e.w, fr = 2.6 * age;
    float q1 = (r - fr) / (.45 + .35 * age); float env = exp(-q1 * q1);
    h += A * exp(-age * .55) / (1. + r * .9) * env * sin((r - fr) * 8.5) * .55;
    float fr2 = 1.4 * age;
    h += A * exp(-age * .8) / (1. + r * 1.4) * exp(-pow2((r - fr2) / (.5 + .3 * age))) * sin((r - fr2) * 5.) * .3;
    h += -A * .55 * exp(-r * r / (.12 + .25 * age)) * exp(-age * 2.2) * cos(age * 9.);
    float j = clamp((age - .08) * 4.5, 0., 3.1416);
    h += A * .5 * exp(-r * r * 30.) * pow(max(sin(j), 0.), 1.6) * step(age, .8);
    foam += A * (exp(-age * .35) * exp(-r * r / (1.2 + age * 1.5)) + .8 * env * exp(-age * 1.2));
  }
  return h;
}
float surfH(vec2 p, out float foam){
  float fade = exp(-length(p) * .012);
  return swell(p) * fade + ripples(p, foam);
}
`;

/* ───────────── programs ───────────── */
/* sky / underwater backdrop */
const bgProg = program(`#version 300 es
out vec2 vUv;
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p * 2. - 1.; gl_Position = vec4(vUv, .9999, 1.); }`,
COMMON + `
in vec2 vUv; out vec4 o;
uniform vec2 uView; uniform float uShift;
vec3 uwBack(vec3 d){
  vec3 fc = fogCol(uCam.y);
  float up = clamp(d.y * .5 + .5, 0., 1.);
  vec3 col = fc * mix(.45, 1.55, up * up);
  float depth = max(0., -uCam.y);
  vec3 Ld = normalize(vec3(.25, -1., -.15));
  float acc = 0., jit = hash(gl_FragCoord.xy + fract(uT) * 10.);
  for(int i = 0; i < 12; i++){
    float s = (float(i) + jit) * 3.4;
    vec3 P = uCam + d * s;
    if(P.y > -.2) break;
    vec3 P0 = P - Ld * (P.y / Ld.y);
    float pat = smoothstep(.40, .85, fbm(P0.xz * .42 + vec2(uT * .06, uT * .03)));
    acc += pat * exp(P.y * .075) * exp(-s * .028);
  }
  col += vec3(.55,.95,1.) * acc * .085 * exp(-depth * .035) * smoothstep(-.12, .22, d.y);
  return col;
}
void main(){
  vec3 d = normalize(vec3(vUv.x * uView.x, (vUv.y + uShift) * uView.y, -1.));
  vec3 col = uCam.y >= 0. ? envMap(d) : uwBack(d);
  float v = 1. - .28 * dot(vUv, vUv) * .5;
  o = vec4(tone(col) * v, 1.);
}`);

/* water surface: polar mesh, dense near the splash */
const waterProg = program(COMMON.replace('precision highp float;', 'precision highp float;') + `
in vec2 aPol; uniform mat4 uVP;
out vec3 vW; out vec3 vN; out float vFoam;
void main(){
  float r = aPol.x, th = aPol.y;
  vec2 p = vec2(cos(th), sin(th)) * r;
  float f0, f1, f2, f3;
  float h = surfH(p, f0);
  float e = .05 + r * .004;
  float hx = surfH(p + vec2(e, 0.), f1), hz = surfH(p + vec2(0., e), f2);
  vN = normalize(vec3(h - hx, e, h - hz));
  vFoam = f0 + max(0., h) * .6;
  vW = vec3(p.x, h, p.y);
  gl_Position = uVP * vec4(vW, 1.);
}`, COMMON + `
in vec3 vW; in vec3 vN; in float vFoam; out vec4 o;
void main(){
  vec3 toC = uCam - vW; float dist = length(toC); vec3 V = toC / dist;
  vec3 N = normalize(vN);
  vec2 mp = vW.xz * 2.4;
  float mf = exp(-dist * .03);
  N = normalize(N + vec3(noise(mp + uT * .45) - .5, 0., noise(mp.yx - uT * .38) - .5) * .30 * mf);
  float fm = clamp(vFoam * .5, 0., 1.);
  float foam = fm * smoothstep(.38, .72, fbm(vW.xz * 3.1 + uT * .15) + fm * .25);
  vec3 col; float alpha = 1.;
  if(uCam.y >= 0.){
    float ndv = clamp(dot(N, V), 0., 1.);
    float F = .02 + .98 * pow(1. - ndv, 5.);
    vec3 R = reflect(-V, N); R.y = abs(R.y);
    vec3 refl = sky(R);
    vec3 body = mix(vec3(.008,.045,.075), vec3(.03,.20,.26), pow(ndv, .6) * .55);
    col = mix(body, refl, F) + vec3(.9,.95,1.) * foam * .75;
    float fg = max(1. - exp(-dist * .012), smoothstep(95., 140., length(vW.xz)));
    col = mix(col, horizonColor(-V), fg);
    alpha = clamp(.50 + .5 * F + foam + fg, 0., 1.);
  } else {
    vec3 rd = -V, Nn = -N;
    float F = .02 + .98 * pow(1. - clamp(dot(Nn, V), 0., 1.), 5.);
    vec3 rf = refract(rd, Nn, 1.33);
    vec3 under = fogCol(uCam.y) * .9;
    if(dot(rf, rf) < .001){ col = under * (.7 + .3 * fbm(vW.xz * .5)); }
    else { col = mix(under, mix(sky(normalize(rf)) * vec3(.85,1.,1.05), under, clamp(F * 1.4, 0., 1.)), smoothstep(.0, .3, normalize(rf).y)); }
    col += vec3(.8,.95,1.) * foam * .5;
    float ext = 1. - exp(-dist * .05);
    col = mix(col * exp(-dist * vec3(.115,.042,.028)), fogCol(uCam.y), ext);
  }
  o = vec4(tone(col) * alpha, alpha);
}`);

/* sandy seabed with caustics */
const floorProg = program(`#version 300 es
uniform mat4 uVP; out vec3 vW;
void main(){
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2. - 1.;
  vW = vec3(c.x * 160., ${FLOOR_Y}., c.y * 160.);
  gl_Position = uVP * vec4(vW, 1.);
}`, COMMON + `
in vec3 vW; out vec4 o;
void main(){
  vec2 p = vW.xz;
  float e = .08;
  float h0 = fbm(p * .35) * 1.8 + sin(p.x * .9 + fbm(p * .5) * 4.) * .08;
  float hx = fbm((p + vec2(e,0.)) * .35) * 1.8 + sin((p.x + e) * .9 + fbm((p + vec2(e,0.)) * .5) * 4.) * .08;
  float hz = fbm((p + vec2(0.,e)) * .35) * 1.8 + sin(p.x * .9 + fbm((p + vec2(0.,e)) * .5) * 4.) * .08;
  vec3 N = normalize(vec3((h0 - hx) / e * .9, 1., (h0 - hz) / e * .9));
  vec3 sand = mix(vec3(.46,.40,.28), vec3(.62,.55,.40), fbm(p * 1.3));
  sand *= .8 + .35 * noise(p * 9.);
  float depth = -vW.y;
  vec3 att = exp(-depth * vec3(.075,.038,.024));
  float c = caustic(p * .09, uT * .45 + 23.) + .5 * caustic(p * .14 + .3, uT * .6 + 5.);
  vec3 L = normalize(vec3(.25, 1., .15));
  float nl = max(dot(N, L), 0.);
  vec3 col = sand * (.12 + nl * (.5 + 2.4 * c)) * att;
  col = applyWater(col, vW);
  o = vec4(tone(col), 1.);
}`);

/* the phone */
const phoneProg = program(`#version 300 es
in vec3 aP; in vec3 aN; in vec2 aT;
uniform mat4 uVP; uniform mat3 uR; uniform vec3 uPos; uniform float uS;
out vec3 vN; out vec2 vT; out vec3 vW;
void main(){
  vW = uPos + uR * (aP * uS);
  vN = uR * aN; vT = aT;
  gl_Position = uVP * vec4(vW, 1.);
}`, COMMON + `
in vec3 vN; in vec2 vT; in vec3 vW; out vec4 o;
uniform vec4 uBase; uniform float uMetal, uRough, uEmK; uniform int uHasTex, uHasEm;
uniform sampler2D uTex, uEm;
void main(){
  vec3 V = normalize(uCam - vW), N = normalize(vN);
  if(dot(N, V) < 0.) N = -N;
  vec3 b = uBase.rgb;
  if(uHasTex == 1) b *= pow(texture(uTex, vT).rgb, vec3(2.2));
  float depth = max(0., -vW.y);
  float inW = smoothstep(.1, -.1, vW.y);
  vec3 att = exp(-depth * vec3(.09,.04,.025));
  float cs = caustic(vW.xz * .16, uT * .5 + 11.) + .5 * caustic(vW.xz * .23 + .4, uT * .7);
  vec3 keyDir = normalize(vec3(.45,.75,.6));
  vec3 keyC = vec3(1.,.93,.85) * 1.5;
  keyC = mix(keyC, vec3(.7,1.,1.) * att * (.35 + 1.9 * cs), inW);
  vec3 amb = mix(mix(vec3(.30,.34,.52), vec3(.20,.12,.14), .5 - .5 * N.y), fogCol(vW.y) * 1.3 * att, inW);
  float ndv = clamp(dot(N, V), 0., 1.);
  vec3 rim = vec3(1.,.55,.34) * pow(1. - ndv, 2.5) * max(dot(N, -SUN) * .5 + .5, 0.) * (1. - inW);
  vec3 lit = amb + keyC * max(dot(N, keyDir), 0.) + rim * 1.4;
  vec3 f0 = mix(vec3(.04), b, uMetal);
  vec3 F = f0 + (1. - f0) * pow(1. - ndv, 5.);
  vec3 R = reflect(-V, N);
  vec3 envC = mix(envMap(R), fogCol(vW.y) * (.5 + .5 * R.y) * att * (1. + 2.5 * cs), inW);
  float g = 1. - uRough;
  vec3 col = b * lit * (1. - uMetal) + envC * F * (g * g * .9 + .12);
  if(uHasEm == 1) col += pow(texture(uEm, vT).rgb, vec3(2.2)) * uEmK * mix(1., att.b * 1.3, inW);
  col = applyWater(col, vW);
  o = vec4(tone(col), 1.);
}`);

/* small water plants that sprout on the phone once it has rested on the seabed */
const plantProg = program(`#version 300 es
uniform mat4 uVP; uniform mat3 uR; uniform vec3 uPos; uniform float uS, uT, uGrow; uniform vec3 uCam;
out float vT; out float vId; out float vH; out vec3 vW;
float h1(float n){ return fract(sin(n * 127.1) * 43758.5453); }
void main(){
  const int SEG = 7;
  int seg = gl_VertexID >> 1; float side = float(gl_VertexID & 1) * 2. - 1.;
  float id = float(gl_InstanceID);
  float t = float(seg) / float(SEG);
  /* where on the phone this blade is rooted (phone-local metres) */
  float a = h1(id + .1), b = h1(id + 7.3), c = h1(id + 13.7), d = h1(id + 21.9);
  vec3 lp, ln;
  if(a < .55){ lp = vec3((b - .5) * .046, (c - .5) * .130, .0078); ln = vec3(0., 0., 1.); }
  else if(a < .75){ lp = vec3((b - .5) * .046, (c - .5) * .130, -.0078); ln = vec3(0., 0., -1.); }
  else if(a < .9){ float sx = b < .5 ? -1. : 1.; lp = vec3(sx * .0258, (c - .5) * .13, (d - .5) * .012); ln = vec3(sx, 0., 0.); }
  else { float sy = b < .5 ? -1. : 1.; lp = vec3((c - .5) * .046, sy * .0712, (d - .5) * .012); ln = vec3(0., sy, 0.); }
  vec3 base = uPos + uR * (lp * uS);
  vec3 nw = normalize(uR * ln);
  vec3 dir = normalize(nw * .55 + vec3(0., 1., 0.) * .95 + vec3(h1(id + 3.) - .5, 0., h1(id + 5.) - .5) * .5);
  /* staggered, springy growth */
  float delay = h1(id + 31.) * .78;
  float g = clamp((uGrow - delay) / .22, 0., 1.);
  g = 1. - pow(1. - g, 3.); g *= 1. + .08 * sin(g * 3.14159);
  float len = (.08 + .12 * h1(id + 41.)) * g;
  float sw = sin(uT * (1.1 + h1(id) * .8) + id * 1.7 + t * 2.4);
  vec3 sideAx = normalize(cross(dir, vec3(0., 0., 1.)) + vec3(.001));
  vec3 p = base + dir * (len * t) + sideAx * (sw * .14 * len * t * t) + vec3(0., -.05, 0.) * len * t * t;
  vec3 toCam = normalize(uCam - p);
  vec3 rib = normalize(cross(dir, toCam) + vec3(.0001));
  float w = (.008 + .006 * h1(id + 51.)) * (1. - t * .9) * step(.001, g);
  p += rib * side * w;
  vW = p; vT = t; vId = id; vH = h1(id + 61.);
  gl_Position = uVP * vec4(p, 1.);
}`, COMMON + `
in float vT; in float vId; in float vH; in vec3 vW; out vec4 o;
void main(){
  vec3 deep = vec3(.03,.16,.07), lite = vec3(.35,.78,.22);
  vec3 col = mix(deep, lite, smoothstep(0., 1., vT));
  col = mix(col, vec3(.85,.78,.28), step(.86, vH) * smoothstep(.55, 1., vT));   /* a few yellowish tips */
  float cs = caustic(vW.xz * .16, uT * .5 + 11.);
  col *= .45 + .9 * cs + .35 * vT;
  col = applyWater(col, vW);
  o = vec4(tone(col), 1.);
}`);

/* splash droplets, mist, bubbles, marine snow */
const sprProg = program(`#version 300 es
in vec3 aPos; in vec3 aD;   // size, alpha, type
uniform mat4 uVP; uniform float uPx;
out float vA; flat out int vTy;
void main(){
  vec4 c = uVP * vec4(aPos, 1.);
  gl_Position = c;
  gl_PointSize = clamp(aD.x * uPx / max(c.w, .1), 1.5, 120.);
  vA = aD.y; vTy = int(aD.z + .5);
}`, `#version 300 es
precision highp float;
in float vA; flat in int vTy; out vec4 o;
void main(){
  vec2 q = gl_PointCoord * 2. - 1.; float r = length(q);
  if(r > 1.) discard;
  vec3 col; float a;
  if(vTy == 0){
    float z = sqrt(1. - r * r); vec3 n = vec3(q.x, -q.y, z);
    float d = max(dot(n, normalize(vec3(-.4,.6,.7))), 0.);
    col = vec3(.78,.9,1.) * (.45 + .6 * d) + vec3(1.) * pow(d, 30.);
    a = smoothstep(1., .72, r) * .9;
  } else if(vTy == 1){
    col = vec3(.85,.93,1.); a = exp(-r * r * 3.2) * .09;
  } else if(vTy == 2){
    float rim = smoothstep(.5, .92, r) * (1. - smoothstep(.93, 1., r));
    float hl = smoothstep(.3, 0., length(q - vec2(-.38, -.38)));
    col = vec3(.78,.96,1.); a = rim * .75 + hl * .85 + .05 * (1. - r);
  } else {
    col = vec3(.7,.92,1.); a = exp(-r * r * 4.) * .38;
  }
  a *= vA;
  o = vec4(col * a, a);
}`);

/* ───────────── geometry ───────────── */
/* polar water grid */
const waterGeo = (() => {
  const NR = 200, NA = 192, RMAX = 140, v = [], idx = [];
  for (let i = 0; i <= NR; i++) {
    const r = RMAX * Math.pow(i / NR, 2.4);
    for (let j = 0; j <= NA; j++) v.push(r, (j / NA) * TAU);
  }
  const w = NA + 1;
  for (let i = 0; i < NR; i++) for (let j = 0; j < NA; j++) {
    const a = i * w + j, b = a + 1, c = a + w, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
  const l = gl.getAttribLocation(waterProg, 'aPol'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
  const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
  return { vao, count: idx.length };
})();
const emptyVAO = gl.createVertexArray();

/* ───────────── GLB phone ───────────── */
const phone = { vao: null, draws: [], mats: [], ready: false };

function parseGLB(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a glb');
  let off = 12, json = null, binOff = 0;
  while (off < buf.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, off + 8, len)));
    else if (type === 0x004e4942) binOff = off + 8;
    off += 8 + len;
  }
  return { json, binOff, buf };
}
function view(g, ai, T, comps) {
  const a = g.json.accessors[ai], bv = g.json.bufferViews[a.bufferView];
  const o = g.binOff + (bv.byteOffset || 0) + (a.byteOffset || 0), n = a.count * comps;
  return o % T.BYTES_PER_ELEMENT ? new T(g.buf.slice(o, o + n * T.BYTES_PER_ELEMENT)) : new T(g.buf, o, n);
}
function uploadPhone(V, I) {
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(V), gl.STATIC_DRAW);
  const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(I), gl.STATIC_DRAW);
  [['aP', 3, 0], ['aN', 3, 12], ['aT', 2, 24]].forEach(([n, c, o]) => {
    const l = gl.getAttribLocation(phoneProg, n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, c, gl.FLOAT, false, 32, o);
  });
  phone.vao = vao;
}
async function decodeImages(g) {
  const j = g.json, max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 2048);
  return Promise.all((j.images || []).map(async (im) => {
    const bv = j.bufferViews[im.bufferView];
    const blob = new Blob([new Uint8Array(g.buf, g.binOff + (bv.byteOffset || 0), bv.byteLength)], { type: im.mimeType || 'image/png' });
    const bmp = await createImageBitmap(blob);
    let src = bmp; const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (k < 1) {
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      const cx = c.getContext('2d'); cx.imageSmoothingQuality = 'high'; cx.drawImage(bmp, 0, 0, c.width, c.height); src = c;
    }
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    bmp.close && bmp.close();
    return t;
  }));
}
async function buildPhone(g) {
  const j = g.json, V = [], I = [];
  let vc = 0;
  for (const nd of j.nodes.filter((n) => n.mesh !== undefined)) {
    for (const p of j.meshes[nd.mesh].primitives) {
      const pos = view(g, p.attributes.POSITION, Float32Array, 3), nor = view(g, p.attributes.NORMAL, Float32Array, 3);
      const uv = p.attributes.TEXCOORD_0 !== undefined ? view(g, p.attributes.TEXCOORD_0, Float32Array, 2) : null;
      const idx = view(g, p.indices, j.accessors[p.indices].componentType === 5125 ? Uint32Array : Uint16Array, 1);
      const n = pos.length / 3, first = I.length;
      for (let i = 0; i < n; i++) V.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2], uv ? uv[i * 2] : 0, uv ? uv[i * 2 + 1] : 0);
      for (let i = 0; i < idx.length; i++) I.push(idx[i] + vc);
      vc += n;
      phone.draws.push({ first, count: idx.length, mat: p.material || 0 });
    }
  }
  uploadPhone(V, I);
  const tex = await decodeImages(g);
  phone.mats = (j.materials || []).map((m) => {
    const pb = m.pbrMetallicRoughness || {};
    return {
      base: pb.baseColorFactor || [1, 1, 1, 1], metal: pb.metallicFactor ?? 1, rough: pb.roughnessFactor ?? 1,
      tex: pb.baseColorTexture ? tex[j.textures[pb.baseColorTexture.index].source] : null,
      em: m.emissiveTexture ? tex[j.textures[m.emissiveTexture.index].source] : null,
      screen: !!m.emissiveTexture,
    };
  });
}
/* fallback if model.glb is missing: a plain slab so the scene still works */
function buildFallback() {
  const w = .0255, h = .0705, d = .0075, V = [], I = [];
  [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]].forEach((n, f) => {
    const u = n[0] ? [0, 0, 1] : [1, 0, 0], v = n[1] ? [0, 0, 1] : [0, 1, 0];
    const s = [w, h, d];
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b]) => {
      const p = [0, 1, 2].map((k) => n[k] * s[k] + u[k] * a * s[k] + v[k] * b * s[k]);
      V.push(p[0], p[1], p[2], n[0], n[1], n[2], 0, 0);
    });
    I.push(f * 4, f * 4 + 1, f * 4 + 2, f * 4, f * 4 + 2, f * 4 + 3);
  });
  uploadPhone(V, I);
  phone.draws = [{ first: 0, count: 36, mat: 0 }];
  phone.mats = [{ base: [.9, .7, .45, 1], metal: .12, rough: .3, tex: null, em: null, screen: false }];
}

/* ───────────── particles ───────────── */
const MAXP = 2400;
const P = { x: new Float32Array(MAXP), y: new Float32Array(MAXP), z: new Float32Array(MAXP), vx: new Float32Array(MAXP), vy: new Float32Array(MAXP), vz: new Float32Array(MAXP),
  life: new Float32Array(MAXP), max: new Float32Array(MAXP), size: new Float32Array(MAXP), ty: new Uint8Array(MAXP), ph: new Float32Array(MAXP), n: 0 };
const sprBuf = new Float32Array(MAXP * 6);
const sprVAO = gl.createVertexArray(); gl.bindVertexArray(sprVAO);
const sprVB = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, sprVB); gl.bufferData(gl.ARRAY_BUFFER, sprBuf.byteLength, gl.DYNAMIC_DRAW);
{ const a = gl.getAttribLocation(sprProg, 'aPos'), b = gl.getAttribLocation(sprProg, 'aD');
  gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(b); gl.vertexAttribPointer(b, 3, gl.FLOAT, false, 24, 12); }
const rnd = (a, b) => a + Math.random() * (b - a);
function spawn(ty, x, y, z, vx, vy, vz, size, life) {
  if (P.n >= MAXP) return;
  const i = P.n++;
  P.x[i] = x; P.y[i] = y; P.z[i] = z; P.vx[i] = vx; P.vy[i] = vy; P.vz[i] = vz;
  P.size[i] = size; P.life[i] = life; P.max[i] = life; P.ty[i] = ty; P.ph[i] = Math.random() * TAU;
}
function kill(i) {
  const l = --P.n; if (i === l) return;
  for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'life', 'max', 'size', 'ty', 'ph']) P[k][i] = P[k][l];
}

/* splash events → uniform ring buffer */
const EV = new Float32Array(32).fill(-1000);
let evHead = 0;
function ripple(x, z, amp) {
  const i = evHead++ & 7;
  EV[i * 4] = x; EV[i * 4 + 1] = z; EV[i * 4 + 2] = T; EV[i * 4 + 3] = amp;
}
let lastPopRipple = -1;

function splash(x, z, power) {
  ripple(x, z, power);
  const n = Math.round(150 * power);
  for (let i = 0; i < n; i++) {                                   // crown
    const a = Math.random() * TAU, sp = rnd(1.8, 6.5) * power, up = rnd(3.5, 9.5) * power;
    const r0 = rnd(.25, .65);
    spawn(0, x + Math.cos(a) * r0, .05, z + Math.sin(a) * r0, Math.cos(a) * sp, up, Math.sin(a) * sp, rnd(.05, .15), rnd(1.2, 2.4));
  }
  for (let i = 0; i < Math.round(60 * power); i++) {              // central jet
    const a = Math.random() * TAU, sp = rnd(0, .8);
    spawn(0, x + Math.cos(a) * .1, .1, z + Math.sin(a) * .1, Math.cos(a) * sp, rnd(8, 15) * power, Math.sin(a) * sp, rnd(.04, .11), rnd(1.4, 2.6));
  }
  for (let i = 0; i < Math.round(55 * power); i++) {              // mist
    const a = Math.random() * TAU, sp = rnd(.4, 2.4);
    spawn(1, x + Math.cos(a) * rnd(0, .6), rnd(.05, .4), z + Math.sin(a) * rnd(0, .6), Math.cos(a) * sp, rnd(1, 3.5), Math.sin(a) * sp, rnd(.8, 1.9), rnd(1.1, 2.2));
  }
  for (let i = 0; i < Math.round(130 * power); i++) {             // entrained air
    const a = Math.random() * TAU, r = rnd(0, .9);
    spawn(2, x + Math.cos(a) * r, rnd(-.2, -2.6), z + Math.sin(a) * r, rnd(-.3, .3), rnd(.2, 1.2), rnd(-.3, .3), rnd(.04, .16), rnd(5, 9));
  }
}

function stepParticles(dt, camY, phoneY, phoneVy, powerNow) {
  /* wake bubbles while the phone is sinking, a slow trickle when it rests */
  if (phoneY < .3) {
    const rate = Math.abs(phoneVy) > .8 ? 38 * clamp(Math.abs(phoneVy) / 8, .3, 1.2) : (restT < 5 ? 3 : restT < 9 ? 18 : 0);
    spawnAcc += rate * dt;
    while (spawnAcc >= 1) {
      spawnAcc -= 1;
      const a = Math.random() * TAU, r = rnd(0, .55);
      spawn(2, Math.cos(a) * r, phoneY + rnd(-1, 1), Math.sin(a) * r, rnd(-.2, .2), rnd(.3, 1), rnd(-.2, .2), rnd(.03, .11), rnd(4, 9));
    }
  }
  /* marine snow around the camera, only needed underwater */
  const under = camY < -.5;
  if (!under && snowN > 0) { for (let i = P.n - 1; i >= 0; i--) if (P.ty[i] === 3) kill(i); snowN = 0; }
  if (under && snowN < 260) {
    for (; snowN < 260; snowN++) spawn(3, rnd(-9, 9), camY + rnd(-7, 7), rnd(-9, 9) - 2, rnd(-.05, .05), rnd(-.12, .05), rnd(-.05, .05), rnd(.03, .07), 1e9);
  }
  for (let i = P.n - 1; i >= 0; i--) {
    const ty = P.ty[i];
    P.life[i] -= dt;
    if (P.life[i] <= 0) { if (ty === 3) snowN--; kill(i); continue; }
    if (ty === 0) {
      P.vy[i] -= 12 * dt; P.vx[i] *= 1 - .35 * dt; P.vz[i] *= 1 - .35 * dt;
      P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
      if (P.y[i] < 0 && P.vy[i] < 0) {
        if (T - lastPopRipple > .06 && Math.random() < .12) { ripple(P.x[i], P.z[i], .12 + P.size[i]); lastPopRipple = T; }
        kill(i);
      }
    } else if (ty === 1) {
      P.vx[i] *= 1 - 1.2 * dt; P.vy[i] *= 1 - 1.2 * dt; P.vz[i] *= 1 - 1.2 * dt; P.vy[i] -= 1.2 * dt;
      P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt; P.size[i] += dt * .9;
    } else if (ty === 2) {
      const s = P.size[i];
      P.vy[i] += (.55 + s * 5 - P.vy[i]) * Math.min(1, dt * 2.5);
      P.ph[i] += dt * (3 + s * 12);
      P.x[i] += (P.vx[i] + Math.sin(P.ph[i]) * .22) * dt; P.z[i] += (P.vz[i] + Math.cos(P.ph[i] * .9) * .22) * dt; P.y[i] += P.vy[i] * dt;
      if (P.y[i] >= -.02) {
        if (T - lastPopRipple > .09 && Math.random() < .25) { ripple(P.x[i], P.z[i], .1 + s); lastPopRipple = T; }
        kill(i);
      }
    } else {
      P.ph[i] += dt;
      P.x[i] += (P.vx[i] + Math.sin(P.ph[i] * .7) * .03) * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
      if (Math.abs(P.x[i]) > 9.5) P.x[i] = -Math.sign(P.x[i]) * 9;
      if (Math.abs(P.y[i] - camY) > 7.5) P.y[i] = camY + Math.sign(camY - P.y[i]) * 7;
      if (P.z[i] > 7 || P.z[i] < -13) P.z[i] = P.z[i] > 7 ? -12 : 6;
    }
  }
}
let spawnAcc = 0, snowN = 0, restT = 0, grow = 0;

/* ───────────── matrices ───────────── */
function proj(fov, aspect, near, far, shift) {
  const f = 1 / Math.tan(fov / 2), m = new Float32Array(16);
  m[0] = f / aspect; m[5] = f; m[9] = shift; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = 2 * far * near / (near - far);
  return m;
}
function viewProj(P, cx, cy, cz) {
  const m = new Float32Array(P);
  for (let r = 0; r < 4; r++) m[12 + r] = P[12 + r] - P[r] * cx - P[4 + r] * cy - P[8 + r] * cz;
  return m;
}
const rx = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
const ry = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
const rz = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; };
function mul3(A, B) { const r = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j]; return r; }
const tr3 = (M) => new Float32Array([M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]]);

/* ───────────── sizing + adaptive resolution ───────────── */
const FOV = 45 * Math.PI / 180;
let dprBase = Math.min(devicePixelRatio || 1, 1.75), dprNow = dprBase, W = 1, H = 1;
function resize() {
  dprBase = Math.min(devicePixelRatio || 1, 1.75);
  W = Math.max(1, Math.round(innerWidth * dprNow)); H = Math.max(1, Math.round(innerHeight * dprNow));
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  gl.viewport(0, 0, W, H);
}
addEventListener('resize', resize);
let acc = 0, frames = 0;
function governor(dt) {          // keep ~50fps: drop resolution on slow GPUs, recover when there is headroom
  acc += dt; frames++;
  if (frames < 40) return;
  const ms = acc / frames * 1000; acc = frames = 0;
  if (ms > 22 && dprNow > .6) { dprNow = Math.max(.6, dprNow * .85); resize(); }
  else if (ms < 12 && dprNow < dprBase) { dprNow = Math.min(dprBase, dprNow * 1.1); resize(); }
}

/* ───────────── state ───────────── */
let T = 0, last = 0, cur = 0, tgt = 0, lastPY = null, lastCamY = 0, vySm = 0, impactT = -99, hasImpact = false, shake = 0;
function onScroll() { const m = document.documentElement.scrollHeight - innerHeight; tgt = m > 0 ? clamp(scrollY / m, 0, 1) : 0; }
addEventListener('scroll', onScroll, { passive: true });
onScroll(); cur = tgt;

function frame(now) {
  requestAnimationFrame(frame);
  if (!phone.ready) return;
  const dt = Math.min(.05, (now - last) / 1000 || .016); last = now; T += dt;
  governor(dt);
  cur += (tgt - cur) * (1 - Math.exp(-dt * 7));
  if (Math.abs(tgt - cur) < 1e-5) cur = tgt;
  const p = cur;

  /* world state from the scroll timeline */
  const wide = innerWidth > 700, side = wide ? 1.8 : .55;
  const phoneY = K.phoneY(p);
  const phoneX = Math.cos(p * Math.PI * 3) * side * (1 - smooth(.34, .52, p));
  const camY = K.camY(p), camZ = K.camZ(p), shift = K.shift(p);
  const vy = lastPY === null ? 0 : (phoneY - lastPY) / dt;
  vySm += (vy - vySm) * (1 - Math.exp(-dt * 10));

  /* crossing the water line fires the splash */
  const NOSE = 1.15;
  if (lastPY !== null) {
    if (lastPY > NOSE && phoneY <= NOSE) {
      const power = clamp(Math.abs(vySm) / 9, .5, 1.35);
      splash(phoneX, 0, power); impactT = T; hasImpact = true; shake = reduceMotion ? 0 : power;
    } else if (lastPY <= NOSE && phoneY > NOSE) {
      ripple(phoneX, 0, .5); hasImpact = false;
      for (let i = 0; i < 40; i++) spawn(0, phoneX + rnd(-.4, .4), .05, rnd(-.4, .4), rnd(-1.5, 1.5), rnd(2, 6), rnd(-1.5, 1.5), rnd(.04, .1), rnd(.8, 1.5));
    }
  }
  lastPY = phoneY;
  /* wake ripples while it plunges */
  if (phoneY < NOSE && phoneY > -5 && vySm < -1.5 && Math.floor(T * 5) !== Math.floor((T - dt) * 5)) ripple(phoneX, 0, .22);
  /* resting on the seabed: 5 s later plants start sprouting for 4 s, then everything calms down */
  if (p > .985 && Math.abs(vySm) < .6) restT += dt; else if (p < .97) restT = 0;
  const gTarget = clamp((restT - 5) / 4, 0, 1);
  grow = gTarget > grow ? gTarget : grow + (gTarget - grow) * Math.min(1, dt * 4);
  stepParticles(dt, camY, phoneY, vySm, 0);
  shake *= Math.exp(-dt * 4.5);

  const cx = Math.sin(T * 61) * .06 * shake, cy = Math.cos(T * 53) * .06 * shake;
  const cam = [cx, camY + cy, camZ];

  const aspect = W / H;
  const Pm = proj(FOV, aspect, .3, 500, shift);
  const VP = viewProj(Pm, cam[0], cam[1], cam[2]);
  const f = 1 / Math.tan(FOV / 2);
  const camUnder = cam[1] < 0;

  /* ── draw ── */
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  gl.disable(gl.BLEND); gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  const common = (pr) => { gl.useProgram(pr); gl.uniform1f(pr.u('uT'), T); gl.uniform3fv(pr.u('uCam'), cam); if (pr.u('uEv')) gl.uniform4fv(pr.u('uEv'), EV); if (pr.u('uVP')) gl.uniformMatrix4fv(pr.u('uVP'), false, VP); };

  /* backdrop */
  common(bgProg); gl.disable(gl.DEPTH_TEST);
  gl.uniform2f(bgProg.u('uView'), aspect / f, 1 / f); gl.uniform1f(bgProg.u('uShift'), shift);
  gl.bindVertexArray(emptyVAO); gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.enable(gl.DEPTH_TEST);

  /* seabed */
  common(floorProg); gl.bindVertexArray(emptyVAO); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  /* phone */
  {
    common(phoneProg);
    const R = mul3(rz(K.roll(p) + Math.sin(T * .9) * .03 * (1 - smooth(.55, .62, p))), mul3(rx(K.pitch(p) + Math.sin(T * .7) * .03), ry(K.yaw(p))));
    gl.uniformMatrix3fv(phoneProg.u('uR'), false, tr3(R));
    gl.uniform3f(phoneProg.u('uPos'), phoneX, phoneY, 0);
    gl.uniform1f(phoneProg.u('uS'), PHONE_H / .1413);
    /* screen: on in the air, shorts out for a moment after hitting the water */
    let screenK = 1;
    if (phoneY < NOSE && hasImpact) {
      const a = T - impactT;
      screenK = a < 1.1 && !reduceMotion ? (Math.sin(a * 55) > -.2 ? 1.4 : .1) * (1 - a / 1.3) : .08 + .1 * Math.exp(-a * .5);
    }
    gl.bindVertexArray(phone.vao);
    let cm = -1;
    for (const d of phone.draws) {
      if (d.mat !== cm) {
        cm = d.mat; const m = phone.mats[cm];
        gl.uniform4fv(phoneProg.u('uBase'), m.base); gl.uniform1f(phoneProg.u('uMetal'), m.metal); gl.uniform1f(phoneProg.u('uRough'), m.rough);
        gl.uniform1i(phoneProg.u('uHasTex'), m.tex ? 1 : 0); gl.uniform1i(phoneProg.u('uHasEm'), m.em ? 1 : 0);
        gl.uniform1f(phoneProg.u('uEmK'), m.screen ? screenK : 0);
        gl.uniform1i(phoneProg.u('uTex'), 0); gl.uniform1i(phoneProg.u('uEm'), 1);
        if (m.tex) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, m.tex); }
        if (m.em) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, m.em); }
      }
      gl.drawElements(gl.TRIANGLES, d.count, gl.UNSIGNED_INT, d.first * 4);
    }
    if (grow > .002) {
      gl.useProgram(plantProg);
      gl.uniformMatrix4fv(plantProg.u('uVP'), false, VP); gl.uniformMatrix3fv(plantProg.u('uR'), false, tr3(R));
      gl.uniform3f(plantProg.u('uPos'), phoneX, phoneY, 0); gl.uniform1f(plantProg.u('uS'), PHONE_H / .1413);
      gl.uniform1f(plantProg.u('uT'), T); gl.uniform1f(plantProg.u('uGrow'), grow); gl.uniform3fv(plantProg.u('uCam'), cam);
      gl.bindVertexArray(emptyVAO); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 16, 450);
    }
  }

  /* particles: bubbles/snow sit under the surface, droplets/mist above it */
  let nU = 0, nA = 0;
  {
    let w = 0;
    const put = (i, a) => { sprBuf[w++] = P.x[i]; sprBuf[w++] = P.y[i]; sprBuf[w++] = P.z[i]; sprBuf[w++] = P.size[i]; sprBuf[w++] = a; sprBuf[w++] = P.ty[i]; };
    for (let i = 0; i < P.n; i++) if (P.ty[i] >= 2) { const l = P.life[i] / P.max[i]; put(i, P.ty[i] === 3 ? 1 : clamp(l * 3, 0, 1) * clamp((P.max[i] - P.life[i]) * 8, 0, 1)); nU++; }
    for (let i = 0; i < P.n; i++) if (P.ty[i] < 2) { const l = P.life[i] / P.max[i]; put(i, clamp(l * 2.5, 0, 1)); nA++; }
    gl.bindBuffer(gl.ARRAY_BUFFER, sprVB); gl.bufferSubData(gl.ARRAY_BUFFER, 0, sprBuf, 0, w);
  }
  const drawSprites = (first, count) => {
    if (!count) return;
    gl.useProgram(sprProg); gl.uniformMatrix4fv(sprProg.u('uVP'), false, VP); gl.uniform1f(sprProg.u('uPx'), f * H / 2);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.bindVertexArray(sprVAO); gl.drawArrays(gl.POINTS, first, count);
    gl.depthMask(true); gl.disable(gl.BLEND);
  };
  if (!camUnder) drawSprites(0, nU);

  /* water surface */
  common(waterProg);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.bindVertexArray(waterGeo.vao); gl.drawElements(gl.TRIANGLES, waterGeo.count, gl.UNSIGNED_INT, 0);
  gl.disable(gl.BLEND);

  if (camUnder) drawSprites(0, nU + nA); else drawSprites(nU, nA);

  /* depth gauge */
  const depth = Math.max(0, -phoneY);
  depthEl.classList.toggle('on', depth > .5);
  if (depth > .5) depthNum.textContent = bn(Math.round(depth));
}

/* ───────────── boot ───────────── */
resize();
(async () => {
  try {
    const res = await fetch(MODEL);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const total = +res.headers.get('content-length') || 1950036;
    const rd = res.body.getReader(), chunks = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; barEl.style.transform = `scaleX(${Math.min(.9, got / total)})`; }
    const buf = new Uint8Array(got); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
    await buildPhone(parseGLB(buf.buffer));
  } catch (e) {
    console.warn('model.glb লোড হয়নি, সাধারণ ফোন দেখানো হচ্ছে:', e);
    buildFallback();
  }
  phone.ready = true;
  barEl.style.transform = 'scaleX(1)';
  requestAnimationFrame(() => requestAnimationFrame(() => loaderEl.classList.add('done')));
  requestAnimationFrame(frame);
})();
