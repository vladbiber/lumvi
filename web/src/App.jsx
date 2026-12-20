import { useEffect, useState } from 'react';
import { useStore, boot, fetchProfiles, login, switchProfile, hasToken, logout, setServers, findServer, sync, gAuthUrl, gExchange, gDisconnect, save, uid, remove, logoutOthers, setPassword } from './store.js';
import { Today, Notes, Tasks, Calendar, Projects, Clipboard, Editor, useCats } from './views.jsx';
import { Icon, Sheet, Toast } from './ui.jsx';
import { Boards } from './board.jsx';
import { Jarvis } from './jarvis.jsx';
import { Mail } from './mail.jsx';

// phone tab bar: the rest sits under "Mai mult"
const TABS = ['jarvis', 'mail', 'today', 'tasks', 'notes'], TABS_NO_J = ['today', 'tasks', 'notes', 'cal'];
const NAV = [['today', 'Azi', 'today'], ['notes', 'Notițe', 'notes'], ['tasks', 'Sarcini', 'tasks'], ['cal', 'Calendar', 'cal'], ['proj', 'Proiecte', 'proj'], ['board', 'Table', 'board'], ['clip', 'Clipboard', 'clip']];
const isLoopback = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

function useTheme() {
  const [t, setT] = useState(() => { try { return localStorage.theme || 'auto'; } catch { return 'auto'; } });
  useEffect(() => { if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; try { localStorage.theme = t; } catch {} }, [t]);
  return [t, setT];
}

// stable color per profile name
const av = (p) => ({ '--h': [...p.name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7) });

export default function App() {
  const ready = useStore((s) => s.ready), profile = useStore((s) => s.profile), tokens = useStore((s) => s.tokens);
  useEffect(() => { boot(); }, []);
  if (!ready) return <div className="splash"><Logo big /></div>;
  if (!profile || !tokens[profile.id]) return <Login />;
  return <Shell />;
}

const Logo = ({ big }) => (
  <span className={'logo' + (big ? ' big' : '')}><svg viewBox="0 0 32 32" width={big ? 44 : 26} height={big ? 44 : 26} aria-hidden="true"><rect width="32" height="32" rx="10" fill="var(--accent)" /><path d="M10 8v16h12" stroke="var(--lime)" strokeWidth="3.4" fill="none" strokeLinecap="round" strokeLinejoin="round" /><circle cx="21.5" cy="10.5" r="2.6" fill="#fff" /></svg>Lumvi</span>
);

function Login({ onDone }) {
  const [profiles, setProfiles] = useState(null);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState(null);
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => { setErr(''); fetchProfiles().then(setProfiles).catch((e) => setErr(e.message)); };
  useEffect(load, []);
  const go = async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { await login(pick, pw, code); onDone?.(); } catch (x) { setErr(x.message); } setBusy(false); };
  return (
    <div className="login">
      <div className="login-card">
        <Logo big />
        <p className="sub">Notițe, sarcini, proiecte și un clipboard care se golește singur.</p>
        {!profiles && !err && <p className="muted">Caut serverul…</p>}
        {err && !profiles && <><p className="late">{err}</p><ServerEdit /><button className="btn primary" onClick={load}>Încearcă din nou</button></>}
        {profiles && !pick && <div className="profiles">{profiles.map((p) => (
          <button key={p.id} className="profile" onClick={() => hasToken(p.id) ? (switchProfile(p), onDone?.()) : setPick(p)}>
            <span className="avatar" style={av(p)}>{p.name[0]}</span><b>{p.name}</b><span className="muted small">{hasToken(p.id) ? 'deschide' : p.hasPass ? 'intră' : 'prima intrare'}</span>
          </button>
        ))}</div>}
        {pick && <form onSubmit={go} className="pw">
          <span className="avatar" style={av(pick)}>{pick.name[0]}</span>
          <p>{pick.hasPass ? `Parola pentru ${pick.name}` : `Prima intrare pentru ${pick.name}. Codul îl vezi în Setări, pe un dispozitiv unde Lumvi e deja deschis.`}</p>
          {!pick.hasPass && <input value={code} onChange={(e) => setCode(e.target.value)} autoFocus placeholder="Codul, de exemplu 1A2B3-4C5D6" aria-label="Codul pentru prima intrare" autoCapitalize="characters" autoComplete="off" />}
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus={pick.hasPass} placeholder={pick.hasPass ? 'Parolă' : 'Parolă nouă, minim 10 caractere'} aria-label="Parolă" />
          {err && <p className="late small">{err}</p>}
          <div className="row"><button type="button" className="btn ghost" onClick={() => { setPick(null); setPw(''); setCode(''); setErr(''); }}>Înapoi</button><button className="btn primary" disabled={busy || !pw || (!pick.hasPass && !code)}>{pick.hasPass ? 'Intră' : 'Salvează și intră'}</button></div>
        </form>}
      </div>
    </div>
  );
}

function ServerEdit() {
  const servers = useStore((s) => s.servers);
  const [v, setV] = useState(servers.join('\n'));
  return (
    <div className="field"><label>Adrese server (prima care răspunde e folosită)</label>
      <textarea rows={3} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => setServers(v.split('\n').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean))} spellCheck="false" /></div>
  );
}

function Settings({ onClose, toast }) {
  const profile = useStore((s) => s.profile), google = useStore((s) => s.google), server = useStore((s) => s.server), online = useStore((s) => s.online), claims = useStore((s) => s.claims);
  const cats = useCats();
  const [theme, setTheme] = useTheme();
  const connect = async () => { try { const { url } = await gAuthUrl(location.origin + '/'); location.href = url; } catch (e) { toast(e.message); } };
  return (
    <Sheet open onClose={onClose} title="Setări">
      <div className="editor">
        <div className="field"><label>Profil</label><div className="row"><span className="avatar" style={av(profile)}>{profile.name[0]}</span><b>{profile.name}</b><span className="grow" /><button className="btn ghost" onClick={logout}>Ieși din profil</button></div>
          <Password toast={toast} />
          {claims.map((c) => <p key={c.name} className="small">{c.name} nu are încă parolă. Codul pentru prima intrare: <code>{c.claim}</code></p>)}</div>
        <div className="field"><label>Google Calendar</label>
          {google ? <div className="row"><span className="where w-cloud"><Icon n="google" size={16} />Conectat, sarcinile cu dată apar în calendar</span><span className="grow" /><button className="btn ghost" onClick={() => gDisconnect().catch((e) => toast(e.message))}>Deconectează</button></div>
            : isLoopback ? <button className="btn primary" onClick={connect}><Icon n="google" size={18} />Conectează Google Calendar</button>
              : <p className="muted small">Google nu permite logarea din aplicația de telefon. Deschide Lumvi pe Linux, intră pe profilul {profile.name} și conectează de acolo. Apoi merge și pe telefon.</p>}
        </div>
        <div className="field"><label>Locuri</label>
          <p className="muted small">Ce pui într-un loc cu norișor ajunge singur pe server. Ce e „pe dispozitiv” rămâne doar aici.</p>
          <div className="cats">{cats.map((c) => <CatRow key={c.id} c={c} />)}</div>
          <button className="btn ghost" onClick={() => save({ id: uid(), kind: 'cat', title: 'Loc nou', emoji: '●', where: 'cloud', shared: false, order: cats.length })}><Icon n="plus" size={16} />Loc nou</button>
        </div>
        <div className="field"><label>Conexiune</label><p className="small">{online ? <>Conectat la <code>{server}</code></> : 'Offline, lucrez local și trimit când revine conexiunea.'}</p><ServerEdit /><button className="btn ghost" onClick={findServer}>Reconectează</button></div>
        <div className="field"><label>Temă</label><div className="seg">{[['auto', 'Automat'], ['light', 'Deschis'], ['dark', 'Întunecat']].map(([k, l]) => <button key={k} className={theme === k ? 'on' : ''} onClick={() => setTheme(k)}>{l}</button>)}</div></div>
      </div>
    </Sheet>
  );
}

function Password({ toast }) {
  const [open, setOpen] = useState(false);
  const go = (e) => { e.preventDefault(); const f = new FormData(e.target); setPassword(f.get('old'), f.get('next')).then(() => { setOpen(false); toast('Parolă schimbată'); }).catch((x) => toast(x.message)); };
  if (!open) return <div className="row"><button className="btn ghost" onClick={() => setOpen(true)}>Schimbă parola</button><button className="btn ghost" onClick={() => logoutOthers().then(() => toast('Celelalte dispozitive au ieșit din cont')).catch((e) => toast(e.message))}>Ieși de pe celelalte dispozitive</button></div>;
  return <form className="editor" onSubmit={go}><input className="line" name="old" type="password" required autoComplete="current-password" placeholder="Parola de acum" aria-label="Parola de acum" /><input className="line" name="next" type="password" required minLength={10} autoComplete="new-password" placeholder="Parola nouă, minim 10 caractere" aria-label="Parola nouă" /><p className="muted small">Celelalte dispozitive vor cere parola nouă o dată.</p><div className="row"><button type="button" className="btn ghost" onClick={() => setOpen(false)}>Renunță</button><button className="btn primary">Salvează</button></div></form>;
}

function CatRow({ c }) {
  const up = (p) => save({ ...c, ...p });
  const place = c.where === 'local' ? 'local' : c.shared ? 'shared' : 'cloud';
  const setPlace = (k) => up({ where: k === 'local' ? 'local' : 'cloud', shared: k === 'shared' });
  return (
    <div className="cat-row">
      <input className="emoji" value={c.emoji} onChange={(e) => up({ emoji: e.target.value.slice(-2) })} aria-label="Simbol" />
      <input value={c.title} onChange={(e) => up({ title: e.target.value })} aria-label="Nume loc" />
      <div className="seg sm">{[['cloud', 'cloud', 'Server'], ['shared', 'users', 'Comun'], ['local', 'device', 'Dispozitiv']].map(([k, n, l]) => <button key={k} className={place === k ? 'on' : ''} onClick={() => setPlace(k)} title={l} aria-label={l}><Icon n={n} size={16} /></button>)}</div>
      <button className="icon-btn" aria-label="Șterge locul" onClick={() => confirm(`Ștergi locul „${c.title}”? Notițele din el rămân.`) && remove(c.id)}><Icon n="trash" size={16} /></button>
    </div>
  );
}

function Shell() {
  const [view, setView] = useState(() => { try { return sessionStorage.view || 'jarvis'; } catch { return 'jarvis'; } });
  const [more, setMore] = useState(false);
  const [edit, setEdit] = useState(null);
  const [focusProj, setFocusProj] = useState(null);
  const [settings, setSettings] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const [msg, setMsg] = useState('');
  const profile = useStore((s) => s.profile), jx = useStore((s) => s.jarvis);
  const hasJarvis = jx ?? (() => { try { return localStorage['jarvis.' + profile.id] === '1'; } catch { return false; } })();
  const mx = useStore((s) => s.mail), unanswered = useStore((s) => s.mailState?.open || 0), tapped = useStore((s) => s.openMail);
  const hasMail = mx ?? (() => { try { return localStorage['mail.' + profile.id] === '1'; } catch { return false; } })();
  const nav = [...(hasJarvis ? [['jarvis', 'Jarvis', 'spark']] : []), ...(hasMail ? [['mail', 'Clienți', 'mail']] : []), ...NAV];
  const cur = nav.some(([k]) => k === view) ? view : 'today', tabs = (hasJarvis || hasMail ? TABS : TABS_NO_J).map((k) => nav.find(([x]) => x === k)).filter(Boolean);
  const online = useStore((s) => s.online), syncing = useStore((s) => s.syncing), pending = useStore((s) => s.outbox.length), syncErr = useStore((s) => s.syncErr);
  useTheme();
  const toast = (m) => { setMsg(m); setTimeout(() => setMsg(''), 2200); };
  const go = (v, projId) => { setView(v); try { sessionStorage.view = v; } catch {} if (projId) setFocusProj(projId); scrollTo(0, 0); };

  useEffect(() => {
    const code = new URLSearchParams(location.search).get('code');
    if (!code) return;
    history.replaceState(null, '', location.pathname);
    gExchange(code, location.origin + '/').then(() => toast('Google Calendar conectat')).catch((e) => toast(e.message));
  }, []);

  useEffect(() => { if (tapped) go('mail'); }, [tapped]);

  const badge = (k) => k === 'mail' && unanswered > 0 && <b className="badge" aria-label={`${unanswered} fără răspuns`}>{unanswered}</b>;
  const V = { jarvis: Jarvis, mail: Mail, today: Today, notes: Notes, tasks: Tasks, cal: Calendar, proj: Projects, board: Boards, clip: Clipboard }[cur] || Today;
  const status = !online ? 'Offline' : syncErr && !syncing ? 'Nu se sincronizează' : syncing || pending ? 'Se sincronizează' : 'Sincronizat';
  return (
    <div className="app">
      <aside className="side">
        <Logo />
        <nav>{nav.map(([k, l, i]) => <button key={k} className={cur === k ? 'on' : ''} onClick={() => go(k)}><Icon n={i} />{l}{badge(k)}</button>)}</nav>
        <span className="grow" />
        <button className="side-set" onClick={() => setSettings(true)}><Icon n="gear" />Setări</button>
      </aside>
      <div className="main">
        <div className="top">
          <span className="mobile-logo"><Logo /></span>
          <span className="grow" />
          <button className={'sync ' + (online && !(syncErr && !syncing) ? (syncing || pending ? 'busy' : 'ok') : 'off')} onClick={sync} title={syncErr ? `${status}: ${syncErr}. Apasă să reîncerci.` : status}><i />{status}</button>
          <button className="icon-btn mobile-only" onClick={() => setSettings(true)} aria-label="Setări"><Icon n="gear" /></button>
          <button className="avatar btn-av" style={av(profile)} onClick={() => setSwitcher(true)} aria-label={'Profil ' + profile.name}>{profile.name[0]}</button>
        </div>
        <V open={setEdit} go={go} toast={toast} focus={focusProj} setFocus={setFocusProj} />
      </div>
      <nav className="tabbar">
        {tabs.map(([k, l, i]) => <button key={k} className={cur === k ? 'on' : ''} onClick={() => go(k)} aria-label={l}><Icon n={i} size={22} /><span>{l}</span>{badge(k)}</button>)}
        <button className={tabs.some(([k]) => k === cur) ? '' : 'on'} onClick={() => setMore(true)} aria-label="Mai mult"><Icon n="more" size={22} /><span>Mai mult</span></button>
      </nav>
      {more && <Sheet open onClose={() => setMore(false)} title="Mai mult"><div className="more-list">
        {nav.filter((n) => !tabs.includes(n)).map(([k, l, i]) => <button key={k} className={cur === k ? 'on' : ''} onClick={() => { setMore(false); go(k); }}><Icon n={i} size={22} />{l}</button>)}
        <button onClick={() => { setMore(false); setSettings(true); }}><Icon n="gear" size={22} />Setări</button>
      </div></Sheet>}
      {edit && <Editor id={edit} onClose={() => setEdit(null)} />}
      {settings && <Settings onClose={() => setSettings(false)} toast={toast} />}
      {switcher && <Sheet open onClose={() => setSwitcher(false)} title="Schimbă profilul"><Login onDone={() => setSwitcher(false)} /></Sheet>}
      <Toast msg={msg} />
    </div>
  );
}

