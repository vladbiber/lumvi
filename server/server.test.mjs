import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dueToEvent, eventToDue } from './gcal.mjs';
import { outside, weak, SESSION_MS } from './access.mjs';

const PORT = 18790, B = `http://127.0.0.1:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumvi-'));
// fake codex: one progress event, then the schema answer into the -o file
const fake = path.join(dir, 'codex');
fs.writeFileSync(fake, `#!${process.execPath}\nconst a=process.argv;console.log(JSON.stringify({type:'item.started',item:{type:'command_execution',command:'/bin/bash -lc "ls"'}}));require('fs').writeFileSync(a[a.indexOf('-o')+1],JSON.stringify({reply:'gata',cards:[{key:'a',type:'note',title:'Pas 1',text:'',url:'',color:'yellow',x:0,y:0}],links:[],tasks:[],notes:[]}));`, { mode: 0o755 });
const srv = spawn(process.execPath, ['server/server.mjs'], { env: { ...process.env, PORT, LUMVI_DATA: dir, CODEX_BIN: fake }, cwd: path.dirname(import.meta.dirname), stdio: 'ignore' });
test.after(() => srv.kill());

const call = async (p, { token, ...o } = {}) => {
  const r = await fetch(B + p, { ...o, headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) }, body: o.body && JSON.stringify(o.body) });
  return { status: r.status, body: await r.json() };
};
const login = (name, password, code) => call('/api/login', { method: 'POST', body: { name, password, code } });
const sql = (q, ...a) => { const d = new DatabaseSync(path.join(dir, 'lumvi.db')); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const codeOf = (name) => sql('SELECT claim FROM profiles WHERE name=?', name)[0].claim;

test('profiles, sync isolation, shared, clips', async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(B + '/api/ping'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  assert.equal((await login('Mihai', 'secret-unu-1')).status, 401, 'an unclaimed profile needs its code');
  const code = codeOf('Mihai');
  assert.equal((await login('Mihai', 'scurta', code)).status, 400);
  const mihai = (await login('Mihai', 'secret-unu-1', code.toLowerCase())).body.token;
  assert.ok(mihai, 'first login sets password');
  assert.equal((await login('Mihai', 'wrong')).status, 401);
  assert.ok((await login('Mihai', 'secret-unu-1')).body.token);
  const vas = (await login('Ana', 'verde-doi-2', codeOf('Ana'))).body.token;

  await call('/api/sync', { method: 'POST', token: mihai, body: { items: [
    { id: 'a', kind: 'note', title: 'privat', updated: 1 },
    { id: 'b', kind: 'note', title: 'comun', shared: true, updated: 1 },
  ] } });
  let v = (await call('/api/sync', { token: vas })).body.items;
  assert.deepEqual(v.map((x) => x.id), ['b'], 'Ana vede doar comunul');
  assert.equal((await call('/api/sync', { token: mihai })).body.items.length, 2);

  const r = await call('/api/sync', { method: 'POST', token: vas, body: { items: [{ id: 'a', kind: 'note', title: 'furt', updated: 9 }] } });
  assert.deepEqual(r.body.ok, [false], 'nu poate scrie peste notița privată a altuia');

  const { seq } = (await call('/api/sync', { token: vas })).body;
  await call('/api/sync', { method: 'POST', token: mihai, body: { items: [{ id: 'b', kind: 'note', title: 'comun', shared: false, updated: 2 }] } });
  v = (await call('/api/sync?since=' + seq, { token: vas })).body.items;
  assert.deepEqual(v, [{ id: 'b', deleted: true, updated: 2 }], 'scos din comun = dispare la celălalt');

  assert.deepEqual((await call('/api/sync', { method: 'POST', token: mihai, body: { items: [{ id: 'a', kind: 'note', title: 'vechi', updated: 0 }] } })).body.ok, [false], 'last write wins');

  const clips = (await call('/api/clips', { method: 'POST', token: mihai, body: { text: 'salut' } })).body;
  assert.equal(clips.length, 1);
  assert.ok(clips[0].expires - clips[0].created === 2 * 3600 * 1000);
  assert.equal((await call('/api/clips', { token: vas })).body.length, 0);
  await call('/api/clips/' + clips[0].id, { method: 'PATCH', token: mihai, body: { shared: true } });
  assert.equal((await call('/api/clips', { token: vas })).body.length, 1);
  assert.equal((await call('/api/sync')).status, 401);
});

test('due <-> google event', () => {
  assert.deepEqual(dueToEvent('2026-12-31').end.date, '2027-01-01');
  assert.equal(dueToEvent('2026-11-27T23:45').end.dateTime, '2026-11-28T00:15:00');
  assert.equal(eventToDue({ start: { dateTime: '2026-11-27T12:30:00Z' } }), '2026-11-27T14:30');
  assert.equal(eventToDue({ start: { date: '2026-11-27' } }), '2026-11-27');
});

test('codex jobs: progress, result, owner only', async () => {
  const mihai = (await login('Mihai', 'secret-unu-1')).body.token, vas = (await login('Ana', 'verde-doi-2')).body.token;
  assert.equal((await call('/api/codex', { method: 'POST', token: mihai, body: { prompt: ' ' } })).status, 400);
  const { id } = (await call('/api/codex', { method: 'POST', token: mihai, body: { prompt: 'sparge în pași', project: '../etc' } })).body;
  let j;
  for (let i = 0; i < 50; i++) { j = (await call('/api/codex/' + id, { token: mihai })).body; if (j.status !== 'running') break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(j.status, 'done');
  assert.equal(j.result.cards[0].title, 'Pas 1');
  assert.ok(j.log.includes('Citește: ls'));
  assert.equal((await call('/api/codex/' + id, { token: vas })).status, 404, 'alt profil nu vede jobul');
});

test('sessions end, passwords change, the token in the address opens only images', async () => {
  const a = (await login('Ana', 'verde-doi-2')).body.token, b = (await login('Ana', 'verde-doi-2')).body.token, c = (await login('Ana', 'verde-doi-2')).body.token;
  const status = async (token) => (await call('/api/me', { token })).status;
  assert.equal((await fetch(B + '/api/me?t=' + a)).status, 401);
  await call('/api/logout', { method: 'POST', token: a, body: {} });
  assert.deepEqual([await status(a), await status(b)], [401, 200]);
  sql('UPDATE sessions SET used=? WHERE token=?', Date.now() - SESSION_MS - 1, c);
  assert.equal(await status(c), 401, 'unused for 30 days');

  // an old short password still opens notes, but is not marked as good enough for mail
  const other = (await login('Ana', 'verde-doi-2')).body.token;
  sql('UPDATE profiles SET strong=0 WHERE id=?', 'ana');
  assert.equal((await call('/api/me', { token: b })).body.strong, false);
  assert.equal((await call('/api/password', { method: 'POST', token: b, body: { old: 'gresit' } })).status, 400);
  assert.equal((await call('/api/password', { method: 'POST', token: b, body: { old: 'verde-doi-2', next: 'scurt' } })).status, 400);
  assert.equal((await call('/api/password', { method: 'POST', token: b, body: { old: 'verde-doi-2', next: 'galben-trei-3' } })).status, 200);
  assert.equal((await call('/api/me', { token: b })).body.strong, true);
  assert.equal(await status(other), 401, 'the other devices are logged out');
  assert.equal((await login('Ana', 'verde-doi-2')).status, 401);
  assert.ok((await login('Ana', 'galben-trei-3')).body.token);
  assert.equal(fs.statSync(path.join(dir, 'lumvi.db')).mode & 0o777, 0o600);
});

test('only home and Tailscale may connect', async () => {
  const from = (ip, headers = {}) => outside({ headers, socket: { remoteAddress: ip } });
  for (const ip of ['127.0.0.1', '::1', '::ffff:192.168.1.7', '100.101.102.103', 'fe80::1', 'fd7a:115c:a1e0::5']) assert.equal(from(ip), false, ip);
  for (const ip of ['8.8.8.8', '::ffff:8.8.8.8', '2a02:2f00::1', '100.200.0.1', '']) assert.equal(from(ip), true, ip);
  assert.equal(from('172.18.0.2', { 'x-forwarded-for': '2a02:2f00::1' }), true);
  assert.equal(from('172.18.0.2', { 'x-forwarded-for': '100.64.0.9' }), false);
  assert.equal((await fetch(B + '/api/ping', { headers: { 'cf-connecting-ip': '1.2.3.4' } })).status, 403);
  assert.equal((await fetch(B + '/', { headers: { 'tailscale-funnel-request': '?1' } })).status, 403);
});

test('weak passwords', () => {
  for (const p of ['scurt', '1234567890', 'ana-are-mere', 'parola-mea-1', 'aaaaaaaaaaaa']) assert.ok(weak(p, 'Ana'), p);
  assert.equal(weak('cal verde pe pod', 'Ana'), null);
});
