// Jarvis: chat + jobs run by Claude Code on a chosen machine (runner), WhatsApp triage, phone alarms.
import { spawn } from 'node:child_process';
import * as gcal from './gcal.mjs';
import * as mail from './mail.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OWNER = process.env.JARVIS_OWNER || '';
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const CODEX = process.env.CODEX_BIN || path.join(os.homedir(), '.local/codex/bin/codex');
const FLUSH_MS = 3 * 60 * 1000;
const PIPER = process.env.PIPER_BIN || path.join(os.homedir(), 'piper/bin/piper');
const VOICE = process.env.PIPER_VOICE || path.join(os.homedir(), 'piper/voices/ro_RO-mihai-medium.onnx');
export const BRAINS = ['opus', 'sonnet', 'haiku', 'codex'];
let db, upsert, dataDir, cfgFile, key, wa;
let cfg = { runner: 'laptop', model: 'qwen3:4b-instruct', chats: {} };
const seen = new Map();          // jid -> name; metadata only, never message text
const runners = {};              // name -> last poll ms
const waiters = new Set();       // pending long-polls: {kind, resolve}
let queue = [];                  // relevant WhatsApp messages waiting for Codex; memory only
let imgDir;                      // photos live only until the job that reads them ends
const IMG_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const DOC_EXT = ['pdf', 'txt', 'md', 'csv', 'json', 'html', 'docx', 'xlsx', 'pptx', 'odt', 'ods'];

export const enabled = () => !!OWNER;

export function init(ctx) {
  ({ db, upsert, dataDir } = ctx);
  if (!enabled()) return;
  db.exec(`
CREATE TABLE IF NOT EXISTS jarvis_jobs(id TEXT PRIMARY KEY, kind TEXT, runner TEXT, status TEXT, prompt TEXT, meta TEXT, session TEXT, result TEXT, log TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS jarvis_alerts(id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT, created INTEGER, acked INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS jarvis_kv(k TEXT PRIMARY KEY, v TEXT);`);
  try { db.exec('ALTER TABLE jarvis_jobs ADD COLUMN conv TEXT'); } catch {}
  migrateConvs();
  cfgFile = path.join(dataDir, 'jarvis.json');
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch {}
  const kf = path.join(dataDir, 'jarvis-runner.key');
  if (!fs.existsSync(kf)) fs.writeFileSync(kf, crypto.randomBytes(24).toString('base64url'), { mode: 0o600 });
  key = fs.readFileSync(kf, 'utf8').trim();
  imgDir = path.join(dataDir, 'jarvis-img');
  fs.mkdirSync(imgDir, { recursive: true, mode: 0o700 });
  for (const f of fs.readdirSync(imgDir)) if (Date.now() - fs.statSync(path.join(imgDir, f)).mtimeMs > 864e5) fs.rmSync(path.join(imgDir, f), { force: true });
  // a job left running by a restart will never report back
  db.prepare("UPDATE jarvis_jobs SET status='error', result=? WHERE status='running'").run(JSON.stringify({ error: 'Serverul a repornit în timpul lucrului' }));
  setInterval(() => flush().catch((e) => console.error('jarvis flush', e.message)), FLUSH_MS).unref();
  const plan = () => { try { planTick(); reap(); } catch (e) { console.error('jarvis plan', e.message); } };
  plan(); setInterval(plan, 10 * 60 * 1000).unref();
  if (process.env.JARVIS_WA === '1') import('./wa.mjs').then((m) => { wa = m; m.start({ dataDir, onMessage }); }).catch((e) => console.error('jarvis wa', e.message));
}

const saveCfg = () => fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2), { mode: 0o600 });
const kv = (k, v) => v === undefined ? db.prepare('SELECT v FROM jarvis_kv WHERE k=?').get(k)?.v : db.prepare('INSERT OR REPLACE INTO jarvis_kv VALUES(?,?)').run(k, v);
export const wake = (kind) => { for (const w of [...waiters]) if (w.kind === kind) { waiters.delete(w); w.resolve(); } };
const wait = (kind, ms) => new Promise((resolve) => { const w = { kind, resolve }; waiters.add(w); setTimeout(() => { waiters.delete(w); resolve(); }, ms); });
export function saveImg(buf, type, name = '') {
  const doc = String(name).split('.').pop().toLowerCase(), ext = IMG_TYPES[type] || (DOC_EXT.includes(doc) && doc);
  if (!ext || !buf?.length || buf.length > 15e6) throw Object.assign(new Error('Merg poze și documente (PDF, Word, Excel, text) sub 15 MB'), { status: 400 });
  const id = crypto.randomUUID() + '.' + ext;
  fs.writeFileSync(path.join(imgDir, id), buf, { mode: 0o600 });
  return id;
}
const imgPath = (id) => new RegExp(`^[\\w-]+\\.(jpg|png|webp|${DOC_EXT.join('|')})$`).test(id || '') ? path.join(imgDir, id) : null;
const dropImgs = (ids) => { for (const id of ids || []) { const f = imgPath(id); if (f) fs.rmSync(f, { force: true }); } };
const row = (j) => j && { ...j, meta: JSON.parse(j.meta || '{}'), result: JSON.parse(j.result || 'null'), log: JSON.parse(j.log || '[]') };

// group pre-conversation chat jobs by the session chain they resumed
function migrateConvs() {
  const owner = new Map();
  for (const j of db.prepare("SELECT id, session, result FROM jarvis_jobs WHERE kind='chat' AND conv IS NULL ORDER BY created").all()) {
    const conv = (j.session && owner.get(j.session)) || j.id, out = JSON.parse(j.result || 'null')?.session;
    if (out) owner.set(out, conv);
    db.prepare('UPDATE jarvis_jobs SET conv=? WHERE id=?').run(conv, j.id);
  }
  if (!kv('conv')) kv('conv', db.prepare("SELECT conv FROM jarvis_jobs WHERE kind='chat' ORDER BY created DESC LIMIT 1").get()?.conv || crypto.randomUUID());
}

const engine = (m) => (m === 'codex' ? 'codex' : 'claude');

// a runner that slept or lost the network never reports back; it beats every minute while working
export function reap(now = Date.now()) {
  const n = db.prepare("UPDATE jarvis_jobs SET status='error', result=? WHERE status='running' AND updated<?").run(JSON.stringify({ error: 'Calculatorul n-a mai răspuns, poate a adormit. Încearcă din nou.' }), now - 10 * 60 * 1000).changes;
  if (n) wake('ui');
}

// resume the conversation's session when the same machine+engine runs it, else hand over a transcript
export function chatContext(conv, model, runner, before = Number.MAX_SAFE_INTEGER) {
  const prev = db.prepare('SELECT * FROM jarvis_jobs WHERE conv=? AND created<? ORDER BY created DESC LIMIT 8').all(conv, before).map(row), last = prev[0];
  if (!last) return { session: null, context: '' };
  if (last.runner === runner && engine(last.meta.model) === engine(model) && last.session) return { session: last.session, context: '' };
  const lines = prev.reverse().filter((j) => j.status === 'done').map((j) => `Vlad: ${j.prompt.slice(0, 1500)}\nJarvis: ${String(j.result?.text || '').slice(0, 1500)}`);
  return { session: null, context: lines.length ? `Continuăm o conversație. Până acum:\n\n${lines.join('\n\n')}\n\nMesajul nou:\n` : '' };
}

export function addJob(kind, prompt, meta = {}, runner = cfg.runner) {
  const id = crypto.randomUUID(), now = Date.now();
  const conv = kind === 'chat' ? kv('conv') : null;
  db.prepare('INSERT INTO jarvis_jobs(id,kind,runner,status,prompt,meta,session,result,log,created,updated,conv) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id, kind, runner, 'queued', prompt, JSON.stringify(meta), null, null, '[]', now, now, conv);
  wake('job:' + runner);
  return id;
}

export function alert(text) {
  db.prepare('INSERT INTO jarvis_alerts(text,created) VALUES(?,?)').run(String(text).slice(0, 500), Date.now());
  wake('alert');
}

// Plan 10k: [last day of quarter, name, subscriptions by then, gate]
export const PLAN = [
  ['2027-02-28', 'O singură ofertă', 5, '5 abonamente'],
  ['2027-05-31', 'Canalul de vânzare', 10, '10 abonamente și 30% din oferte acceptate'],
  ['2027-08-31', 'Primul om', 15, '15 abonamente'],
  ['2027-11-30', 'Prețuri mai mari', 20, '20 abonamente, cam 5.000 € pe lună'],
  ['2028-02-29', 'Alte orașe', 23, '3 clienți noi din alte orașe'],
  ['2028-05-31', 'Seentown la agenții', 24, '5 agenții care plătesc (opțional)'],
  ['2028-08-31', 'Al doilea om', 25, '25 abonamente'],
  ['2028-11-30', '10.000 € pe lună', 30, '30 abonamente și 2 site-uri pe lună'],
];
const DAY = 864e5, utc = (s) => Date.parse(s + 'T00:00Z');
const roDate = (s) => new Date(utc(s)).toLocaleDateString('ro-RO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// the latest Sunday 18:00 in Bucharest, so a check-in missed while the server slept still comes
export function checkIn(now = new Date()) {
  const [d, h] = now.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' }).split(' ');
  const t = utc(d), dow = new Date(t).getUTCDay();
  const week = new Date(t - (dow || (+h.slice(0, 2) < 18 ? 7 : 0)) * DAY).toISOString().slice(0, 10);
  const i = PLAN.findIndex(([until]) => until >= week);
  if (i < 0) return null;
  const [until, name, n, gate] = PLAN[i], [from, , n0] = PLAN[i - 1] || ['2026-11-30', '', 0];
  const want = Math.round(n0 + (n - n0) * (utc(week) - utc(from)) / (utc(until) - utc(from)));
  const left = Math.ceil((utc(until) - utc(week)) / DAY / 7);
  return { week, text: `Plan 10k, trimestrul ${i + 1}: ${name}, până pe ${roDate(until)}. Ținta: ${gate}. Mai sunt ${left} săptămâni. ${want ? `Ca să fii în grafic ar trebui să ai acum cam ${want} abonamente.` : 'Abia ai pornit, primul abonament contează.'} Câți clienți îți plătesc acum abonament lunar? Spune-mi numărul și îți zic dacă ești în grafic.` };
}

function planTick(now = new Date()) {
  const c = checkIn(now), last = kv('plan-week');
  if (!c || last === c.week) return;
  kv('plan-week', c.week);
  if (!last) return; // first start: wait for the next Sunday
  const conv = crypto.randomUUID(), t = Date.now();
  kv('conv', conv);
  db.prepare('INSERT INTO jarvis_jobs(id,kind,runner,status,prompt,meta,session,result,log,created,updated,conv) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(crypto.randomUUID(), 'chat', cfg.runner, 'done', 'Verificarea de duminică, Plan 10k', JSON.stringify({ auto: true, model: cfg.brain || 'opus' }), null, JSON.stringify({ text: c.text }), '[]', t, t, conv);
  alert('Plan 10k: câți clienți îți plătesc abonament?');
  wake('ui');
}

const SYSTEM = [
  'Ești Jarvis, asistentul personal al lui Vlad. Răspunzi în română, scurt și concret.',
  'Ai aceleași unelte și memorii ca în sesiunile lui obișnuite de Claude Code; folosește-le.',
  'Calendarul lui Vlad (Google) îl folosești DOAR prin Lumvi, nu prin conectorul claude.ai: curl -s "$JARVIS_URL/api/jarvis/runner/calendar?from=2026-11-29T00:00:00%2B02:00&to=2026-11-30T00:00:00%2B02:00" -H "x-jarvis-key: $JARVIS_KEY" (listă); adaugi cu POST la aceeași adresă, -H "content-type: application/json" -d \'{"title":"...","due":"YYYY-MM-DDTHH:MM","end":"YYYY-MM-DDTHH:MM","where":"...","note":"..."}\' (ora României; due fără oră = toată ziua); PATCH/DELETE pe /calendar/<id>. Pune fiecare punct din program ca eveniment separat.',
  'Dacă trebuie să-l anunți urgent (îi sună telefonul): curl -s -X POST "$JARVIS_URL/api/jarvis/runner/alert" -H "x-jarvis-key: $JARVIS_KEY" -H "content-type: application/json" -d \'{"text":"..."}\'. Doar pentru lucruri chiar urgente.',
  'Pe WhatsApp trimiți DOAR când Vlad îți cere explicit, și doar în chaturile bifate în Lumvi: curl -s -X POST "$JARVIS_URL/api/jarvis/runner/wa" -H "x-jarvis-key: $JARVIS_KEY" --url-query "to=<numele chatului>" --url-query "text=<mesaj>" (doar text) sau adaugi -H "content-type: image/jpeg" --data-binary @poza.jpg ca să trimiți o poză cu text dedesubt (png/webp la fel, cu tipul lor); un PDF: -H "content-type: application/pdf" --url-query "name=fisier.pdf" --data-binary @fisier.pdf.',
  'Sarcinile lui Vlad din Lumvi (cele nefăcute, cu termen și proiect): curl -s "$JARVIS_URL/api/jarvis/runner/tasks" -H "x-jarvis-key: $JARVIS_KEY". Adaugi una DOAR când îți cere: curl -s -X POST "$JARVIS_URL/api/jarvis/runner/tasks" -H "x-jarvis-key: $JARVIS_KEY" -H "content-type: application/json" -d \'{"title":"...","due":"YYYY-MM-DD sau YYYY-MM-DDTHH:MM sau gol"}\'.',
  'Dacă Vlad îți atașează poze sau fișiere (PDF, Word, Excel), căile lor sunt la finalul mesajului; deschide-le și citește-le.',
].join('\n');

export function sitePrompt({ who, chat, text, sites }) {
  return [
    `${who} (chat WhatsApp „${chat}”) i-a cerut lui Vlad: «${text}»`,
    `Vlad te-a lăsat să faci singur astfel de cereri de la această persoană, dar DOAR pe site-urile: ${sites.join(', ')}. Orice alt site sau o cerere neclară: nu atinge nimic și explică în summary.`,
    'Reguli: salvează varianta veche înainte de orice modificare (în ~/jarvis-backups/<data>-<site>/), nu șterge pagini sau produse, verifică pe pagina live după, notează intervenția în rankwatch dacă site-ul e urmărit acolo.',
    'La final: reply = mesajul scurt pe care i-l trimit persoanei pe WhatsApp (ce s-a schimbat, fără detalii tehnice, fără linii de pauză), summary = ce ai făcut, pentru Vlad.',
  ].join('\n\n');
}

export const SITE_SCHEMA = { type: 'object', additionalProperties: false, required: ['reply', 'summary', 'done'], properties: { reply: { type: 'string' }, summary: { type: 'string' }, done: { type: 'boolean' } } };

async function finishJob(j, res) {
  if (j.kind !== 'site') return;
  const out = res.structured || {};
  const m = j.meta;
  if (out.reply && m.jid && wa) await wa.send(m.jid, out.reply, m.key).catch((e) => console.error('jarvis wa send', e.message));
  saveTask(`${out.done ? 'Făcut' : 'De verificat'}: cererea lui ${m.who}`, '', `«${m.text}»\n\n${out.summary || res.error || ''}\n\nRăspuns trimis: ${out.reply || '(nimic)'}`);
}

function saveTask(title, due, body) {
  upsert(OWNER, { id: crypto.randomUUID(), kind: 'task', title: title.slice(0, 200), due: /^\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/.test(due || '') ? due : null, body, done: false, cat: null, project: null, updated: Date.now(), created: Date.now(), from: 'jarvis' });
}

// ---- WhatsApp ----
async function onMessage({ jid, chat, who, text, key: mkey, media }) {
  if (chat) seen.set(jid, chat);
  const c = cfg.chats[jid];
  // photos only with a caption: the caption is what the local triage can judge
  if (!c?.on || !text?.trim()) return;
  if (!(await triage(`${who}: ${text}${media ? ' (cu poză atașată)' : ''}`))) return;
  let img = null;
  if (media) try { img = saveImg(await media(), 'image/jpeg'); } catch (e) { console.error('jarvis wa img', e.message); }
  queue.push({ jid, chat: c.name || chat, who, text: text.slice(0, 2000), key: mkey, ts: Date.now(), img });
}

export async function triage(text) {
  try {
    const r = await fetch(OLLAMA + '/api/chat', {
      method: 'POST',
      body: JSON.stringify({
        model: cfg.model, stream: false, think: false, keep_alive: '5m',
        format: { type: 'object', properties: { relevant: { type: 'boolean' } }, required: ['relevant'] },
        messages: [
          { role: 'system', content: 'Clasifici un mesaj WhatsApp primit de Vlad. relevant=true doar dacă e o programare, întâlnire, termen, sarcină de lucru, cerere de modificare la un site sau ceva urgent pentru el. Conversația personală, glumele, pozele fără cerere: false.' },
          { role: 'user', content: text },
        ],
      }),
    });
    return JSON.parse((await r.json()).message.content).relevant === true;
  } catch (e) {
    console.error('jarvis triage', e.message);
    return true; // shortcut: Ollama down means Codex sees the message, so nothing gets lost
  }
}

const S = (o) => ({ type: 'object', additionalProperties: false, required: Object.keys(o), properties: o });
const str = { type: 'string' };
export const BRAIN_SCHEMA = S({ items: { type: 'array', items: S({ i: { type: 'integer' }, kind: { type: 'string', enum: ['appointment', 'task', 'site', 'urgent', 'none'] }, title: str, due: str, site: str }) } });

export function brainPrompt(msgs, now = new Date()) {
  const local = now.toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' }).slice(0, 16);
  return [
    `Ești filtrul de mesaje al lui Vlad. Acum e ${local} (Europe/Bucharest).`,
    'Pentru fiecare mesaj de mai jos alege kind: appointment (programare sau întâlnire cu dată), task (ceva de făcut de Vlad), site (cerere de modificare la un site web), urgent (trebuie să afle acum), none.',
    'title = scurt, în română, cine și ce (ex. „Dentist, dr. Pop”). due = "" sau YYYY-MM-DD sau YYYY-MM-DDTHH:MM, deduce zilele relative („mâine la 3” = data de mâine T15:00).',
    'site = pentru kind site, numele site-ului din lista permisă a persoanei care se potrivește, altfel "".',
    'Un mesaj cu mai multe lucruri de făcut (o listă, sau o poză cu o listă) dă câte un item pentru fiecare, cu același i. Pozele atașate sunt în ordinea mesajelor care le au; citește-le.',
    'Mesajele:',
    ...msgs.map((m, i) => `[${i}] chat „${m.chat}”, de la ${m.who}${m.sites?.length ? ` (site-uri permise: ${m.sites.join(', ')})` : ''}${m.img ? ' [cu poză]' : ''}: ${m.text}`),
  ].join('\n');
}

async function flush() {
  if (!queue.length) return;
  const msgs = queue.splice(0).map((m) => ({ ...m, sites: cfg.chats[m.jid]?.trusted ? cfg.chats[m.jid].sites || [] : [] }));
  const imgs = msgs.map((m) => m.img && imgPath(m.img)).filter(Boolean);
  let out;
  try { out = await codexJSON(brainPrompt(msgs), BRAIN_SCHEMA, imgs); }
  catch (e) {
    console.error('jarvis brain', e.message);
    return saveTask(`${msgs.length === 1 ? 'Un mesaj WhatsApp necitit' : msgs.length + ' mesaje WhatsApp necitite'} de Jarvis`, '', msgs.map((m) => `${m.chat}, ${m.who}: «${m.text}»${m.img ? ' (cu poză)' : ''}`).join('\n'));
  } finally { dropImgs(msgs.map((m) => m.img)); }
  for (const it of out.items || []) {
    const m = msgs[it.i];
    if (!m || it.kind === 'none') continue;
    if (it.kind === 'urgent') alert(`${m.who}: ${it.title}`);
    if (it.kind === 'appointment' || it.kind === 'task' || it.kind === 'urgent') saveTask(it.title, it.due, `Din WhatsApp, ${m.chat}, ${m.who}: «${m.text}»${m.img ? ' (cu poză)' : ''}`);
    if (it.kind === 'site') {
      if (it.site && m.sites.includes(it.site)) addJob('site', sitePrompt({ ...m, sites: [it.site] }), { jid: m.jid, key: m.key, who: m.who, text: m.text });
      else saveTask(`Cerere site de la ${m.who}`, '', `Din WhatsApp, ${m.chat}: «${m.text}»`);
    }
  }
}

function codexJSON(prompt, schema, imgs = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-codex-'));
  const sf = path.join(tmp, 's.json'), out = path.join(tmp, 'o.json');
  fs.writeFileSync(sf, JSON.stringify(schema));
  return new Promise((res, rej) => {
    const ch = spawn(CODEX, ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--output-schema', sf, '-o', out, '-C', tmp, ...imgs.flatMap((f) => ['-i', f]), '--', prompt], { stdio: 'ignore' });
    const t = setTimeout(() => ch.kill('SIGTERM'), 5 * 60 * 1000);
    ch.on('error', rej);
    ch.on('close', (code) => {
      clearTimeout(t);
      try { res(JSON.parse(fs.readFileSync(out, 'utf8'))); } catch { rej(new Error('codex ' + code)); }
      fs.rm(tmp, { recursive: true, force: true }, () => {});
    });
  });
}

// ---- HTTP ----
const hasTts = () => fs.existsSync(PIPER) && fs.existsSync(VOICE);
function tts(text) {
  return new Promise((resolve, reject) => {
    const out = path.join(os.tmpdir(), `jarvis-tts-${crypto.randomUUID()}.wav`);
    const ch = spawn(PIPER, ['-m', VOICE, '-f', out], { stdio: ['pipe', 'ignore', 'ignore'] });
    ch.on('error', reject);
    ch.on('close', (code) => { try { resolve(fs.readFileSync(out)); } catch { reject(new Error('piper ' + code)); } fs.rm(out, { force: true }, () => {}); });
    ch.stdin.end(text);
  });
}

function state() {
  const conv = kv('conv');
  const jobs = db.prepare("SELECT * FROM jarvis_jobs WHERE conv=? OR kind!='chat' OR status IN ('queued','running') ORDER BY created DESC LIMIT 60").all(conv).map(row).reverse();
  const chats = { ...Object.fromEntries([...seen].map(([jid, name]) => [jid, { name, on: false }])), ...cfg.chats };
  return {
    runner: cfg.runner, runners: Object.fromEntries(Object.entries(runners).map(([k, t]) => [k, Date.now() - t < 60000])),
    chats, wa: wa?.status() || { state: process.env.JARVIS_WA === '1' ? 'pornește' : 'oprit' },
    conv, brain: cfg.brain || 'opus', tts: hasTts(),
    jobs, alerts: db.prepare('SELECT * FROM jarvis_alerts WHERE acked=0 ORDER BY id').all(), queued: queue.length,
  };
}

export async function route(req, res, url, me, { json, send }) {
  const p = url.pathname.slice('/api/jarvis'.length);
  if (!enabled()) return send(res, 404, { error: 'Jarvis nu e pornit pe server' });

  if (p.startsWith('/runner')) {
    if (req.headers['x-jarvis-key'] !== key) return send(res, 401, { error: 'cheie greșită' });
    const name = url.searchParams.get('runner') || 'laptop';
    if (p === '/runner/next') {
      runners[name] = Date.now();
      const pick = () => db.prepare("SELECT * FROM jarvis_jobs WHERE status='queued' AND runner=? ORDER BY created LIMIT 1").get(name);
      let j = pick();
      if (!j) { await wait('job:' + name, 25000); j = pick(); }
      runners[name] = Date.now();
      if (!j) return send(res, 200, { job: null });
      if (req.socket.destroyed) return;
      // context is built now, so a message sent while the previous one ran still sees its answer
      const meta = JSON.parse(j.meta || '{}'), c = j.kind === 'chat' ? chatContext(j.conv, meta.model, name, j.created) : { session: null, context: '' };
      if (c.context) meta.context = c.context;
      db.prepare("UPDATE jarvis_jobs SET status='running', session=?, meta=?, updated=? WHERE id=?").run(c.session, JSON.stringify(meta), Date.now(), j.id);
      return send(res, 200, { job: { id: j.id, kind: j.kind, prompt: (meta.context || '') + j.prompt, model: meta.model || null, session: c.session, system: SYSTEM, schema: j.kind === 'site' ? SITE_SCHEMA : null, imgs: meta.imgs || [] } });
    }
    // Vlad's Google Calendar through Lumvi's own connection, so it works for Claude and Codex alike
    const cal = p.match(/^\/runner\/calendar(?:\/([\w-]+))?$/);
    if (cal) {
      if (!gcal.connected(OWNER)) return send(res, 409, { error: 'Google Calendar nu e conectat în Lumvi (Setări → Google Calendar)' });
      try {
        if (req.method === 'GET') return send(res, 200, await gcal.listEvents(OWNER, url.searchParams.get('from'), url.searchParams.get('to')));
        if (req.method === 'DELETE' && cal[1]) return send(res, 200, await gcal.delEvent(OWNER, cal[1]));
        const b = await json(req);
        if (!b.title || !/^\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/.test(b.due || '')) return send(res, 400, { error: 'title și due (YYYY-MM-DD sau YYYY-MM-DDTHH:MM) obligatorii' });
        const ev = cal[1] ? await gcal.editEvent(OWNER, cal[1], b) : await gcal.addEvent(OWNER, b);
        return send(res, 200, { id: ev.id, link: ev.htmlLink });
      } catch (e) { return send(res, e.status || 502, { error: e.message }); }
    }
    const im = p.match(/^\/runner\/img\/([\w.-]+)$/);
    if (im) {
      const f = imgPath(im[1]);
      if (!f || !fs.existsSync(f)) return send(res, 404, { error: 'Poza nu mai există' });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(fs.readFileSync(f));
    }
    if (p === '/runner/wa' && req.method === 'POST') {
      const to = String(url.searchParams.get('to') || '').toLowerCase().trim(), text = String(url.searchParams.get('text') || '').slice(0, 4000);
      const on = Object.entries(cfg.chats).filter(([, c]) => c.on);
      const hit = on.filter(([, c]) => c.name.toLowerCase().includes(to));
      if (!to || hit.length !== 1) return send(res, 400, { error: `Alege exact un chat bifat; există: ${on.map(([, c]) => c.name).join(', ') || 'niciunul'}` });
      const type = String(req.headers['content-type'] || '').split(';')[0];
      try {
        const pdf = type === 'application/pdf', name = String(url.searchParams.get('name') || 'document.pdf').slice(0, 120);
        const buf = IMG_TYPES[type] || pdf ? await rawBody(req, 15e6) : null;
        if (!buf && !text) return send(res, 400, { error: 'text, poză sau pdf' });
        if (!wa) throw new Error('WhatsApp e oprit pe server');
        await wa.send(hit[0][0], text, null, buf && { buf, type, ...(pdf && { name }) });
        return send(res, 200, { ok: true, to: hit[0][1].name });
      } catch (e) { return send(res, e.status || 502, { error: e.message }); }
    }
    if (p === '/runner/tasks') {
      if (req.method === 'POST') { const b = await json(req); if (!String(b.title || '').trim()) return send(res, 400, { error: 'title obligatoriu' }); saveTask(String(b.title), b.due, String(b.body || 'Adăugat de Jarvis')); return send(res, 200, { ok: true }); }
      const its = db.prepare("SELECT data FROM items WHERE kind IN ('task','project') AND deleted=0 AND (owner=? OR owner='shared')").all(OWNER).map((r) => JSON.parse(r.data));
      const proj = Object.fromEntries(its.filter((i) => i.kind === 'project').map((i) => [i.id, i.title]));
      return send(res, 200, its.filter((i) => i.kind === 'task' && !i.done).map((i) => ({ title: i.title, due: i.due || null, project: proj[i.project] || null })).sort((a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999'))));
    }
    if (p === '/runner/alert' && req.method === 'POST') { alert((await json(req)).text || 'Jarvis te caută'); return send(res, 200, { ok: true }); }
    const m = p.match(/^\/runner\/([\w-]+)$/);
    const j = m && row(db.prepare('SELECT * FROM jarvis_jobs WHERE id=?').get(m[1]));
    if (!j) return send(res, 404, { error: 'Nu există' });
    runners[name] = Date.now();
    const b = await json(req);
    const log = [...j.log, ...(b.log || [])].slice(-80);
    if (b.done) {
      const status = b.done.error ? 'error' : 'done';
      db.prepare('UPDATE jarvis_jobs SET status=?, result=?, log=?, session=?, updated=? WHERE id=?').run(status, JSON.stringify(b.done), JSON.stringify(log), b.done.session || j.session, Date.now(), j.id);
      dropImgs(j.meta.imgs);
      await finishJob(j, b.done);
    } else db.prepare('UPDATE jarvis_jobs SET log=?, updated=? WHERE id=?').run(JSON.stringify(log), Date.now(), j.id);
    wake('ui');
    return send(res, 200, { ok: true });
  }

  if (me.id !== OWNER) return send(res, 403, { error: 'Jarvis e doar al lui ' + OWNER });
  if (p === '/state') {
    if (url.searchParams.get('wait')) await wait('ui', 20000);
    return send(res, 200, state());
  }
  if (p === '/qr') return send(res, 200, { svg: (await wa?.qrSvg()) || null });
  if (p === '/pair' && req.method === 'POST') {
    const phone = String((await json(req)).phone || '').replace(/\D/g, '');
    if (phone.length < 8 || phone.length > 15) return send(res, 400, { error: 'Numărul cu prefixul țării, ex. 40712345678' });
    if (!wa) return send(res, 400, { error: 'WhatsApp e oprit pe server' });
    try { return send(res, 200, { code: await wa.pair(phone) }); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (p === '/chat' && req.method === 'POST') {
    const { text = '', runner, voice, imgs = [] } = await json(req);
    if (typeof text !== 'string' || !Array.isArray(imgs) || imgs.length > 6 || (!text.trim() && !imgs.length)) return send(res, 400, { error: 'Scrie ceva' });
    const ids = [];
    try { for (const m of imgs) ids.push(saveImg(Buffer.from(String(m.data || ''), 'base64'), m.type, m.name)); } catch (e) { dropImgs(ids); return send(res, e.status || 400, { error: e.message }); }
    const r = runner === 'server' || runner === 'laptop' ? runner : cfg.runner;
    addJob('chat', (text.trim() || 'Uită-te la ce am atașat.').slice(0, 20000), { voice: !!voice, model: cfg.brain || 'opus', ...(ids.length && { imgs: ids, names: imgs.map((m) => String(m.name || '').slice(0, 80)) }) }, r);
    wake('ui');
    return send(res, 200, state());
  }
  if (p === '/new' && req.method === 'POST') { kv('conv', crypto.randomUUID()); wake('ui'); return send(res, 200, state()); }
  if (p === '/convs') return send(res, 200, db.prepare("SELECT conv, MAX(created) updated, COUNT(*) n, (SELECT prompt FROM jarvis_jobs f WHERE f.conv=j.conv ORDER BY created LIMIT 1) title FROM jarvis_jobs j WHERE kind='chat' AND conv IS NOT NULL GROUP BY conv ORDER BY updated DESC LIMIT 300").all().map((c) => ({ ...c, title: c.title.slice(0, 140) })));
  const cm = p.match(/^\/convs\/([\w-]+)$/);
  if (cm && req.method === 'GET') return send(res, 200, db.prepare('SELECT * FROM jarvis_jobs WHERE conv=? ORDER BY created').all(cm[1]).map(row));
  if (cm && req.method === 'POST') { kv('conv', cm[1]); wake('ui'); return send(res, 200, state()); }
  if (p === '/tts' && req.method === 'POST') {
    const t = String((await json(req)).text || '').slice(0, 1500).trim();
    if (!t || !hasTts()) return send(res, 404, { error: 'Vocea Piper lipsește pe server' });
    try { const wav = await tts(t); res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' }); return res.end(wav); }
    catch (e) { return send(res, 500, { error: e.message }); }
  }
  if (p === '/config' && req.method === 'POST') {
    const b = await json(req);
    if ((b.runner === 'server' || b.runner === 'laptop') && b.runner !== cfg.runner) {
      cfg.runner = b.runner;
      // waiting jobs follow the switch instead of sitting on a machine that is off
      if (db.prepare("UPDATE jarvis_jobs SET runner=? WHERE status='queued'").run(b.runner).changes) wake('job:' + b.runner);
    }
    if (BRAINS.includes(b.brain)) cfg.brain = b.brain;
    if (b.chat && typeof b.chat.jid === 'string') {
      const { jid, on, trusted, sites, name } = b.chat;
      cfg.chats[jid] = { name: String(name || seen.get(jid) || jid).slice(0, 80), on: !!on, trusted: !!trusted, sites: Array.isArray(sites) ? sites.map(String).filter(Boolean).slice(0, 20) : [] };
      if (!on && !trusted) delete cfg.chats[jid];
    }
    saveCfg();
    return send(res, 200, state());
  }
  const jm = p.match(/^\/jobs\/([\w-]+)$/);
  if (jm && req.method === 'DELETE') { dropImgs(row(db.prepare("SELECT * FROM jarvis_jobs WHERE id=? AND status='queued'").get(jm[1]))?.meta.imgs); db.prepare("UPDATE jarvis_jobs SET status='error', result=? WHERE id=? AND status='queued'").run(JSON.stringify({ error: 'Anulat' }), jm[1]); return send(res, 200, state()); }
  if (p === '/alerts') {
    const since = +url.searchParams.get('since') || 0, at = url.searchParams.get('mail');
    const get = () => db.prepare('SELECT * FROM jarvis_alerts WHERE id>? AND acked=0 ORDER BY id').all(since);
    let a = get(), m = at && mail.events(+at);
    if (!a.length && !m?.list.length && !(+at < 0) && url.searchParams.get('wait')) { await wait('alert', 45000); a = get(); m = at && mail.events(+at); }
    return send(res, 200, m ? { alerts: a, mail: m } : a);
  }
  if (p === '/alert' && req.method === 'POST') { alert((await json(req)).text || 'Test Jarvis'); return send(res, 200, { ok: true }); }
  const am = p.match(/^\/alerts\/(\d+)\/ack$/);
  if (am) { db.prepare('UPDATE jarvis_alerts SET acked=1 WHERE id=?').run(+am[1]); return send(res, 200, { ok: true }); }
  send(res, 404, { error: 'Nu există' });
}

async function rawBody(req, limit) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('Poza e prea mare'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}

export const _test = { onMessage, flush, planTick, reap, kv, setWa: (w) => { wa = w; }, cfg: () => cfg };
