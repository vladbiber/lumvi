import fs from 'node:fs';
import path from 'node:path';

const TZ = 'Europe/Bucharest';
const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
let db, upsert, clientFile;
const tokens = new Map();
const timers = new Map();

export function init(ctx) {
  ({ db, upsert } = ctx);
  clientFile = path.join(ctx.dataDir, 'google-client.json');
  setInterval(() => pullAll().catch((e) => console.error('gcal pull', e.message)), 90000).unref();
}

export const connected = (pid) => !!db.prepare('SELECT 1 FROM google WHERE profile=?').get(pid);

function client() {
  const j = JSON.parse(fs.readFileSync(clientFile, 'utf8'));
  return j.installed || j.web;
}

async function access(pid) {
  const t = tokens.get(pid);
  if (t && t.exp > Date.now() + 60000) return t.token;
  const row = db.prepare('SELECT refresh FROM google WHERE profile=?').get(pid);
  if (!row) throw new Error('Google neconectat');
  const c = client();
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: row.refresh, grant_type: 'refresh_token' }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Google token: ' + (j.error_description || j.error));
  tokens.set(pid, { token: j.access_token, exp: Date.now() + j.expires_in * 1000 });
  return j.access_token;
}

async function g(pid, method, url, body) {
  const r = await fetch(url, {
    method,
    headers: { authorization: 'Bearer ' + (await access(pid)), 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 204 || r.status === 410) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error?.message || 'Google ' + r.status), { status: r.status });
  return j;
}

// due: "YYYY-MM-DD" (all day) or "YYYY-MM-DDTHH:MM" (local Bucharest time)
export function dueToEvent(due, end) {
  if (!due.includes('T')) {
    const d = new Date(due + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1);
    return { start: { date: due, dateTime: null }, end: { date: d.toISOString().slice(0, 10), dateTime: null } };
  }
  const d = new Date(due + ':00Z'); d.setUTCMinutes(d.getUTCMinutes() + 30);
  const to = end && end > due ? end : d.toISOString().slice(0, 16);
  return { start: { dateTime: due + ':00', timeZone: TZ, date: null }, end: { dateTime: to + ':00', timeZone: TZ, date: null } };
}
export function eventToDue(ev) {
  if (ev.start?.date) return ev.start.date;
  const s = new Date(ev.start.dateTime).toLocaleString('sv-SE', { timeZone: TZ });
  return s.slice(0, 16).replace(' ', 'T');
}

export function mirrorSoon(id) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => { timers.delete(id); mirror(id).catch((e) => console.error('gcal mirror', e.message)); }, 1500));
}

async function mirror(id) {
  const row = db.prepare('SELECT * FROM items WHERE id=?').get(id);
  if (!row) return;
  const it = JSON.parse(row.data);
  const gev = { ...(it.gev || {}) };
  for (const { profile: pid } of db.prepare('SELECT profile FROM google').all()) {
    const want = !row.deleted && it.due && (row.owner === pid || row.owner === 'shared');
    try {
      if (!want) {
        if (gev[pid]) { await g(pid, 'DELETE', `${API}/${gev[pid]}`); delete gev[pid]; }
        continue;
      }
      const body = {
        summary: (it.done ? '✓ ' : '') + (it.title || 'Sarcină'),
        description: it.body || '',
        ...dueToEvent(it.due),
        extendedProperties: { private: { lumvi: '1', lumviId: it.id } },
      };
      if (gev[pid]) {
        try { await g(pid, 'PATCH', `${API}/${gev[pid]}`, body); continue; } catch (e) { if (e.status !== 404) throw e; }
      }
      gev[pid] = (await g(pid, 'POST', API, body)).id;
    } catch (e) { console.error('gcal', pid, e.message); }
  }
  const fresh = db.prepare('SELECT data FROM items WHERE id=?').get(id);
  const d = JSON.parse(fresh.data); d.gev = gev;
  db.prepare('UPDATE items SET data=? WHERE id=?').run(JSON.stringify(d), id);
}

async function pullAll() {
  for (const { profile: pid, pulled } of db.prepare('SELECT * FROM google').all())
    await pullOne(pid, pulled).catch((e) => console.error('gcal pull', pid, e.message));
}

async function pullOne(pid, pulled) {
  {
    const started = Date.now();
    const q = new URLSearchParams({ privateExtendedProperty: 'lumvi=1', showDeleted: 'true', maxResults: '250' });
    if (pulled) q.set('updatedMin', new Date(pulled - 60000).toISOString());
    const { items = [] } = await g(pid, 'GET', `${API}?${q}`);
    for (const ev of items) {
      const lid = ev.extendedProperties?.private?.lumviId;
      const row = lid && db.prepare('SELECT * FROM items WHERE id=?').get(lid);
      if (!row || row.deleted) continue;
      const it = JSON.parse(row.data);
      if ((it.gev || {})[pid] !== ev.id) continue;
      // a Lumvi edit newer than the event (or still being mirrored) wins over the old Google copy
      if (timers.has(lid) || row.updated > Date.parse(ev.updated)) continue;
      const me = row.owner === 'shared' ? pid : row.owner;
      if (ev.status === 'cancelled') { upsert(me, { ...it, due: null, updated: Date.now() }, { force: true }); continue; }
      const due = eventToDue(ev), title = (ev.summary || '').replace(/^✓ /, '');
      if (due !== it.due || title !== it.title)
        upsert(me, { ...it, due, title, updated: Date.now() }, { force: true });
    }
    db.prepare('UPDATE google SET pulled=? WHERE profile=?').run(started, pid);
  }
}

export async function listEvents(pid, from, to) {
  const q = new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: 'true', orderBy: 'startTime', maxResults: '500' });
  const { items = [] } = await g(pid, 'GET', `${API}?${q}`);
  return items.filter((e) => !e.extendedProperties?.private?.lumvi)
    .map((e) => ({ id: e.id, title: e.summary || '(fără titlu)', due: eventToDue(e), end: e.end?.dateTime ? eventToDue({ start: e.end }) : undefined, allDay: !!e.start?.date, where: e.location, link: e.htmlLink }));
}
const eventBody = (b) => ({ summary: b.title, ...(b.where ? { location: b.where } : {}), ...(b.note ? { description: b.note } : {}), ...(b.due ? dueToEvent(b.due, b.end) : {}) });
export const addEvent = (pid, b) => g(pid, 'POST', API, eventBody(b));
export const editEvent = (pid, id, b) => g(pid, 'PATCH', `${API}/${id}`, eventBody(b));
export const delEvent = (pid, id) => g(pid, 'DELETE', `${API}/${id}`);

export async function route(req, res, url, me, { json, send }) {
  const p = url.pathname;
  if (p === '/api/gcal/authurl') {
    const c = client();
    const q = new URLSearchParams({ client_id: c.client_id, redirect_uri: url.searchParams.get('redirect'), response_type: 'code', access_type: 'offline', prompt: 'consent', scope: 'https://www.googleapis.com/auth/calendar.events' });
    return send(res, 200, { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + q });
  }
  if (p === '/api/gcal/exchange' && req.method === 'POST') {
    const { code, redirect } = await json(req), c = client();
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ code, redirect_uri: redirect, client_id: c.client_id, client_secret: c.client_secret, grant_type: 'authorization_code' }) });
    const j = await r.json();
    if (!j.refresh_token) return send(res, 400, { error: j.error_description || j.error || 'Google nu a dat refresh token' });
    db.prepare('INSERT OR REPLACE INTO google(profile,refresh,pulled) VALUES(?,?,0)').run(me.id, j.refresh_token);
    tokens.set(me.id, { token: j.access_token, exp: Date.now() + j.expires_in * 1000 });
    for (const r of db.prepare("SELECT id FROM items WHERE kind='task' AND deleted=0 AND (owner=? OR owner='shared')").all(me.id)) mirrorSoon(r.id);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/gcal/disconnect' && req.method === 'POST') {
    db.prepare('DELETE FROM google WHERE profile=?').run(me.id); tokens.delete(me.id);
    return send(res, 200, { ok: true });
  }
  if (!connected(me.id)) return send(res, 409, { error: 'Google neconectat' });
  if (p === '/api/gcal/events' && req.method === 'GET') {
    return send(res, 200, await listEvents(me.id, url.searchParams.get('from'), url.searchParams.get('to')));
  }
  const m = p.match(/^\/api\/gcal\/events(?:\/([\w-]+))?$/);
  if (m) {
    if (req.method === 'DELETE' && m[1]) return send(res, 200, await delEvent(me.id, m[1]));
    const b = await json(req);
    if (req.method === 'POST') return send(res, 200, await addEvent(me.id, b));
    if (req.method === 'PATCH' && m[1]) return send(res, 200, await editEvent(me.id, m[1], b));
  }
  send(res, 404, { error: 'Nu există' });
}
