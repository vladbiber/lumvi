import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { text } from './wa.mjs';
import { describe, codexEvent } from '../tools/jarvis-runner.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-'));
const root = path.dirname(import.meta.dirname);
// fake ollama: relevant unless the message says "glumă"
const ollama = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { const t = JSON.parse(b).messages[1].content; res.end(JSON.stringify({ message: { content: JSON.stringify({ relevant: !t.includes('glumă') }) } })); }); }).listen(18799);
// fake codex: msg 0 appointment, msg 1 site on granulator
const codex = path.join(dir, 'codex');
fs.writeFileSync(codex, `#!${process.execPath}\nconst a=process.argv;require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'codex-args'))},JSON.stringify(a.slice(2)));require('fs').writeFileSync(a[a.indexOf('-o')+1],JSON.stringify({items:[{i:0,kind:'appointment',title:'Dentist',due:'2026-12-01T15:00',site:''},{i:1,kind:'site',title:'Telefon',due:'',site:'granulator'}]}));`, { mode: 0o755 });
// fake claude: echoes the prompt, structured answer for site jobs
const claude = path.join(dir, 'claude');
fs.writeFileSync(claude, `#!${process.execPath}\nconst a=process.argv;const s=a.includes('--json-schema');console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'ls'}}]}}));console.log(JSON.stringify({type:'result',is_error:false,result:'ok:'+a[a.indexOf('-p')+1],session_id:'s1',structured_output:s?{reply:'Gata, am schimbat.',summary:'telefon schimbat',done:true}:undefined}));`, { mode: 0o755 });

process.env.JARVIS_OWNER = 'vlad'; process.env.OLLAMA_URL = 'http://127.0.0.1:18799'; process.env.CODEX_BIN = codex;
const jarvis = await import('./jarvis.mjs');
test.after(() => ollama.close());

test('wa text + runner describe', () => {
  assert.equal(text({ message: { extendedTextMessage: { text: 'salut' } } }), 'salut');
  assert.equal(text({ message: { ephemeralMessage: { message: { conversation: 'x' } } } }), 'x');
  assert.equal(text({}), '');
  assert.equal(describe({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/a' } }] } }), 'Read: /a');
  const r = {};
  codexEvent({ type: 'thread.started', thread_id: 't1' }, r);
  assert.equal(codexEvent({ type: 'item.completed', item: { type: 'command_execution', command: 'ls' } }, r), 'Bash: ls');
  codexEvent({ type: 'item.completed', item: { type: 'agent_message', text: 'gata' } }, r);
  assert.deepEqual(r, { session: 't1', text: 'gata' });
});

test('WhatsApp: only allowed chats, triage, codex -> task + site job + reply', async () => {
  const db = new DatabaseSync(':memory:');
  const tasks = [];
  jarvis.init({ db, upsert: (o, it) => tasks.push([o, it]), dataDir: dir });
  const sent = [];
  jarvis._test.setWa({ send: async (...a) => sent.push(a), status: () => ({}) });
  Object.assign(jarvis._test.cfg().chats, { 'tata@s': { name: 'Tata', on: true, trusted: true, sites: ['granulator'] } });
  const { onMessage, flush } = jarvis._test;
  await onMessage({ jid: 'strain@s', chat: 'X', who: 'X', text: 'mâine la dentist la 3' });
  await onMessage({ jid: 'tata@s', chat: 'Tata', who: 'Tata', text: 'glumă cu pisici' });
  await onMessage({ jid: 'tata@s', chat: 'Tata', who: 'Tata', text: 'dentist luni la 3', key: { id: 'k0' } });
  await onMessage({ jid: 'tata@s', chat: 'Tata', who: 'Tata', text: 'schimbă telefonul pe granulator', key: { id: 'k1' } });
  await onMessage({ jid: 'tata@s', chat: 'Tata', who: 'Tata', text: '', media: async () => Buffer.from('fără text') });
  await onMessage({ jid: 'tata@s', chat: 'Tata', who: 'Tata', text: 'uite lista', media: async () => Buffer.from('jpg') });
  await flush();
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'codex-args'), 'utf8'));
  const img = args[args.indexOf('-i') + 1];
  assert.equal(args.filter((x) => x === '-i').length, 1, 'doar poza cu text ajunge la Codex');
  assert.match(args.at(-1), /\[2\] .*\[cu poză\]: uite lista/);
  assert.equal(fs.existsSync(img), false, 'poza se șterge după citire');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0][0], 'vlad');
  assert.equal(tasks[0][1].due, '2026-12-01T15:00');
  const job = db.prepare("SELECT * FROM jarvis_jobs WHERE kind='site'").get();
  assert.ok(job && job.prompt.includes('granulator') && job.status === 'queued');
  assert.equal(JSON.parse(job.meta).key.id, 'k1');
});

test('HTTP: chat job through runner, session kept, alerts', async () => {
  const PORT = 18791, B = `http://127.0.0.1:${PORT}`, data = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-srv-'));
  const srv = spawn(process.execPath, ['server/server.mjs'], { env: { ...process.env, PORT, LUMVI_DATA: data, LUMVI_PROFILES: 'Vlad,Ana' }, cwd: root, stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(B + '/api/ping'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    const tok = async (n) => (await (await fetch(B + '/api/login', { method: 'POST', body: JSON.stringify({ name: n, password: 'parola1' }) })).json()).token;
    const vlad = await tok('Vlad'), ana = await tok('Ana');
    const call = (p, t, body) => fetch(B + '/api/jarvis' + p, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + t }, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal((await call('/state', ana)).status, 403, 'doar ownerul');
    assert.equal((await fetch(B + '/api/jarvis/runner/next')).status, 401, 'runner fără cheie');
    await call('/chat', vlad, { text: 'salut', runner: 'laptop' });
    const key = fs.readFileSync(path.join(data, 'jarvis-runner.key'), 'utf8');
    const calRes = await fetch(B + '/api/jarvis/runner/calendar?from=x&to=y', { headers: { 'x-jarvis-key': key } });
    assert.equal(calRes.status, 409, 'calendar fără Google conectat');
    assert.match((await calRes.json()).error, /Lumvi/);
    const r = spawn(process.execPath, ['tools/jarvis-runner.mjs', 'laptop'], { env: { ...process.env, JARVIS_URL: B, JARVIS_KEY: key, CLAUDE_BIN: claude }, cwd: root, stdio: 'ignore' });
    try {
      let st;
      for (let i = 0; i < 60; i++) { st = (await call('/state', vlad)).body; if (st.jobs[0]?.status === 'done') break; await new Promise((x) => setTimeout(x, 200)); }
      assert.equal(st.jobs[0].result.text, 'ok:salut');
      assert.equal(st.jobs[0].log[0], 'Bash: ls');
      assert.equal(st.runners.laptop, true);
      await call('/chat', vlad, { text: 'iar', runner: 'laptop' });
      for (let i = 0; i < 60; i++) { st = (await call('/state', vlad)).body; if (st.jobs[1]?.status === 'done') break; await new Promise((x) => setTimeout(x, 200)); }
      assert.equal(st.jobs[1].session, 's1', 'a doua replică continuă sesiunea');
      const first = st.conv;
      st = (await call('/new', vlad, {})).body;
      assert.notEqual(st.conv, first);
      assert.equal(st.jobs.filter((j) => j.kind === 'chat').length, 0, 'conversație nouă = ecran gol');
      await call('/config', vlad, { runner: 'server' });
      await call('/convs/' + first, vlad, {});
      await call('/chat', vlad, { text: 'pe server' });
      const conv = (await call('/convs/' + first, vlad)).body;
      assert.equal(conv.length, 3);
      assert.equal(conv[2].session, null, 'alt calculator: sesiune nouă');
      assert.match(conv[2].meta.context, /Vlad: salut\nJarvis: ok:salut/);
      const list = (await call('/convs', vlad)).body;
      assert.equal(list.length, 1);
      assert.equal(list[0].title, 'salut');
      await call('/chat', vlad, { text: 'ce e aici', runner: 'laptop', imgs: [{ type: 'image/png', data: Buffer.from('png').toString('base64') }] });
      for (let i = 0; i < 60; i++) { st = (await call('/state', vlad)).body; if (st.jobs.at(-1)?.status === 'done') break; await new Promise((x) => setTimeout(x, 200)); }
      assert.match(st.jobs.at(-1).result.text, /ce e aici\n\nPoze atașate: \S+\.png/);
      assert.deepEqual(fs.readdirSync(path.join(data, 'jarvis-img')), [], 'poza din chat se șterge după răspuns');
      assert.equal((await call('/chat', vlad, { imgs: [{ type: 'text/html', data: 'eA==' }] })).status, 400, 'doar poze');
      const w = await fetch(B + '/api/jarvis/runner/wa?to=tata&text=x', { method: 'POST', headers: { 'x-jarvis-key': key } });
      assert.equal(w.status, 400, 'nu trimite în chaturi nebifate');
    } finally { r.kill(); }
    await call('/alert', vlad, { text: 'sună-l' });
    const a = (await call('/alerts', vlad)).body;
    assert.equal(a[0].text, 'sună-l');
    await call(`/alerts/${a[0].id}/ack`, vlad, {});
    assert.equal((await call('/alerts', vlad)).body.length, 0);
  } finally { srv.kill(); }
});

test('Plan 10k: Sunday 18:00 check-in, quarter target, once per week', () => {
  const at = (s) => jarvis.checkIn(new Date(s));
  assert.equal(at('2026-12-06T15:59Z').week, '2026-11-29', 'duminică 17:59 la București e încă săptămâna trecută');
  const c = at('2026-12-06T16:00Z');
  assert.equal(c.week, '2026-12-06');
  assert.match(c.text, /trimestrul 1: O singură ofertă, până pe 28 februarie 2027\. Ținta: 5 abonamente\. Mai sunt 12 săptămâni\. Abia ai pornit/);
  assert.match(at('2027-04-14T10:00Z').text, /trimestrul 2.*cam 7 abonamente/);
  assert.equal(at('2028-12-10T17:00Z'), null, 'după plan nu mai întreabă');

  const db = new DatabaseSync(':memory:');
  jarvis.init({ db, upsert: () => {}, dataDir: dir });
  const { planTick, kv } = jarvis._test;
  const jobs = () => db.prepare("SELECT * FROM jarvis_jobs WHERE prompt LIKE 'Verificarea%'").all();
  const alerts = () => db.prepare('SELECT * FROM jarvis_alerts').all().length;
  kv('plan-week', '2026-11-29');
  const conv = kv('conv'), a0 = alerts();
  planTick(new Date('2026-12-06T17:00Z'));
  planTick(new Date('2026-12-07T09:00Z'));
  assert.equal(jobs().length, 1, 'o dată pe săptămână');
  const j = jobs()[0];
  assert.equal(j.status, 'done');
  assert.equal(JSON.parse(j.meta).auto, true);
  assert.match(JSON.parse(j.result).text, /Câți clienți/);
  assert.notEqual(j.conv, conv, 'conversație nouă');
  assert.equal(kv('conv'), j.conv);
  assert.equal(alerts(), a0 + 1, 'îi sună telefonul');
  assert.match(jarvis.chatContext(j.conv, 'opus', 'laptop').context, /Câți clienți/, 'răspunsul lui ajunge la Claude cu întrebarea');
});
