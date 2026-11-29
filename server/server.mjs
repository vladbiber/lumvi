import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import * as gcal from './gcal.mjs';
import * as codex from './codex.mjs';
import * as jarvis from './jarvis.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8790;
const DATA = process.env.LUMVI_DATA || path.join(ROOT, '..', 'data');
const WEB = process.env.LUMVI_WEB || path.join(ROOT, '..', 'web', 'dist');
const CLIP_TTL = 2 * 3600 * 1000;
fs.mkdirSync(DATA, { recursive: true });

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

const nextSeq = () => (db.prepare('SELECT COALESCE(MAX(seq),0)+1 s FROM items').get().s);

function hashPass(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
function checkPass(pw, stored) {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pw, salt, 32));
}

const fails = new Map();
function login({ name, password }) {
  const p = db.prepare('SELECT * FROM profiles WHERE name=?').get(String(name || ''));
  if (!p || typeof password !== 'string' || password.length < 4) return { status: 400, body: { error: 'Parola trebuie să aibă minim 4 caractere' } };
  const f = fails.get(p.id) || { n: 0, until: 0 };
  if (f.until > Date.now()) return { status: 429, body: { error: 'Prea multe încercări, mai așteaptă un minut' } };
  if (!p.pass) db.prepare('UPDATE profiles SET pass=? WHERE id=?').run(hashPass(password), p.id);
  else if (!checkPass(password, p.pass)) {
    f.n++; if (f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; }
    fails.set(p.id, f);
    return { status: 401, body: { error: 'Parolă greșită' } };
  }
  fails.delete(p.id);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(token, p.id, Date.now());
  return { status: 200, body: { token, profile: { id: p.id, name: p.name } } };
}

function auth(req, url) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '') || url.searchParams.get('t');
  if (!t) return null;
  const s = db.prepare('SELECT p.id,p.name FROM sessions s JOIN profiles p ON p.id=s.profile WHERE s.token=?').get(t);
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

  if (p === '/api/me') return send(res, 200, { ...me, google: gcal.connected(me.id) });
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

  if (p.startsWith('/api/jarvis')) return jarvis.route(req, res, url, me, { json, send });
  if (p.startsWith('/api/codex')) return codex.route(req, res, url, me, { json, send });
  if (p.startsWith('/api/gcal')) return gcal.route(req, res, url, me, { json, send });
  send(res, 404, { error: 'Nu există' });
}

gcal.init({ db, upsert, dataDir: DATA });
codex.init({ dataDir: DATA });
jarvis.init({ db, upsert, dataDir: DATA });

http.createServer((req, res) => route(req, res).catch((e) => {
  console.error(e);
  if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Eroare server' });
})).listen(PORT, () => console.log(`lumvi pe :${PORT}`));
