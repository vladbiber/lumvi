import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dueToEvent, eventToDue } from './gcal.mjs';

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
const login = (name, password) => call('/api/login', { method: 'POST', body: { name, password } });

test('profiles, sync isolation, shared, clips', async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(B + '/api/ping'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const mihai = (await login('Mihai', 'secret1')).body.token;
  assert.ok(mihai, 'first login sets password');
  assert.equal((await login('Mihai', 'wrong')).status, 401);
  assert.ok((await login('Mihai', 'secret1')).body.token);
  const vas = (await login('Ana', 'parola2')).body.token;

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
  const mihai = (await login('Mihai', 'secret1')).body.token, vas = (await login('Ana', 'parola2')).body.token;
  assert.equal((await call('/api/codex', { method: 'POST', token: mihai, body: { prompt: ' ' } })).status, 400);
  const { id } = (await call('/api/codex', { method: 'POST', token: mihai, body: { prompt: 'sparge în pași', project: '../etc' } })).body;
  let j;
  for (let i = 0; i < 50; i++) { j = (await call('/api/codex/' + id, { token: mihai })).body; if (j.status !== 'running') break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(j.status, 'done');
  assert.equal(j.result.cards[0].title, 'Pas 1');
  assert.ok(j.log.includes('Citește: ls'));
  assert.equal((await call('/api/codex/' + id, { token: vas })).status, 404, 'alt profil nu vede jobul');
});
