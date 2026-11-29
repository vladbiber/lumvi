import { useEffect, useRef, useState } from 'react';
import { jarvisGet, jarvisPost, authInfo } from './store.js';
import { Icon, Sheet } from './ui.jsx';

const RUN = [['laptop', 'Laptop'], ['server', 'Miniserver']];

export function Jarvis({ toast }) {
  const [st, setSt] = useState(null);
  const [text, setText] = useState('');
  const [wa, setWa] = useState(false);
  const end = useRef(null);

  useEffect(() => {
    let alive = true;
    const { server, token } = authInfo();
    try { window.LumviAndroid?.jarvis(server, token); } catch {}
    (async () => {
      let first = true;
      while (alive) {
        try { const s = await jarvisGet('/state' + (first ? '' : '?wait=1')); if (alive) setSt(s); first = false; }
        catch (e) { if (alive) setSt((s) => s || { error: e.message }); await new Promise((r) => setTimeout(r, 5000)); }
      }
    })();
    return () => { alive = false; };
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [st?.jobs?.length, st?.jobs?.at(-1)?.status]);

  if (!st) return <div className="view"><p className="muted">Mă conectez la Jarvis…</p></div>;
  if (st.error) return <div className="view"><header className="view-head"><h1>Jarvis</h1></header><p className="muted">{st.error}</p></div>;

  const act = (p, b) => jarvisPost(p, b).then((s) => s.jobs && setSt(s)).catch((e) => toast(e.message));
  const send = (e) => { e.preventDefault(); if (!text.trim()) return; act('/chat', { text }); setText(''); };
  const online = st.runners[st.runner];
  return (
    <div className="view jarvis">
      <header className="view-head">
        <h1>Jarvis</h1><span className="grow" />
        <button className="btn ghost" onClick={() => setWa(true)}><Icon n="users" size={16} />WhatsApp</button>
      </header>
      <div className="row">
        <div className="seg">{RUN.map(([k, l]) => <button key={k} className={st.runner === k ? 'on' : ''} onClick={() => act('/config', { runner: k })}><i className={'dot ' + (st.runners[k] ? 'ok' : 'off')} />{l}</button>)}</div>
        <span className="muted small">{online ? 'Claude Code e pornit acolo' : 'Runner-ul nu răspunde, sarcinile așteaptă'}</span>
        <span className="grow" />
        <button className="btn ghost" onClick={() => jarvisPost('/new', {}).then(() => toast('Conversație nouă'))}>Conversație nouă</button>
      </div>
      {st.alerts.map((a) => <div key={a.id} className="j-alert"><Icon n="spark" /><span className="grow">{a.text}</span><button className="btn ghost" onClick={() => act(`/alerts/${a.id}/ack`, {})}>Am văzut</button></div>)}
      <div className="j-thread">
        {!st.jobs.length && <p className="muted">Scrie-i ce vrei să facă. Rulează Claude Code pe {st.runner === 'laptop' ? 'laptop' : 'miniserver'}, cu aceleași unelte și memorii.</p>}
        {st.jobs.map((j) => <Job key={j.id} j={j} />)}
        <div ref={end} />
      </div>
      <form className="j-compose" onSubmit={send}>
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ce fac?" aria-label="Mesaj pentru Jarvis"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) send(e); }} />
        <button className="btn primary round" aria-label="Trimite" disabled={!text.trim()}><Icon n="check" /></button>
      </form>
      {wa && <WhatsApp st={st} act={act} onClose={() => setWa(false)} />}
    </div>
  );
}

function Job({ j }) {
  const r = j.result;
  const ask = j.kind === 'chat' ? j.prompt : `WhatsApp: ${j.meta.who} cere «${j.meta.text}»`;
  return (
    <>
      <div className={'j-msg ' + (j.kind === 'chat' ? 'me' : 'sys')}>{ask}</div>
      <div className="j-msg ai">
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
        <p className="muted small">Jarvis citește doar chaturile bifate. Un model local de pe miniserver aruncă ce nu e programare, sarcină sau cerere; doar acelea ajung la Codex. Mesajele nu se salvează. Chaturile apar aici după primul mesaj primit.</p>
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
