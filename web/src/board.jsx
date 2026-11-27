import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, save, remove, uid, codexStart, codexGet, codexStop } from './store.js';
import { useKind, useCats, defaultCat } from './views.jsx';
import { Icon, Empty, Where } from './ui.jsx';

export const INK = { red: '#d3312b', blue: '#2b6fd8', green: '#2f9a4c', yellow: '#e6ac12', purple: '#8848d6', orange: '#ee7322', black: '#2a2522' };
const PAPER = { yellow: '#fbe48f', cream: '#f5edd6', pink: '#f6c4cc', blue: '#c8e0f4', green: '#d0e8bd', white: '#fbfaf5' };
const DEF_LEGEND = [['red', 'Problemă / blocat'], ['blue', 'Depinde de'], ['green', 'Gata / confirmat'], ['yellow', 'Idee'], ['purple', 'Întrebare']].map(([c, label]) => ({ c, label, hidden: false }));
const W = { note: 210, photo: 230, link: 250, label: 280 };
const H = { note: 190, photo: 290, link: 150, label: 70 };
const SUGGEST = [
  ['Sparge în pași', 'Sparge ce e pe tablă în pași concreți: câte un bilețel pe pas, legați în ordine cu sfoara care înseamnă „depinde de”.'],
  ['Leagă ce are legătură', 'Leagă cu sfori bilețelele existente care au legătură între ele, cu culoarea potrivită din legendă și o etichetă scurtă. Nu adăuga bilețele noi decât dacă lipsește ceva clar.'],
  ['Ce lipsește?', 'Uită-te la tablă și adaugă bilețele cu ce lipsește, riscuri și întrebări deschise, legate de ce privesc.'],
  ['Tabla proiectului', 'Citește proiectul și fă-i tabla: părțile principale (etichete), ce e gata, ce e blocat sau stricat, următorii pași, cu sfori după legendă.', true],
  ['Fă sarcini', 'Transformă pașii de pe tablă în sarcini concrete (tasks). Nu adăuga bilețele.'],
];
const rot = () => Math.round((Math.random() * 6 - 3) * 10) / 10;
const clamp = (k) => Math.min(2.5, Math.max(0.15, k));
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const base = (p) => (p || '').split('/').filter(Boolean).pop() || '';
const pinOf = (c) => ({ x: c.x + (c.w || W[c.type]) / 2, y: c.y + 9 });
const ctrl = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 + Math.min(150, Math.hypot(q.x - p.x, q.y - p.y) * 0.16) });
const curve = (p, q) => { const c = ctrl(p, q); return `M${p.x} ${p.y}Q${c.x} ${c.y} ${q.x} ${q.y}`; };
const mid = (p, q) => { const c = ctrl(p, q); return { x: (p.x + 2 * c.x + q.x) / 4, y: (p.y + 2 * c.y + q.y) / 4 }; };
const bbox = (cs) => ({ x0: Math.min(...cs.map((c) => c.x)), y0: Math.min(...cs.map((c) => c.y)), x1: Math.max(...cs.map((c) => c.x + (c.w || W[c.type]))), y1: Math.max(...cs.map((c) => c.y + H[c.type])) });

// photos are stored inline, so keep them small
const shrink = (file, max = 1200) => new Promise((res, rej) => {
  const u = URL.createObjectURL(file), im = new Image();
  im.onload = () => {
    const s = Math.min(1, max / Math.max(im.width, im.height)), cv = document.createElement('canvas');
    cv.width = Math.round(im.width * s); cv.height = Math.round(im.height * s);
    cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
    URL.revokeObjectURL(u); res(cv.toDataURL('image/jpeg', 0.82));
  };
  im.onerror = rej; im.src = u;
});

const useBoardItems = () => {
  const items = useStore((s) => s.items);
  return useMemo(() => {
    const m = {};
    for (const i of Object.values(items)) if (!i.deleted && i.board && (i.kind === 'bcard' || i.kind === 'blink')) {
      const b = (m[i.board] ||= { cards: [], links: [] });
      (i.kind === 'bcard' ? b.cards : b.links).push(i);
    }
    for (const b of Object.values(m)) b.cards.sort((a, c) => (a.z || 0) - (c.z || 0));
    return m;
  }, [items]);
};
const NONE = { cards: [], links: [] };

export function Boards() {
  const boards = useKind('board').sort((a, b) => b.updated - a.updated);
  const items = useStore((s) => s.items);
  const by = useBoardItems();
  const cats = useCats();
  const [open, setOpen] = useState(() => { try { return sessionStorage.board || null; } catch { return null; } });
  const [withCodex, setWithCodex] = useState(false);
  const show = (id, cx = false) => { setOpen(id); setWithCodex(cx); try { if (id) sessionStorage.board = id; else delete sessionStorage.board; } catch {} };
  const add = (cx) => show(save({ id: uid(), kind: 'board', title: 'Tablă nouă', legend: DEF_LEGEND, cat: defaultCat(cats)?.id, created: Date.now() }).id, cx);
  if (open && items[open] && !items[open].deleted) return <Wall id={open} data={by[open] || NONE} codex={withCodex} onClose={() => show(null)} />;
  return (
    <div className="view">
      <header className="view-head"><h1>Table</h1>
        <div className="row"><button className="btn ghost" onClick={() => add(true)}><Icon n="spark" size={18} />Tablă cu Codex</button><button className="btn primary" onClick={() => add()}><Icon n="plus" size={18} />Tablă nouă</button></div>
      </header>
      {boards.length ? (
        <div className="boards">
          {boards.map((b) => { const d = by[b.id] || NONE; return (
            <button key={b.id} className="board-tile" onClick={() => show(b.id)}>
              <Thumb {...d} />
              <span className="meta"><b>{b.title || 'Fără nume'}</b><span className="muted small">{d.cards.length} bilețele · {d.links.length} sfori</span><Where it={b} small /></span>
            </button>
          ); })}
        </div>
      ) : <Empty icon="board" title="Nicio tablă încă" text="O tablă e un perete de plută: pui bilețele, poze și linkuri și le legi cu sfori colorate. Codex te poate ajuta să spargi ceva în pași." />}
    </div>
  );
}

function Thumb({ cards, links }) {
  if (!cards.length) return <span className="thumb" />;
  const b = bbox(cards), pad = 60, by = Object.fromEntries(cards.map((c) => [c.id, c]));
  return (
    <svg className="thumb" viewBox={`${b.x0 - pad} ${b.y0 - pad} ${b.x1 - b.x0 + pad * 2} ${b.y1 - b.y0 + pad * 2}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {cards.map((c) => <rect key={c.id} x={c.x} y={c.y} width={c.w || W[c.type]} height={H[c.type]} rx="3" fill={c.type === 'photo' ? '#fdfcf8' : c.type === 'label' ? '#efe3c4' : PAPER[c.color] || PAPER.yellow} transform={`rotate(${c.rot || 0} ${c.x} ${c.y})`} />)}
      {links.map((l) => by[l.a] && by[l.b] && <path key={l.id} d={curve(pinOf(by[l.a]), pinOf(by[l.b]))} stroke={INK[l.color] || INK.red} strokeWidth="7" fill="none" />)}
      {cards.map((c) => { const p = pinOf(c); return <circle key={c.id} cx={p.x} cy={p.y} r="12" fill="#c62a22" />; })}
    </svg>
  );
}

function Wall({ id, data: { cards, links }, codex: openCodex, onClose }) {
  const board = useStore((s) => s.items[id]);
  const projects = useKind('project');
  const legend = board.legend || DEF_LEGEND;
  const hidden = new Set(legend.filter((l) => l.hidden).map((l) => l.c));
  const ref = useRef(), fileRef = useRef(), g = useRef({ ptrs: new Map() });
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const viewRef = useRef(view); viewRef.current = view;
  const [sel, setSel] = useState(null);
  const [editing, setEditing] = useState(null);
  const [drag, setDrag] = useState(null);
  const [wire, setWire] = useState(null);
  const [ink, setInk] = useState(legend[0]?.c || 'red');
  const [panel, setPanel] = useState(openCodex ? 'codex' : null);
  const byId = useMemo(() => Object.fromEntries(cards.map((c) => [c.id, drag?.id === c.id ? { ...c, x: drag.x, y: drag.y } : c])), [cards, drag]);
  const up = (p) => save({ ...board, ...p });
  const setLeg = (i, p) => up({ legend: legend.map((l, j) => (j === i ? { ...l, ...p } : l)) });

  const toWorld = (cx, cy) => { const r = ref.current.getBoundingClientRect(), v = viewRef.current; return { x: (cx - r.left - v.x) / v.k, y: (cy - r.top - v.y) / v.k }; };
  const fit = (list = cards) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    if (!list.length) return setView({ x: r.width / 2, y: r.height / 2, k: 1 });
    const b = bbox(list), top = 80, bottom = 110, side = 40;
    // never shrink below readable; on a phone you pan the rest
    const k = Math.min(1.1, Math.max(0.42, Math.min((r.width - side * 2) / (b.x1 - b.x0), (r.height - top - bottom) / (b.y1 - b.y0))));
    setView({ k, x: (r.width - (b.x1 - b.x0) * k) / 2 - b.x0 * k, y: top + Math.max(0, (r.height - top - bottom - (b.y1 - b.y0) * k) / 2) - b.y0 * k });
  };
  useEffect(() => { fit(); }, []);

  const addCard = (type, p = {}, at) => {
    const r = ref.current.getBoundingClientRect(), m = at || toWorld(r.left + r.width / 2, r.top + r.height / 2), n = cards.length % 5;
    const c = save({ id: uid(), kind: 'bcard', board: id, cat: board.cat, type, x: Math.round(m.x - W[type] / 2 + (n - 2) * 22), y: Math.round(m.y - H[type] / 2 + (n - 2) * 16), w: W[type], rot: type === 'label' ? rot() / 3 : rot(), color: type === 'note' ? 'yellow' : 'cream', title: '', text: '', url: '', z: Date.now(), created: Date.now(), ...p });
    setSel({ card: c.id });
    return c;
  };
  const edit = (cid, c = byId[cid]) => {
    const r = ref.current.getBoundingClientRect();
    if (c && viewRef.current.k < 0.8) setView({ k: 1, x: r.width / 2 - c.x - (c.w || W[c.type]) / 2, y: r.height * 0.3 - c.y });
    setEditing(cid);
  };
  const newCard = (type) => { const c = addCard(type); edit(c.id, c); };
  const addPhotos = async (files, at) => { for (const f of files) if (f.type.startsWith('image/')) addCard('photo', { img: await shrink(f) }, at); };
  const removeCard = (cid) => { links.filter((l) => l.a === cid || l.b === cid).forEach((l) => remove(l.id)); remove(cid); setSel(null); };
  const toTask = (c) => { save({ id: uid(), kind: 'task', title: c.title || (c.text || '').split('\n')[0] || 'Din tablă', due: null, done: false, cat: board.cat, project: null, created: Date.now() }); save({ ...c, task: true }); };
  const delBoard = () => { if (!confirm(`Ștergi tabla „${board.title}” cu tot ce e pe ea?`)) return; cards.forEach((c) => remove(c.id)); links.forEach((l) => remove(l.id)); remove(id); onClose(); };

  // gestures: background = pan, two fingers = pinch, card = drag, pin = pull a string
  const onDown = (e) => {
    if (e.button > 0 || e.target.closest('.wall-ui,input,textarea,a,select')) return;
    const G = g.current, pin = e.target.closest('[data-pin]'), card = e.target.closest('[data-card]'), str = e.target.closest('[data-link]');
    try { ref.current.setPointerCapture(e.pointerId); } catch {}
    G.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (G.ptrs.size === 2) { G.mode = 'pinch'; G.pinch = null; setDrag(null); setWire(null); return; }
    if (pin) { const w = toWorld(e.clientX, e.clientY); G.mode = 'wire'; setSel(null); setWire((G.wire = { from: pin.dataset.pin, x: w.x, y: w.y })); return; }
    if (str) { G.mode = null; setEditing(null); setSel({ link: str.dataset.link }); return; }
    if (card) {
      const cid = card.dataset.card, c = byId[cid], w = toWorld(e.clientX, e.clientY), now = Date.now();
      if (editing === cid) { G.mode = null; return; }
      if (G.tap?.id === cid && now - G.tap.t < 350) { G.mode = null; edit(cid); return; }
      G.tap = { id: cid, t: now };
      setEditing(null); setSel({ card: cid });
      G.mode = 'card'; G.drag = null; G.start = { id: cid, dx: w.x - c.x, dy: w.y - c.y, cx: e.clientX, cy: e.clientY, moved: false };
      return;
    }
    setSel(null); setEditing(null);
    G.mode = 'pan'; G.start = { x: e.clientX, y: e.clientY, v: viewRef.current };
  };
  const onMove = (e) => {
    const G = g.current;
    if (!G.ptrs.has(e.pointerId)) return;
    G.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (G.mode === 'pinch' && G.ptrs.size === 2) {
      const [a, b] = [...G.ptrs.values()], r = ref.current.getBoundingClientRect();
      const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
      if (!G.pinch) { G.pinch = { d, mx, my, v: viewRef.current }; return; }
      const p = G.pinch, k = clamp(p.v.k * d / p.d);
      setView({ k, x: mx - (p.mx - p.v.x) * k / p.v.k, y: my - (p.my - p.v.y) * k / p.v.k });
    } else if (G.mode === 'pan') {
      const s = G.start; setView({ ...s.v, x: s.v.x + e.clientX - s.x, y: s.v.y + e.clientY - s.y });
    } else if (G.mode === 'card') {
      const s = G.start;
      if (!s.moved && Math.hypot(e.clientX - s.cx, e.clientY - s.cy) < 5) return;
      s.moved = true;
      const w = toWorld(e.clientX, e.clientY);
      setDrag((G.drag = { id: s.id, x: Math.round(w.x - s.dx), y: Math.round(w.y - s.dy) }));
    } else if (G.mode === 'wire') {
      const w = toWorld(e.clientX, e.clientY), el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-card],[data-pin]');
      const over = el && (el.dataset.card || el.dataset.pin);
      const x = G.wire;
      setWire((G.wire = { ...x, x: w.x, y: w.y, over: over !== x.from ? over : null }));
    }
  };
  // read gesture state from the ref: a fast release can arrive before React re-renders
  const onUp = (e) => {
    const G = g.current, drag = G.drag, wire = G.mode === 'wire' && G.wire;
    G.ptrs.delete(e.pointerId);
    if (G.mode === 'pinch') { G.mode = G.ptrs.size ? 'none' : null; return; }
    if (G.mode === 'card' && drag) { G.drag = null; save({ ...cards.find((c) => c.id === drag.id), x: drag.x, y: drag.y, z: Date.now() }); setDrag(null); }
    if (wire) {
      const { from, over } = wire;
      if (over && !links.some((l) => (l.a === from && l.b === over) || (l.a === over && l.b === from))) setSel({ link: save({ id: uid(), kind: 'blink', board: id, cat: board.cat, a: from, b: over, color: ink, label: '', created: Date.now() }).id });
      setWire((G.wire = null));
    }
    G.mode = null;
  };

  useEffect(() => {
    const el = ref.current;
    const f = (e) => {
      if (e.target.closest('.wall-ui')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      setView((v) => { const k = clamp(v.k * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015))); return { k, x: px - (px - v.x) * k / v.k, y: py - (py - v.y) * k / v.k }; });
    };
    el.addEventListener('wheel', f, { passive: false });
    return () => el.removeEventListener('wheel', f);
  }, []);
  useEffect(() => {
    const paste = async (e) => {
      if (e.target.closest?.('input,textarea')) return;
      const file = [...e.clipboardData.files].filter((x) => x.type.startsWith('image/'));
      if (file.length) { e.preventDefault(); return addPhotos(file); }
      const t = e.clipboardData.getData('text').trim();
      if (!t) return;
      e.preventDefault();
      if (/^https?:\/\/\S+$/.test(t)) addCard('link', { url: t, title: host(t) }); else addCard('note', { text: t });
    };
    const key = (e) => {
      if (e.target.closest?.('input,textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
      if (e.key === 'Escape') { if (editing) setEditing(null); else if (panel) setPanel(null); else if (sel) setSel(null); else onClose(); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { if (sel.card) removeCard(sel.card); else { remove(sel.link); setSel(null); } }
    };
    addEventListener('paste', paste); addEventListener('keydown', key);
    return () => { removeEventListener('paste', paste); removeEventListener('keydown', key); };
  });

  const applyCodex = (r, project) => {
    const ids = [], map = {}, now = Date.now(), made = [], known = new Set(cards.map((c) => c.id));
    const b = cards.length && bbox(cards), ox = b ? b.x1 + 240 : 0, oy = b ? b.y0 : 0;
    const mx = Math.min(0, ...r.cards.map((c) => c.x)), my = Math.min(0, ...r.cards.map((c) => c.y));
    r.cards.forEach((c, i) => {
      const type = W[c.type] ? c.type : 'note';
      const it = save({ id: uid(), kind: 'bcard', board: id, cat: board.cat, type, x: Math.round(ox + c.x - mx), y: Math.round(oy + c.y - my), w: W[type], rot: type === 'label' ? 0 : rot(), color: PAPER[c.color] ? c.color : 'yellow', title: c.title, text: c.text, url: c.url, z: now + i, created: now, ai: true });
      map[c.key] = it.id; ids.push(it.id); made.push(it);
    });
    let nl = 0;
    for (const l of r.links) {
      const a = map[l.from] || (known.has(l.from) && l.from), z = map[l.to] || (known.has(l.to) && l.to);
      if (!a || !z || a === z) continue;
      ids.push(save({ id: uid(), kind: 'blink', board: id, cat: board.cat, a, b: z, color: INK[l.color] ? l.color : 'red', label: l.label || '', created: now }).id); nl++;
    }
    const proj = projects.find((p) => base(p.path) === project);
    for (const t of r.tasks) ids.push(save({ id: uid(), kind: 'task', title: t.title, due: t.due || null, done: false, cat: board.cat, project: proj?.id || null, created: now }).id);
    for (const n of r.notes) ids.push(save({ id: uid(), kind: 'note', title: n.title, body: n.body, cat: board.cat, created: now }).id);
    if (made.length) setTimeout(() => fit([...cards, ...made]), 60);
    const n = (k, one, many) => k && `${k} ${k === 1 ? one : many}`;
    return { ids, text: [n(made.length, 'bilețel', 'bilețele'), n(nl, 'sfoară', 'sfori'), n(r.tasks.length, 'sarcină', 'sarcini'), n(r.notes.length, 'notiță', 'notițe')].filter(Boolean).join(', ') };
  };

  const v = view, selCard = sel?.card && byId[sel.card], selLink = sel?.link && links.find((l) => l.id === sel.link);
  const counts = links.reduce((m, l) => ((m[l.color] = (m[l.color] || 0) + 1), m), {});
  const cork = { backgroundPosition: `${v.x}px ${v.y}px, ${v.x * 0.5}px ${v.y * 0.5}px, 0 0`, backgroundSize: `${260 * v.k}px ${260 * v.k}px, ${900 * v.k}px ${900 * v.k}px, auto` };
  const scr = (p) => ({ x: Math.min(Math.max(v.x + p.x * v.k, Math.min(192, innerWidth / 2)), innerWidth - Math.min(192, innerWidth / 2)), y: v.y + p.y * v.k });
  return (
    <div className={'wall' + (wire ? ' wiring' : '')} ref={ref} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); addPhotos([...e.dataTransfer.files], toWorld(e.clientX, e.clientY)); }}>
      <div className="cork" style={cork} />
      <div className="world" style={{ transform: `translate(${v.x}px,${v.y}px) scale(${v.k})` }}>
        <div className="layer">{cards.map((c) => <Card key={c.id} c={byId[c.id]} sel={sel?.card === c.id} editing={editing === c.id} lifted={drag?.id === c.id} onDone={() => setEditing(null)} />)}</div>
        <svg className="strings" width="1" height="1">
          {links.map((l) => {
            const a = byId[l.a], b = byId[l.b];
            if (!a || !b || hidden.has(l.color)) return null;
            const d = curve(pinOf(a), pinOf(b));
            return <g key={l.id} className={'str' + (sel?.link === l.id ? ' on' : '')} data-link={l.id}><path className="str-shadow" d={d} /><path className="str-line" d={d} stroke={INK[l.color] || INK.red} /><path className="str-hit" d={d} /></g>;
          })}
          {wire && <path className="str-line wire" d={curve(pinOf(byId[wire.from]), wire.over && byId[wire.over] ? pinOf(byId[wire.over]) : wire)} stroke={INK[ink]} />}
        </svg>
        <div className="layer">
          {links.map((l) => { const a = byId[l.a], b = byId[l.b]; if (!l.label || !a || !b || hidden.has(l.color)) return null; const m = mid(pinOf(a), pinOf(b)); return <span key={l.id} className="str-tag" data-link={l.id} style={{ left: m.x, top: m.y, '--ink': INK[l.color] }}>{l.label}</span>; })}
          {cards.map((c) => { const p = pinOf(byId[c.id]); return <i key={c.id} className={'pin' + (wire?.over === c.id ? ' hot' : '')} data-pin={c.id} style={{ left: p.x, top: p.y }} title="Trage de pioneză ca să legi cu o sfoară" />; })}
        </div>
      </div>

      <header className="wall-ui wall-top">
        <button className="wbtn" onClick={onClose} aria-label="Înapoi la table"><Icon n="left" /></button>
        <input className="wall-title" value={board.title} onChange={(e) => up({ title: e.target.value })} aria-label="Numele tablei" />
        <span className="grow" />
        <button className={'wbtn' + (panel === 'legend' ? ' on' : '')} onClick={() => setPanel(panel === 'legend' ? null : 'legend')}><Icon n="string" /><span className="hide-sm">Legendă</span></button>
        <button className="wbtn" onClick={delBoard} aria-label="Șterge tabla"><Icon n="trash" /></button>
      </header>

      {!cards.length && !panel && <div className="wall-ui wall-hint"><b>Tabla e goală</b><span>Pune un bilețel, o poză sau un link de jos, lipește ceva cu Ctrl+V, sau cere-i lui Codex să-ți facă tabla.</span></div>}

      {selCard && !drag && !editing && (() => { const p = scr({ x: selCard.x + (selCard.w || W[selCard.type]) / 2, y: selCard.y }); return (
        <div className="wall-ui pop" style={{ left: p.x, top: Math.max(130, p.y) }}>
          {selCard.type === 'note' && Object.entries(PAPER).map(([k, c]) => <button key={k} className={'sw paper' + (selCard.color === k ? ' on' : '')} style={{ '--c': c }} onClick={() => save({ ...selCard, color: k })} aria-label={'Hârtie ' + k} />)}
          <button className="pbtn" onClick={() => edit(selCard.id)}><Icon n="edit" size={16} />Scrie</button>
          {selCard.type !== 'photo' && <button className="pbtn" onClick={() => toTask(selCard)} disabled={selCard.task}><Icon n="tasks" size={16} />{selCard.task ? 'E sarcină' : 'Sarcină'}</button>}
          <button className="pbtn danger" onClick={() => removeCard(selCard.id)} aria-label="Șterge"><Icon n="trash" size={16} /></button>
        </div>
      ); })()}

      {selLink && byId[selLink.a] && byId[selLink.b] && (() => { const p = scr(mid(pinOf(byId[selLink.a]), pinOf(byId[selLink.b]))); return (
        <div className="wall-ui pop" style={{ left: p.x, top: Math.max(130, p.y - 20) }}>
          {legend.map((l) => <button key={l.c} className={'sw' + (selLink.color === l.c ? ' on' : '')} style={{ '--c': INK[l.c] }} onClick={() => save({ ...selLink, color: l.c })} title={l.label} aria-label={l.label} />)}
          <input className="pop-in" value={selLink.label || ''} onChange={(e) => save({ ...selLink, label: e.target.value })} placeholder="Etichetă" aria-label="Eticheta sforii" />
          <button className="pbtn danger" onClick={() => { remove(selLink.id); setSel(null); }} aria-label="Taie sfoara"><Icon n="trash" size={16} /></button>
        </div>
      ); })()}

      {panel === 'legend' && (
        <aside className="wall-ui side-panel legend">
          <div className="sp-head"><h3>Legendă</h3><button className="icon-btn" onClick={() => setPanel(null)} aria-label="Închide"><Icon n="x" size={18} /></button></div>
          <p className="muted small">Atinge o culoare ca să tragi sfori cu ea. Ochiul ascunde sforile de culoarea aceea.</p>
          {legend.map((l, i) => (
            <div key={l.c} className={'leg-row' + (ink === l.c ? ' on' : '') + (l.hidden ? ' off' : '')}>
              <button className="sw big" style={{ '--c': INK[l.c] }} onClick={() => setInk(l.c)} aria-label={'Sfoară: ' + l.label} />
              <input value={l.label} onChange={(e) => setLeg(i, { label: e.target.value })} onFocus={() => setInk(l.c)} aria-label="Ce înseamnă culoarea" />
              <span className="muted small">{counts[l.c] || 0}</span>
              <button className="icon-btn" onClick={() => setLeg(i, { hidden: !l.hidden })} aria-label={l.hidden ? 'Arată' : 'Ascunde'}><Icon n={l.hidden ? 'eyeoff' : 'eye'} size={17} /></button>
            </div>
          ))}
          {Object.keys(INK).some((c) => !legend.some((l) => l.c === c)) && <button className="btn ghost" onClick={() => up({ legend: [...legend, { c: Object.keys(INK).find((c) => !legend.some((l) => l.c === c)), label: 'Sens nou', hidden: false }] })}><Icon n="plus" size={16} />Culoare</button>}
        </aside>
      )}
      {panel === 'codex' && <CodexPanel board={board} cards={cards} links={links} legend={legend} projects={projects} onApply={applyCodex} onClose={() => setPanel(null)} />}

      <nav className="wall-ui dock">
        <button onClick={() => newCard('note')}><Icon n="notes" /><span>Bilețel</span></button>
        <button onClick={() => fileRef.current.click()}><Icon n="image" /><span>Poză</span></button>
        <button onClick={() => newCard('link')}><Icon n="link" /><span>Link</span></button>
        <button onClick={() => newCard('label')}><Icon n="label" /><span>Titlu</span></button>
        <i className="dock-sep" />
        <button onClick={() => setPanel(panel === 'legend' ? null : 'legend')} title={legend.find((l) => l.c === ink)?.label}><span className="ink-dot" style={{ '--c': INK[ink] }} /><span>Sfoară</span></button>
        <button className={'codex-btn' + (panel === 'codex' ? ' on' : '')} onClick={() => setPanel(panel === 'codex' ? null : 'codex')}><Icon n="spark" /><span>Codex</span></button>
        <button onClick={() => fit()}><Icon n="fit" /><span>Tot</span></button>
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addPhotos([...e.target.files]); e.target.value = ''; }} />
      </nav>
    </div>
  );
}

function Card({ c, sel, editing, lifted, onDone }) {
  const up = (p) => save({ ...c, ...p });
  const cls = 'bcard t-' + c.type + (sel ? ' sel' : '') + (lifted ? ' lifted' : '') + (editing ? ' editing' : '') + (c.ai ? ' ai' : '');
  const style = { left: c.x, top: c.y, width: c.w || W[c.type], '--rot': (c.rot || 0) + 'deg', '--paper': PAPER[c.color] || PAPER.yellow };
  const blur = (e) => !e.currentTarget.contains(e.relatedTarget) && onDone();
  const rows = (t) => Math.max(3, (t || '').split('\n').length + 1);
  let body;
  if (c.type === 'photo') body = <><span className="ph"><img src={c.img} alt={c.title || 'Poză'} draggable="false" /></span>{editing ? <input autoFocus className="cap" value={c.title} onChange={(e) => up({ title: e.target.value })} placeholder="Ce e în poză?" /> : <span className="cap">{c.title}</span>}</>;
  else if (c.type === 'label') body = editing ? <input autoFocus value={c.title} onChange={(e) => up({ title: e.target.value })} placeholder="TITLU" /> : <span>{c.title || 'Titlu'}</span>;
  else if (c.type === 'link') body = editing
    ? <><input autoFocus value={c.url} onChange={(e) => up({ url: e.target.value })} placeholder="https://…" inputMode="url" /><input value={c.title} onChange={(e) => up({ title: e.target.value })} placeholder="Titlu" /><textarea rows={rows(c.text)} value={c.text} onChange={(e) => up({ text: e.target.value })} placeholder="De ce contează" /></>
    : <><span className="host">{c.url ? host(c.url) : 'link'}</span><h4>{c.title || (c.url ? host(c.url) : 'Link nou')}</h4>{c.text && <p>{c.text}</p>}{/^https?:/.test(c.url) && <a href={c.url} target="_blank" rel="noreferrer">Deschide ↗</a>}</>;
  else body = editing
    ? <><input autoFocus value={c.title} onChange={(e) => up({ title: e.target.value })} placeholder="Titlu" /><textarea rows={rows(c.text)} value={c.text} onChange={(e) => up({ text: e.target.value })} placeholder="Scrie aici…" /></>
    : <>{c.title && <h4>{c.title}</h4>}{c.text ? <p>{c.text}</p> : !c.title && <p className="faint">Atinge de două ori ca să scrii</p>}</>;
  return <div className={cls} style={style} data-card={c.id} onBlur={editing ? blur : undefined}>{body}{c.task && <span className="stamp">sarcină</span>}</div>;
}

function CodexPanel({ board, cards, links, legend, projects, onApply, onClose }) {
  const [prompt, setPrompt] = useState('');
  const [project, setProject] = useState(board.project || '');
  const [job, setJob] = useState(null);
  const [last, setLast] = useState(null);
  const apply = useRef(onApply); apply.current = onApply;
  const done = useRef(new Set());
  const repos = projects.filter((p) => p.path).sort((a, b) => a.title.localeCompare(b.title));
  useEffect(() => {
    if (job?.status !== 'running' || !job.id) return;
    const t = setInterval(async () => {
      try {
        const j = await codexGet(job.id);
        if (j.status === 'done' && !done.current.has(j.id)) { done.current.add(j.id); setLast({ ...apply.current(j.result, project), reply: j.result.reply }); }
        setJob(j);
      } catch (e) { setJob((x) => ({ ...x, status: 'error', error: e.message })); }
    }, 1500);
    return () => clearInterval(t);
  }, [job?.id, job?.status]);
  const run = async (p = prompt, needsProject) => {
    if (!p.trim()) return;
    if (needsProject && !project) return setJob({ status: 'error', error: 'Alege întâi proiectul de mai sus.', log: [] });
    setLast(null);
    if (project !== (board.project || '')) save({ ...board, project });
    const ctx = { title: board.title, cards: cards.map((c) => ({ id: c.id, type: c.type, title: c.title || '', text: (c.text || '').slice(0, 400), url: c.url || '', x: c.x, y: c.y })), links: links.map((l) => ({ from: l.a, to: l.b, color: l.color, label: l.label || '' })) };
    try { const { id } = await codexStart({ prompt: p, board: ctx, legend: legend.map((l) => ({ c: l.c, label: l.label })), project }); setJob({ id, status: 'running', log: ['Trimit la Codex…'] }); }
    catch (e) { setJob({ status: 'error', error: e.message, log: [] }); }
  };
  const running = job?.status === 'running';
  return (
    <aside className="wall-ui side-panel codex">
      <div className="sp-head"><h3><Icon n="spark" size={18} />Codex</h3><button className="icon-btn" onClick={onClose} aria-label="Închide"><Icon n="x" size={18} /></button></div>
      <label className="field-sm"><span>Proiect (îl citește, nu-l schimbă)</span>
        <select value={project} onChange={(e) => setProject(e.target.value)}><option value="">Fără proiect</option>{repos.map((p) => <option key={p.id} value={base(p.path)}>{p.title}</option>)}</select>
      </label>
      <div className="chips wrap">{SUGGEST.map(([l, p, np]) => <button key={l} className="chip" disabled={running} onClick={() => { setPrompt(p); run(p, np); }}>{l}</button>)}</div>
      <form onSubmit={(e) => { e.preventDefault(); run(); }} className="codex-form">
        <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Ce să facă? De ex.: sparge lansarea aplicației în pași și leagă ce depinde de ce" aria-label="Cerere pentru Codex" onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && run()} />
        {running ? <button type="button" className="btn ghost" onClick={() => { codexStop(job.id).catch(() => {}); setJob(null); }}>Oprește</button>
          : <button className="btn primary" disabled={!prompt.trim()}><Icon n="spark" size={16} />Pornește</button>}
      </form>
      {job && (
        <ol className={'codex-log' + (running ? ' live' : '')}>
          {job.log?.map((l, i) => <li key={i}>{l}</li>)}
          {job.status === 'error' && <li className="late">{job.error}</li>}
        </ol>
      )}
      {last && (
        <div className="codex-done">
          <p>{last.reply}</p>
          {last.text && <p className="muted small">Am pus: {last.text}.</p>}
          {last.ids.length > 0 && <button className="btn ghost" onClick={() => { last.ids.forEach(remove); setLast(null); }}>Anulează</button>}
        </div>
      )}
    </aside>
  );
}
