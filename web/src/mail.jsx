import { useEffect, useRef, useState } from 'react';
import { mailApi, refreshMail, setMailState, setPassword, uid, useStore } from './store.js';
import { Empty, Icon, Sheet } from './ui.jsx';
import { ago, fmtDay, today } from './util.js';

const MODES = [['approve', 'Îmi scrie răspunsul și eu aprob'], ['auto', 'Răspunde automat'], ['notify', 'Doar mă anunță']];
const FILTERS = [['open', 'Fără răspuns'], ['all', 'Toate'], ['other', 'Nu sunt clienți']];
const EMPTY = { open: ['Niciun client nu așteaptă', 'Când îți scrie cineva, apare aici și primești o notificare pe telefon.'], all: ['Nicio conversație încă', 'Aici apar mesajele primite de acum înainte.'], other: ['Nimic aici', 'Aici ajung reclamele, facturile și mesajele automate, ca să le poți verifica.'] };
const when = (ms) => { const d = new Date(ms); return `${fmtDay(today(d))} ${d.toTimeString().slice(0, 5)}`; };
const hue = (s) => ({ '--h': [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7) });
const saved = (id, v) => { const k = 'mail.reply.' + id; try { if (v === undefined) return JSON.parse(localStorage[k] || 'null'); if (v) localStorage[k] = JSON.stringify(v); else delete localStorage[k]; } catch {} return null; };
// client text stays plain text, only phone numbers become links
const phones = (t) => t.split(/(\+?\d[\d .\-/]{7,14}\d)/).map((x, i) => { const n = x.replace(/[^\d+]/g, ''); return i % 2 && /^(0|\+)/.test(n) && n.length >= 9 && n.length <= 13 ? <a key={i} href={'tel:' + n}>{x}</a> : x; });

export function Mail({ toast }) {
  const st = useStore((s) => s.mailState), tapped = useStore((s) => s.openMail), online = useStore((s) => s.online);
  const [f, setF] = useState('open');
  const [acct, setAcct] = useState(0);
  const [q, setQ] = useState('');
  const [list, setList] = useState(null);
  const [sel, setSel] = useState(null);
  const [setup, setSetup] = useState(null);
  const ok = st && !st.need;
  const load = () => mailApi(`/threads?f=${f}&acct=${acct}&q=${encodeURIComponent(q)}`).then(setList).catch(() => {});

  useEffect(() => { refreshMail(); }, []);
  useEffect(() => { if (!ok) return; const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [st, f, acct, q]);
  useEffect(() => { const id = window.lumviThread; if (tapped && id) { window.lumviThread = 0; setSetup(null); setSel(id); } }, [tapped]);

  const act = (p, body, method) => mailApi(p, body, method).then((s) => { setMailState(s); return true; }).catch((e) => { toast(e.message); return false; });
  if (!st) return <div className="view"><h1>Clienți</h1><p className="muted">{online ? 'Se încarcă…' : 'Nu ajung la server. Dacă nu ești acasă, pornește Tailscale.'}</p></div>;
  if (st.need) return <Confirm />;
  const down = st.accounts.filter((a) => a.err), autos = st.cats.filter((c) => c.mode === 'auto');

  return (
    <div className="view mail">
      <div className="view-head"><h1>Clienți</h1>{st.open > 0 && <span className="count" aria-label={`${st.open} fără răspuns`}>{st.open}</span>}
        <button className="btn ghost" onClick={() => setSetup('acc')}><Icon n="gear" size={18} />Adrese și reguli</button></div>

      {!online && <p className="hint late">Nu ajung la server, lista poate fi veche. Dacă nu ești acasă, pornește Tailscale.</p>}
      {window.LumviAndroid?.muted?.() && <p className="hint late"><span>Telefonul nu lasă Lumvi să te anunțe când scrie un client.</span><button className="btn ghost" onClick={() => window.LumviAndroid.unmute()}>Dă voie</button></p>}
      {st.missing && <p className="hint late">Pe server lipsesc pachetele pentru email. Rulează acolo npm install și repornește Lumvi.</p>}
      {down.map((a) => <p key={a.id} className="hint late"><span><b>{a.business}</b> nu primește mesaje acum. {a.err}</span><button className="btn ghost" onClick={() => setSetup(a.id)}>Repară</button></p>)}
      {st.aiError && <p className="hint">Sortarea automată nu merge acum, așa că mesajele noi apar toate ca posibil client. Încerc din nou singur.</p>}
      {autos.length > 0 && <p className="hint"><span>{st.settings.stop ? 'Răspunsurile automate sunt oprite.' : <>Răspund automat la: <b>{autos.map((c) => c.name).join(', ')}</b></>}</span>
        <button className={'btn ' + (st.settings.stop ? 'ghost' : 'ghost danger')} onClick={() => act('/settings', { stop: !st.settings.stop }, 'PATCH')}>{st.settings.stop ? 'Pornește' : 'Oprește tot'}</button></p>}

      {!st.accounts.length ? <div className="card"><Empty icon="mail" title="Adaugă prima adresă" text="Pui adresele de Gmail ale afacerilor, iar Lumvi adună aici mesajele clienților." /><button className="btn primary" onClick={() => setSetup('new')}><Icon n="plus" size={18} />Adaugă o adresă</button></div> : <>
        <div className="toolbar">
          <div className="seg">{FILTERS.map(([k, l]) => <button key={k} className={f === k ? 'on' : ''} onClick={() => { setF(k); setList(null); }}>{l}</button>)}</div>
          <label className="search grow"><Icon n="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Caută" aria-label="Caută în mesaje" /></label>
        </div>
        {st.accounts.length > 1 && <div className="chips scroll"><button className={'chip' + (acct ? '' : ' on')} onClick={() => setAcct(0)}>Toate afacerile</button>{st.accounts.map((a) => <button key={a.id} className={'chip' + (acct === a.id ? ' on' : '')} onClick={() => setAcct(a.id)}>{a.business}</button>)}</div>}
        {list?.length === 0 && <Empty icon="mail" title={q ? 'N-am găsit nimic' : EMPTY[f][0]} text={q ? '' : EMPTY[f][1]} />}
        <div className="group">{(list || []).map((t) => <Row key={t.id} t={t} open={() => setSel(t.id)} />)}</div>
      </>}
      {sel && <Thread key={sel} id={sel} cats={st.cats} toast={toast} onClose={() => { setSel(null); refreshMail(); }} />}
      {setup && <Setup st={st} start={setup} act={act} toast={toast} openThread={(id) => { setSetup(null); setSel(id); }} onClose={() => setSetup(null)} />}
    </div>
  );
}

function Row({ t, open }) {
  const name = t.who_name || t.who_addr || 'Fără nume';
  return (
    <button className="task mail-row" onClick={open}>
      <span className="avatar" style={hue(name)}>{name[0].toUpperCase()}</span>
      <span className="task-main">
        <span className="mail-top"><b>{name}</b>{!!t.unread && <i className="dot" role="img" aria-label="necitit" />}<span className={'small ' + (t.waiting && Date.now() - t.waiting > 864e5 ? 'late' : 'muted')}>{ago(t.waiting || t.last)}</span></span>
        <span className="task-title">{t.subject}</span>
        <span className="task-meta"><span className="muted">{t.snippet}</span></span>
        <span className="chips"><span className="tag">{t.business}</span>
          {t.kind === 'unsure' && <span className="tag warn">posibil client</span>}
          {t.stuck > 0 ? <span className="tag warn">vezi dacă a plecat răspunsul</span> : t.waiting && t.draft > 0 && <span className="tag ok">răspuns pregătit</span>}</span>
      </span>
    </button>
  );
}

function Thread({ id, cats, toast, onClose }) {
  const [d, setD] = useState(null);
  const [gone, setGone] = useState('');
  const [mine, setMine] = useState(() => saved(id));   // what the user typed: {text, to, id}
  const [busy, setBusy] = useState('');
  const [label, setLabel] = useState(false);
  const end = useRef(null), alive = useRef(true);
  const load = () => mailApi('/threads/' + id).then((x) => { if (alive.current) setD(x); return x; }).catch((e) => { if (alive.current) setGone(e.message); });
  const post = (act, body = {}) => mailApi(`/threads/${id}/${act}`, body).then((x) => { if (alive.current) setD(x); return x; });
  const run = (act, body, msg) => { setBusy(act); return post(act, body).then((x) => { if (msg) toast(msg); refreshMail(); return x; }).catch((e) => toast(e.message)).finally(() => alive.current && setBusy('')); };

  useEffect(() => {
    alive.current = true;
    load().then((x) => { if (x?.unread) post('read', { read: true }).catch(() => {}); });
    return () => { alive.current = false; };
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [!!d]);
  const moving = d && (d.preparing || d.outs.some((o) => o.status === 'sending'));
  useEffect(() => { const t = setInterval(load, moving ? 4000 : 20000); return () => clearInterval(t); }, [moving]);

  if (!d) return <Sheet open wide onClose={onClose} title="Conversație"><p className="muted">{gone || 'Se încarcă…'}</p></Sheet>;
  const keep = (p) => { const v = { text: mine?.text ?? d.draft?.text ?? '', to: mine?.to ?? d.draft?.to ?? d.to, id: mine?.id, ...p }; setMine(v); saved(id, v); };
  const clear = () => { setMine(null); saved(id, null); };
  const sign = d.acct.signature, text = mine?.text ?? d.draft?.text ?? '', to = mine?.to ?? d.draft?.to ?? d.to;
  const todo = /\[de completat/i.test(text), blank = !text.trim() || text.trim() === sign.trim();
  const send = async () => {
    // the same id on a second try, so a lost answer from the server cannot send it twice
    const key = mine?.id || d.draft?.id || uid();
    keep({ id: key }); setBusy('send');
    try {
      const x = await post('send', { id: key, to, subject: d.draft?.subject || d.reply, text, last: d.last });
      if (x.draft?.id === key) { keep({ id: undefined }); toast('Nu a plecat'); }
      else { clear(); toast(x.outs.some((o) => o.id === key && o.status !== 'sent') ? 'Verific dacă a plecat' : 'Trimis'); }
      refreshMail();
    } catch (e) { if (e.status === 409) keep({ id: undefined }); toast(e.status ? e.message : 'Nu știu dacă a ajuns la server. Apasă din nou, nu pleacă de două ori'); load(); }
    if (alive.current) setBusy('');
  };

  return (
    <Sheet open wide onClose={onClose} title={d.acct.business}>
      <div className="mail-thread">
        <div className="mail-who"><h3>{d.who_name || d.who_addr || 'Fără nume'}</h3><span className="muted small">{d.subject}</span></div>
        {d.kind !== 'client' && <p className="hint"><span>{d.kind === 'unsure' ? 'Posibil client.' : 'Pus la „nu sunt clienți”.'} {d.why}</span><span className="row"><button className="btn ghost" disabled={!!busy} onClick={() => run('kind', { kind: 'client' })}>E client</button>{d.kind === 'unsure' && <button className="btn ghost" disabled={!!busy} onClick={() => run('kind', { kind: 'other' }, 'Mutat la „Nu sunt clienți”')}>Nu e client</button>}</span></p>}

        <div className="mail-msgs">
          {d.msgs.map((m) => <div key={m.id} className={'mail-msg ' + m.dir}>
            <div className="small muted">{m.dir === 'out' ? (m.auto ? 'Răspuns automat' : 'Tu') : m.name || m.addr} · {when(m.date)}</div>
            <div className="mail-text">{phones(m.text || '(fără text)')}{!!m.cut && '…'}</div>
            {m.files.length > 0 && <div className="small muted">Fișiere: {m.files.map((x) => x.name).join(', ')}. Le deschizi din Gmail.</div>}
          </div>)}
          {d.outs.map((o) => <div key={o.id} className="mail-msg out">
            <div className="small muted">{o.auto ? 'Răspuns automat' : 'Tu'} · {when(o.sent)}</div><div className="mail-text">{o.text}</div>
            {o.status === 'sending' && <p className="small">Verific dacă a plecat…</p>}
            {o.status === 'unknown' && <><p className="small late">{o.why}</p><div className="row">
              <button className="btn ghost" onClick={() => mailApi('/outs/' + o.id, { sent: true }).then(setD).catch((e) => toast(e.message))}>A plecat</button>
              <button className="btn ghost" onClick={() => mailApi('/outs/' + o.id, { sent: false }).then(setD).catch((e) => toast(e.message))}>Nu a plecat</button></div></>}
          </div>)}
          <div ref={end} />
        </div>

        <div className="mail-reply">
          {d.preparing && <p className="hint">Pregătesc răspunsul…</p>}
          {d.draft?.why && <p className="small late">{d.draft.why}</p>}
          {d.draft?.missing && <p className="hint"><span>Nu știu din datele afacerii: <b>{d.draft.missing.replace(/[.\s]+$/, '')}</b>. Completează tu în răspuns.</span></p>}
          {mine && d.draft && d.draft.text !== mine.text && <button className="btn ghost" onClick={clear}>Pune răspunsul pregătit</button>}
          <textarea className="ed-body" rows={5} value={text} aria-label="Răspunsul tău" placeholder="Scrie răspunsul"
            onFocus={(e) => { if (!text && sign) { keep({ text: '\n\n' + sign }); const el = e.target; setTimeout(() => el.setSelectionRange(0, 0)); } }} onChange={(e) => keep({ text: e.target.value })} />
          {!mine && d.draft?.check.length > 0 && <p className="small late">De verificat, nu apar în datele tale: {d.draft.check.join(', ')}</p>}
          <label className="mail-to small"><span className="muted">Către</span><input type="email" value={to} onChange={(e) => keep({ to: e.target.value })} placeholder="adresa clientului" /></label>
          {d.toNote && <p className="small late">{d.toNote}</p>}
          <div className="row">
            <button className="btn primary grow" disabled={!!busy || blank || todo || !to} onClick={send}><Icon n="send" size={18} />{busy === 'send' ? 'Se trimite…' : 'Trimite'}</button>
            {d.waiting && !d.preparing && <button className="btn ghost" disabled={!!busy} onClick={() => run('draft')}>{busy === 'draft' ? 'Scriu…' : d.draft ? 'Altă variantă' : 'Pregătește răspuns'}</button>}
          </div>
          {todo && <p className="small late">Completează ce e între paranteze pătrate, apoi poți trimite.</p>}
        </div>

        <div className="chips mail-acts">
          {d.waiting ? <button className="chip" disabled={!!busy} onClick={() => run('close', {}, 'Scos din „Fără răspuns”')}><Icon n="check" size={15} />Nu mai trebuie răspuns</button> : null}
          <button className="chip" disabled={!!busy} onClick={() => run('archive', {}, 'Arhivat și în Gmail').then((x) => x && onClose())}><Icon n="archive" size={15} />Arhivează</button>
          <button className="chip" disabled={!!busy} onClick={() => run('read', { read: !!d.unread }, d.unread ? 'Marcat ca citit' : 'Marcat ca necitit')}><Icon n="eye" size={15} />{d.unread ? 'Marchează citit' : 'Marchează necitit'}</button>
          <button className="chip" onClick={() => setLabel(!label)} aria-expanded={label}><Icon n="label" size={15} />Etichetă</button>
          {d.kind === 'client' && <button className="chip" disabled={!!busy} onClick={() => run('kind', { kind: 'other' }, 'Mutat la „Nu sunt clienți”')}><Icon n="x" size={15} />Nu e client</button>}
          <a className="chip" href={d.gmail} target="_blank" rel="noreferrer"><Icon n="link" size={15} />Deschide în Gmail</a>
        </div>
        {label && <form className="row" onSubmit={(e) => { e.preventDefault(); const name = new FormData(e.target).get('name').trim(); if (name) run('label', { name }, 'Etichetă pusă în Gmail').then((x) => x && setLabel(false)); }}>
          <input className="line grow" name="name" list="mail-labels" placeholder="Alege sau scrie una nouă" aria-label="Eticheta din Gmail" autoFocus /><datalist id="mail-labels">{d.acct.labels.map((l) => <option key={l} value={l} />)}</datalist><button className="btn primary" disabled={!!busy}>Pune</button></form>}
        {d.kind === 'client' && <div className="field"><label htmlFor="mail-cat">Categorie</label><select id="mail-cat" value={d.cat ?? ''} onChange={(e) => run('cat', { cat: e.target.value ? +e.target.value : null })}><option value="">Fără categorie</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>}
      </div>
    </Sheet>
  );
}

function Setup({ st, start, act, openThread, onClose }) {
  const [tab, setTab] = useState('acc');
  const [edit, setEdit] = useState(start === 'acc' ? null : start);
  if (edit) return <Sheet open onClose={() => setEdit(null)} title={edit === 'new' ? 'Adresă nouă' : 'Adresă'}><Account a={st.accounts.find((a) => a.id === edit)} done={() => setEdit(null)} /></Sheet>;
  return (
    <Sheet open onClose={onClose} title="Adrese și reguli">
      <div className="editor">
        <div className="seg">{[['acc', 'Adrese'], ['cats', 'Categorii'], ['rules', 'Automat']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
        {tab === 'acc' && <>
          <div className="list">{st.accounts.map((a) => <button key={a.id} className="task mail-row" onClick={() => setEdit(a.id)}><span className="avatar" style={hue(a.business)}>{a.business[0].toUpperCase()}</span><span className="task-main"><span className="task-title">{a.business}</span><span className="task-meta"><span className="muted">{a.email}</span></span><span className={'small ' + (a.err ? 'late' : 'muted')}>{a.err ? 'Nu primește mesaje' : a.ok ? `Conectat, verificat ${ago(a.ok)}` : 'Se conectează…'}{!a.facts && ' · fără date pentru răspunsuri'}</span></span><Icon n="right" size={18} /></button>)}</div>
          <button className="btn primary" onClick={() => setEdit('new')}><Icon n="plus" size={18} />Adaugă o adresă</button>
          <p className="muted small">În Lumvi conversațiile cu clienții stau 90 de zile de la ultimul mesaj, cele fără răspuns stau până le rezolvi, iar restul mesajelor 30 de zile. În Gmail rămân toate, Lumvi nu șterge nimic acolo.</p>
        </>}
        {tab === 'cats' && <Cats st={st} act={act} />}
        {tab === 'rules' && <Rules st={st} act={act} openThread={openThread} />}
      </div>
    </Sheet>
  );
}

function Account({ a, done }) {
  const [v, setV] = useState({ email: '', pass: '', business: a?.business || '', facts: a?.facts || '', signature: a?.signature || '' });
  const [repass, setRepass] = useState(!a || !!a.err);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const on = (k) => ({ value: v[k], onChange: (e) => setV({ ...v, [k]: e.target.value }) });
  const go = async (body, method) => { setBusy(true); setErr(''); try { setMailState(await mailApi('/accounts' + (a ? '/' + a.id : ''), body, method)); done(); } catch (e) { setErr(e.message); setBusy(false); } };
  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); go(a ? { ...v, pass: repass ? v.pass : '' } : v, a ? 'PATCH' : 'POST'); }}>
      {a ? <p><b>{a.email}</b></p> : <div className="field"><label htmlFor="m-email">Adresa de Gmail</label><input id="m-email" className="line" type="email" required autoComplete="off" autoCapitalize="none" placeholder="afacerea@gmail.com" {...on('email')} /></div>}
      {a?.err && <p className="late small">{a.err}</p>}
      {repass ? <div className="field"><label htmlFor="m-pass">Parola pentru aplicații</label>
        <ol className="mail-steps small">
          <li>Intră cu adresa asta în <a href="https://myaccount.google.com/security" target="_blank" rel="noreferrer">contul Google, la Securitate</a> și pornește „Verificarea în doi pași”, dacă nu e pornită.</li>
          <li>Deschide <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">Parole pentru aplicații</a>, scrie „Lumvi” și apasă Creează. Uită-te sus în dreapta să fie contul bun.</li>
          <li>Copiază cele 16 litere și lipește-le aici.</li>
        </ol>
        <input id="m-pass" className="line" required={!a} autoComplete="off" autoCapitalize="none" spellCheck="false" placeholder="abcd efgh ijkl mnop" {...on('pass')} /></div>
        : <button type="button" className="btn ghost" onClick={() => setRepass(true)}>Pune altă parolă pentru aplicații</button>}
      <div className="field"><label htmlFor="m-biz">Numele afacerii</label><input id="m-biz" className="line" required maxLength={60} {...on('business')} /></div>
      <div className="field"><label htmlFor="m-facts">Ce are voie să spună în răspunsuri</label><textarea id="m-facts" rows={6} placeholder={'Program: luni-vineri 9-18\nAdresa: …\nTelefon: …\nCum se comandă: …\nCe facem și ce nu facem: …'} {...on('facts')} /><p className="muted small">Răspunsurile folosesc doar ce scrii aici. Ce nu e aici îți lasă ție de completat.</p></div>
      <div className="field"><label htmlFor="m-sign">Semnătura</label><textarea id="m-sign" rows={3} placeholder={'Cu drag,\nNumele tău'} {...on('signature')} /></div>
      {err && <p className="late small" role="alert">{err}</p>}
      <div className="row">{a && <button type="button" className="btn ghost danger" disabled={busy} onClick={() => confirm(`Scoți ${a.email} din Lumvi? Mesajele rămân în Gmail, dar nu mai apar aici și nu mai ești anunțat.`) && go(undefined, 'DELETE')}>Scoate adresa</button>}<span className="grow" /><button className="btn primary" disabled={busy}>{busy ? 'Verific…' : a ? 'Salvează' : 'Conectează'}</button></div>
    </form>
  );
}

function Cats({ st, act }) {
  const [name, setName] = useState('');
  const mode = (c, m) => (m !== 'auto' || confirm(`Lumvi va trimite singur, fără să te întrebe, răspunsuri la mesajele din „${c.name}”, scrise doar din datele afacerii puse de tine, cel mult unul pe zi unui client și ${st.cap} pe zi de la o adresă. Pornești?`)) && act('/cats/' + c.id, { mode: m }, 'PATCH');
  const text = (c, k) => ({ defaultValue: c[k], onBlur: (e) => e.target.value.trim() !== c[k] && act('/cats/' + c.id, { [k]: e.target.value }, 'PATCH') });
  return <>
    {st.cats.map((c) => <div key={c.id} className="mail-cat">
      <div className="row"><input className="line grow" aria-label="Numele categoriei" maxLength={60} {...text(c, 'name')} /><button className="icon-btn" aria-label={'Șterge categoria ' + c.name} onClick={() => confirm(`Ștergi categoria „${c.name}”? Conversațiile rămân.`) && act('/cats/' + c.id, undefined, 'DELETE')}><Icon n="trash" size={16} /></button></div>
      <input className="line small" aria-label={'Ce intră la ' + c.name} placeholder="Ce fel de mesaje intră aici" maxLength={200} {...text(c, 'hint')} />
      <select aria-label={'Ce fac la ' + c.name} value={c.mode} onChange={(e) => mode(c, e.target.value)}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
    </div>)}
    <form className="row" onSubmit={(e) => { e.preventDefault(); act('/cats', { name, hint: '' }).then((ok) => ok && setName('')); }}><input className="line grow" value={name} onChange={(e) => setName(e.target.value)} placeholder="Categorie nouă" aria-label="Categorie nouă" maxLength={60} /><button className="btn primary" disabled={!name.trim()}>Adaugă</button></form>
  </>;
}

function Rules({ st, act, openThread }) {
  const [log, setLog] = useState(null);
  useEffect(() => { mailApi('/log').then(setLog).catch(() => {}); }, []);
  const { stop, quiet } = st.settings, hour = (i) => <select aria-label={i ? 'Liniște până la' : 'Liniște de la'} value={quiet[i]} onChange={(e) => act('/settings', { quiet: i ? [quiet[0], +e.target.value] : [+e.target.value, quiet[1]] }, 'PATCH')}>{[...Array(24).keys()].map((h) => <option key={h} value={h}>{h}:00</option>)}</select>;
  return <>
    <div className="field"><label>Răspunsuri automate</label>
      <button className={'btn ' + (stop ? 'primary' : 'ghost danger')} onClick={() => act('/settings', { stop: !stop }, 'PATCH')}>{stop ? 'Pornește din nou răspunsurile automate' : 'Oprește toate răspunsurile automate'}</button>
      <p className="muted small">{stop ? 'Acum nu pleacă nimic singur.' : st.cats.some((c) => c.mode === 'auto') ? 'Pleacă singure doar răspunsurile din categoriile puse pe „Răspunde automat”.' : 'Nicio categorie nu e pe „Răspunde automat”, deci nu pleacă nimic singur.'} Când clientul întreabă ceva ce nu ai scris, se plânge sau cere ceva legal, răspunsul te așteaptă pe tine.</p></div>
    <div className="field"><label>Fără notificări între</label><div className="row mail-hours">{hour(0)}<span>și</span>{hour(1)}</div><p className="muted small">Ce vine noaptea te anunță dimineața.</p></div>
    <div className="field"><label>Ce a plecat automat</label>
      {log && !log.length && <p className="muted small">Nimic până acum.</p>}
      <div className="list">{(log || []).map((o) => <button key={o.id} className="task mail-row" onClick={() => openThread(o.thread)}><span className="task-main"><span className="task-title">{o.to_addr}</span><span className="task-meta"><span className="muted">{o.text}</span></span><span className="small muted">{o.business} · {when(o.sent)}{o.status === 'unknown' && ' · nu știu sigur dacă a plecat'}</span></span></button>)}</div></div>
  </>;
}

// the mail of every business sits behind this password, so it is asked once and must be a good one
function Confirm() {
  const [old, setOld] = useState('');
  const [next, setNext] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { await setPassword(old, next ?? undefined); await refreshMail(); } catch (x) { if (x.need === 'next') setNext(next ?? ''); setErr(next === null && x.need ? `${x.message}. Alege una nouă, restul dispozitivelor o vor cere o dată.` : x.message); }
    setBusy(false);
  };
  return (
    <div className="view"><h1>Clienți</h1><form className="card mail-pass" onSubmit={go}>
      <p>Aici vor fi mesajele clienților tăi, așa că întâi verific parola profilului. O scrii o singură dată.</p>
      <input className="line" type="password" autoComplete="current-password" value={old} onChange={(e) => setOld(e.target.value)} placeholder="Parola de acum" aria-label="Parola de acum" />
      {next !== null && <input className="line" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} placeholder="Parola nouă, minim 10 caractere" aria-label="Parola nouă" autoFocus />}
      {err && <p className="late small" role="alert">{err}</p>}
      <button className="btn primary" disabled={busy || !old || next === ''}>{next === null ? 'Continuă' : 'Salvează parola nouă'}</button>
    </form></div>
  );
}
