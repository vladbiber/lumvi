import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, save, remove, uid, addClipText, addClipImage, delClip, shareClip, clipUrl, gEvents, gAdd, gDel, getState } from './store.js';
import { today, addDays, fmtDue, fmtDay, ago, left, parseQuick, MONTHS } from './util.js';
import { Icon, Sheet, Where, Empty, Check } from './ui.jsx';

const live = (items, kind) => Object.values(items).filter((i) => i.kind === kind && !i.deleted);
export const useKind = (kind) => { const items = useStore((s) => s.items); return useMemo(() => live(items, kind), [items, kind]); };
export const useCats = () => useKind('cat').sort((a, b) => (a.order ?? 9) - (b.order ?? 9));
export const defaultCat = (cats) => cats.find((c) => c.where === 'cloud' && !c.shared) || cats[0];

// ---------- quick add ----------
export function QuickAdd({ kind: k0 = 'task', project, day, placeholder }) {
  const [kind, setKind] = useState(k0);
  const [text, setText] = useState('');
  const cats = useCats();
  const submit = (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    const cat = defaultCat(cats)?.id;
    if (kind === 'task') {
      const q = parseQuick(text);
      save({ id: uid(), kind: 'task', title: q.title || text.trim(), due: q.due || day || null, done: false, cat, project: project || null, created: Date.now() });
    } else save({ id: uid(), kind: 'note', title: '', body: text.trim(), cat, created: Date.now() });
    setText('');
  };
  return (
    <form className="quick" onSubmit={submit}>
      {!project && !day && (
        <div className="seg" role="tablist">
          <button type="button" role="tab" aria-selected={kind === 'task'} className={kind === 'task' ? 'on' : ''} onClick={() => setKind('task')}>Sarcină</button>
          <button type="button" role="tab" aria-selected={kind === 'note'} className={kind === 'note' ? 'on' : ''} onClick={() => setKind('note')}>Notiță</button>
        </div>
      )}
      <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Adaugă"
        placeholder={placeholder || (kind === 'task' ? 'Ce ai de făcut? ex: sun la bancă mâine 14:30' : 'Scrie o notiță…')} />
      <button className="btn primary round" aria-label="Adaugă"><Icon n="plus" /></button>
    </form>
  );
}

// ---------- category / place picker ----------
function CatPicker({ value, onChange }) {
  const cats = useCats();
  return (
    <div className="chips">
      {cats.map((c) => (
        <button key={c.id} className={'chip' + (value === c.id ? ' on' : '')} onClick={() => onChange(c.id)}>
          <span>{c.emoji}</span>{c.title}<Where it={c} small />
        </button>
      ))}
    </div>
  );
}

// ---------- editors ----------
export function Editor({ id, onClose }) {
  const it = useStore((s) => s.items[id]);
  const projects = useKind('project');
  if (!it) return null;
  const up = (patch) => save({ ...it, ...patch });
  const del = () => { remove(id); onClose(); };
  return (
    <Sheet open onClose={onClose} title={it.kind === 'task' ? 'Sarcină' : 'Notiță'}>
      <div className={'editor' + (it.kind === 'note' ? ' ed-note' : '')}>
        {it.kind === 'task' ? (
          <div className="ed-title-row"><Check done={it.done} onChange={(done) => up({ done })} label="Gata" />
            <input className="ed-title" value={it.title || ''} onChange={(e) => up({ title: e.target.value })} placeholder="Titlu" autoFocus /></div>
        ) : <input className="ed-title" value={it.title || ''} onChange={(e) => up({ title: e.target.value })} placeholder="Titlu (opțional)" />}
        <textarea className="ed-body" value={it.body || ''} onChange={(e) => up({ body: e.target.value })} placeholder={it.kind === 'task' ? 'Detalii…' : 'Scrie…'} autoFocus={it.kind === 'note'} rows={it.kind === 'note' ? 10 : 3} />
        {it.kind === 'task' && (
          <div className="field">
            <label>Când</label>
            <div className="chips">
              {[['Azi', today()], ['Mâine', addDays(today(), 1)], ['Săpt. viitoare', addDays(today(), 7)]].map(([l, d]) => (
                <button key={l} className={'chip' + (it.due?.slice(0, 10) === d ? ' on' : '')} onClick={() => up({ due: d + (it.due?.slice(10) || '') })}>{l}</button>
              ))}
              <input type="date" className="chip-input" value={it.due?.slice(0, 10) || ''} onChange={(e) => up({ due: e.target.value ? e.target.value + (it.due?.slice(10) || '') : null })} aria-label="Data" />
              <input type="time" className="chip-input" value={it.due?.slice(11, 16) || ''} disabled={!it.due} onChange={(e) => up({ due: it.due.slice(0, 10) + (e.target.value ? 'T' + e.target.value : '') })} aria-label="Ora" />
              {it.due && <button className="chip ghost" onClick={() => up({ due: null })}>Fără dată</button>}
            </div>
          </div>
        )}
        {it.kind === 'task' && projects.length > 0 && (
          <div className="field"><label>Proiect</label>
            <select value={it.project || ''} onChange={(e) => up({ project: e.target.value || null })}>
              <option value="">— niciunul —</option>
              {projects.sort((a, b) => a.title.localeCompare(b.title)).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select></div>
        )}
        <div className="field"><label>Unde se păstrează</label><CatPicker value={it.cat} onChange={(cat) => up({ cat })} /></div>
        <div className="ed-foot">
          {it.kind === 'note' && <button className={'btn ghost' + (it.pinned ? ' on' : '')} onClick={() => up({ pinned: !it.pinned })}><Icon n="pin" size={18} />{it.pinned ? 'Fixată' : 'Fixează'}</button>}
          <span className="muted small">{it.where === 'cloud' ? (getState().outbox.includes(id) ? 'Se trimite…' : 'Salvat pe server') : 'Salvat pe dispozitiv'}</span>
          <button className="btn danger ghost" onClick={del}><Icon n="trash" size={18} />Șterge</button>
        </div>
      </div>
    </Sheet>
  );
}

// ---------- task row ----------
function TaskRow({ t, open, projects }) {
  const p = t.project && projects[t.project];
  const late = t.due && !t.done && t.due.slice(0, 10) < today();
  return (
    <div className={'task' + (t.done ? ' done' : '')} onClick={() => open(t.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && open(t.id)}>
      <Check done={t.done} onChange={(done) => save({ ...t, done })} label={t.done ? 'Marchează nefăcut' : 'Marchează făcut'} />
      <div className="task-main">
        <div className="task-title">{t.title || 'Fără titlu'}</div>
        <div className="task-meta">
          {t.due && <span className={late ? 'late' : ''}>{fmtDue(t.due)}</span>}
          {p && <span className="tag">{p.title}</span>}
          {t.body && <span className="muted">{t.body.slice(0, 60)}</span>}
        </div>
      </div>
      <Where it={t} small />
    </div>
  );
}
const useProjMap = () => { const ps = useKind('project'); return useMemo(() => Object.fromEntries(ps.map((p) => [p.id, p])), [ps]); };

function TaskList({ tasks, open, emptyText }) {
  const projects = useProjMap();
  if (!tasks.length) return emptyText ? <p className="muted pad">{emptyText}</p> : null;
  return <div className="list">{tasks.map((t) => <TaskRow key={t.id} t={t} open={open} projects={projects} />)}</div>;
}
const byDue = (a, b) => (a.due || '9').localeCompare(b.due || '9') || (a.created || 0) - (b.created || 0);

// ---------- Today ----------
export function Today({ open, go }) {
  const tasks = useKind('task'), notes = useKind('note'), projects = useKind('project');
  const clips = useStore((s) => s.clips);
  const name = useStore((s) => s.profile?.name);
  const t0 = today();
  const late = tasks.filter((t) => !t.done && t.due && t.due.slice(0, 10) < t0).sort(byDue);
  const now = tasks.filter((t) => !t.done && t.due?.slice(0, 10) === t0).sort(byDue);
  const soon = tasks.filter((t) => !t.done && t.due && t.due.slice(0, 10) > t0 && t.due.slice(0, 10) <= addDays(t0, 7)).sort(byDue);
  const pinned = notes.filter((n) => n.pinned);
  const active = projects.filter((p) => p.status === 'activ').sort((a, b) => (b.git?.date || '').localeCompare(a.git?.date || '')).slice(0, 4);
  const h = new Date().getHours();
  return (
    <div className="view">
      <header className="hero">
        <p className="eyebrow">{fmtDay(t0)} · {new Date().toLocaleDateString('ro-RO', { day: 'numeric', month: 'long' })}</p>
        <h1>{h < 12 ? 'Bună dimineața' : h < 18 ? 'Bună ziua' : 'Bună seara'}, {name}.</h1>
        <p className="sub">{now.length + late.length ? `Ai ${now.length + late.length} ${now.length + late.length === 1 ? 'lucru' : 'lucruri'} de făcut azi.` : 'Nimic programat azi. Liniște.'}</p>
      </header>
      <QuickAdd />
      <div className="grid2">
        <section className="card">
          <h3 className="card-h">Azi</h3>
          {late.length > 0 && <><p className="label late">Întârziate</p><TaskList tasks={late} open={open} /></>}
          <TaskList tasks={now} open={open} emptyText={late.length ? '' : 'Gata pe azi.'} />
          {soon.length > 0 && <><p className="label">Următoarele 7 zile</p><TaskList tasks={soon} open={open} /></>}
        </section>
        <div className="stack">
          {pinned.length > 0 && <section className="card"><h3 className="card-h">Notițe fixate</h3>
            <div className="mini-notes">{pinned.map((n) => <button key={n.id} className="mini-note" onClick={() => open(n.id)}><b>{n.title || n.body?.split('\n')[0]}</b>{n.title && <span>{n.body?.slice(0, 90)}</span>}</button>)}</div></section>}
          {active.length > 0 && <section className="card"><h3 className="card-h link" onClick={() => go('proj')}>Proiecte active <Icon n="right" size={16} /></h3>
            {active.map((p) => <button key={p.id} className="mini-proj" onClick={() => go('proj', p.id)}><span>{p.title}</span>{p.progress != null ? <Bar v={p.progress} /> : <span />}<span className="muted small">{ago(p.git?.date)}</span></button>)}</section>}
          <section className="card clip-teaser" onClick={() => go('clip')}><Icon n="clip" /><div><b>Clipboard</b><span className="muted small">{clips.length ? `${clips.length} ${clips.length === 1 ? 'element' : 'elemente'}, se șterg singure` : 'Lipește aici poze și text, dispar după 2 ore'}</span></div><Icon n="right" size={16} /></section>
        </div>
      </div>
    </div>
  );
}

// ---------- Notes ----------
export function Notes({ open }) {
  const notes = useKind('note');
  const cats = useCats();
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const list = notes.filter((n) => (!cat || n.cat === cat) && (!q || (n.title + ' ' + n.body).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updated - a.updated);
  const add = () => open(save({ id: uid(), kind: 'note', title: '', body: '', cat: cat || defaultCat(cats)?.id, created: Date.now() }).id);
  return (
    <div className="view">
      <header className="view-head"><h1>Notițe</h1><button className="btn primary" onClick={add}><Icon n="plus" size={18} />Notiță nouă</button></header>
      <div className="toolbar">
        <label className="search"><Icon n="search" size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Caută" aria-label="Caută în notițe" /></label>
        <div className="chips scroll">
          <button className={'chip' + (!cat ? ' on' : '')} onClick={() => setCat('')}>Toate</button>
          {cats.map((c) => <button key={c.id} className={'chip' + (cat === c.id ? ' on' : '')} onClick={() => setCat(c.id)}>{c.emoji} {c.title}</button>)}
        </div>
      </div>
      {list.length ? (
        <div className="masonry">
          {list.map((n) => (
            <button key={n.id} className={'note' + (n.pinned ? ' pinned' : '')} onClick={() => open(n.id)}>
              {n.title && <h4>{n.title}</h4>}
              <p>{(n.body || '').slice(0, 400) || <span className="muted">Goală</span>}</p>
              <footer><span className="muted small">{ago(new Date(n.updated).toISOString())}</span>{n.pinned && <Icon n="pin" size={14} />}<Where it={n} small /></footer>
            </button>
          ))}
        </div>
      ) : <Empty icon="notes" title="Nicio notiță aici" text="Apasă „Notiță nouă” sau scrie una de pe ecranul Azi." />}
    </div>
  );
}

// ---------- Tasks ----------
export function Tasks({ open }) {
  const tasks = useKind('task');
  const [showDone, setShowDone] = useState(false);
  const t0 = today(), t1 = addDays(t0, 1);
  const todo = tasks.filter((t) => !t.done).sort(byDue);
  const groups = [
    ['Întârziate', todo.filter((t) => t.due && t.due.slice(0, 10) < t0), 'late'],
    ['Azi', todo.filter((t) => t.due?.slice(0, 10) === t0)],
    ['Mâine', todo.filter((t) => t.due?.slice(0, 10) === t1)],
    ['Mai târziu', todo.filter((t) => t.due && t.due.slice(0, 10) > t1)],
    ['Fără dată', todo.filter((t) => !t.due)],
  ];
  const done = tasks.filter((t) => t.done).sort((a, b) => b.updated - a.updated);
  return (
    <div className="view">
      <header className="view-head"><h1>Sarcini</h1><span className="count">{todo.length}</span></header>
      <QuickAdd kind="task" />
      {todo.length === 0 && <Empty icon="tasks" title="Totul e făcut" text="Scrie mai sus ce ai de făcut. Poți pune „mâine 10:00” la final." />}
      {groups.map(([title, list, cls]) => list.length > 0 && (
        <section key={title} className="group"><p className={'label ' + (cls || '')}>{title} <span>{list.length}</span></p><TaskList tasks={list} open={open} /></section>
      ))}
      {done.length > 0 && <section className="group"><button className="label btnlike" onClick={() => setShowDone(!showDone)}>Făcute <span>{done.length}</span> <Icon n={showDone ? 'left' : 'right'} size={14} /></button>{showDone && <TaskList tasks={done.slice(0, 50)} open={open} />}</section>}
    </div>
  );
}

// ---------- Calendar ----------
export function Calendar({ open }) {
  const tasks = useKind('task');
  const google = useStore((s) => s.google), online = useStore((s) => s.online);
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [sel, setSel] = useState(today());
  const [events, setEvents] = useState([]);
  const [err, setErr] = useState('');
  const [newEv, setNewEv] = useState('');
  const first = new Date(month + '-01T12:00:00');
  const start = addDays(month + '-01', -((first.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const load = () => {
    if (!google || !online) return setEvents([]);
    gEvents(new Date(start + 'T00:00:00').toISOString(), new Date(addDays(start, 42) + 'T00:00:00').toISOString())
      .then((e) => { setEvents(e); setErr(''); }).catch((e) => setErr(e.message));
  };
  useEffect(load, [month, google, online]);
  const byDay = useMemo(() => {
    const m = {};
    for (const t of tasks) if (t.due) (m[t.due.slice(0, 10)] ||= []).push({ ...t, type: 'task' });
    for (const e of events) (m[e.due.slice(0, 10)] ||= []).push({ ...e, type: 'ev' });
    for (const k in m) m[k].sort((a, b) => (a.due || '').localeCompare(b.due || ''));
    return m;
  }, [tasks, events]);
  const shift = (n) => { const d = new Date(month + '-01T12:00:00'); d.setMonth(d.getMonth() + n); setMonth(today(d).slice(0, 7)); };
  const dayList = byDay[sel] || [];
  const projects = useProjMap();
  const addEv = async (e) => {
    e.preventDefault();
    const q = parseQuick(newEv);
    if (!q.title) return;
    await gAdd(q.title, sel + (q.due?.includes('T') ? q.due.slice(10) : '')).catch((x) => setErr(x.message));
    setNewEv(''); load();
  };
  return (
    <div className="view">
      <header className="view-head"><h1>{MONTHS[first.getMonth()]} <span className="muted">{first.getFullYear()}</span></h1>
        <div className="row"><button className="icon-btn" onClick={() => shift(-1)} aria-label="Luna trecută"><Icon n="left" /></button>
          <button className="btn ghost" onClick={() => { setMonth(today().slice(0, 7)); setSel(today()); }}>Azi</button>
          <button className="icon-btn" onClick={() => shift(1)} aria-label="Luna viitoare"><Icon n="right" /></button></div></header>
      {!google && <p className="hint"><Icon n="google" size={18} />Google Calendar nu e conectat pe acest profil. Îl conectezi din Setări, în aplicația de pe Linux.</p>}
      {err && <p className="hint late">{err}</p>}
      <div className="cal-wrap">
        <div className="cal">
          {['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d, i) => <div key={i} className="cal-dow">{d}</div>)}
          {days.map((d) => {
            const l = byDay[d] || [];
            return (
              <button key={d} className={'cal-day' + (d.slice(0, 7) !== month ? ' out' : '') + (d === today() ? ' now' : '') + (d === sel ? ' sel' : '')} onClick={() => setSel(d)} aria-label={fmtDay(d) + `, ${l.length} elemente`}>
                <span className="cal-n">{+d.slice(8)}</span>
                <span className="cal-items">{l.slice(0, 3).map((x) => <span key={x.id} className={'cal-pill t-' + x.type + (x.done ? ' done' : '')}>{x.title}</span>)}{l.length > 3 && <span className="cal-more">+{l.length - 3}</span>}</span>
                <span className="cal-dots">{l.slice(0, 4).map((x) => <i key={x.id} className={'t-' + x.type} />)}</span>
              </button>
            );
          })}
        </div>
        <section className="card agenda">
          <h3 className="card-h">{fmtDay(sel)} <span className="muted small">{new Date(sel + 'T12:00:00').toLocaleDateString('ro-RO', { day: 'numeric', month: 'long' })}</span></h3>
          {dayList.length === 0 && <p className="muted">Nimic în ziua asta.</p>}
          <div className="list">
            {dayList.map((x) => x.type === 'task' ? <TaskRow key={x.id} t={x} open={open} projects={projects} /> : (
              <div key={x.id} className="task ev"><span className="ev-bar" /><div className="task-main"><div className="task-title">{x.title}</div><div className="task-meta"><span>{x.allDay ? 'Toată ziua' : x.due.slice(11, 16)}</span><span className="muted">Google</span></div></div>
                <button className="icon-btn" aria-label="Șterge evenimentul" onClick={async () => { if (confirm('Ștergi evenimentul din Google Calendar?')) { await gDel(x.id).catch((e) => setErr(e.message)); load(); } }}><Icon n="trash" size={16} /></button></div>
            ))}
          </div>
          <QuickAdd kind="task" day={sel} placeholder="Sarcină nouă în ziua asta" />
          {google && <form className="quick" onSubmit={addEv}><input value={newEv} onChange={(e) => setNewEv(e.target.value)} placeholder="Eveniment Google, ex: dentist 15:00" aria-label="Eveniment nou" /><button className="btn round lime" aria-label="Adaugă eveniment"><Icon n="plus" /></button></form>}
        </section>
      </div>
    </div>
  );
}

// ---------- Projects ----------
const STATUS = { activ: 'Activ', pauza: 'Pe pauză', idee: 'Idee', gata: 'Gata' };
export const TAGS = ['Site-uri', 'WM', 'Linux', 'AI', 'Monitorizabil', 'Open source', 'Test'];
const allTags = (projects) => [...new Set([...TAGS, ...projects.flatMap((p) => p.tags || [])])];
export const Bar = ({ v = 0 }) => <span className="bar" role="progressbar" aria-valuenow={v} aria-valuemin="0" aria-valuemax="100"><i style={{ width: (v || 0) + '%' }} /></span>;

export function Projects({ open, focus, setFocus }) {
  const projects = useKind('project'), tasks = useKind('task');
  const [st, setSt] = useState('activ');
  const [q, setQ] = useState('');
  const [tags, setTags] = useState([]);
  const [any, setAny] = useState(false);
  const toggle = (t) => setTags((x) => x.includes(t) ? x.filter((y) => y !== t) : [...x, t]);
  const hasTags = (p) => !tags.length || (any ? tags.some((t) => p.tags?.includes(t)) : tags.every((t) => p.tags?.includes(t)));
  const list = projects.filter((p) => (!st || p.status === st) && hasTags(p) && (!q || (p.title + ' ' + (p.body || '') + ' ' + (p.category || '') + ' ' + (p.tags || []).join(' ')).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (b.git?.date || '').localeCompare(a.git?.date || ''));
  const openTasks = (id) => tasks.filter((t) => t.project === id && !t.done).length;
  const add = () => setFocus(save({ id: uid(), kind: 'project', title: 'Proiect nou', status: 'activ', progress: 0, created: Date.now() }).id);
  return (
    <div className="view">
      <header className="view-head"><h1>Proiecte</h1><button className="btn primary" onClick={add}><Icon n="plus" size={18} />Proiect</button></header>
      <div className="toolbar">
        <label className="search"><Icon n="search" size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Caută" aria-label="Caută proiecte" /></label>
        <div className="chips scroll">
          {[['', 'Toate'], ...Object.entries(STATUS)].map(([k, l]) => <button key={k} className={'chip' + (st === k ? ' on' : '')} onClick={() => setSt(k)}>{l} <span className="muted">{projects.filter((p) => !k || p.status === k).length}</span></button>)}
        </div>
      </div>
      <div className="chips scroll tag-filter">
        {allTags(projects).map((t) => <button key={t} className={'chip tagc' + (tags.includes(t) ? ' on' : '')} aria-pressed={tags.includes(t)} onClick={() => toggle(t)}>#{t} <span className="muted">{projects.filter((p) => p.tags?.includes(t)).length}</span></button>)}
        {tags.length > 1 && <button className="chip ghost" onClick={() => setAny(!any)} title="Cum se combină etichetele">{any ? 'oricare' : 'toate'}</button>}
        {tags.length > 0 && <button className="chip ghost" onClick={() => setTags([])}><Icon n="x" size={14} />Fără filtre</button>}
      </div>
      {tags.length > 0 && <p className="muted small">{list.length} {list.length === 1 ? 'proiect' : 'proiecte'} {tags.length > 1 ? (any ? 'cu oricare dintre' : 'cu toate') + ' etichetele' : 'cu eticheta'} {tags.map((t) => '#' + t).join(any ? ' sau ' : ' + ')}</p>}
      {list.length ? <div className="proj-grid">{list.map((p) => (
        <button key={p.id} className="proj" onClick={() => setFocus(p.id)}>
          <div className="proj-top"><h4>{p.title}</h4><span className={'status s-' + p.status}>{STATUS[p.status]}</span></div>
          {p.category && <p className="eyebrow">{p.category}</p>}
          <p className="proj-desc">{p.body}</p>
          {p.tags?.length > 0 && <div className="proj-tags">{p.tags.map((t) => <span key={t} className="tag">#{t}</span>)}</div>}
          {p.progress != null && <div className="proj-bar"><Bar v={p.progress} /><span className="small">{p.progress}%</span></div>}
          <footer>
            {p.git ? <span className="small muted"><Icon n="branch" size={14} /> {ago(p.git.date)}{p.git.dirty ? ` · ${p.git.changed} necomise` : ''}</span> : <span className="small muted">fără git</span>}
            {openTasks(p.id) > 0 && <span className="tag">{openTasks(p.id)} sarcini</span>}
          </footer>
        </button>
      ))}</div> : <Empty icon="proj" title="Niciun proiect aici" />}
      {focus && <ProjectSheet id={focus} onClose={() => setFocus(null)} open={open} />}
    </div>
  );
}

function ProjectSheet({ id, onClose, open }) {
  const p = useStore((s) => s.items[id]);
  const projects = useKind('project');
  const [nt, setNt] = useState('');
  const tasks = useKind('task').filter((t) => t.project === id).sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || byDue(a, b));
  if (!p) return null;
  const up = (patch) => save({ ...p, ...patch });
  return (
    <Sheet open onClose={onClose} title="Proiect" wide>
      <div className="editor">
        <input className="ed-title" value={p.title} onChange={(e) => up({ title: e.target.value })} />
        <div className="chips">{Object.entries(STATUS).map(([k, l]) => <button key={k} className={'chip s-' + k + (p.status === k ? ' on' : '')} onClick={() => up({ status: k })}>{l}</button>)}</div>
        <div className="field"><label>Progres · {p.progress || 0}%</label><input type="range" min="0" max="100" step="5" value={p.progress || 0} onChange={(e) => up({ progress: +e.target.value })} /></div>
        <div className="field"><label>Etichete</label>
          <div className="chips">
            {allTags(projects).map((t) => { const on = p.tags?.includes(t); return <button key={t} className={'chip tagc' + (on ? ' on' : '')} aria-pressed={on} onClick={() => up({ tags: on ? p.tags.filter((x) => x !== t) : [...(p.tags || []), t] })}>#{t}</button>; })}
            <form onSubmit={(e) => { e.preventDefault(); const t = nt.trim().replace(/^#/, ''); if (t && !p.tags?.includes(t)) up({ tags: [...(p.tags || []), t] }); setNt(''); }}>
              <input className="chip-input" value={nt} onChange={(e) => setNt(e.target.value)} placeholder="+ etichetă nouă" aria-label="Etichetă nouă" size={14} />
            </form>
          </div></div>
        <textarea className="ed-body" rows={4} value={p.body || ''} onChange={(e) => up({ body: e.target.value })} placeholder="Descriere, note, ce urmează…" />
        {p.git && <div className="git-box">
          <div><Icon n="branch" size={16} /> <b>{p.git.branch}</b> · {p.git.msg}</div>
          <div className="muted small">{ago(p.git.date)} · {p.git.dirty ? `${p.git.changed} fișiere necomise` : 'curat'}{p.git.ahead ? ` · ${p.git.ahead} neîmpinse` : ''}{p.path ? ' · ' + p.path.replace(/^\/home\/[^/]+/, '~') : ''}</div>
          {p.git.remote && <a href={p.git.remote} target="_blank" rel="noreferrer">{p.git.remote.replace(/^https?:\/\//, '')}</a>}
        </div>}
        <div className="field"><label>Sarcini</label>
          <TaskList tasks={tasks} open={open} />
          <QuickAdd kind="task" project={id} placeholder="Sarcină nouă pentru proiect" /></div>
        <div className="field"><label>Vizibil</label>
          <div className="chips"><button className={'chip' + (!p.shared ? ' on' : '')} onClick={() => up({ shared: false })}><Icon n="cloud" size={16} />Doar eu</button><button className={'chip' + (p.shared ? ' on' : '')} onClick={() => up({ shared: true })}><Icon n="users" size={16} />Comun</button></div></div>
        <div className="ed-foot"><span /><button className="btn danger ghost" onClick={() => { if (confirm('Ștergi proiectul?')) { remove(id); onClose(); } }}><Icon n="trash" size={18} />Șterge</button></div>
      </div>
    </Sheet>
  );
}

// ---------- Clipboard ----------
export function Clipboard({ toast }) {
  const clips = useStore((s) => s.clips), online = useStore((s) => s.online);
  const [shared, setShared] = useState(false);
  const [text, setText] = useState('');
  const [, tick] = useState(0);
  const file = useRef();
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 30000); return () => clearInterval(t); }, []);
  const err = (e) => toast(e.message);
  const sendFiles = async (files) => { for (const f of files) if (f.type.startsWith('image/')) await addClipImage(f, shared).catch(err); };
  useEffect(() => {
    const onPaste = (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) { e.preventDefault(); sendFiles(files); toast('Imagine lipită'); return; }
      if (e.target.closest?.('input,textarea')) return;
      const t = e.clipboardData?.getData('text');
      if (t) { e.preventDefault(); addClipText(t, shared).catch(err); }
    };
    addEventListener('paste', onPaste);
    return () => removeEventListener('paste', onPaste);
  }, [shared]);
  const pasteBtn = async () => {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const img = it.types.find((t) => t.startsWith('image/'));
        if (img) { const b = await it.getType(img); await addClipImage(new File([b], 'imagine', { type: img }), shared); }
        else if (it.types.includes('text/plain')) await addClipText(await (await it.getType('text/plain')).text(), shared);
      }
    } catch { try { const t = await navigator.clipboard.readText(); if (t) await addClipText(t, shared); else throw 0; } catch { toast('Ține apăsat în căsuță și alege Lipește'); } }
  };
  const copy = async (c) => {
    try {
      if (c.kind === 'text') await navigator.clipboard.writeText(c.text);
      else { const b = await (await fetch(clipUrl(c.id))).blob(); const png = b.type === 'image/png' ? b : await toPng(b); await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]); }
      toast('Copiat');
    } catch { toast(c.kind === 'text' ? 'Nu am putut copia' : 'Ține apăsat pe poză ca s-o salvezi'); }
  };
  const submit = (e) => { e.preventDefault(); if (text.trim()) addClipText(text, shared).then(() => setText('')).catch(err); };
  return (
    <div className="view">
      <header className="view-head"><h1>Clipboard</h1><span className="muted small">totul se șterge după 2 ore</span></header>
      {!online && <p className="hint late">Clipboardul stă pe server. Acum nu e conexiune.</p>}
      <div className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); sendFiles([...e.dataTransfer.files]); }}>
        <form onSubmit={submit}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Lipește aici text sau o poză (Ctrl+V), ori trage o imagine" aria-label="Text pentru clipboard"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(e); }} />
          <div className="drop-actions">
            <div className="seg"><button type="button" className={!shared ? 'on' : ''} onClick={() => setShared(false)}><Icon n="cloud" size={16} />Doar eu</button><button type="button" className={shared ? 'on' : ''} onClick={() => setShared(true)}><Icon n="users" size={16} />Comun</button></div>
            <span className="grow" />
            <button type="button" className="btn ghost" onClick={pasteBtn}><Icon n="clip" size={18} />Lipește</button>
            <button type="button" className="btn ghost" onClick={() => file.current.click()}><Icon n="image" size={18} />Poză</button>
            <button className="btn primary" disabled={!text.trim()}>Pune</button>
            <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { sendFiles([...e.target.files]); e.target.value = ''; }} />
          </div>
        </form>
      </div>
      {clips.length ? <div className="clips">{clips.map((c) => (
        <div key={c.id} className="clipc">
          {c.kind === 'image' ? <a href={clipUrl(c.id)} target="_blank" rel="noreferrer"><img src={clipUrl(c.id)} alt={c.name || 'imagine'} loading="lazy" /></a> : <pre>{c.text}</pre>}
          <footer>
            <span className="small muted">mai are {left(c.expires - Date.now())}</span>
            <button className={'icon-btn' + (c.shared ? ' on' : '')} title={c.shared ? 'Comun, apasă ca să fie doar al tău' : 'Doar al tău, apasă ca să fie comun'} aria-label="Comun" onClick={() => shareClip(c.id, !c.shared).catch(err)}><Icon n={c.shared ? 'users' : 'cloud'} size={18} /></button>
            <button className="icon-btn" aria-label="Copiază" onClick={() => copy(c)}><Icon n="copy" size={18} /></button>
            <button className="icon-btn" aria-label="Șterge" onClick={() => delClip(c.id).catch(err)}><Icon n="trash" size={18} /></button>
          </footer>
        </div>
      ))}</div> : <Empty icon="clip" title="Clipboard gol" text="Ce pui aici apare pe toate dispozitivele tale și dispare singur după 2 ore." />}
    </div>
  );
}

async function toPng(blob) {
  const img = await createImageBitmap(blob);
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}
