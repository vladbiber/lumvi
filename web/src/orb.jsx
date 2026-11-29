import { useEffect, useRef } from 'react';

// state: idle | thinking | listening | speaking
const HUE = { idle: 255, thinking: 200, listening: 320, speaking: 82 };
const N = 900;
const PTS = Array.from({ length: N }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / N, r = Math.sqrt(1 - y * y), a = i * 2.39996323;
  return [Math.cos(a) * r, y, Math.sin(a) * r];
});

function level(state, t) {
  if (state === 'speaking') return 0.35 + 0.65 * Math.abs(Math.sin(t * 9) * Math.sin(t * 3.7 + 1));
  if (state === 'listening') return 0.25 + 0.5 * Math.abs(Math.sin(t * 5.3) * Math.cos(t * 2.1));
  if (state === 'thinking') return 0.3 + 0.1 * Math.sin(t * 4);
  return 0.08 + 0.06 * Math.sin(t * 1.4);
}

function sphere(c, w, h, t, s, lv, hue) {
  const R = Math.min(w, h) * 0.3 * (1 + lv * 0.12), cx = w / 2, cy = h / 2;
  const g = c.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.9);
  g.addColorStop(0, `hsla(${hue},90%,60%,${0.22 + lv * 0.25})`); g.addColorStop(1, 'transparent');
  c.fillStyle = g; c.fillRect(0, 0, w, h);
  const ry = t * (s === 'thinking' ? 1.6 : 0.35), rx = 0.4 + Math.sin(t * 0.3) * 0.2;
  const cy1 = Math.cos(ry), sy1 = Math.sin(ry), cx1 = Math.cos(rx), sx1 = Math.sin(rx);
  for (let i = 0; i < N; i++) {
    let [x, y, z] = PTS[i];
    const wob = 1 + lv * 0.18 * Math.sin(y * 7 + t * 6) * Math.cos(x * 5 - t * 4);
    [x, z] = [x * cy1 - z * sy1, x * sy1 + z * cy1];
    [y, z] = [y * cx1 - z * sx1, y * sx1 + z * cx1];
    const d = 2.6 / (3 - z), px = cx + x * R * wob * d, py = cy + y * R * wob * d;
    const a = 0.15 + 0.85 * ((z + 1) / 2);
    c.fillStyle = `hsla(${hue + z * 25},95%,${62 + z * 18}%,${a})`;
    c.fillRect(px, py, 1.2 + z + lv * 1.5, 1.2 + z + lv * 1.5);
  }
}

function hud(c, w, h, t, s, lv, hue) {
  hue -= 60;
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) * 0.36 - 10;
  c.lineCap = 'round';
  const rings = [[1, 0.25, 2, 40], [0.86, -0.6, 6, 18], [0.72, 0.9, 1.5, 70], [0.58, -1.4, 3, 9], [0.44, 2, 1, 30]];
  rings.forEach(([k, sp, lw, seg], i) => {
    const r = R * k * (1 + lv * 0.05 * (i % 2 ? 1 : -1)), rot = t * sp * (s === 'thinking' ? 2.2 : 1);
    c.strokeStyle = `hsla(${hue},95%,${60 + i * 6}%,${0.35 + 0.5 * lv})`; c.lineWidth = lw;
    for (let j = 0; j < seg; j++) {
      if ((j * 7 + i) % 5 === 0) continue;
      const a0 = rot + (j / seg) * Math.PI * 2;
      c.beginPath(); c.arc(cx, cy, r, a0, a0 + (Math.PI * 2 / seg) * 0.62); c.stroke();
    }
  });
  c.strokeStyle = `hsla(${hue},95%,70%,.5)`; c.lineWidth = 1;
  for (let j = 0; j < 120; j++) {
    const a = j / 120 * Math.PI * 2 - t * 0.1, l = j % 10 ? 6 : 14;
    c.beginPath(); c.moveTo(cx + Math.cos(a) * R * 1.08, cy + Math.sin(a) * R * 1.08);
    c.lineTo(cx + Math.cos(a) * (R * 1.08 + l), cy + Math.sin(a) * (R * 1.08 + l)); c.stroke();
  }
  const core = R * (0.2 + lv * 0.1), g = c.createRadialGradient(cx, cy, 0, cx, cy, core * 2.5);
  g.addColorStop(0, `hsla(${hue},100%,85%,.95)`); g.addColorStop(0.35, `hsla(${hue},100%,60%,.6)`); g.addColorStop(1, 'transparent');
  c.fillStyle = g; c.beginPath(); c.arc(cx, cy, core * 2.5, 0, Math.PI * 2); c.fill();
}

function blob(c, w, h, t, s, lv, hue) {
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) * 0.3 * (1 + lv * 0.35), sp = s === 'thinking' ? 1.8 : 0.7;
  c.filter = `blur(${Math.round(R * 0.22)}px)`;
  for (let i = 0; i < 4; i++) {
    const px = cx + Math.sin(t * sp * (0.7 + i * 0.23) + i * 2) * R * 0.6, py = cy + Math.cos(t * sp * (0.5 + i * 0.31) + i) * R * 0.5;
    const g = c.createRadialGradient(px, py, 0, px, py, R * (1.1 - i * 0.12));
    g.addColorStop(0, `hsla(${hue + i * 38},100%,64%,1)`); g.addColorStop(0.45, `hsla(${hue + i * 38},100%,58%,.45)`); g.addColorStop(1, 'transparent');
    c.fillStyle = g; c.fillRect(0, 0, w, h);
  }
  c.filter = 'none';
}

const DRAW = { sphere, hud, blob };

export function Orb({ mode = 'sphere', state = 'idle' }) {
  const cv = useRef(null), st = useRef({ mode, state });
  st.current = { mode, state };
  useEffect(() => {
    const c = cv.current.getContext('2d');
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf, hue = HUE.idle;
    const frame = (ms) => {
      const el = cv.current; if (!el) return;
      const { mode, state } = st.current;
      // blurred blob looks the same at 1x and costs a quarter of the pixels on phones
      const dpr = mode === 'blob' ? 1 : Math.min(devicePixelRatio || 1, 2), w = el.clientWidth, h = el.clientHeight;
      const W = Math.round(w * dpr), H = Math.round(h * dpr);
      if (!w || !h) { raf = requestAnimationFrame(frame); return; }
      if (el.width !== W || el.height !== H) { el.width = W; el.height = H; }
      c.setTransform(W / w, 0, 0, H / h, 0, 0);
      const t = ms / 1000 * (calm ? 0.25 : 1);
      hue += (HUE[state] - hue) * 0.05;
      c.clearRect(0, 0, w, h);
      c.globalCompositeOperation = 'lighter';
      DRAW[mode](c, w, h, t, state, level(state, t), hue);
      c.globalCompositeOperation = 'source-over';
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={cv} className="jx-orb" aria-hidden="true" />;
}
