import { useSyncExternalStore } from 'react';

// tiny IndexedDB key-value
const idb = new Promise((res, rej) => {
  const r = indexedDB.open('lumvi', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
const kv = {
  async get(k) { const d = await idb; return new Promise((res) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); },
  async set(k, v) { const d = await idb; return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); },
};

// set at build time, e.g. VITE_LUMVI_SERVERS=http://192.168.1.10/lumvi in web/.env.local
export const DEFAULT_SERVERS = (import.meta.env.VITE_LUMVI_SERVERS || '').split(',').filter(Boolean);
const sameOrigin = typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && !/^appassets/.test(location.hostname) ? [location.origin] : [];

let S = {
  ready: false,
  servers: DEFAULT_SERVERS,
  server: null,          // url that answered last ping
  online: false,
  syncing: false,
  profile: null,         // {id,name}
  tokens: {},            // profileId -> token (asked once per device)
  items: {},             // id -> item (local + cached cloud)
  outbox: [],            // ids waiting to be pushed
  seq: 0,
  google: false,
  clips: [],
  jarvis: null,          // null until the server says; App falls back to the per-profile cache
  mail: null,            // same for Clienți
  mailState: null,       // accounts, categories, how many wait for an answer
  claims: [],            // profiles without a password and their first-login codes
  openMail: 0,           // tapped notifications so far; the thread is in window.lumviThread
};
const subs = new Set();
const emit = () => subs.forEach((f) => f());
const set = (patch) => { S = { ...S, ...patch }; emit(); };
export const useStore = (sel) => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => sel(S));
export const getState = () => S;

const pkey = () => 'p:' + S.profile.id;
async function persist() {
  if (!S.profile) return;
  await kv.set(pkey(), { items: S.items, outbox: S.outbox, seq: S.seq });
  await kv.set('settings', { servers: S.servers, tokens: S.tokens, profile: S.profile });
}

export async function boot() {
  const st = (await kv.get('settings')) || {};
  set({ servers: [...new Set([...(sameOrigin), ...(st.servers || DEFAULT_SERVERS)])], tokens: st.tokens || {}, profile: st.profile || null });
  if (S.profile) await loadProfile(S.profile);
  set({ ready: true });
  findServer();
  setInterval(() => sync(), 15000);
  setInterval(() => S.online && refreshClips(), 30000);
  setInterval(() => document.visibilityState === 'visible' && refreshMail(), 20000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && (sync(), refreshMail()));
  window.addEventListener('online', () => findServer());
}

async function loadProfile(profile) {
  const d = (await kv.get('p:' + profile.id)) || { items: {}, outbox: [], seq: 0 };
  set({ profile, items: d.items, outbox: d.outbox, seq: d.seq, clips: [], google: false, mail: null, mailState: null, claims: [] });
}

async function ping(url) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), 3000);
  try { const r = await fetch(url + '/api/ping', { signal: c.signal }); return r.ok && (await r.json()).app === 'lumvi'; }
  catch { return false; } finally { clearTimeout(t); }
}
export async function findServer() {
  const ok = await Promise.all(S.servers.map(ping));
  const u = S.servers[ok.indexOf(true)];
  if (u) { set({ server: u, online: true }); sync(); refreshClips(); refreshMe(); return u; }
  set({ online: false });
  return null;
}

async function api(path, opts = {}, raw) {
  if (!S.server) throw new Error('Offline');
  const tok = S.profile && S.tokens[S.profile.id];
  const r = await fetch(S.server + path, {
    ...opts,
    headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...(tok && { authorization: 'Bearer ' + tok }), ...opts.headers },
    body: raw ? opts.body : opts.body && JSON.stringify(opts.body),
  }).catch((e) => { set({ online: false }); throw e; });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && S.profile) { const tokens = { ...S.tokens }; delete tokens[S.profile.id]; set({ tokens }); persist(); }
  if (!r.ok) throw Object.assign(new Error(j.error || 'Eroare ' + r.status), { need: j.need, status: r.status });
  return j;
}

export const fetchProfiles = async () => { const u = S.server || (await findServer()); if (!u) throw new Error('Serverul nu răspunde'); return (await fetch(u + '/api/profiles')).json(); };

export async function login(profile, password, code) {
  const r = await fetch(S.server + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: profile.name, password, code }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  set({ tokens: { ...S.tokens, [j.profile.id]: j.token } });
  await switchProfile(j.profile);
}
export async function switchProfile(profile) {
  await persist();
  await loadProfile(profile);
  await persist();
  if (!Object.values(S.items).some((i) => i.kind === 'cat')) seedCats(profile.id);
  sync(); refreshClips(); refreshMe();
}
export async function logout() {
  api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
  try { window.LumviAndroid?.stop(); } catch {}
  const tokens = { ...S.tokens }; delete tokens[S.profile.id];
  set({ tokens, profile: null }); await kv.set('settings', { servers: S.servers, tokens, profile: null });
}
export const hasToken = (pid) => !!S.tokens[pid];

async function refreshMe() {
  try { const me = await api('/api/me'); set({ google: me.google, mail: me.mail, claims: me.claims || [] }); localStorage['mail.' + S.profile.id] = me.mail ? '1' : '0'; } catch {}
  // the phone service needs every address: home and Tailscale
  if (S.mail) try { window.LumviAndroid?.watch(JSON.stringify(S.servers), authInfo().token); } catch {}
  refreshMail();
  try { await api('/api/jarvis/state'); set({ jarvis: true }); } catch { if (S.online) set({ jarvis: false }); }
  if (S.jarvis != null && S.profile) try { localStorage['jarvis.' + S.profile.id] = S.jarvis ? '1' : '0'; } catch {}
}

// ---------- items ----------
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// stable ids + updated:1 so a copy already on the server wins on another device
function seedCats(pid) {
  const cats = [
    { id: 'cat-personal-' + pid, kind: 'cat', title: 'Personal', emoji: '✦', where: 'cloud', shared: false, order: 0 },
    { id: 'cat-comun', kind: 'cat', title: 'Comun', emoji: '◎', where: 'cloud', shared: true, order: 1 },
    { id: 'cat-local-' + pid, kind: 'cat', title: 'Doar pe dispozitiv', emoji: '◇', where: 'local', shared: false, order: 2 },
  ];
  for (const c of cats) save(c);
  const items = { ...S.items };
  for (const c of cats) items[c.id] = { ...items[c.id], updated: 1 };
  set({ items }); persist();
}

export function save(it) {
  const prev = S.items[it.id];
  const cat = it.cat && S.items[it.cat];
  if (cat && it.kind !== 'cat') { it = { ...it, where: cat.where, shared: cat.shared }; }
  if (!it.where) it = { ...it, where: 'cloud' };
  if (it.where === 'local') it = { ...it, shared: false };
  it = { ...prev, ...it, updated: Date.now() };
  const items = { ...S.items, [it.id]: it };
  let outbox = S.outbox;
  if (it.where === 'cloud' || prev?.where === 'cloud') outbox = [...new Set([...outbox, it.id])];
  set({ items, outbox });
  persist(); syncSoon();
  return it;
}
export const remove = (id) => save({ ...S.items[id], deleted: true });

let syncT;
const syncSoon = () => { clearTimeout(syncT); syncT = setTimeout(sync, 700); };

let syncing = false;
export async function sync() {
  if (syncing || !S.profile || !S.tokens[S.profile.id]) return;
  if (!S.online && !(await findServer())) return;
  syncing = true; set({ syncing: true });
  const pid = S.profile.id, same = () => S.profile?.id === pid;
  try {
    // 50 at a time, so a board full of photos can't push one request past the server limit
    const sent = S.outbox.slice(0, 50);
    if (sent.length) {
      // an item moved to local is sent as a tombstone so the server copy disappears
      const payload = sent.map((id) => S.items[id]).filter(Boolean).map((it) => it.where === 'local' ? { id: it.id, kind: it.kind, deleted: true, updated: it.updated } : it);
      const { ok } = await api('/api/sync', { method: 'POST', body: { items: payload } });
      if (!same()) return;
      if (ok.includes(false)) set({ seq: 0 }); // server had something newer: re-pull everything
      set({ outbox: S.outbox.filter((id) => !sent.includes(id) || S.items[id]?.updated > (payload.find((p) => p.id === id)?.updated || 0)) });
    }
    const { items: incoming, seq } = await api('/api/sync?since=' + S.seq);
    if (!same()) return;
    const items = { ...S.items };
    for (const it of incoming) {
      const mine = items[it.id];
      if (mine?.where === 'local') continue;
      if (S.outbox.includes(it.id) && mine && mine.updated > it.updated) continue;
      items[it.id] = { ...it, where: 'cloud' };
    }
    // rewriting on every idle sync risked a kill mid-write, after which chromium drops the whole database
    const changed = sent.length || seq !== S.seq;
    set({ items, seq, online: true, syncErr: null });
    if (changed) await persist();
    if (S.outbox.some((id) => !sent.includes(id))) syncSoon();
  } catch (e) { console.warn('sync', e.message); if (same() && S.online) set({ syncErr: e.message }); }
  finally { syncing = false; set({ syncing: false }); }
}

// ---------- clipboard (always on the server: it exists to move things between devices) ----------
export async function refreshClips() { if (S.profile && S.tokens[S.profile.id]) try { set({ clips: await api('/api/clips') }); } catch {} }
export const addClipText = async (text, shared) => set({ clips: await api('/api/clips' + (shared ? '?shared=1' : ''), { method: 'POST', body: { text } }) });
export const addClipImage = async (file, shared) => set({ clips: await api(`/api/clips?kind=image&name=${encodeURIComponent(file.name || 'imagine')}${shared ? '&shared=1' : ''}`, { method: 'POST', body: file, headers: { 'content-type': file.type } }, true) });
export const delClip = async (id) => set({ clips: await api('/api/clips/' + id, { method: 'DELETE' }) });
export const shareClip = async (id, shared) => set({ clips: await api('/api/clips/' + id, { method: 'PATCH', body: { shared } }) });
export const clipUrl = (id) => `${S.server}/api/clips/${id}/raw?t=${S.tokens[S.profile.id]}`;

// ---------- google ----------
export const gEvents = (from, to) => api(`/api/gcal/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
export const gAdd = (title, due) => api('/api/gcal/events', { method: 'POST', body: { title, due } });
export const gDel = (id) => api('/api/gcal/events/' + id, { method: 'DELETE' });
export const gAuthUrl = (redirect) => api('/api/gcal/authurl?redirect=' + encodeURIComponent(redirect));
// the OAuth redirect reloads the app, so wait for boot and a server before spending the one-time code
async function online() {
  for (let i = 0; i < 100 && !S.ready; i++) await new Promise((r) => setTimeout(r, 50));
  return S.server || findServer();
}
export const gExchange = async (code, redirect) => { await online(); await api('/api/gcal/exchange', { method: 'POST', body: { code, redirect } }); set({ google: true }); };
export const gDisconnect = async () => { await api('/api/gcal/disconnect', { method: 'POST' }); set({ google: false }); };

export async function setServers(list) { set({ servers: list }); await persist(); findServer(); }

export const codexStart = (body) => api('/api/codex', { method: 'POST', body });
export const codexGet = (id) => api('/api/codex/' + id);
export const codexStop = (id) => api('/api/codex/' + id, { method: 'DELETE' });

export const jarvisGet = (p) => api('/api/jarvis' + p);
export const jarvisPost = (p, body) => api('/api/jarvis' + p, { method: 'POST', body });
export const jarvisDel = (p) => api('/api/jarvis' + p, { method: 'DELETE' });
export async function jarvisTts(text) {
  const r = await fetch(S.server + '/api/jarvis/tts', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + S.tokens[S.profile.id] }, body: JSON.stringify({ text }) });
  if (!r.ok) throw new Error('tts ' + r.status);
  return r.blob();
}
export const authInfo = () => ({ server: S.server, token: S.profile && S.tokens[S.profile.id] });

export const logoutOthers = () => api('/api/logout', { method: 'POST', body: { others: true } });
export const setPassword = (old, next) => api('/api/password', { method: 'POST', body: { old, next } });
export const mailApi = (p, body, method = body ? 'POST' : 'GET') => api('/api/mail' + p, { method, body });
export async function refreshMail() {
  if (!S.mail || !S.online) return;
  const pid = S.profile?.id;
  try { const m = await mailApi('/state'); if (S.profile?.id === pid) set({ mailState: m }); }
  catch (e) { if (e.need) set({ mailState: { need: e.need } }); }
}
export const setMailState = (mailState) => set({ mailState });
// the Android app calls this when a client notification is tapped
window.lumviMail = (thread) => { window.lumviThread = thread; set({ openMail: S.openMail + 1 }); };
