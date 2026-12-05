import { Fragment, useEffect, useRef, useState } from 'react';
import { Orb } from './orb.jsx';
import { canListen, listen, speak } from './voice.js';
import { jarvisGet, jarvisPost, jarvisDel, jarvisTts, authInfo } from './store.js';
import { blocks, inline } from './md.js';
import { Icon, Sheet } from './ui.jsx';

const STYLES = [['sphere', 'Sferă'], ['hud', 'HUD'], ['blob', 'Undă']];
const BRAINS = [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ['codex', 'Codex']];
const STATUS = { idle: 'Te ascult când vrei', listening: 'Ascult…', speaking: 'Vorbesc', thinking: 'Lucrez' };
// phone photos are 4-12 MB; 2000px JPEG is plenty to read a list or a screenshot
export async function shrink(file, max = 2000) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.85);
  return { url, type: 'image/jpeg', data: url.split(',')[1] };
}

const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch {} };
const ACCEPT = 'image/*,application/pdf,text/*,application/json,.md,.csv,.docx,.xlsx,.pptx,.odt,.ods,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.oasis.opendocument.text,application/vnd.oasis.opendocument.spreadsheet';
const readFile = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res({ name: f.name, type: f.type, data: String(r.result).split(',')[1] }); r.onerror = rej; r.readAsDataURL(f); });
const isPic = (f) => /^image\/(jpeg|png|webp|gif|heic|heif|avif|bmp)$/.test(f.type);
const SUGGEST = ['Ce am azi în calendar?', 'Ce am de făcut săptămâna asta?', 'Scrie-mi un mesaj scurt pentru un client care n-a răspuns la ofertă'];
// once per app start: open on a fresh chat unless Jarvis is busy or waits for an answer
let fresh = true;
const startFresh = (s) => {
  const last = s.jobs.filter((j) => j.kind === 'chat' && j.conv === s.conv).at(-1);
  return !last || last.meta.auto || s.jobs.some((j) => j.status === 'queued' || j.status === 'running') ? s : jarvisPost('/new', {}).catch(() => s);
};
export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch { const a = document.createElement('textarea'); a.value = t; document.body.append(a); a.select(); document.execCommand('copy'); a.remove(); }
}

export function Jarvis({ toast }) {
  const [st, setSt] = useState(null);
  const [text, setText] = useState('');
  const [wa, setWa] = useState(false);
  const [hist, setHist] = useState(false);
  const [mode, setMode] = useState(() => store('jarvis.style') || 'sphere');
  const [view, setView] = useState(() => store('jarvis.view') || 'chat');
  const [heard, setHeard] = useState(null);
  const [voice, setVoice] = useState(null);
  const [imgs, setImgs] = useState([]);
  const stopListen = useRef(null), stopSpeak = useRef(null), seen = useRef(null), voiceRef = useRef(null);
  voiceRef.current = voice;

  useEffect(() => {
    let alive = true;
    const { server, token } = authInfo();
    try { window.LumviAndroid?.jarvis(server, token); } catch {}
    (async () => {
      let first = true;
      while (alive) {
        try { let s = await jarvisGet('/state' + (first ? '' : '?wait=1')); if (fresh) { fresh = false; s = await startFresh(s); } if (alive) setSt(s); first = false; }
        catch (e) { if (alive) setSt((s) => s || { error: e.message }); await new Promise((r) => setTimeout(r, 5000)); }
      }
    })();
    return () => { alive = false; stopListen.current?.(); stopSpeak.current?.(); };
  }, []);

  // read aloud only answers that finish while the app is open, never while the mic is on
  useEffect(() => {
    if (!st?.jobs) return;
    const prev = seen.current;
    seen.current = new Map(st.jobs.map((j) => [j.id, j.status]));
    if (!prev) return;
    const j = st.jobs.find((j) => j.meta?.voice && j.status === 'done' && prev.has(j.id) && prev.get(j.id) !== 'done');
    if (!j || voiceRef.current === 'listening') return;
    stopSpeak.current?.();
    setVoice('speaking');
    const s = stopSpeak.current = speak(j.result.text || '', () => { if (stopSpeak.current === s) { stopSpeak.current = null; setVoice((v) => (v === 'speaking' ? null : v)); } }, st.tts ? jarvisTts : null);
  }, [st]);

  if (!st) return <div className="view"><div className="jx"><Orb mode={mode} state="thinking" /><p className="jx-status">Mă conectez la Jarvis…</p></div></div>;
  if (st.error) return <div className="view"><div className="jx"><Orb mode={mode} state="idle" /><p className="jx-status">{st.error}</p></div></div>;

  const act = (p, b) => jarvisPost(p, b).then((s) => s.jobs && setSt(s)).catch((e) => toast(e.message));
  const ask = (t, byVoice) => {
    if (!t.trim() && !imgs.length) return;
    act('/chat', { text: t, voice: !!byVoice, imgs: imgs.map(({ type, data, name }) => ({ type, data, name })) }); setImgs([]);
  };
  const send = (e) => { e.preventDefault(); ask(text); setText(''); };
  const attach = (e) => {
    let fs = [...e.target.files].slice(0, 6 - imgs.length); e.target.value = '';
    if (fs.some((f) => !isPic(f) && f.size > 15e6)) { toast('Fișierul e prea mare, maxim 15 MB'); fs = fs.filter((f) => isPic(f) || f.size <= 15e6); }
    Promise.all(fs.map((f) => isPic(f) ? shrink(f).then((m) => ({ ...m, name: f.name })) : readFile(f))).then((a) => setImgs((x) => [...x, ...a])).catch(() => toast('Nu pot deschide fișierul'));
  };
  const pick = (m) => { setMode(m); store('jarvis.style', m); };
  const flip = () => { const v = view === 'chat' ? 'orb' : 'chat'; setView(v); store('jarvis.view', v); };
  const mic = () => {
    if (voice === 'listening') { stopListen.current?.(); return; }
    if (stopSpeak.current) { const s = stopSpeak.current; stopSpeak.current = null; s(); }
    let last = '', sent = false;
    const go = (t) => { if (!sent && t.trim()) { sent = true; ask(t, true); } };
    setVoice('listening'); setHeard('');
    stopListen.current = listen((t, fin) => { last = t; setHeard(t); if (fin) go(t); },
      (err) => {
        stopListen.current = null;
        setVoice((v) => (v === 'listening' ? null : v)); setHeard(null);
        if (err) toast(err === 'not-allowed' ? 'Dă voie la microfon' : 'Microfon: ' + err); else go(last);
      });
  };

  const jobs = st.jobs.filter((j) => j.kind === 'chat'), cur = jobs.at(-1), site = st.jobs.findLast((j) => j.kind === 'site' && (j.status === 'queued' || j.status === 'running'));
  const busy = st.jobs.find((j) => j.status === 'running' || j.status === 'queued');
  const state = voice || (busy ? 'thinking' : 'idle');
  const online = st.runners[st.runner];
  const line = voice === 'listening' ? (heard || 'Ascult…')
    : busy ? (busy.status === 'queued' ? `Aștept ${busy.runner === 'laptop' ? 'laptopul' : 'miniserverul'}${st.runners[busy.runner] ? '' : ' (e oprit)'}` : busy.log.at(-1) || 'Lucrez…')
    : STATUS[state];
  return (
    <div className="view">
      <div className={'jx jx-' + (view === 'chat' ? 'chat' : mode)}>
        <header className="jx-top">
          <b className="jx-name">JARVIS</b>
          <div className="jx-pills" role="group" aria-label="Unde rulează">{[['laptop', 'Laptop'], ['server', 'Miniserver']].map(([k, l]) => <button key={k} className={st.runner === k ? 'on' : ''} onClick={() => act('/config', { runner: k })}><i className={'dot' + (st.runners[k] ? ' ok' : '')} />{l}</button>)}</div>
          <select className="jx-sel" value={st.brain} onChange={(e) => act('/config', { brain: e.target.value })} aria-label="Model">{BRAINS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <span className="grow" />
          {view === 'orb' && <div className="jx-pills" role="group" aria-label="Stil">{STYLES.map(([k, l]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => pick(k)}>{l}</button>)}</div>}
          <button className="jx-icon" onClick={flip} aria-label={view === 'chat' ? 'Mod voce, cu sfera' : 'Mod chat'} title={view === 'chat' ? 'Mod voce' : 'Mod chat'}>{view === 'chat' ? <OrbIcon /> : <ChatIcon />}</button>
          <button className="jx-icon" onClick={() => setHist(true)} aria-label="Conversații"><Icon n="notes" size={18} /></button>
          <button className="jx-icon" onClick={() => setWa(true)} aria-label="WhatsApp"><Icon n="users" size={18} /></button>
          <button className="jx-icon" onClick={() => act('/new', {}).then(() => toast('Conversație nouă'))} aria-label="Conversație nouă"><Icon n="plus" size={18} /></button>
        </header>
        {st.alerts.map((a) => <div key={a.id} className="j-alert"><Icon n="spark" /><span className="grow">{a.text}</span><button className="btn ghost" onClick={() => act(`/alerts/${a.id}/ack`, {})}>Am văzut</button></div>)}
        {view === 'chat' ? <Thread st={st} cancel={(id) => jarvisDel('/jobs/' + id).then((s) => s.jobs && setSt(s)).catch((e) => toast(e.message))} ask={ask} toast={toast} heard={voice === 'listening' ? heard : null} site={site} /> : <>
          <div className="jx-stage" onClick={canListen() ? mic : undefined}>
            <Orb mode={mode} state={state} />
            <p className={'jx-status' + (voice === 'listening' && heard ? ' heard' : '')} aria-live="polite">{line}</p>
            {!online && !busy && <p className="jx-note">Claude Code nu răspunde pe {st.runner === 'laptop' ? 'laptop' : 'miniserver'}</p>}
          </div>
          <div className="jx-sub" aria-live="polite">
            {site && <p className="jx-ask">WhatsApp: {site.meta.who} cere «{site.meta.text}»</p>}
            {cur && <><p className="jx-ask">{cur.prompt}{cur.meta.imgs?.length ? ` · ${cur.meta.imgs.length} ${cur.meta.imgs.length === 1 ? 'poză' : 'poze'}` : ''}</p>
              {cur.status === 'done' && <p className="jx-ans">{cur.result.text}</p>}
              {cur.status === 'error' && <p className="jx-ans late">{cur.result?.error}</p>}</>}
            {!cur && !site && <p className="jx-ask">Spune-i sau scrie-i ce vrei să facă. Rulează Claude Code pe {st.runner === 'laptop' ? 'laptop' : 'miniserver'}.</p>}
          </div>
        </>}
        {imgs.length > 0 && <div className="jx-imgs">{imgs.map((m, i) => <button key={i} type="button" onClick={() => setImgs((x) => x.filter((_, k) => k !== i))} aria-label={'Scoate ' + m.name}>{m.url ? <img src={m.url} alt="" /> : <span className="jx-doc">{m.name}</span>}</button>)}</div>}
        <form className="jx-compose" onSubmit={send}>
          <label className="jx-att" aria-label="Atașează poze sau fișiere"><Clip /><input type="file" accept={ACCEPT} multiple hidden onChange={attach} /></label>
          {canListen() && <button type="button" className={'jx-mic' + (voice ? ' on' : '')} onClick={mic} aria-label={voice ? 'Oprește' : 'Vorbește'}><Mic /></button>}
          <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder="Scrie-i lui Jarvis…" aria-label="Mesaj pentru Jarvis"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) send(e); }} />
          <button className="jx-send" aria-label="Trimite" disabled={!text.trim() && !imgs.length}><Icon n="check" /></button>
        </form>
      </div>
      {hist && <Convs cur={st.conv} onOpen={(c) => { act('/convs/' + c, {}); setHist(false); }} onClose={() => setHist(false)} />}
      {wa && <WhatsApp st={st} act={act} onClose={() => setWa(false)} />}
    </div>
  );
}

const Clip = () => <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" /></svg>;
const OrbIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="8" /><path d="M4 12c3-3 13-3 16 0M12 4c-3 3-3 13 0 16" opacity=".6" /></svg>;
const ChatIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M4 5h16v11H9l-5 4z" /></svg>;
const files = (m) => m.imgs?.length ? (m.names?.some(Boolean) ? m.names.filter(Boolean).join(', ') : `${m.imgs.length} ${m.imgs.length === 1 ? 'poză' : 'poze'}`) : '';
const runnerName = (r) => (r === 'laptop' ? 'laptopul' : 'miniserverul');

function Md({ text }) {
  const span = (s) => inline(s).map((x, i) => x.t === 'b' ? <b key={i}>{x.v}</b> : x.t === 'i' ? <i key={i}>{x.v}</i> : x.t === 'code' ? <code key={i}>{x.v}</code>
    : x.t === 'a' ? <a key={i} href={x.href} target="_blank" rel="noopener noreferrer">{x.v}</a> : <Fragment key={i}>{x.v}</Fragment>);
  const lines = (s) => s.split('\n').map((l, i) => <Fragment key={i}>{i > 0 && <br />}{span(l)}</Fragment>);
  return blocks(text).map((b, i) => b.t === 'code' ? <pre key={i}><code>{b.text}</code></pre>
    : b.t === 'h' ? <p key={i} className="jc-h">{span(b.text)}</p>
    : b.t === 'ul' ? <ul key={i}>{b.items.map((x, k) => <li key={k}>{span(x)}</li>)}</ul>
    : b.t === 'ol' ? <ol key={i} start={b.start}>{b.items.map((x, k) => <li key={k}>{span(x)}</li>)}</ol>
    : b.t === 'table' ? <div key={i} className="jc-table"><table><thead><tr>{b.rows[0].map((c, k) => <th key={k}>{span(c)}</th>)}</tr></thead><tbody>{b.rows.slice(1).map((r, k) => <tr key={k}>{r.map((c, n) => <td key={n}>{span(c)}</td>)}</tr>)}</tbody></table></div>
    : <p key={i}>{lines(b.text)}</p>);
}

function Thread({ st, cancel, ask, toast, heard, site }) {
  const box = useRef(null);
  const jobs = st.jobs.filter((j) => j.kind === 'chat' && j.conv === st.conv), last = jobs.at(-1);
  useEffect(() => { const b = box.current; if (b) b.scrollTop = b.scrollHeight; }, [jobs.length, last?.status, last?.log.length, heard != null]);
  const answer = (j) => j.result?.structured ? `${j.result.structured.summary}\n\nRăspuns trimis: ${j.result.structured.reply}` : j.result?.text || '';
  return (
    <div className="jc" ref={box}>
      {!jobs.length && heard == null && <div className="jc-empty">
        <p className="jc-hi">Cu ce te ajut?</p>
        <p className="muted small">Rulează Claude Code pe {st.runner === 'laptop' ? 'laptop' : 'miniserver'}. Poți scrie, vorbi sau atașa poze și fișiere.</p>
        <div className="jc-sugg">{SUGGEST.map((t) => <button key={t} onClick={() => ask(t)}>{t}</button>)}</div>
      </div>}
      {jobs.map((j) => <Fragment key={j.id}>
        {!j.meta.auto && <div className="jc-me">{j.prompt}{files(j.meta) && <span className="jc-files">{files(j.meta)}</span>}</div>}
        <div className="jc-ai">
          {j.status === 'done' && <><Md text={answer(j)} />
            <div className="jc-tools"><button onClick={() => copyText(answer(j)).then(() => toast('Copiat'))} aria-label="Copiază răspunsul"><Icon n="copy" size={15} />Copiază</button>
              {j.meta.model && <span>{BRAINS.find(([k]) => k === j.meta.model)?.[1]} · {j.runner === 'laptop' ? 'laptop' : 'miniserver'}</span>}</div></>}
          {j.status === 'queued' && <p className="jc-wait"><i className="jc-dots"><b /><b /><b /></i>Aștept {runnerName(j.runner)}{st.runners[j.runner] ? '' : ' (e oprit)'}<button onClick={() => cancel(j.id)}>Anulează</button></p>}
          {j.status === 'running' && <p className="jc-wait"><i className="jc-dots"><b /><b /><b /></i>{j.log.at(-1) || 'Lucrez…'}</p>}
          {j.status === 'error' && <p className="late">{j.result?.error || 'Eroare'}{!j.meta.imgs?.length && j === last && <button className="jc-retry" onClick={() => ask(j.prompt)}>Încearcă din nou</button>}</p>}
        </div>
      </Fragment>)}
      {site && <p className="jc-site">WhatsApp: {site.meta.who} cere «{site.meta.text}»</p>}
      {heard != null && <div className="jc-me jc-heard">{heard || 'Ascult…'}</div>}
    </div>
  );
}

const Mic = () => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>;

const when = (t) => new Date(t).toLocaleString('ro', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function Convs({ cur, onOpen, onClose }) {
  const [list, setList] = useState(null), [sel, setSel] = useState(null), [jobs, setJobs] = useState(null);
  useEffect(() => { jarvisGet('/convs').then(setList).catch(() => setList([])); }, []);
  useEffect(() => { setJobs(null); if (sel) jarvisGet('/convs/' + sel).then(setJobs).catch(() => setJobs([])); }, [sel]);
  return (
    <Sheet open onClose={onClose} title={sel ? 'Conversație' : 'Conversații'}>
      {sel ? <>
        <div className="row jx-convbar"><button className="btn ghost" onClick={() => setSel(null)}>Înapoi</button><span className="grow" />
          {sel === cur ? <span className="muted small">Asta e deschisă acum</span> : <button className="btn primary" onClick={() => onOpen(sel)}>Continuă conversația</button>}</div>
        <div className="j-thread">{jobs ? jobs.map((j) => <Job key={j.id} j={j} />) : <p className="muted">Se încarcă…</p>}</div>
      </> : <div className="jx-convs">
        {!list && <p className="muted">Se încarcă…</p>}
        {list?.length === 0 && <p className="muted">Nicio conversație încă.</p>}
        {list?.map((c) => <button key={c.conv} className={'jx-conv' + (c.conv === cur ? ' on' : '')} onClick={() => setSel(c.conv)}>
          <b>{c.title}</b><span className="muted small">{when(c.updated)} · {c.n} {c.n === 1 ? 'mesaj' : 'mesaje'}{c.conv === cur ? ' · deschisă' : ''}</span></button>)}
      </div>}
    </Sheet>
  );
}

function Job({ j }) {
  const r = j.result;
  const ask = j.kind === 'chat' ? j.prompt + (j.meta.imgs?.length ? ` · ${j.meta.imgs.length} ${j.meta.imgs.length === 1 ? 'poză' : 'poze'}` : '') : `WhatsApp: ${j.meta.who} cere «${j.meta.text}»`;
  return (
    <>
      <div className={'j-msg ' + (j.kind === 'chat' && !j.meta.auto ? 'me' : 'sys')}>{ask}</div>
      <div className="j-msg ai">
        {j.meta.model && <span className="muted small">{BRAINS.find(([k]) => k === j.meta.model)?.[1]} · {j.runner === 'laptop' ? 'laptop' : 'miniserver'}<br /></span>}
        {j.status === 'queued' && <span className="muted">Așteaptă {j.runner === 'laptop' ? 'laptopul' : 'miniserverul'}…</span>}
        {j.status === 'running' && <span className="muted">{j.log.at(-1) || 'Lucrează…'}</span>}
        {j.status === 'done' && (r.structured ? <>{r.structured.summary}<br /><span className="muted small">Răspuns trimis: {r.structured.reply}</span></> : r.text)}
        {j.status === 'error' && <span className="late">{r?.error || 'Eroare'}</span>}
        {j.log.length > 0 && j.status !== 'running' && <details className="small muted"><summary>{j.log.length} pași</summary>{j.log.map((l, i) => <div key={i}>{l}</div>)}</details>}
      </div>
    </>
  );
}

function WhatsApp({ st, act, onClose }) {
  const [qr, setQr] = useState(null);
  const [phone, setPhone] = useState(''), [code, setCode] = useState('');
  const pair = () => jarvisPost('/pair', { phone }).then((r) => setCode(r.code)).catch((e) => setCode(e.message));
  useEffect(() => { if (st.wa.qr) jarvisGet('/qr').then((r) => setQr(r.svg)).catch(() => {}); else setQr(null); }, [st.wa.qr, st.wa.state]);
  const chats = Object.entries(st.chats).sort((a, b) => (b[1].on - a[1].on) || a[1].name.localeCompare(b[1].name));
  return (
    <Sheet open onClose={onClose} title="WhatsApp">
      <div className="editor">
        <p className="small">Stare: <b>{st.wa.state}</b>{st.queued ? `, ${st.queued} mesaje așteaptă Codex` : ''}</p>
        {qr && <div className="field"><label>WhatsApp → Dispozitive conectate → Conectează un dispozitiv</label><div className="j-qr" dangerouslySetInnerHTML={{ __html: qr }} /></div>}
        {st.wa.qr && <div className="field"><label>Sau: Conectează cu numărul de telefon</label>
          <div className="row"><input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="40712345678" inputMode="tel" aria-label="Număr de telefon" /><button className="btn ghost" onClick={pair} disabled={!phone}>Cere codul</button></div>
          {code && <p><b className="j-code">{code}</b></p>}</div>}
        <p className="muted small">Jarvis citește doar chaturile bifate. Un model local de pe miniserver aruncă ce nu e programare, sarcină sau cerere; doar acelea ajung la Codex. Pozele ajung doar dacă au text dedesubt. Mesajele și pozele nu se salvează. Chaturile apar aici după primul mesaj primit.</p>
        {chats.map(([jid, c]) => <Chat key={jid} jid={jid} c={c} act={act} />)}
      </div>
    </Sheet>
  );
}

function Chat({ jid, c, act }) {
  const [sites, setSites] = useState((c.sites || []).join(', '));
  const up = (p) => act('/config', { chat: { jid, name: c.name, on: c.on, trusted: c.trusted, sites: sites.split(',').map((s) => s.trim()).filter(Boolean), ...p } });
  return (
    <div className="j-chat">
      <b className="grow">{c.name}{jid.endsWith('@g.us') && <span className="muted small"> · grup</span>}</b>
      <label className="small"><input type="checkbox" checked={!!c.on} onChange={(e) => up({ on: e.target.checked })} /> citește</label>
      {c.on && <label className="small"><input type="checkbox" checked={!!c.trusted} onChange={(e) => up({ trusted: e.target.checked })} /> face singur modificări la site</label>}
      {c.on && c.trusted && <input className="j-sites" value={sites} onChange={(e) => setSites(e.target.value)} onBlur={() => up({})} placeholder="site-uri, ex. granulatorfuraje.ro" aria-label="Site-uri permise" />}
    </div>
  );
}
