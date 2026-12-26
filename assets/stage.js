/* MaxVox 首頁的 3D 舞台：鍵盤、說話的人、螢幕。自己寫的 WebGL2，沒有用函式庫。
   捲動位置 c（0～6）決定畫面；鍵盤和游標也能直接按鍵。 */
(() => {
"use strict";
const canvas = document.getElementById("stage");
if (!canvas) return;
const story = document.getElementById("story"), pinEl = canvas.parentElement;
const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
if (!gl) { document.documentElement.classList.add("no-stage"); return; }

const still = matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("shot");
const phone = matchMedia("(max-width: 760px)");
let win = /Windows/.test(navigator.userAgent);

/* ───────── 數學 ───────── */
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a, b, t) => a + (b - a) * t;
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const V = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm: a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  mix: (a, b, t) => a.map((x, i) => mix(x, b[i], t))
};
const Q = {
  axis: (x, y, z, a) => { const s = Math.sin(a / 2); return [x * s, y * s, z * s, Math.cos(a / 2)]; },
  mul: (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]],
  rot: (q, v) => { const u = [q[0], q[1], q[2]], t = V.mul(V.cross(u, v), 2); return V.add(V.add(v, V.mul(t, q[3])), V.cross(u, t)); },
  inv: q => [-q[0], -q[1], -q[2], q[3]],
  slerp: (a, b, t) => { let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; const s = d < 0 ? -1 : 1; const r = a.map((x, i) => mix(x, b[i] * s, t)); const l = Math.hypot(...r); return r.map(x => x / l); }
};
const ID = [0, 0, 0, 1];
const mat = {
  mul: (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; },
  persp: (f, asp, n, r, ox, oy) => { const t = 1 / Math.tan(f / 2); return new Float32Array([t / asp, 0, 0, 0, 0, t, 0, 0, -ox, -oy, (r + n) / (n - r), -1, 0, 0, 2 * r * n / (n - r), 0]); },
  ortho: (s, n, r) => new Float32Array([1 / s, 0, 0, 0, 0, 1 / s, 0, 0, 0, 0, -2 / (r - n), 0, 0, 0, -(r + n) / (r - n), 1]),
  look: (e, t, up) => { const z = V.norm(V.sub(e, t)), x = V.norm(V.cross(up, z)), y = V.cross(z, x);
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -V.dot(x, e), -V.dot(y, e), -V.dot(z, e), 1]); }
};
const srgb = h => [1, 3, 5].map(i => Math.pow(parseInt(h.slice(i, i + 2), 16) / 255, 2.2));

/* ───────── 著色器 ───────── */
const LIGHT = `
uniform vec3 uEye, uSun, uSunCol, uSky, uGround, uGlowPos, uGlowCol;
uniform mat4 uShadowM; uniform highp sampler2DShadow uShadow; uniform float uShadowR;
float shadow(vec3 w, vec3 n, float wide, int taps){
  vec4 s = uShadowM * vec4(w + n * .05, 1.); vec3 p = s.xyz * .5 + .5;
  if (p.x < 0. || p.x > 1. || p.y < 0. || p.y > 1. || p.z > 1.) return 1.;
  float r = 0., k = wide * uShadowR, m = float(taps);
  for (int i = 0; i < taps; i++) { float t = float(i) * 2.39996; r += texture(uShadow, vec3(p.xy + vec2(cos(t), sin(t)) * sqrt((float(i) + .5) / m) * k, p.z - .0008)); }
  return r / m;
}
vec3 shade(vec3 w, vec3 n, vec3 base, float rough, float ao){
  vec3 v = normalize(uEye - w), l = uSun, h = normalize(l + v);
  float nl = max(dot(n, l), 0.), nv = max(dot(n, v), 1e-3), nh = max(dot(n, h), 0.), vh = max(dot(v, h), 0.);
  vec3 dx = dFdx(n), dy = dFdy(n); float a = min(1., sqrt(rough * rough * rough * rough + min(.2, .6 * (dot(dx, dx) + dot(dy, dy))))), d = nh * nh * (a * a - 1.) + 1.; d = a * a / (3.1416 * d * d);
  float g = .5 / mix(2. * nl * nv, nl + nv, a); float f = .04 + .96 * pow(1. - vh, 5.);
  float sh = nl > 0. ? shadow(w, n, .055, 14) : 0.;
  vec3 c = (base / 3.1416 + d * g * f) * uSunCol * nl * sh;
  c += base * mix(uGround, uSky, n.y * .5 + .5) * ao;
  vec3 r = reflect(-v, n); float box = smoothstep(.55, .95, r.y) + .5 * smoothstep(.75, .98, dot(r, normalize(vec3(-uSun.x, .25, -uSun.z))));
  c += box * uSky * (.03 + .55 * pow(1. - nv, 4.)) * (1. - rough) * ao;
  vec3 gv = uGlowPos - w; float gd = dot(gv, gv); c += base * uGlowCol * max(dot(n, normalize(gv)) * .8 + .2, 0.) / (1. + gd * .018);
  return c;
}
vec3 film(vec3 c){ c = c * (2.51 * c + .03) / (c * (2.43 * c + .59) + .14); return pow(clamp(c, 0., 1.), vec3(1. / 2.2)); }`;

const BOX_VS = `#version 300 es
layout(location=0) in vec3 aS; layout(location=1) in vec3 aN;
layout(location=2) in vec4 i0; layout(location=3) in vec4 i1; layout(location=4) in vec4 i2; layout(location=5) in vec4 i3; layout(location=6) in vec4 i4;
uniform mat4 uVP; out vec3 vW, vN, vL; out vec2 vT, vF; flat out vec4 vC, vM;
vec3 rot(vec4 q, vec3 v){ vec3 t = 2. * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
void main(){
  vec3 h = i2.xyz; float r = min(i2.w, min(h.x, min(h.y, h.z)));
  vec3 p = aS * (h - r) + aN * r; float ty = p.y / h.y * .5 + .5; p.xz *= 1. - i0.w * ty;
  vL = aN; vT = p.xz; vF = p.xy; vC = i3; vM = vec4(i4.xyz, min(h.x, h.z));
  if (i4.y > .5) vM.w = min(h.x, h.y);
  vec3 n = aN; n.y += i0.w * .6 * length(aN.xz); n = normalize(n);
  vN = rot(i1, n); vW = rot(i1, p) + i0.xyz; gl_Position = uVP * vec4(vW, 1.);
}`;
const BOX_FS = `#version 300 es
precision highp float; in vec3 vW, vN, vL; in vec2 vT, vF; flat in vec4 vC, vM; out vec4 o; uniform sampler2D uAtlas;
${LIGHT}
void main(){
  vec3 n = normalize(vN), base = vC.rgb; float rough = vM.z;
  if (vM.x >= 0.) {
    vec2 q; float face;
    if (vM.y > .5) { q = vec2(vF.x, -vF.y); face = smoothstep(.7, .9, vL.z); } else { q = vT; face = smoothstep(.7, .9, vL.y); }
    q = q / vM.w * .5 + .5;
    if (q.x > .01 && q.x < .99 && q.y > .01 && q.y < .99) {
      float col = mod(vM.x, 12.), row = floor(vM.x / 12.);
      float ink = texture(uAtlas, (vec2(col, row) + q) / 12.).r * face;
      float lum = dot(base, vec3(.3, .59, .11));
      base = mix(base, lum > .32 ? vec3(.016, .035, .024) : vec3(.86, .92, .86), ink);
    }
  }
  vec3 c = shade(vW, n, base, rough, 1.) + vC.rgb * vC.a;
  o = vec4(film(c), 1.);
}`;
const MESH_VS = `#version 300 es
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; uniform mat4 uVP; uniform vec4 uPlace; out vec3 vW, vN; out float vY;
void main(){ vW = aP + uPlace.xyz; vN = aN; vY = aP.y; gl_Position = uVP * vec4(vW, 1.); }`;
const MESH_FS = `#version 300 es
precision highp float; in vec3 vW, vN; in float vY; out vec4 o; uniform vec3 uBase;
${LIGHT}
void main(){ o = vec4(film(shade(vW, normalize(vN), uBase, .62, mix(.7, 1., smoothstep(-1., 1.5, vY)))), 1.); }`;
const FLOOR_VS = `#version 300 es
layout(location=0) in vec2 aP; uniform mat4 uVP; uniform vec4 uPlace; out vec3 vW;
void main(){ vW = vec3(aP.x * 160. + uPlace.x, uPlace.y, aP.y * 160. + uPlace.z); gl_Position = uVP * vec4(vW, 1.); }`;
const FLOOR_FS = `#version 300 es
precision highp float; in vec3 vW; out vec4 o; uniform vec3 uBg; uniform vec4 uBlob[4]; uniform float uBlobS[4]; uniform float uDark; uniform vec2 uGridO;
${LIGHT}
float box(vec2 p, vec2 b, float s){ vec2 a = (p + b) / s, c = (p - b) / s; vec2 e = clamp(a * .7, -1., 1.), f = clamp(c * .7, -1., 1.); e = e * (1.5 - .5 * e * e); f = f * (1.5 - .5 * f * f); vec2 r = (e - f) * .5; return r.x * r.y; }
void main(){
  vec3 bg = uBg; float sh = max(abs(vW.x), abs(vW.z - 1.5)) < 15. ? shadow(vW, vec3(0., 1., 0.), .4, 28) : 1.; float ao = 1.;
  for (int i = 0; i < 4; i++) if (uBlob[i].z > 0.) ao *= 1. - .34 * box(vW.xz - uBlob[i].xy, uBlob[i].zw, uBlobS[i]);
  vec2 far = vW.xz - uEye.xz; float fade = 1. - smoothstep(45., 120., length(vW.xz));
  vec2 g = abs(fract(vW.xz / 2.4 - .5) - .5) * 2.4 / fwidth(vW.xz); float line = (1. - min(min(g.x, g.y), 1.)) * fade * (1. - smoothstep(14., 46., length(vW.xz - uGridO)));
  vec3 gv = uGlowPos - vW; float glow = max(gv.y, 0.) / (6. + dot(gv, gv) * .35);
  vec3 c = bg * mix(1., mix(.66, 1., sh) * ao, fade);
  c = mix(c, mix(vec3(.184, .478, .341), vec3(.45, .78, .6), uDark), line * mix(.16, .11, uDark));
  c += uGlowCol * glow * fade * .16;
  o = vec4(c, 1.);
}`;
const SCREEN_VS = `#version 300 es
layout(location=0) in vec2 aP; uniform mat4 uVP; uniform vec3 uC; uniform vec4 uQ; uniform vec2 uH; out vec2 vU; out vec3 vW, vN;
vec3 rot(vec4 q, vec3 v){ vec3 t = 2. * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
void main(){ vU = vec2(aP.x, -aP.y) * .5 + .5; vW = uC + rot(uQ, vec3(aP * uH, 0.)); vN = rot(uQ, vec3(0., 0., 1.)); gl_Position = uVP * vec4(vW, 1.); }`;
const SCREEN_FS = `#version 300 es
precision highp float; in vec2 vU; in vec3 vW, vN; out vec4 o; uniform sampler2D uTex, uTex2; uniform float uMix; uniform vec3 uEye;
void main(){ vec2 a = abs(vU - .5) * vec2(1040., 600.) - (vec2(520., 300.) - 12.); if (length(max(a, 0.)) > 12.) discard;
  vec3 v = normalize(uEye - vW); vec3 c = mix(texture(uTex, vU).rgb, texture(uTex2, vU).rgb, uMix); c += .025 * smoothstep(.2, 1., reflect(-v, vN).y); o = vec4(c, 1.); }`;
/* 疊在螢幕上的小東西，座標是 2080×1200 的畫面像素。uMode 0 貼圖、1 錄音音量（14 根）、2 會議音量（一條） */
const OVER_VS = `#version 300 es
layout(location=0) in vec2 aP; uniform mat4 uVP; uniform vec3 uC; uniform vec2 uH; uniform vec4 uD, uS; uniform float uLift; out vec2 vP, vU;
void main(){ vec2 k = vec2(aP.x * .5 + .5, .5 - aP.y * .5); vP = k * uD.zw; vU = (uS.xy + k * uS.zw) / vec2(1024., 512.); vec2 q = (uD.xy + vP) / vec2(2080., 1200.) * 2. - 1.;
  gl_Position = uVP * vec4(uC + vec3(q.x * uH.x, -q.y * uH.y, uLift), 1.); }`;
const OVER_FS = `#version 300 es
precision highp float; in vec2 vP, vU; out vec4 o; uniform sampler2D uTex; uniform vec4 uD; uniform int uMode; uniform float uA, uL[14];
void main(){
  if (uMode == 0) { o = texture(uTex, vU) * uA; return; }
  float w = uMode == 1 ? uD.z / 14. : uD.z, i = floor(clamp(vP.x / w, 0., 13.)), px = max(fwidth(vP.x), fwidth(vP.y)); vec2 b, q; float r;
  if (uMode == 1) { b = vec2(.3 * w, max(3., uL[int(i)] * uD.w * .5)); q = vP - vec2((i + .5) * w, uD.w * .5); r = .3 * w; }
  else { b = vec2(max(uD.w, uL[0] * uD.z) * .5, uD.w * .5); q = vP - b; r = uD.w * .5; }
  float d = length(max(abs(q) - (b - min(r, min(b.x, b.y))), 0.)) - min(r, min(b.x, b.y)); o = vec4(1.) * clamp(.5 - d / px, 0., 1.) * uA * (uMode == 1 ? .92 : 1.);
}`;
const DEPTH_FS = `#version 300 es
precision highp float; void main(){}`;

function program(vs, fs) {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h);
    if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h));
    gl.attachShader(p, h);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
  return { p, u };
}
let P;
try {
  P = { box: program(BOX_VS, BOX_FS), mesh: program(MESH_VS, MESH_FS), floor: program(FLOOR_VS, FLOOR_FS), screen: program(SCREEN_VS, SCREEN_FS), over: program(OVER_VS, OVER_FS), boxD: program(BOX_VS, DEPTH_FS), meshD: program(MESH_VS, DEPTH_FS) };
} catch (e) { console.error("3D 舞台沒有開啟：", e.message); document.documentElement.classList.add("no-stage"); return; }

/* ───────── 圓角方塊（每個實例自己的大小和圓角） ───────── */
const boxGeo = (() => {
  const K = 3, side = []; for (let i = 0; i <= K; i++) side.push([-1, -1 + i / K]); for (let i = 0; i <= K; i++) side.push([1, i / K]);
  const v = [], idx = [];
  for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) {
    const b = v.length / 6, m = side.length;
    for (const [sa, a] of side) for (const [sc, c] of side) {
      const d = [0, 0, 0], g = [0, 0, 0]; d[ax] = s; g[ax] = s; const u = (ax + 1) % 3, w = (ax + 2) % 3;
      d[u] = Math.tan(a * Math.PI / 4); d[w] = Math.tan(c * Math.PI / 4); g[u] = sa; g[w] = sc; v.push(...g, ...V.norm(d));
    }
    for (let i = 0; i < m - 1; i++) for (let j = 0; j < m - 1; j++) { const q = b + i * m + j; s > 0 ? idx.push(q, q + m, q + 1, q + 1, q + m, q + m + 1) : idx.push(q, q + 1, q + m, q + 1, q + m + 1, q + m); }
  }
  return { v: new Float32Array(v), i: new Uint16Array(idx) };
})();
const MAX = 420, STRIDE = 20, inst = new Float32Array(MAX * STRIDE); let count = 0;
const boxVAO = gl.createVertexArray(), instBuf = gl.createBuffer();
gl.bindVertexArray(boxVAO);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, boxGeo.v, gl.STATIC_DRAW);
gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, boxGeo.i, gl.STATIC_DRAW);
gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.bufferData(gl.ARRAY_BUFFER, inst.byteLength, gl.DYNAMIC_DRAW);
for (let k = 0; k < 5; k++) { gl.enableVertexAttribArray(2 + k); gl.vertexAttribPointer(2 + k, 4, gl.FLOAT, false, STRIDE * 4, k * 16); gl.vertexAttribDivisor(2 + k, 1); }
gl.bindVertexArray(null);
function box(pos, q, half, r, col, o = {}) {
  if (count >= MAX) return; const k = count++ * STRIDE;
  inst.set([pos[0], pos[1], pos[2], o.taper || 0, q[0], q[1], q[2], q[3], half[0], half[1], half[2], r, col[0], col[1], col[2], o.glow || 0, o.glyph === undefined ? -1 : o.glyph, o.front ? 1 : 0, o.rough === undefined ? .5 : o.rough, 0], k);
}
const quadVAO = gl.createVertexArray(); gl.bindVertexArray(quadVAO);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null);

/* ───────── 說話的人：用距離場雕出來的半身像，開頁時算一次 ───────── */
const bust = (() => {
  const el = (x, y, z, c, r) => { const px = (x - c[0]) / r[0], py = (y - c[1]) / r[1], pz = (z - c[2]) / r[2]; const k0 = Math.hypot(px, py, pz), k1 = Math.hypot(px / r[0], py / r[1], pz / r[2]); return k0 * (k0 - 1) / (k1 || 1e-6); };
  const cap = (x, y, z, a, b, r) => { const ba = V.sub(b, a), pa = [x - a[0], y - a[1], z - a[2]], h = clamp(V.dot(pa, ba) / V.dot(ba, ba)); return Math.hypot(pa[0] - ba[0] * h, pa[1] - ba[1] * h, pa[2] - ba[2] * h) - r; };
  const su = (a, b, k) => { const h = clamp(.5 + .5 * (b - a) / k); return mix(b, a, h) - k * h * (1 - h); };
  const skin = (X, y, z) => {
    const x = Math.abs(X); let d = el(x, y, z, [0, 5.5, 0], [1.72, 1.86, 1.76]);
    d = su(d, el(x, y, z, [0, 4.72, -.28], [1.22, 1.08, 1.26]), .5);
    d = su(d, el(x, y, z, [0, 5.06, -1.84], [.19, .22, .26]), .14);
    d = su(d, el(x, y, z, [1.74, 5.2, .1], [.2, .4, .3]), .1);
    return su(d, cap(x, y, z, [0, 4.2, .2], [0, 2.7, .3], .74), .3);
  };
  const hair = (X, y, z) => {
    const x = Math.abs(X); let d = el(x, y, z, [0, 5.86, .2], [1.97, 1.92, 1.98]);
    d = su(d, el(X, y, z, [-.5, 7.2, -.75], [1.35, .72, 1.15]), .45);           // 瀏海往旁邊撥
    d = -su(-d, el(x, y, z, [0, 4.62, -1.62], [1.86, 1.72, 1.66]), .16);
    d = -su(-d, el(x, y, z, [1.95, 4.75, -.2], [.62, 1.0, .72]), .12);
    return -su(-d, 4.35 + z * .12 - y > 0 ? -(4.35 + z * .12 - y) : y - (4.35 + z * .12), .2);
  };
  const shirt = (X, y, z) => {
    const x = Math.abs(X); let d = el(x, y, z, [0, .9, .35], [2.35, 2.2, 1.35]);
    d = su(d, cap(x, y, z, [0, 2.2, .32], [1.75, 1.95, .3], .82), .6);
    d = su(d, el(x, y, z, [0, -.6, .3], [2.25, 1.9, 1.3]), .5);
    const ring = Math.hypot(Math.hypot(x, z - .28) - .86, (y - 2.98) * .9) - .24; d = su(d, ring, .16);
    return Math.max(d, -1.04 - y);
  };
  const S = .1;
  const mesh = (f, lo, hi) => {
  const n = [0, 1, 2].map(q => Math.ceil((hi[q] - lo[q]) / S));
  const at = (i, j, k) => i + n[0] * (j + n[1] * k), D = new Float32Array(n[0] * n[1] * n[2]);
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) D[at(i, j, k)] = f(lo[0] + i * S, lo[1] + j * S, lo[2] + k * S);
  const id = new Int32Array(D.length).fill(-1), v = [], idx = [];
  for (let k = 0; k < n[2] - 1; k++) for (let j = 0; j < n[1] - 1; j++) for (let i = 0; i < n[0] - 1; i++) {
    let m = 0, c = 0, px = 0, py = 0, pz = 0; const g = [];
    for (let q = 0; q < 8; q++) { const d = D[at(i + (q & 1), j + (q >> 1 & 1), k + (q >> 2))]; g.push(d); if (d < 0) m |= 1 << q; }
    if (m === 0 || m === 255) continue;
    for (const [a, b] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) if ((g[a] < 0) !== (g[b] < 0)) {
      const t = g[a] / (g[a] - g[b]); px += mix(a & 1, b & 1, t); py += mix(a >> 1 & 1, b >> 1 & 1, t); pz += mix(a >> 2, b >> 2, t); c++;
    }
    const x = lo[0] + (i + px / c) * S, y = lo[1] + (j + py / c) * S, z = lo[2] + (k + pz / c) * S, e = .035;
    const N = V.norm([f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)]);
    id[at(i, j, k)] = v.length / 6; v.push(x, y, z, ...N);
  }
  const quad = (a, b, c, d, fl) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; fl ? idx.push(a, b, c, a, c, d) : idx.push(a, c, b, a, d, c); };
  for (let k = 1; k < n[2] - 1; k++) for (let j = 1; j < n[1] - 1; j++) for (let i = 1; i < n[0] - 1; i++) {
    const s = D[at(i, j, k)] < 0;
    if (s !== D[at(i + 1, j, k)] < 0) quad(id[at(i, j - 1, k - 1)], id[at(i, j, k - 1)], id[at(i, j, k)], id[at(i, j - 1, k)], s);
    if (s !== D[at(i, j + 1, k)] < 0) quad(id[at(i - 1, j, k - 1)], id[at(i - 1, j, k)], id[at(i, j, k)], id[at(i, j, k - 1)], s);
    if (s !== D[at(i, j, k + 1)] < 0) quad(id[at(i - 1, j - 1, k)], id[at(i, j - 1, k)], id[at(i, j, k)], id[at(i - 1, j, k)], s);
  }
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW); gl.bindVertexArray(null);
  return { vao, n: idx.length };
  };
  return { skin: mesh(skin, [-2.3, 2.3, -2.5], [2.3, 7.8, 2.3]), hair: mesh(hair, [-2.4, 3.9, -2.4], [2.4, 8.5, 2.6]), shirt: mesh(shirt, [-3.2, -1.4, -1.6], [3.2, 3.6, 2.2]) };
})();

/* ───────── 鍵盤 ───────── */
const ROWS = [
  [["esc", 1.5, "Escape"], ..."F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12".split(" ").map(k => [k, 1, k]), ["", 1.5, ""]],
  [["`", 1, "Backquote"], ..."1234567890".split("").map(k => [k, 1, "Digit" + k]), ["-", 1, "Minus"], ["=", 1, "Equal"], ["delete", 2, "Backspace"]],
  [["tab", 1.5, "Tab"], ..."QWERTYUIOP".split("").map(k => [k, 1, "Key" + k]), ["[", 1, "BracketLeft"], ["]", 1, "BracketRight"], ["\\", 1.5, "Backslash"]],
  [["caps", 1.75, "CapsLock"], ..."ASDFGHJKL".split("").map(k => [k, 1, "Key" + k]), [";", 1, "Semicolon"], ["'", 1, "Quote"], ["return", 2.25, "Enter"]],
  [["shift", 2.25, "ShiftLeft"], ..."ZXCVBNM".split("").map(k => [k, 1, "Key" + k]), [",", 1, "Comma"], [".", 1, "Period"], ["/", 1, "Slash"], ["shift", 2.75, "ShiftRight"]],
  [["fn", 1, ""], ["⌃", 1, "ControlLeft"], ["⌥", 1.25, "AltLeft"], ["⌘", 1.25, "MetaLeft"], ["", 5, "Space"], ["⌘", 1.25, "MetaRight"], ["option", 1.25, "AltRight"], ["←", 1, "ArrowLeft"], ["↕", 1, "ArrowUp"], ["→", 1, "ArrowRight"]]
];
const WINKEYS = { "⌃": "Ctrl", "⌥": "⊞", "⌘": "Alt", option: "Ctrl", delete: "⌫", return: "Enter", shift: "Shift", tab: "Tab", caps: "Caps", esc: "Esc", fn: "Fn" };
const keys = []; let HOT = 0;
ROWS.forEach((row, r) => { let x = -7.5; for (const [t, w, code] of row) { keys.push({ t, w, code, x: x + w / 2, z: (r - 2.5) * 1.0, row: r, y: 0, vy: 0, held: false }); if (t === "option") HOT = keys.length - 1; x += w; } });
const byCode = Object.fromEntries(keys.map((k, i) => [k.code, i]).filter(([c]) => c)); byCode.ArrowDown = byCode.ArrowUp; byCode.ControlRight = HOT;
const RAW = "嗯，我們約明天下午兩點，不對，三點開會。", CUT = new Set([0, 1, 9, 10, 11, 12, 13, 14]);

/* 字的圖集 */
const atlas = document.createElement("canvas"); atlas.width = atlas.height = 2048; const actx = atlas.getContext("2d", { willReadFrequently: false });
const atlasTex = gl.createTexture(), glyphs = {};
const FONT = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';
function drawAtlas() {
  actx.fillStyle = "#000"; actx.fillRect(0, 0, 2048, 2048); actx.fillStyle = "#fff"; actx.strokeStyle = "#fff"; actx.textAlign = "center"; actx.textBaseline = "middle";
  const C = 2048 / 12; let n = 0; const put = (id, draw) => { glyphs[id] = n; actx.save(); actx.translate((n % 12 + .5) * C, (Math.floor(n / 12) + .5) * C); draw(); actx.restore(); n++; };
  keys.forEach((k, i) => { let t = win ? (WINKEYS[k.t] || k.t) : k.t; put("k" + i, () => { const long = t.length > 1; actx.font = `${long ? 500 : 400} ${long ? (t.length > 3 ? 40 : 46) : 66}px ${FONT}`; actx.fillText(t, 0, 2); }); });
  new Set(RAW).forEach(ch => put("c" + ch, () => { actx.font = `500 118px ${FONT}`; actx.fillText(ch, "，。".includes(ch) ? 34 : 0, "，。".includes(ch) ? -34 : 4); }));
  put("mic", () => { actx.lineWidth = 9; actx.lineCap = "round"; actx.beginPath(); actx.roundRect(-20, -58, 40, 70, 20); actx.fill(); actx.beginPath(); actx.arc(0, -8, 38, 0, Math.PI); actx.moveTo(0, 32); actx.lineTo(0, 58); actx.stroke(); });
  gl.bindTexture(gl.TEXTURE_2D, atlasTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, atlas); gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); const e = gl.getExtension("EXT_texture_filter_anisotropic"); if (e) gl.texParameterf(gl.TEXTURE_2D, e.TEXTURE_MAX_ANISOTROPY_EXT, 8);
}

/* 電腦螢幕：MaxVox 自己畫出來的畫面（假資料），由 螢幕畫面_產生程式/ 產生 */
const tex = {}, shotURL = n => (window.MAXVOX_ASSETS || {})[n] || "assets/screen/" + n;
const lite = phone.matches && innerWidth * Math.min(devicePixelRatio || 1, 2) < 1100 ? "_s" : "";
(async () => {
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  for (const n of ["mail", "sprites", "rec", "work", "done", "home"]) {   // 一張一張來，不會卡住捲動
    const im = new Image(); im.decoding = "async"; const file = n === "sprites" ? "sprites.webp" : n + lite + ".webp"; im.src = shotURL(file) || "";
    try {
      await im.decode(); if (!window.__snap) await new Promise(requestAnimationFrame); const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, n === "sprites"); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8); tex[n] = t; dirty = true;
    } catch (e) { console.warn("螢幕畫面沒載到：", n, e.message); }
  }
  window.__screens = true;
})();
const blank = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, blank); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([22, 58, 44, 255]));
/* 說話的音量：嘴巴、聲波、螢幕上的音量條用同一個，會一起動 */
const voice = t => clamp((.2 + .8 * Math.pow(Math.abs(Math.sin(t * 5.3 + Math.sin(t * 1.7) * 1.3)), 1.3)) * (.62 + .38 * Math.sin(t * 1.15 + .8)));

/* ───────── 陰影 ───────── */
const SM = 2048, shTex = gl.createTexture(), shFbo = gl.createFramebuffer();
gl.bindTexture(gl.TEXTURE_2D, shTex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SM, SM);
for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
gl.bindFramebuffer(gl.FRAMEBUFFER, shFbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shTex, 0); gl.drawBuffers([gl.NONE]); gl.bindFramebuffer(gl.FRAMEBUFFER, null);

/* ───────── 分鏡 ─────────
   c：0 鍵盤　1 按下　2 說話　3 放開貼上　4 會議轉一圈　5 回到桌面 */
const TAU = Math.PI * 2;
const CAMS = [
  // c, 方位, 仰角, 取景看哪一組（鍵盤／說話鍵特寫／全部／螢幕／結尾）, 太陽方位
  [0.0, -.42, .74, "kb", -1.15],
  [0.5, -.33, .69, "kb", -1.05],
  [1.12, .60, .6, "key", -.45],
  [1.6, .74, .53, "key", -.2],
  [2.25, 1.2, .17, "all", .2],
  [2.85, 1.08, .2, "all", .2],
  [3.32, .74, .2, "scr", .1],
  [3.84, .56, .14, "scr", 0],
  [4.12, .8, .25, "all", 0],
  [4.28, 2.2, .27, "all", 0],
  [4.44, 3.8, .27, "all", 0],
  [4.6, 5.15, .22, "scr", 0],
  [4.74, 5.72, .14, "scr", -.2],
  [4.94, 5.81, .13, "scr", -.4],
  [5.36, 5.86, .21, "end", -.9],
  [6.0, 5.95, .22, "end", -1.0]
], CN = CAMS.length;
const pt = (x, y, z) => x.flatMap(a => y.flatMap(b => z.map(d => [a, b, d])));
const SETS = {
  kb: { at: [0, 1.6, .6], pts: pt([-7.8, 7.8], [1.6, 2.4], [-2.7, 3.9]) },
  key: { at: [3.9, .6, 3.1], pts: pt([2.2, 5.6], [.2, .8], [1.9, 4.3]) },
  all: { at: [0, 3, 1], pts: [...pt([-5.3, 5.3], [0, 7.7], [-6.4]), ...pt([-3, 3], [0, 5], [7.4, 9.8]), ...pt([-1.6, 1.6], [8.9], [7.4, 9.8]), ...pt([-7.8, 7.8], [.2], [-2.7, 3.9])] },
  scr: { at: [0, 4.4, -6.2], pts: pt([-5.4, 5.4], [1.3, 7.7], [-6.4, -6.2]) },
  end: { at: [0, 3, -3], pts: [...pt([-5.3, 5.3], [.6, 7.7], [-6.4]), ...pt([-6, 4], [.4], [-2.7, 1]), ...pt([-1, 1], [8.4], [8.4])] }
};
function curve(c) {   // 單調三次曲線：經過每個鏡頭，速度連續，不會衝過頭
  let i = 0; while (i < CN - 2 && c > CAMS[i + 1][0]) i++; const h = CAMS[i + 1][0] - CAMS[i][0], t = clamp((c - CAMS[i][0]) / h), t2 = t * t, t3 = t2 * t;
  return f => {
    const m = j => { if (j <= 0 || j >= CN - 1) return 0; const ha = CAMS[j][0] - CAMS[j - 1][0], hb = CAMS[j + 1][0] - CAMS[j][0], a = (f(j) - f(j - 1)) / ha, b = (f(j + 1) - f(j)) / hb; return a * b <= 0 ? 0 : 3 * (ha + hb) / ((2 * hb + ha) / a + (hb + 2 * ha) / b); };
    return (2 * t3 - 3 * t2 + 1) * f(i) + (t3 - 2 * t2 + t) * h * m(i) + (3 * t2 - 2 * t3) * f(i + 1) + (t3 - t2) * h * m(i + 1);
  };
}
/* 讓一組東西剛好落在指定的框裡：回傳距離和畫面偏移（單位是半個畫面高） */
const F = 1 / Math.tan(.23);
function fitTo(set, dir, rt, up, box) {
  let D = 45, x0, x1, y0, y1;
  for (let n = 0; n < 6; n++) {
    x0 = y0 = 1e9; x1 = y1 = -1e9;
    for (const p of set.pts) { const d = V.sub(p, set.at), w = D - V.dot(d, dir), x = V.dot(d, rt) / w * F, y = V.dot(d, up) / w * F; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    D *= Math.max((x1 - x0) / (box[1] - box[0]), (y1 - y0) / (box[3] - box[2]));
  }
  return { at: set.at, D: Math.log(D), ox: (box[0] + box[1]) / 2 - (x0 + x1) / 2, oy: (box[2] + box[3]) / 2 - (y0 + y1) / 2 };
}
const COL = { base: srgb("#A9B5A8"), key: srgb("#F4F6F0"), mod: srgb("#C6D1C3"), hot: srgb("#2F7A57"), esc: srgb("#C2362B"), body: srgb("#D6DCD3"), dark: srgb("#1A2620"), paper: srgb("#FBFCF8"), red: srgb("#D8463A"), skin: srgb("#E6BC9C"), hair: srgb("#22332A"), shirt: srgb("#3C8A66"), ink: srgb("#16211B"), lip: srgb("#8E2F2A"), green: srgb("#3E9A6F") };

let lastN = "", W = 0, H = 0, dpr = 1, seen = 0, shown = 0, t0 = performance.now(), last = t0, visible = true, dirty = true, pressT = -9, hops = [], pointer = [0, 0], sway = [0, 0], hover = -1, VP = null, eye = [0, 0, 0], KB = { pos: [0, 0, 0], q: ID };
const MON = { pos: [0, 4.5, -6.4], half: [5.3, 3.12, .16] }, MAN = [0, 0, 8.7], MOUTH = [0, 5.6, 6.8];

let fits = null, tops = [], vh = 1, vel = 0, cutting = false, slow = 0, quality = 1;
const axes = (az, el) => { const d = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)], r = V.norm(V.cross([0, 1, 0], d)); return [d, r, V.cross(d, r)]; };
function resize() {
  const r = canvas.getBoundingClientRect(); if (!r.width || !r.height) return; dpr = Math.min(devicePixelRatio || 1, 2) * quality; if (r.width * r.height * dpr * dpr > 5.2e6) dpr = Math.sqrt(5.2e6 / (r.width * r.height));
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr), changed = canvas.width !== w || canvas.height !== h; W = w; H = h; vh = canvas.clientHeight || innerHeight;
  tops = [...story.querySelectorAll(".beat")].map(b => { const q = b.getBoundingClientRect(); return [q.top + scrollY, q.height]; });
  const cw = W / dpr, ch = H / dpr, wide = cw >= 1100 || cw / ch > 1, pad = window.__poster ? 0 : cw >= 1100 ? 236 + clamp(cw * .04, 28, 76) + Math.min(cw * .29, 460) : wide ? clamp(cw * .05, 20, 56) + Math.min(cw * .36, 400) : 0;
  const hx = x => (x - cw / 2) / (ch / 2), hy = y => (ch / 2 - y) / (ch / 2);   // 畫面像素 → 半個畫面高
  const boxOf = k => wide ? (k === "key" ? [hx(pad + (cw - pad) * .28), hx(pad + (cw - pad) * .8), hy(ch * .66), hy(ch * .3)] : k === "end" ? [hx(pad + 40), hx(cw * 1.02), hy(ch * .97), hy(ch * .09)] : [hx(pad + 28), hx(cw - 28), hy(ch * .93), hy(ch * .08)])
    : (k === "key" ? [hx(cw * .24), hx(cw * .76), hy(ch * .44), hy(ch * .16)] : k === "scr" ? [hx(cw * .03), hx(cw * .97), hy(ch * .52), hy(ch * .1)] : [hx(cw * .04), hx(cw * .96), hy(ch * .53), hy(ch * .1)]);
  fits = CAMS.map(k => fitTo(SETS[k[3]], ...axes(k[1], k[2]), boxOf(k[3])));
  if (changed) { canvas.width = W; canvas.height = H; if (VP) render(shown, still ? 2.2 : (performance.now() - t0) / 1000, 0); }   // 改大小會清空畫布，當場補畫，才不會閃一下黑
  dirty = true;
}
function scrollC() {
  const y = scrollY + vh * .5; let c = 0; for (let i = 0; i < tops.length; i++) if (tops[i][0] <= y) c = i + clamp((y - tops[i][0]) / tops[i][1]);
  if (c < 1 && tops.length) c = clamp((scrollY - tops[0][0]) / Math.max(1, tops[0][1] - vh * .5)); // 第一幕從最上面算起
  return still ? [.2, 1.45, 2.55, 3.4, 4.8, 5.6][Math.min(5, Math.floor(c))] : c;
}

function frame(now) {
  requestAnimationFrame(frame);
  const gap = now - last, dt = Math.min(.05, gap / 1000); last = now; if (!visible || document.hidden) return;
  const want = scrollC(); seen = want; const far = Math.abs(want - shown);
  if (still || window.__snap) { shown = want; vel = 0; }
  else if (far > 1.5 && !cutting) { cutting = true; canvas.style.opacity = 0; setTimeout(() => { shown = scrollC(); vel = 0; cutting = false; dirty = true; canvas.style.opacity = 1; }, 170); }   // 從目錄跳很遠：淡出再淡入，不要整段快轉
  else if (!cutting) { const w = 11, x = shown - want, k = (vel + w * x) * dt, e = Math.exp(-w * dt); shown = want + (x + k) * e; vel = (vel - w * k) * e; if (Math.abs(shown - want) < .0002 && Math.abs(vel) < .002) { shown = want; vel = 0; } }
  const moving = far > .0002 || vel !== 0, live = !still && ((shown > 1.7 && shown < 5.2) || hops.length || now - pressT < 1600 || keys.some(k => Math.abs(k.vy) > .002 || k.held) || shown < 1);
  if (!moving && !live && !dirty) return; dirty = false;
  slow = gap > 24 && gap < 120 ? slow + 1 : Math.max(0, slow - .5); if (slow > 50 && quality > .55) { quality *= .8; slow = 0; resize(); }   // 跑不動就降一點解析度
  render(shown, still ? 2.2 : (now - t0) / 1000, dt);
}

function render(c, T, dt) {
  count = 0; const dark = ss(1.75, 2.15, c) * (1 - ss(4.85, 5.2, c));
  if (!fits) return; const at = curve(c); sway[0] += (pointer[0] - sway[0]) * Math.min(1, dt * 5); sway[1] += (pointer[1] - sway[1]) * Math.min(1, dt * 5);
  const calm = still ? 0 : 1, az = at(j => CAMS[j][1]) + sway[0] * .07 * calm, el = clamp(at(j => CAMS[j][2]) - sway[1] * .05 * calm, .05, 1.4), [dir] = axes(az, el);
  const target = [0, 1, 2].map(q => at(j => fits[j].at[q])), dist = Math.exp(at(j => fits[j].D)); eye = V.add(target, V.mul(dir, dist));
  const proj = mat.persp(.46, W / H, .5, 400, at(j => fits[j].ox) * H / W, at(j => fits[j].oy)); VP = mat.mul(proj, mat.look(eye, target, [0, 1, 0]));

  /* 鍵盤的姿勢：一開始懸著慢慢晃，放開時跳起來 */
  const float = 1 - ss(.5, 1.0, c), j = clamp((c - 3.02) / .62), jump = j > 0 && j < 1 ? Math.sin(j * Math.PI) * (1 - .25 * j) : 0;
  const bob = float * calm * Math.sin(T * 1.1) * .16;
  KB = { pos: [0, .5 + float * 1.5 + bob + jump * 3.3, .6], q: Q.mul(Q.axis(1, 0, 0, .06 * float + jump * .62 + (j > .82 && j < 1 ? Math.sin((j - .82) * 34) * .03 : 0)), Q.axis(0, 0, 1, float * (.05 + calm * Math.sin(T * .8) * .018) - jump * .16)) };
  const kp = l => V.add(KB.pos, Q.rot(KB.q, l));
  box(kp([0, -.12, 0]), KB.q, [7.78, .27, 3.28], .26, COL.base, { rough: .42 });
  const down = ss(1.12, 1.38, c) * (1 - ss(3.0, 3.06, c));
  keys.forEach((k, i) => {
    let goal = k.held ? .2 : hover === i && c < 2 ? .07 : 0; if (i === HOT) goal = Math.max(goal, down * .22);
    if (still) k.y = goal; else for (let q = Math.ceil(dt / .006), h = dt / q; q > 0; q--) { k.vy += ((goal - k.y) * 620 - k.vy * 30) * h; k.y += k.vy * h; }
    const lift = i === HOT ? 0 : jump * (.05 + .3 * Math.abs(Math.sin(i * 7.3))) * (1 - j), hot = i === HOT, tall = hot ? .34 : .3;
    const col = hot ? COL.hot : k.t.length > 1 || k.w > 1.2 ? (k.code === "Space" ? COL.key : COL.mod) : COL.key;
    box(kp([k.x, .22 - k.y + lift, k.z]), KB.q, [k.w / 2 - .055, tall, .445], .1, col, { taper: .045, glyph: glyphs["k" + i], rough: .5, glow: hot ? (down * .55 + (k.held ? .5 : 0)) * (.35 + .65 * dark) + .02 : 0 });
  });
  const hotP = kp([keys[HOT].x, .62, keys[HOT].z]);

  /* 螢幕和人：第二幕才從地面升上來 */
  const rise = ss(1.62, 2.12, c), low = (1 - rise) * -13; const mp = V.add(MON.pos, [0, low, 0]);
  if (rise > 0) {
    box(mp, ID, MON.half, .16, COL.dark, { rough: .3 });
    box(V.add(mp, [0, 0, -.2]), ID, [MON.half[0] - .5, MON.half[1] - .5, .12], .12, COL.body, { rough: .35 });
    box(V.add(mp, [0, .2, -.34]), Q.axis(0, 1, 0, Math.PI), [.62, .62, .03], .03, COL.hot, { glyph: glyphs.mic, front: true, rough: .4 });
    box(V.add(mp, [0, -3.3, -.45]), Q.axis(1, 0, 0, -.1), [.55, 1.35, .1], .09, COL.body, { rough: .3 });
    box([0, .1 + low, -6.9], ID, [2.1, .1, 1.3], .09, COL.body, { rough: .3 });
  }

  /* 五官和手：右手按著說話鍵，放開時抬起來；講話時嘴巴會動 */
  const talk = (ss(2.0, 2.2, c) * (1 - ss(2.98, 3.06, c)) + ss(4.1, 4.2, c) * (1 - ss(4.9, 5.0, c))) * (still ? .8 : 1), nod = still ? 0 : talk * Math.sin(T * 3.1) * .05, mo = talk * voice(T);
  const my = MAN[1] + 1.05 + low;
  if (rise > 0) {
    const f = (x, y, z, h, rr, col, q = ID) => box([x, my + nod + y, MAN[2] + z], q, h, rr, col, { rough: .45 }), blink = still ? 1 : T % 3.7 < .13 ? .12 : 1;
    for (const e of [-1, 1]) { f(e * .6, 5.36, -1.665, [.105, .17 * blink + .01, .07], .07, COL.ink); f(e * .62, 5.76, -1.6, [.25, .045, .07], .045, COL.hair, Q.axis(0, 0, 1, e * .07)); }
    f(0, 4.47, -1.56, [.27 - mo * .06, .045 + mo * .17, .09], .09, COL.lip);
    const limb = (p, q, rr, col) => { const d = V.sub(q, p), l = Math.hypot(...d), u = V.mul(d, 1 / l), ax = V.cross([0, 1, 0], u), w = 1 + u[1], m = Math.hypot(...ax, w) || 1; box(V.mul(V.add(p, q), .5), [ax[0] / m, ax[1] / m, ax[2] / m, w / m], [rr, l / 2 + rr, rr], rr, col, { rough: .7 }); };
    const arm = (sh, hd, pole) => { const L1 = 3.3, L2 = 3.5, d = V.sub(hd, sh), l = Math.min(Math.hypot(...d), L1 + L2 - .01), u = V.norm(d), x = (L1 * L1 - L2 * L2 + l * l) / (2 * l), hgt = Math.sqrt(Math.max(0, L1 * L1 - x * x)), pl = V.norm(V.sub(pole, V.mul(u, V.dot(pole, u)))), e = V.add(sh, V.add(V.mul(u, x), V.mul(pl, hgt))); e[1] = Math.max(e[1], .62 + low);
      limb(sh, e, .62, COL.shirt); limb(e, V.mix(e, hd, .86), .5, COL.shirt); limb(V.mix(e, hd, .84), hd, .36, COL.skin); return V.norm(V.sub(hd, e)); };
    const up = ss(2.98, 3.12, c) * 1.5 + ss(3.05, 3.4, c) * 1.2 - ss(3.7, 4.05, c) * 2.1, tip = [hotP[0], .98 - down * .2 + up + low, 3.1 + up * .55], hand = [tip[0] - .1, tip[1] + .55, tip[2] + 1.5];
    arm([2.3, my + 2.0, MAN[2] + .3], hand, [1, -.5, .3]); arm([-2.3, my + 2.0, MAN[2] + .3], [-3.2, .6 + low, 5.5], [-1, -.4, .3]);
    box(V.add(hand, [0, -.08, -.42]), Q.axis(1, 0, 0, -.25), [.42, .22, .56], .21, COL.skin, { rough: .55 }); limb(V.add(hand, [.12, -.12, -.8]), V.add(tip, [0, .14, .1]), .15, COL.skin);
    for (const x of [-.2, .02 + .3]) if (x < 0) limb(V.add(hand, [x, -.12, -.8]), V.add(hand, [x, -.42, -1.15]), .15, COL.skin);
    box([-3.2, .32 + low, 5.0], ID, [.44, .2, .66], .19, COL.skin, { rough: .55 });
  }

  /* 聲波：從嘴巴流進被按住的鍵 */
  const flow = ss(2.02, 2.3, c) * (1 - ss(3.0, 3.1, c)), meet = ss(4.05, 4.2, c) * (1 - ss(4.45, 4.6, c));
  if (flow > 0 || meet > 0) {
    const N = meet > 0 ? 76 : 52, k = Math.max(flow, meet), end = meet > 0 ? V.add(MON.pos, [0, -.4, .4]) : hotP, a = MOUTH, m = [(a[0] + end[0]) / 2, Math.max(a[1], end[1]) + (meet > 0 ? 2.6 : 2.2), (a[2] + end[2]) / 2];
    for (let i = 0; i < N; i++) {
      const u = (i + .5) / N, w = 1 - u, p = [0, 1, 2].map(q => w * w * a[q] + 2 * w * u * m[q] + u * u * end[q]);
      const env = Math.sin(Math.PI * clamp(u * 1.02)) ** .6, h = (.07 + .72 * voice(T - u * 1.5 - (i % 2) * (meet > 0 ? .9 : 0)) * (.62 + .38 * Math.abs(Math.sin(i * 2.4)))) * env * k;
      const mk = meet > 0 ? [i % 2 ? .9 : -.9, 0, 0] : [0, 0, 0];
      box(V.add(p, V.mul(mk, Math.sin(Math.PI * u) * 1.1)), ID, [.055, Math.max(.05, h), .055], .054, meet > 0 && i % 2 ? COL.green : V.mix(COL.red, COL.green, ss(.35, .9, u)), { rough: .5, glow: .5 * k });
    }
  }

  /* 字：放開後一個個飛進螢幕；贅字和改口掉在半路 */
  const fly = clamp((c - 3.06) / .72), RN = RAW.length; let kept = 0, landed = 0;
  [...RAW].forEach((ch, i) => {
    const cut = CUT.has(i), s = i / RN * .6, u = clamp((fly - s) / .38), slot = cut ? -1 : kept++;
    if (!cut && u >= 1) landed++; if (fly <= 0 || u <= 0 || u >= 1) return;
    const cx = (174 + (slot + .5) * 26) / 520 - 1, cy = 1 - 236 / 300;
    const to = cut ? [(i % 2 ? 2.4 : -2.2) + i * .12, .4, -1.6 - (i % 3)] : [MON.pos[0] + cx * 5.06, MON.pos[1] + cy * 2.92, MON.pos[2] + .22];
    const e = cut ? u : mix(u, ss(0, 1, u), .7), w = 1 - e, top = [mix(hotP[0], to[0], .4) + Math.sin(i * 2.1) * 1.4, cut ? 8.2 : 9.4 + Math.sin(i * 1.3) * .8, mix(hotP[2], to[2], .42)];
    const p = [0, 1, 2].map(q => w * w * hotP[q] + 2 * w * e * top[q] + e * e * to[q]), grow = ss(0, .16, u) * (cut ? 1 - ss(.86, 1, u) : 1);
    const spin = Q.mul(Q.axis(0, 1, 0, (1 - e) * (1.1 + Math.sin(i) * .7)), Q.axis(1, 0, 0, cut ? -u * 5.5 : -(1 - e) * 1.2)), sz = mix(.52, .184, cut ? 0 : e) * grow;
    if (sz > .02) box(p, spin, [sz, sz, .06], .05, cut ? COL.red : COL.paper, { glyph: glyphs["c" + ch], front: true, rough: .6, glow: cut ? .16 : .34 * dark });
  });

  /* 使用者自己敲鍵盤：那個字會從鍵帽跳出來 */
  hops = hops.filter(h => T - h.t < 1.15); for (const h of hops) {
    const a = T - h.t, y = .5 + 8.5 * a - 9 * a * a; box(V.add(kp([keys[h.k].x, .3, keys[h.k].z]), [h.dx * a, y, h.dz * a]), Q.mul(Q.axis(0, 1, 0, h.dx * a), Q.axis(1, 0, 0, a * h.r)), [.4, .1, .4].map(s => s * (1 - ss(.85, 1.15, a))), .07, h.k === HOT ? COL.hot : COL.paper, { glyph: glyphs["k" + h.k], rough: .5 });
  }

  /* 螢幕現在顯示哪一張：寫信 → 會議錄音中 → 轉錄中 → 逐字稿 → 首頁紀錄 */
  const FLOW = [["mail", 0], ["rec", 3.97], ["work", 4.63], ["done", 4.72], ["home", 5.04]]; let fi = 0; while (fi < 4 && c > FLOW[fi + 1][1]) fi++;
  const onA = FLOW[Math.max(0, fi - 1)][0], onB = FLOW[fi][0], swap = fi ? ss(0, fi === 1 || fi === 4 ? .05 : .018, c - FLOW[fi][1]) : 1;

  /* ── 畫 ── */
  const sunAz = at(j => CAMS[j][4]), sun = V.norm([Math.sin(sunAz) * .62, 1.05, Math.cos(sunAz) * .62]), R = mix(9.2, 13.6, rise), focus = [0, 1.5, mix(.6, 1.6, rise)];
  const LVP = mat.mul(mat.ortho(R, 1, 90), mat.look(V.add(focus, V.mul(sun, 45)), focus, [0, 0, 1]));
  gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst.subarray(0, count * STRIDE));
  gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 3);
  gl.bindFramebuffer(gl.FRAMEBUFFER, shFbo); gl.viewport(0, 0, SM, SM); gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.useProgram(P.boxD.p); gl.uniformMatrix4fv(P.boxD.u.uVP, false, LVP); gl.bindVertexArray(boxVAO); gl.drawElementsInstanced(gl.TRIANGLES, boxGeo.i.length, gl.UNSIGNED_SHORT, 0, count);
  const body = [[bust.shirt, COL.shirt, 0], [bust.skin, COL.skin, nod], [bust.hair, COL.hair, nod]];
  if (rise > 0) { gl.useProgram(P.meshD.p); gl.uniformMatrix4fv(P.meshD.u.uVP, false, LVP); for (const [m, , y] of body) { gl.uniform4f(P.meshD.u.uPlace, MAN[0], my + y, MAN[2], 0); gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0); } }
  gl.disable(gl.POLYGON_OFFSET_FILL); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);

  const paper = [250, 251, 246].map(x => x / 255), night = [13, 34, 25].map(x => x / 255), bg = V.mix(paper, night, dark);
  gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const L = { uEye: eye, uSun: sun, uSunCol: V.mix(V.mul([2.75, 2.7, 2.55], 1 - .3 * rise), [.98, 1.12, 1.02], dark), uSky: V.mix([.84, .88, .9], [.13, .22, .185], dark), uGround: V.mix([.5, .5, .45], [.03, .06, .045], dark), uGlowPos: V.add(mp, [0, 0, 1.6]), uGlowCol: V.mul([.95, 1.1, .98], dark * rise * at(j => CAMS[j][0] < 4 ? 1.05 : .7)) };
  const lit = pr => { gl.useProgram(pr.p); const u = pr.u; if (u.uVP) gl.uniformMatrix4fv(u.uVP, false, VP); for (const k in L) if (u[k]) gl.uniform3fv(u[k], L[k]); if (u.uShadowM) gl.uniformMatrix4fv(u.uShadowM, false, LVP); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, shTex); if (u.uShadow) gl.uniform1i(u.uShadow, 1); if (u.uShadowR) gl.uniform1f(u.uShadowR, .5 / R); gl.activeTexture(gl.TEXTURE0); return u; };
  let u = lit(P.floor); gl.uniform3fv(u.uBg, bg); gl.uniform1f(u.uDark, dark); gl.uniform4f(u.uPlace, 0, 0, 0, 0); gl.uniform2f(u.uGridO, target[0], target[2]);
  const hgt = KB.pos[1]; gl.uniform4fv(u["uBlob[0]"], [KB.pos[0], KB.pos[2], 7.6, 3.1, 0, -6.9, 2.1 * rise, 1.3, 0, MAN[2] + .6, 3.4 * rise, 1.4, 0, 0, 0, 0]); gl.uniform1fv(u["uBlobS[0]"], [.6 + hgt * 1.15, .7, 1.5, 1]);
  gl.disable(gl.CULL_FACE); gl.bindVertexArray(quadVAO); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.enable(gl.CULL_FACE); u = lit(P.box); gl.bindTexture(gl.TEXTURE_2D, atlasTex); gl.uniform1i(u.uAtlas, 0); gl.bindVertexArray(boxVAO); gl.drawElementsInstanced(gl.TRIANGLES, boxGeo.i.length, gl.UNSIGNED_SHORT, 0, count);
  if (rise > 0) {
    u = lit(P.mesh); for (const [m, col, y] of body) { gl.uniform4f(u.uPlace, MAN[0], my + y, MAN[2], 0); gl.uniform3fv(u.uBase, col); gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0); }
    const sc = V.add(mp, [0, 0, .175]), HS = [5.06, 2.92];
    gl.useProgram(P.screen.p); u = P.screen.u; gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniform3fv(u.uEye, eye); gl.uniform3fv(u.uC, sc); gl.uniform4fv(u.uQ, ID); gl.uniform2fv(u.uH, HS); gl.uniform1f(u.uMix, swap);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex[onB] || blank); gl.uniform1i(u.uTex2, 1); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex[onA] || blank); gl.uniform1i(u.uTex, 0); gl.bindVertexArray(quadVAO); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (tex.sprites && tex[onB]) {
      gl.useProgram(P.over.p); u = P.over.u; gl.uniformMatrix4fv(u.uVP, false, VP); gl.uniform3fv(u.uC, sc); gl.uniform2fv(u.uH, HS); gl.bindTexture(gl.TEXTURE_2D, tex.sprites); gl.uniform1i(u.uTex, 0);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      const put = (mode, d, s, a = 1, lift = .01) => { gl.uniform1i(u.uMode, mode); gl.uniform4fv(u.uD, d); gl.uniform4fv(u.uS, s); gl.uniform1f(u.uA, a); gl.uniform1f(u.uLift, lift); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); };
      const lv = v => gl.uniform1fv(u["uL[0]"], v), onMail = onB === "mail" ? 1 : onA === "mail" ? 1 - swap : 0, onRec = onB === "rec" ? swap : onA === "rec" ? 1 - swap : 0;
      if (onMail) {
        const n = c >= 3.9 ? 12 : landed; if (n) put(0, [342, 436, 6 + n * 52, 72], [2, 170, 6 + n * 52, 72], onMail);
        const hud = ss(1.98, 2.06, c) * (1 - ss(3.03, 3.05, c)), wait = ss(3.03, 3.05, c) * (1 - ss(3.3, 3.34, c));
        if (hud) { put(0, [779, 968, 522, 88], [2, 2, 522, 88], hud); lv([...Array(14)].map((_, i) => still ? .3 + .6 * Math.abs(Math.sin(i * 1.3)) : voice(T - (13 - i) * .075) * talk)); put(1, [779 + 334, 988, 148, 48], [0, 0, 0, 0], hud, .02); }
        if (wait) put(0, [930, 968, 220, 88], [530, 2, 220, 88], wait);
      }
      if (onRec) {
        const s = still ? 754 : 750 + Math.floor(T) % 1500, dg = [s % 10, Math.floor(s / 10) % 6, Math.floor(s / 60) % 10];
        dg.forEach((v, i) => { put(0, [[815, 799, 775][i], 374, 16, 24], [4 + v * 24, 100, 16, 24], onRec); put(0, [[1624, 1609, 1589][i], 12, 15, 26], [4 + v * 24, 134, 15, 26], onRec); });
        [370.5, 402].forEach((y, i) => { lv([.25 + .7 * voice(T - i * .9), ...Array(13).fill(0)]); put(2, [960, y - 5, 120, 10], [0, 0, 0, 0], onRec); });
      }
      gl.depthMask(true); gl.disable(gl.BLEND);
    }
  }
  gl.bindVertexArray(null);
  const nn = dark.toFixed(2); if (nn !== lastN) { lastN = nn; pinEl.style.setProperty("--n", nn); } const night01 = dark > .5; if (night01 !== story.classList.contains("night")) { story.classList.toggle("night", night01); document.body.classList.toggle("night", night01); }
}

/* ───────── 按鍵：滑鼠、觸控、真的鍵盤 ───────── */
function pick(ev) {
  if (!VP || shown > 2) return -1; const r = canvas.getBoundingClientRect(), nx = (ev.clientX - r.left) / r.width * 2 - 1, ny = 1 - (ev.clientY - r.top) / r.height * 2;
  let best = -1, bd = 1e9; const pr = p => { const w = VP[3] * p[0] + VP[7] * p[1] + VP[11] * p[2] + VP[15]; return [(VP[0] * p[0] + VP[4] * p[1] + VP[8] * p[2] + VP[12]) / w, (VP[1] * p[0] + VP[5] * p[1] + VP[9] * p[2] + VP[13]) / w]; };
  keys.forEach((k, i) => {
    const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => pr(V.add(KB.pos, Q.rot(KB.q, [k.x + a * k.w / 2, .5, k.z + b * .5])))); let inside = true, s = 0;
    for (let e = 0; e < 4; e++) { const a = q[e], b = q[(e + 1) % 4], z = (b[0] - a[0]) * (ny - a[1]) - (b[1] - a[1]) * (nx - a[0]); if (s === 0) s = Math.sign(z); else if (Math.sign(z) !== s) inside = false; }
    if (inside) { const m = pr(V.add(KB.pos, [k.x, .5, k.z])), d = Math.hypot(m[0] - nx, m[1] - ny); if (d < bd) { bd = d; best = i; } }
  });
  return best;
}
function press(i, on) {
  const k = keys[i]; if (!k || k.held === on) return; k.held = on; dirty = true; pressT = performance.now();
  if (on && !still && shown < 2) { const T = (performance.now() - t0) / 1000; hops.push({ k: i, t: T, dx: (Math.random() - .5) * 3, dz: -1 - Math.random() * 1.5, r: 2 + Math.random() * 4 }); if (hops.length > 24) hops.shift(); }
}
let held = -1;
addEventListener("pointermove", e => { if (e.pointerType !== "mouse") { hover = -1; return; } pointer = [e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1]; if (e.pointerType === "mouse" && e.target.closest && e.target.closest("#story") && !e.target.closest("a,button")) { hover = pick(e); canvas.parentElement.style.cursor = story.style.cursor = hover >= 0 ? "pointer" : ""; } else hover = -1; dirty = true; }, { passive: true });
story.addEventListener("pointerdown", e => { if (e.target.closest("a,button")) return; const i = pick(e); if (i >= 0) { held = i; press(i, true); } });
for (const n of ["pointerup", "pointercancel", "blur"]) addEventListener(n, () => { if (held >= 0) press(held, false); held = -1; });
const typing = e => /INPUT|TEXTAREA|SELECT/.test(e.target.tagName || "");
addEventListener("keydown", e => { if (!typing(e) && !e.repeat && e.code in byCode && shown < 2) press(byCode[e.code], true); });
addEventListener("keyup", e => { if (e.code in byCode) press(byCode[e.code], false); });
addEventListener("blur", () => keys.forEach((k, i) => press(i, false)));

/* 換 Mac／Windows 的鍵盤 */
addEventListener("maxvox-os", e => { win = e.detail === "win"; drawAtlas(); dirty = true; });
new IntersectionObserver(es => { visible = es[0].isIntersecting; dirty = true; }).observe(canvas);
addEventListener("resize", resize); addEventListener("load", resize); new ResizeObserver(resize).observe(story); addEventListener("scroll", () => { dirty = true; }, { passive: true }); new ResizeObserver(resize).observe(canvas);
canvas.addEventListener("webglcontextlost", e => { e.preventDefault(); document.documentElement.classList.add("no-stage"); });
drawAtlas(); document.fonts && document.fonts.load(`500 40px "Noto Sans TC"`, RAW).then(() => { drawAtlas(); dirty = true; }).catch(() => {});
document.documentElement.classList.add("has-stage"); resize(); shown = scrollC(); render(shown, still ? 2.2 : 0, 0); requestAnimationFrame(frame);   // 先畫好第一格，畫布才不會先黑一下
if (window.__test) window.__stage = { set(c, T = 2.2) { shown = c; vel = 0; render(c, T, .016); }, keys: keys.length, get eye() { return eye; }, get shown() { return shown; }, get quality() { return quality; } };
})();
