/* 沒有 3D（WebGL）的瀏覽器用這支：播預先畫好的連續畫面，一樣跟著捲動走。
   畫面由 site/_互動版/截圖工具/做備援畫面.sh 從 stage.js 畫出來，改了 3D 要重做。 */
(() => {
"use strict";
const VER = document.currentScript && document.currentScript.src ? new URL(document.currentScript.src).search : "";   // build_site.py 加的版本號：更新後瀏覽器不會拿到舊檔
const root = document.documentElement, old = document.getElementById("stage"), story = document.getElementById("story"); if (!old || root.classList.contains("film")) return;
const canvas = old.cloneNode(false), pin = old.parentElement; old.replaceWith(canvas); canvas.style.opacity = "";
const ctx = canvas.getContext("2d", { alpha: false });
const giveUp = () => { root.classList.remove("has-stage", "film"); root.classList.add("no-stage"); };
if (!ctx || !window.createImageBitmap || !window.fetch) return giveUp();
const still = matchMedia("(prefers-reduced-motion: reduce)").matches || root.classList.contains("shot");
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const FW = 1600, FH = 900, BOX = [464, 1136, 72, 837];   // 主角在畫面裡的範圍
let win = /Windows/.test(navigator.userAgent), W = 0, H = 0, dpr = 1, vh = 1, tops = [], shown = 0, vel = 0, cutting = false, visible = true, last = performance.now(), drawn = -1, lastN = "", F = null;

/* 一個檔案裝全部畫面：先放間隔大的，邊下載邊補細 */
function load(name) {
  const f = { c: [], blob: [], bmp: new Map(), busy: new Set(), got: 0, lastC: 0 };
  f.ready = (async () => {
    const r = await fetch("assets/film/" + name + ".bin" + VER); if (!r.ok) throw new Error(r.status);
    const rd = r.body.getReader(); let buf = new Uint8Array(0), head = null, k = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (value) { const n = new Uint8Array(buf.length + value.length); n.set(buf); n.set(value, buf.length); buf = n; }
      let p = 0;
      if (!head && buf.length > 4) { const n = new DataView(buf.buffer, buf.byteOffset).getUint32(0, true); if (buf.length >= 4 + n) { head = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + n))); f.c = head.c; p = 4 + n; } }
      while (head && k < head.order.length && buf.length - p >= head.size[k]) { f.blob[head.order[k]] = new Blob([buf.subarray(p, p + head.size[k])], { type: "image/webp" }); p += head.size[k]; k++; f.got = k; }
      if (p) buf = buf.slice(p); if (done) break;
    }
  })();
  f.ready.catch(e => { console.warn("備援畫面沒載完：", e.message); if (!f.got && F === f) giveUp(); });
  return f;
}
const at = (f, c) => { let a = 0, b = f.c.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (f.c[m] <= c) a = m; else b = m; } return c - f.c[a] < f.c[b] - c ? a : b; };
const near = (has, i, n) => { for (let d = 0; d < n; d++) { if (has(i - d)) return i - d; if (has(i + d)) return i + d; } return -1; };
function decode(f, i) {
  if (!f.blob[i] || f.bmp.has(i) || f.busy.has(i) || f.busy.size > 5) return; f.busy.add(i);
  createImageBitmap(f.blob[i]).then(b => {
    f.busy.delete(i); f.bmp.set(i, b);
    if (f.bmp.size > 26) { const me = at(f, shown); let far = i, d = -1; for (const j of f.bmp.keys()) if (Math.abs(j - me) > d) { d = Math.abs(j - me); far = j; } f.bmp.get(far).close(); f.bmp.delete(far); }
  }, () => f.busy.delete(i));
}
function resize() {
  const r = canvas.getBoundingClientRect(); if (!r.width || !r.height) return; dpr = Math.min(devicePixelRatio || 1, 1.25); vh = canvas.clientHeight || innerHeight;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr); if (w !== W || h !== H) { canvas.width = W = w; canvas.height = H = h; ctx.imageSmoothingQuality = "high"; back(); drawn = -1; }
  tops = [...story.querySelectorAll(".beat")].map(b => { const q = b.getBoundingClientRect(); return [q.top + scrollY, q.height]; });
}
const back = () => { ctx.fillStyle = story.classList.contains("night") ? "#0D2219" : "#FAFBF6"; ctx.fillRect(0, 0, W, H); };
function paint(b, dark) {   // 主角放進右邊（直的畫面放上面），超出畫面的邊用最外圈的顏色補滿，再淡出成底色
  const cw = W / dpr, ch = H / dpr, wide = cw >= 1100 || cw / ch > 1, pad = cw >= 1100 ? 236 + clamp(cw * .04, 28, 76) + Math.min(cw * .29, 460) : wide ? clamp(cw * .05, 20, 56) + Math.min(cw * .36, 400) : 0;
  const bw = BOX[1] - BOX[0], bh = BOX[3] - BOX[2], s = wide ? Math.min((cw - pad - 56) / bw, ch * .85 / bh) : Math.min(cw * .92 / bw, ch * .43 / bh);
  const cx = wide ? (pad + cw) / 2 : cw / 2, cy = wide ? ch * .505 : ch * .315, x = Math.round((cx - (BOX[0] + BOX[1]) / 2 * s) * dpr), y = Math.round((cy - (BOX[2] + BOX[3]) / 2 * s) * dpr), w = Math.round(FW * s * dpr), h = Math.round(FH * s * dpr);
  const xs = [[0, x, 0, 1], [x, w, 0, b.width], [x + w, W - x - w, b.width - 1, 1]], ys = [[0, y, 0, 1], [y, h, 0, b.height], [y + h, H - y - h, b.height - 1, 1]];
  for (const [dx, dw, sx, sw] of xs) for (const [dy, dh, sy, sh] of ys) if (dw > 0 && dh > 0) ctx.drawImage(b, sx, sy, sw, sh, dx, dy, dw, dh);
  const rgb = [[250, 13], [251, 34], [246, 25]].map(([p, q]) => Math.round(p + (q - p) * dark)).join(), soft = (y0, y1) => { const g = ctx.createLinearGradient(0, y0, 0, y1); g.addColorStop(0, `rgba(${rgb},0)`); g.addColorStop(1, `rgb(${rgb})`); ctx.fillStyle = g; };
  if (y > 0) { soft(y + h * .06, Math.max(0, y - h * .04)); ctx.fillRect(0, 0, W, y + h * .06); }
  if (y + h < H) { soft(y + h * .94, Math.min(H, y + h * 1.04)); ctx.fillRect(0, y + h * .94, W, H - y - h * .94); }
}
function scrollC() {
  const y = scrollY + vh * .5; let c = 0; for (let i = 0; i < tops.length; i++) if (tops[i][0] <= y) c = i + clamp((y - tops[i][0]) / tops[i][1]);
  if (c < 1 && tops.length) c = clamp((scrollY - tops[0][0]) / Math.max(1, tops[0][1] - vh * .5));
  return still ? [.2, 1.45, 2.55, 3.4, 4.8, 5.6][Math.min(5, Math.floor(c))] : c;
}
function frame(now) {
  if (!root.classList.contains("film")) return; requestAnimationFrame(frame);
  const dt = Math.min(.05, (now - last) / 1000); last = now; if (!visible || document.hidden) return;
  const want = scrollC();
  if (still || window.__snap) { shown = want; vel = 0; }
  else if (Math.abs(want - shown) > 1.5 && !cutting) { cutting = true; canvas.style.opacity = 0; setTimeout(() => { shown = scrollC(); vel = 0; cutting = false; canvas.style.opacity = 1; }, 170); }
  else if (!cutting) { const w = 11, x = shown - want, k = (vel + w * x) * dt, e = Math.exp(-w * dt); shown = want + (x + k) * e; vel = (vel - w * k) * e; }
  // 停著不動時：鍵盤輕輕晃、人繼續講話
  let c = shown; if (!still && !window.__snap) { if (c < .5) c += .14 * (.5 - .5 * Math.cos(now / 900)) * (1 - c * 2); else if (c > 1.95 && c < 2.95) c = clamp(c + .1 * Math.sin(now / 640) * ss(1.95, 2.1, c) * (1 - ss(2.8, 2.95, c)), 1.95, 2.95); }
  const dark = ss(1.75, 2.15, c) * (1 - ss(4.85, 5.2, c)), n = dark.toFixed(2); if (n !== lastN) { lastN = n; pin.style.setProperty("--n", n); }
  const night = dark > .5; if (night !== story.classList.contains("night")) { story.classList.toggle("night", night); document.body.classList.toggle("night", night); if (drawn < 0) back(); }
  if (!F.c.length) return; const i = at(F, c), N = F.c.length, dir = c >= F.lastC ? 1 : -1; F.lastC = c;
  const src = near(j => F.blob[j], i, N); if (src < 0) return; decode(F, src); for (let d = 1; d < 5; d++) decode(F, i + d * dir); decode(F, i - dir);
  const j = near(j => F.bmp.has(j), i, 12); if (j < 0 || j === drawn) return; drawn = j; paint(F.bmp.get(j), dark);
}
const films = {}, use = () => { const k = win ? "win" : "mac"; F = films[k] = films[k] || load(k); drawn = -1; };
addEventListener("maxvox-os", e => { win = e.detail === "win"; use(); });
new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(canvas);
addEventListener("resize", resize); addEventListener("load", resize); new ResizeObserver(resize).observe(story); new ResizeObserver(resize).observe(canvas);
root.classList.add("has-stage", "film"); use(); resize(); shown = scrollC(); dispatchEvent(new Event("scroll")); requestAnimationFrame(frame);
if (window.__test) window.__filmState = () => ({ got: F.got, all: F.c.length, bmp: F.bmp.size, drawn, shown, want: at(F, shown), W, H });
})();
