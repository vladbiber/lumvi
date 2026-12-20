import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import * as gcal from './gcal.mjs';
import * as codex from './codex.mjs';
import * as jarvis from './jarvis.mjs';
import * as mail from './mail.mjs';
import { hashPass, checkPass, weak, newClaim, sameCode, outside, SESSION_MS } from './access.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8790;
const DATA = process.env.LUMVI_DATA || path.join(ROOT, '..', 'data');
const WEB = process.env.LUMVI_WEB || path.join(ROOT, '..', 'web', 'dist');
const CLIP_TTL = 2 * 3600 * 1000;
process.umask(0o077);
fs.mkdirSync(DATA, { recursive: true });
fs.chmodSync(DATA, 0o700);
for (const f of fs.readdirSync(DATA)) if (f.startsWith('lumvi.db')) fs.chmodSync(path.join(DATA, f), 0o600);

export const db = new DatabaseSync(path.join(DATA, 'lumvi.db'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, name TEXT UNIQUE, pass TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, profile TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, owner TEXT, prev_owner TEXT, kind TEXT, data TEXT, updated INTEGER, deleted INTEGER DEFAULT 0, seq INTEGER);
CREATE INDEX IF NOT EXISTS items_seq ON items(seq);
CREATE TABLE IF NOT EXISTS clips(id TEXT PRIMARY KEY, owner TEXT, kind TEXT, text TEXT, mime TEXT, data BLOB, name TEXT, created INTEGER, expires INTEGER);
CREATE TABLE IF NOT EXISTS google(profile TEXT PRIMARY KEY, refresh TEXT, pulled INTEGER DEFAULT 0);
`);
for (const name of (process.env.LUMVI_PROFILES || 'Ana,Mihai').split(',').map((s) => s.trim()).filter(Boolean))
  db.prepare('INSERT OR IGNORE INTO profiles(id,name,pass) VALUES(?,?,NULL)').run(name.toLowerCase(), name);
const columns = (t) => db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((c) => c.name);
if (!columns('profiles').includes('strong')) db.exec('ALTER TABLE profiles ADD COLUMN strong INTEGER DEFAULT 0; ALTER TABLE profiles ADD COLUMN claim TEXT;');
if (!columns('sessions').includes('used')) { db.exec('ALTER TABLE sessions ADD COLUMN used INTEGER'); db.prepare('UPDATE sessions SET used=?').run(Date.now()); }
// a profile without a password opens only with its code, not for whoever comes first
for (const p of db.prepare('SELECT * FROM profiles WHERE pass IS NULL').all()) {
  const claim = p.claim || newClaim();
  db.prepare('UPDATE profiles SET claim=? WHERE id=?').run(claim, p.id);
  console.log(`${p.name} nu are parolă, cod pentru prima intrare: ${claim}`);
}

const nextSeq = () => (db.prepare('SELECT COALESCE(MAX(seq),0)+1 s FROM items').get().s);

const fails = new Map();
// five wrong tries lock the profile for a minute; ok() does the comparison
function guess(id, ok) {
  const f = fails.get(id) || { n: 0, until: 0 };
  if (f.until > Date.now()) return { status: 429, body: { error: 'Prea multe încercări, mai așteaptă un minut' } };
  if (ok()) { fails.delete(id); return null; }
  f.n++; if (f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; }
  fails.set(id, f);
  return { status: 401, body: { error: 'Parolă greșită' } };
}
function login({ name, password, code }) {
  const p = db.prepare('SELECT * FROM profiles WHERE name=?').get(String(name || ''));
  if (!p || typeof password !== 'string' || !password) return { status: 400, body: { error: 'Scrie parola' } };
  if (!p.pass) {
    const no = guess(p.id, () => sameCode(code, p.claim));
    if (no) return no.status === 401 ? { status: 401, body: { error: 'Codul pentru prima intrare nu e bun' } } : no;
    const w = weak(password, p.name); if (w) return { status: 400, body: { error: w } };
    db.prepare('UPDATE profiles SET pass=?, strong=1, claim=NULL WHERE id=?').run(hashPass(password), p.id);
  } else {
    const no = guess(p.id, () => checkPass(password, p.pass)); if (no) return no;
    db.prepare('UPDATE profiles SET strong=? WHERE id=?').run(weak(password, p.name) ? 0 : 1, p.id);
  }
  const token = crypto.randomBytes(32).toString('base64url'), now = Date.now();
  db.prepare('DELETE FROM sessions WHERE used<?').run(now - SESSION_MS);
  db.prepare('INSERT INTO sessions(token,profile,created,used) VALUES(?,?,?,?)').run(token, p.id, now, now);
  return { status: 200, body: { token, profile: { id: p.id, name: p.name } } };
}
// confirms the password, or changes it and logs out every other device
function password(me, { old, next }) {
  const p = db.prepare('SELECT * FROM profiles WHERE id=?').get(me.id);
  const no = guess(p.id, () => typeof old === 'string' && checkPass(old, p.pass)); if (no) return { ...no, status: no.status === 401 ? 400 : no.status };
  const w = weak(next ?? old, p.name);
  if (w) return { status: 400, body: { error: w, need: 'next' } };
  db.prepare('UPDATE profiles SET pass=?, strong=1 WHERE id=?').run(next ? hashPass(next) : p.pass, p.id);
  if (next) db.prepare('DELETE FROM sessions WHERE profile=? AND token<>?').run(p.id, me.token);
  return { status: 200, body: { ok: true } };
}

// the token is in the address only for images, which cannot send headers
function auth(req, url) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '') || (/^\/api\/clips\/[\w-]+\/raw$/.test(url.pathname) && url.searchParams.get('t'));
  if (!t) return null;
  const now = Date.now(), s = db.prepare('SELECT p.id,p.name,p.strong,s.token,s.used FROM sessions s JOIN profiles p ON p.id=s.profile WHERE s.token=? AND s.used>?').get(t, now - SESSION_MS);
  if (s && now - s.used > 36e5) db.prepare('UPDATE sessions SET used=? WHERE token=?').run(now, t);
  return s || null;
}

const visible = (me, owner) => owner === me || owner === 'shared';

export function pullItems(me, since) {
  const rows = db.prepare('SELECT * FROM items WHERE seq>? ORDER BY seq').all(since);
  const out = [];
  for (const r of rows) {
    if (visible(me, r.owner)) out.push({ ...JSON.parse(r.data), deleted: !!r.deleted, updated: r.updated });
    else if (r.prev_owner && visible(me, r.prev_owner)) out.push({ id: r.id, deleted: true, updated: r.updated });
  }
  return { items: out, seq: db.prepare('SELECT COALESCE(MAX(seq),0) s FROM items').get().s };
}

// last write wins on `updated`; gev (Google event ids) is owned by the server
export function upsert(me, it, { force = false } = {}) {
  if (!it || typeof it.id !== 'string' || !it.id || typeof it.kind !== 'string') return false;
  const owner = it.shared ? 'shared' : me;
  const cur = db.prepare('SELECT * FROM items WHERE id=?').get(it.id);
  if (cur && !visible(me, cur.owner)) return false;
  if (cur && !force && cur.updated > (it.updated || 0)) return false;
  const old = cur ? JSON.parse(cur.data) : {};
  const data = { ...it, gev: old.gev || {} };
  delete data.deleted;
  db.prepare(`INSERT INTO items(id,owner,prev_owner,kind,data,updated,deleted,seq) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET owner=excluded.owner, prev_owner=excluded.prev_owner, kind=excluded.kind,
    data=excluded.data, updated=excluded.updated, deleted=excluded.deleted, seq=excluded.seq`)
    .run(it.id, owner, cur && cur.owner !== owner ? cur.owner : (cur?.prev_owner ?? null), it.kind,
      JSON.stringify(data), it.updated || Date.now(), it.deleted ? 1 : 0, nextSeq());
  if (it.kind === 'task') gcal.mirrorSoon(it.id);
  return true;
}

function clipList(me) {
  return db.prepare("SELECT id,owner,kind,text,mime,name,created,expires FROM clips WHERE (owner=? OR owner='shared') AND expires>? ORDER BY created DESC")
    .all(me, Date.now()).map((c) => ({ ...c, shared: c.owner === 'shared' }));
}
setInterval(() => db.prepare('DELETE FROM clips WHERE expires<=?').run(Date.now()), 60000).unref();

function readBody(req, limit) {
  return new Promise((res, rej) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { rej(Object.assign(new Error('Prea mare'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => res(Buffer.concat(chunks)));
    req.on('error', rej);
  });
}
// shortcut: board photos travel inline as data URLs, so sync bodies can be big; move to a files table if boards get photo-heavy
const json = async (req) => { const b = await readBody(req, 40e6); return b.length ? JSON.parse(b) : {}; };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.apk': 'application/vnd.android.package-archive' };
function serveStatic(res, pathname) {
  let f = path.normalize(path.join(WEB, decodeURIComponent(pathname)));
  if (!f.startsWith(WEB)) return send(res, 403, { error: 'no' });
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(WEB, 'index.html');
  if (!fs.existsSync(f)) return send(res, 404, { error: 'web/dist lipsește' });
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': /\.(html|apk)$|sw\.js$/.test(f) ? 'no-cache' : 'max-age=31536000' });
  fs.createReadStream(f).pipe(res);
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function route(req, res) {
  if (outside(req)) return send(res, 403, { error: 'Lumvi merge doar acasă și prin Tailscale' });
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'authorization, content-type');
  res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE');
  if (req.method === 'OPTIONS') return res.end();
  if (!p.startsWith('/api/')) return serveStatic(res, p);

  if (p === '/api/ping') return send(res, 200, { ok: true, app: 'lumvi' });
  if (p === '/api/profiles') return send(res, 200, db.prepare('SELECT id,name,pass IS NOT NULL AS hasPass FROM profiles').all());
  if (p === '/api/login' && req.method === 'POST') { const r = login(await json(req)); return send(res, r.status, r.body); }

  if (p.startsWith('/api/jarvis/runner')) return jarvis.route(req, res, url, null, { json, send });
  const me = auth(req, url);
  if (!me) return send(res, 401, { error: 'Neautentificat' });

  if (p === '/api/me') return send(res, 200, { id: me.id, name: me.name, strong: !!me.strong, mail: mail.enabled() && me.id === process.env.JARVIS_OWNER, google: gcal.connected(me.id),
    claims: db.prepare('SELECT name, claim FROM profiles WHERE pass IS NULL AND id<>?').all(process.env.JARVIS_OWNER || '') }); // never the owner's, it opens the mail
  if (p === '/api/logout' && req.method === 'POST') {
    const { others } = await json(req);
    db.prepare(others ? 'DELETE FROM sessions WHERE profile=? AND token<>?' : 'DELETE FROM sessions WHERE profile=? AND token=?').run(me.id, me.token);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/password' && req.method === 'POST') { const r = password(me, await json(req)); return send(res, r.status, r.body); }
  if (p === '/api/sync' && req.method === 'GET') return send(res, 200, pullItems(me.id, +url.searchParams.get('since') || 0));
  if (p === '/api/sync' && req.method === 'POST') {
    const { items = [] } = await json(req);
    const ok = items.map((it) => upsert(me.id, it));
    return send(res, 200, { ok });
  }

  if (p === '/api/clips' && req.method === 'GET') return send(res, 200, clipList(me.id));
  if (p === '/api/clips' && req.method === 'POST') {
    const now = Date.now(), id = crypto.randomUUID();
    const owner = url.searchParams.get('shared') === '1' ? 'shared' : me.id;
    if (url.searchParams.get('kind') === 'image') {
      const mime = String(req.headers['content-type'] || '');
      if (!/^image\/(png|jpe?g|gif|webp|avif|heic)$/.test(mime)) return send(res, 400, { error: 'Doar imagini' });
      const buf = await readBody(req, 25e6);
      db.prepare('INSERT INTO clips VALUES(?,?,?,?,?,?,?,?,?)').run(id, owner, 'image', null, mime, buf, url.searchParams.get('name') || 'imagine', now, now + CLIP_TTL);
    } else {
      const { text } = await json(req);
      if (typeof text !== 'string' || !text.trim()) return send(res, 400, { error: 'Gol' });
      db.prepare('INSERT INTO clips VALUES(?,?,?,?,?,?,?,?,?)').run(id, owner, 'text', text, null, null, null, now, now + CLIP_TTL);
    }
    return send(res, 200, clipList(me.id));
  }
  const cm = p.match(/^\/api\/clips\/([\w-]+)(\/raw)?$/);
  if (cm) {
    const c = db.prepare('SELECT * FROM clips WHERE id=? AND expires>?').get(cm[1], Date.now());
    if (!c || !visible(me.id, c.owner)) return send(res, 404, { error: 'Expirat' });
    if (cm[2]) { res.writeHead(200, { 'content-type': c.mime, 'cache-control': 'private, max-age=7200' }); return res.end(c.data); }
    if (req.method === 'DELETE') db.prepare('DELETE FROM clips WHERE id=?').run(c.id);
    if (req.method === 'PATCH') { const b = await json(req); db.prepare('UPDATE clips SET owner=? WHERE id=?').run(b.shared ? 'shared' : me.id, c.id); }
    return send(res, 200, clipList(me.id));
  }

  if (p.startsWith('/api/mail')) return mail.route(req, res, url, me, { json, send });
  if (p.startsWith('/api/jarvis')) return jarvis.route(req, res, url, me, { json, send });
  if (p.startsWith('/api/codex')) return codex.route(req, res, url, me, { json, send });
  if (p.startsWith('/api/gcal')) return gcal.route(req, res, url, me, { json, send });
  send(res, 404, { error: 'Nu există' });
}

gcal.init({ db, upsert, dataDir: DATA });
codex.init({ dataDir: DATA });
jarvis.init({ db, upsert, dataDir: DATA });
await mail.init({ db, wake: () => jarvis.wake('alert') });

http.createServer((req, res) => route(req, res).catch((e) => {
  console.error(e);
  if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Eroare server' });
})).listen(PORT, () => console.log(`lumvi pe :${PORT}`));
