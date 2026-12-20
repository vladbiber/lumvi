// Clienți: every business Gmail in one place. Sorts mail, prepares replies, sends them once, never deletes mail.
import crypto from 'node:crypto';
import * as ai from './mailai.mjs';

const OWNER = process.env.JARVIS_OWNER || '';
const HOUR = 36e5, DAY = 24 * HOUR;
const KEEP_CLIENT = 90 * DAY, KEEP_OTHER = 30 * DAY;
export const AUTO_CAP = 20;
const MODES = ['approve', 'auto', 'notify'];
const CATS = [
  ['Cerere de ofertă', 'cere un preț, o ofertă sau un deviz', 'approve'],
  ['Întrebare simplă', 'program, adresă, cum se comandă, ce servicii există', 'approve'],
  ['Comandă sau programare', 'vrea să comande, să rezerve sau să stabilească o zi', 'approve'],
  ['Reclamație', 'este nemulțumit, cere bani înapoi sau reparație', 'notify'],
];
let db, gmail, wake = () => {}, boxes = new Map(), busy = false, aiError = '';
const boot = Date.now();
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const one = (q, ...a) => db.prepare(q).get(...a);
const all = (q, ...a) => db.prepare(q).all(...a);
const run = (q, ...a) => db.prepare(q).run(...a);
const tx = (f) => { db.exec('BEGIN IMMEDIATE'); try { const r = f(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
const line = (s, n = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export const enabled = () => !!OWNER;
export async function init(ctx) {
  ({ db } = ctx); wake = ctx.wake || wake;
  if (!enabled()) return;
  db.exec(`
CREATE TABLE IF NOT EXISTS mail_accounts(id INTEGER PRIMARY KEY, email TEXT UNIQUE, business TEXT, signature TEXT DEFAULT '', facts TEXT DEFAULT '', pass TEXT, added INTEGER, ok INTEGER, err TEXT, down INTEGER, told INTEGER DEFAULT 0, cursors TEXT DEFAULT '{}');
CREATE TABLE IF NOT EXISTS mail_cats(id INTEGER PRIMARY KEY, name TEXT UNIQUE, hint TEXT DEFAULT '', mode TEXT);
CREATE TABLE IF NOT EXISTS mail_threads(id INTEGER PRIMARY KEY, acct INTEGER, key TEXT, thrid TEXT, subject TEXT, who_name TEXT, who_addr TEXT, kind TEXT DEFAULT 'unsure', sorted INTEGER DEFAULT 0, cat INTEGER, why TEXT DEFAULT '', last INTEGER DEFAULT 0, last_in INTEGER DEFAULT 0, waiting INTEGER, unread INTEGER DEFAULT 0, spam INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, reminded INTEGER DEFAULT 0, snippet TEXT DEFAULT '', UNIQUE(acct,key));
CREATE TABLE IF NOT EXISTS mail_msgs(id TEXT PRIMARY KEY, acct INTEGER, thread INTEGER, dir TEXT, from_name TEXT, from_addr TEXT, reply_to TEXT, to_addrs TEXT, subject TEXT, date INTEGER, text TEXT, cut INTEGER DEFAULT 0, files TEXT, mid TEXT, refs TEXT, auto INTEGER, spam INTEGER, seen INTEGER, step TEXT, tries INTEGER DEFAULT 0, next INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS mail_msgs_thread ON mail_msgs(thread);
CREATE INDEX IF NOT EXISTS mail_msgs_mid ON mail_msgs(acct,mid);
CREATE TABLE IF NOT EXISTS mail_out(id TEXT PRIMARY KEY, acct INTEGER, thread INTEGER, reply_msg TEXT, upto INTEGER, to_addr TEXT, subject TEXT, text TEXT, mid TEXT, status TEXT, auto INTEGER DEFAULT 0, why TEXT DEFAULT '', missing TEXT DEFAULT '', created INTEGER, sent INTEGER, msg TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS mail_out_draft ON mail_out(thread) WHERE status='draft';
CREATE UNIQUE INDEX IF NOT EXISTS mail_out_auto ON mail_out(reply_msg) WHERE auto=1;
CREATE TABLE IF NOT EXISTS mail_events(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, key TEXT UNIQUE, thread INTEGER, title TEXT, text TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS mail_kv(k TEXT PRIMARY KEY, v TEXT);`);
  if (!one("SELECT 1 x FROM mail_kv WHERE k='settings'")) {
    for (const c of CATS) run('INSERT OR IGNORE INTO mail_cats(name,hint,mode) VALUES(?,?,?)', ...c);
    saveSettings({ stop: false, quiet: [22, 8] });
  }
  try { gmail = await import('./gmail.mjs'); } catch (e) { console.error('mail:', e.message); return; }
  for (const a of all('SELECT * FROM mail_accounts')) open(a);
  // a send cut short by a restart is checked in Gmail, never repeated
  for (const o of all("SELECT * FROM mail_out WHERE status='sending'")) settle(o.id);
  if (ctx.timers === false) return;
  setInterval(() => work().catch((e) => console.error('mail work', e.message)), 3000).unref();
  const t = () => { try { tick(); } catch (e) { console.error('mail tick', e.message); } };
  t(); setInterval(t, 60000).unref();
}

const settings = () => JSON.parse(one("SELECT v FROM mail_kv WHERE k='settings'").v);
const saveSettings = (s) => run("INSERT OR REPLACE INTO mail_kv VALUES('settings',?)", JSON.stringify(s));
const account = (id) => one('SELECT * FROM mail_accounts WHERE id=?', id);
const thread = (id) => one('SELECT * FROM mail_threads WHERE id=?', id);

// ---- receiving

const NOREPLY = /(^|[._+-])(no-?_?reply|do-?not-?reply|nu-?raspunde(ti)?|mailer-?daemon|postmaster|bounces?|notif(y|ications?|icari)|newsletter)([._+\d-]|$)/i;
export const noReply = (addr) => !addr || NOREPLY.test(String(addr).split('@')[0]);
// newsletters, lists, robots, bounces
export function automatic(h = {}, from = '') {
  const a = (h['auto-submitted'] || '').toLowerCase();
  return !!((a && !a.startsWith('no')) || /bulk|list|junk|auto_reply/i.test(h.precedence || '') || h['list-id'] || h['list-unsubscribe'] || h['x-autoreply'] || h['x-auto-response-suppress'] || h['feedback-id']
    || (h['return-path'] || '').replace(/\s/g, '') === '<>' || /multipart\/report/i.test(h['content-type'] || '') || noReply(from));
}

function open(a) {
  const id = a.id;
  const b = new gmail.Mailbox({
    email: a.email, pass: a.pass,
    cursor: (which) => JSON.parse(account(id)?.cursors || '{}')[which],
    onMail: (msgs, which, cur) => tx(() => {
      const acc = account(id); if (!acc) return;
      for (const m of msgs) store(acc, m);
      run('UPDATE mail_accounts SET cursors=? WHERE id=?', JSON.stringify({ ...JSON.parse(acc.cursors), [which]: cur }), id);
    }),
    onState: (e) => state(id, e),
  });
  boxes.set(id, b); b.start();
}

function state(id, e, now = Date.now()) {
  if (!e) { run('UPDATE mail_accounts SET ok=?, err=NULL, down=NULL, told=0 WHERE id=?', now, id); return; }
  // a refused password will not fix itself, a dropped line gets 15 minutes before it is news
  run('UPDATE mail_accounts SET err=?, down=MIN(COALESCE(down,?),?) WHERE id=?', gmail.explain(e), now, e.authenticationFailed ? 1 : now, id);
}

export function store(acc, m, { old = false } = {}) {
  const id = `${acc.id}:${m.gid}`, from = (m.from.address || '').toLowerCase(), self = from === acc.email;
  const known = one('SELECT * FROM mail_msgs WHERE id=?', id);
  if (known) {
    if (known.spam && !m.spam) { run('UPDATE mail_msgs SET spam=0 WHERE id=?', id); recalc(known.thread); }
    return known.thread;
  }
  // a site form often mails the account from itself to itself: that is a client, not a reply
  const out = m.sent && !(self && m.onlyTo.every((t) => t === acc.email));
  const auto = automatic(m.headers, from) || (!out && self);
  const replyTo = (m.replyTo?.address || '').toLowerCase();
  let text = auto ? m.text : gmail?.unquote ? gmail.unquote(m.text) : m.text;
  const t = findThread(acc, m, { out, auto });
  run('INSERT INTO mail_msgs(id,acct,thread,dir,from_name,from_addr,reply_to,to_addrs,subject,date,text,files,mid,refs,auto,spam,seen,step) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, acc.id, t, out ? 'out' : 'in', line(m.from.name || (replyTo && m.replyTo.name) || ''), from, replyTo, m.to.join(','), line(m.subject, 300), m.date, text, JSON.stringify(m.files), m.mid, m.refs.join(' '), auto ? 1 : 0, m.spam ? 1 : 0, m.seen || out ? 1 : 0, out || old ? 'done' : 'new');
  if (out) {
    const o = one("SELECT * FROM mail_out WHERE acct=? AND msg IS NULL AND status IN ('sending','sent','unknown') AND (mid=? OR (thread=? AND ? BETWEEN sent-60000 AND sent+600000)) ORDER BY mid=? DESC LIMIT 1", acc.id, m.mid, t, m.date, m.mid);
    if (o) { run("UPDATE mail_out SET msg=?, status='sent', why='' WHERE id=?", id, o.id); tellAuto(o); }
  } else if (!old) {
    run('UPDATE mail_threads SET archived=0 WHERE id=?', t);
    // sorted as not a client before: visible again until this message is sorted
    run("UPDATE mail_threads SET kind='unsure', sorted=0 WHERE id=? AND kind='other'", t);
  }
  recalc(t);
  return t;
}

function findThread(acc, m, { out, auto }) {
  for (const r of [...m.refs].reverse()) {
    const k = one('SELECT thread FROM mail_msgs WHERE acct=? AND mid=? UNION SELECT thread FROM mail_out WHERE acct=? AND mid=?', acc.id, r, acc.id, r);
    if (k) return k.thread;
  }
  // Gmail groups every form notification with the same subject; here each is its own client
  const key = auto && !out ? 'm' + m.gid : 't' + m.thrid;
  const k = one('SELECT id FROM mail_threads WHERE acct=? AND key=?', acc.id, key);
  if (k) return k.id;
  if (out) {
    const w = m.onlyTo.length && one(`SELECT id FROM mail_threads WHERE acct=? AND waiting IS NOT NULL AND waiting<=? AND who_addr IN (${m.onlyTo.map(() => '?')}) ORDER BY last_in DESC LIMIT 1`, acc.id, m.date, ...m.onlyTo);
    if (w) return w.id;
  }
  return Number(run('INSERT INTO mail_threads(acct,key,thrid,subject) VALUES(?,?,?,?)', acc.id, key, m.thrid, line(m.subject, 300) || '(fără subiect)').lastInsertRowid);
}

// everything the lists show is derived here from the stored messages
function recalc(id) {
  const t = thread(id), ms = all('SELECT * FROM mail_msgs WHERE thread=? ORDER BY date', id);
  if (!t) return;
  const ins = ms.filter((m) => m.dir === 'in'), last = ins.at(-1), top = ms.at(-1);
  const outs = all("SELECT * FROM mail_out WHERE thread=? AND status='sent'", id), mine = new Set(outs.map((o) => o.msg));
  // a reply sent from here covers only what was on screen when it was written
  const upto = Math.max(t.closed, ...outs.map((o) => o.upto), ...ms.filter((m) => m.dir === 'out' && !m.auto && !mine.has(m.id)).map((m) => m.date), 0);
  const waiting = ins.find((m) => m.date > upto)?.date ?? null;
  const who = last ? { name: last.from_name, addr: replyAddress(last, account(t.acct)?.email) } : { name: '', addr: (top?.to_addrs || '').split(',')[0] };
  run('UPDATE mail_threads SET who_name=?, who_addr=?, last=?, last_in=?, waiting=?, unread=?, spam=?, snippet=? WHERE id=?',
    who.name || who.addr || '', who.addr || '', Math.max(top?.date || 0, ...outs.map((o) => o.sent)), last?.date || 0, waiting, ins.some((m) => !m.seen) ? 1 : 0, ins.length && ins.every((m) => m.spam) ? 1 : 0, line(top?.text, 160), id);
  if (!waiting) run("DELETE FROM mail_out WHERE thread=? AND status='draft'", id);
}

// where a reply goes: Reply-To, else the sender, else the first address written in a form message
export function replyAddress(m, own) {
  if (m.reply_to && m.reply_to !== own) return m.reply_to;
  if (m.from_addr !== own && !noReply(m.from_addr)) return m.from_addr;
  return (m.text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || []).map((a) => a.toLowerCase()).find((a) => a !== own && !noReply(a)) || '';
}

// ---- sorting and drafts

const BACKOFF = [1, 5, 15, 60, 180, 360, 360, 360];
export async function work(now = Date.now()) {
  if (busy) return false;
  const m = one("SELECT * FROM mail_msgs WHERE step IN ('new','draft') AND next<=? ORDER BY date DESC LIMIT 1", now);
  if (!m) return false;
  busy = true;
  try {
    const newest = one("SELECT id FROM mail_msgs WHERE thread=? AND dir='in' ORDER BY date DESC, rowid DESC LIMIT 1", m.thread);
    if (newest.id !== m.id) run("UPDATE mail_msgs SET step='done' WHERE id=?", m.id);
    else if (m.step === 'new') await sort(m);
    else await prepare(m);
    if (newest.id === m.id) aiError = '';
  } catch (e) {
    aiError = e.message;
    const gone = m.tries >= BACKOFF.length - 1;
    run('UPDATE mail_msgs SET tries=tries+1, next=?, step=? WHERE id=?', now + BACKOFF[Math.min(m.tries, BACKOFF.length - 1)] * 60000, gone ? 'done' : m.step, m.id);
    if (m.step === 'new') {
      run("UPDATE mail_threads SET why='Sortarea nu a mers, verifică tu' WHERE id=? AND sorted=0", m.thread);
      announce(m.id);
    }
  } finally { busy = false; }
  return true;
}

const forModel = (m) => ({ de_la: `${m.from_name} <${m.from_addr}>`, raspuns_catre: m.reply_to || undefined, subiect: m.subject, data: new Date(m.date).toISOString(), trimis_automat: !!m.auto, din_spam: !!m.spam, fisiere: JSON.parse(m.files || '[]').map((f) => f.name), text: m.text.slice(0, 5000) });
const history = (m, n = 6) => all('SELECT * FROM mail_msgs WHERE thread=? AND date<=? AND id<>? ORDER BY date DESC LIMIT ?', m.thread, m.date, m.id, n).reverse().map((x) => ({ cine: x.dir === 'in' ? 'clientul' : 'afacerea', text: x.text.slice(0, 1500) }));

async function sort(m) {
  const acc = account(m.acct);
  let r;
  if (m.auto && m.date < acc.added && m.from_addr !== acc.email && !m.reply_to) r = { kind: 'other', cat: null, why: 'Mesaj automat mai vechi' };
  else r = await ai.sort({ business: acc.business, cats: all('SELECT * FROM mail_cats ORDER BY id'), msg: forModel(m), history: history(m) });
  const t = thread(m.thread);
  if (!t || !one('SELECT 1 x FROM mail_msgs WHERE id=?', m.id)) return;
  // a known client never disappears because of one odd message
  const kind = t.sorted && t.kind === 'client' ? 'client' : r.kind;
  const cat = r.cat ?? (kind === 'client' ? t.cat : null);
  const mode = one('SELECT mode FROM mail_cats WHERE id=?', cat)?.mode;
  if (kind !== 'other') await older(t, m);
  tx(() => {
    run('UPDATE mail_threads SET kind=?, cat=?, why=?, sorted=1 WHERE id=?', kind, cat, r.why, t.id);
    run('UPDATE mail_msgs SET step=?, tries=0, next=0 WHERE id=?', kind === 'client' && thread(t.id).waiting && (mode === 'approve' || mode === 'auto') ? 'draft' : 'done', m.id);
    if (kind === 'other') run('UPDATE mail_msgs SET text=substr(text,1,300), cut=1 WHERE thread=? AND length(text)>300', t.id);
  });
  announce(m.id);
}

// context from before the account was added; missing context must not stop anything
async function older(t, m) {
  if (m.auto || !m.refs || one('SELECT 1 x FROM mail_msgs WHERE thread=? AND id<>?', t.id, m.id)) return;
  try { const acc = account(t.acct), ms = await boxes.get(t.acct)?.thread(t.thrid); tx(() => { for (const x of ms || []) store(acc, x, { old: true }); }); } catch (e) { console.error('mail older', e.message); }
}

async function prepare(m, asked = false) {
  const acc = account(m.acct);
  const d = await ai.draft({ business: acc.business, facts: acc.facts, history: history(m), msg: forModel(m) });
  let send = null;
  tx(() => {
    const t = thread(m.thread), cat = one('SELECT * FROM mail_cats WHERE id=?', t?.cat ?? -1);
    if (!t) return;
    run("UPDATE mail_msgs SET step='done', tries=0 WHERE id=?", m.id);
    const last = one("SELECT id FROM mail_msgs WHERE thread=? AND dir='in' ORDER BY date DESC, rowid DESC LIMIT 1", t.id);
    if (last.id !== m.id || !t.waiting) return;
    const text = [d.reply, account(acc.id).signature].filter(Boolean).join('\n\n');
    const stop = cat?.mode === 'auto' && !asked ? autoBlock({ acc: account(acc.id), m, t, d, text }) : 'manual';
    run("DELETE FROM mail_out WHERE thread=? AND status='draft'", t.id);
    const id = crypto.randomUUID();
    run('INSERT INTO mail_out(id,acct,thread,reply_msg,upto,to_addr,subject,text,mid,status,auto,why,missing,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, acc.id, t.id, m.id, m.date, t.who_addr, subjectFor(m, acc), text, newMid(acc), 'draft', stop ? 0 : 1, stop && stop !== 'manual' ? 'Nu a plecat automat: ' + stop : '', d.missing, Date.now());
    if (!stop) send = id;
  });
  if (send) await deliver(send);
}

const subjectFor = (m, acc) => m.auto ? `Răspuns de la ${acc.business}` : /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`.trim();
const newMid = (acc) => `<${crypto.randomUUID()}@${acc.email.split('@')[1]}>`;

// numbers, links and addresses in a text, in a comparable form
const bits = (s) => (String(s).toLowerCase().match(/https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\b[\w-]+\.(?:ro|com|md|eu|net|org)\b\S*|\d+(?:[.,:]\d+)*/g) || []).map((x) => x.replace(/[.,;:!?)\]]+$/, '').replace(/^0?(\d{1,2}):00$/, '$1'));
export const unknownBits = (text, known) => { const k = new Set(bits(known)); return [...new Set(bits(text))].filter((x) => !k.has(x)); };
const RISKY = /reclama[tț]i|nemul[tț]umi|ramburs|banii [iî]napoi|retur|avocat|instan[tț]|judecat|anpc|protec[tț]ia consum|anaf|poli[tț]i|plângere|plangere|juridic|notificare legal|contract|gdpr|date personale|factur/i;

// the last word on automatic replies is this code, not the model
export function autoBlock({ acc, m, t, d, text, now = Date.now() }) {
  const s = settings(), since = now - DAY, gone = "auto=1 AND status IN ('sending','sent','unknown') AND created>?";
  if (s.stop) return 'răspunsurile automate sunt oprite';
  if (t.kind !== 'client') return 'nu e sigur că e client';
  if (m.spam) return 'mesajul e din Spam';
  if (m.auto || noReply(m.from_addr)) return 'mesaj trimis de un robot sau dintr-un formular';
  if (one('SELECT 1 x FROM mail_accounts WHERE email=?', m.from_addr)) return 'vine de la una din adresele tale';
  if (m.reply_to && m.reply_to !== m.from_addr) return 'cere răspunsul la altă adresă';
  if (!m.to_addrs.split(',').includes(acc.email)) return 'nu îți e trimis direct';
  if (now - m.date > DAY) return 'mesajul e mai vechi de o zi';
  if (!acc.facts.trim()) return 'nu ai scris încă datele afacerii';
  if (!d.covered || d.missing || /\[de completat/i.test(text)) return 'răspunsul nu e în datele afacerii';
  if (['reclamatie', 'juridic', 'altceva'].includes(d.topic) || RISKY.test(m.subject + '\n' + m.text)) return 'subiect la care răspunzi tu';
  const odd = unknownBits(text, acc.facts + '\n' + acc.signature);
  if (odd.length) return 'conține ceva ce nu ai scris tu: ' + odd.slice(0, 3).join(', ');
  if (one(`SELECT 1 x FROM mail_out WHERE ${gone} AND (thread=? OR to_addr=?)`, since, t.id, t.who_addr)) return 'a primit deja un răspuns automat azi';
  if (one(`SELECT COUNT(*) n FROM mail_out WHERE ${gone} AND acct=?`, since, acc.id).n >= AUTO_CAP) return `s-a atins limita de ${AUTO_CAP} pe zi`;
  return null;
}

// ---- sending: the row is marked before the mail leaves, so a crash can never send it again

async function deliver(id) {
  const started = Date.now();
  const o = tx(() => {
    const o = one('SELECT * FROM mail_out WHERE id=?', id);
    if (!o || o.status !== 'draft') return null;
    if (one("SELECT 1 x FROM mail_out WHERE thread=? AND id<>? AND status='sending'", o.thread, id)) throw bad('Alt răspuns pleacă chiar acum în această conversație', 409);
    if (o.auto && (settings().stop || one('SELECT c.mode FROM mail_threads t JOIN mail_cats c ON c.id=t.cat WHERE t.id=?', o.thread)?.mode !== 'auto')) {
      run("UPDATE mail_out SET auto=0, why='Nu a plecat automat: răspunsurile automate sunt oprite' WHERE id=?", id); return null;
    }
    run("UPDATE mail_out SET status='sending', sent=?, why='' WHERE id=?", started, id);
    return { ...o, sent: started };
  });
  if (!o) return;
  const acc = account(o.acct), m = one('SELECT * FROM mail_msgs WHERE id=?', o.reply_msg ?? ''), box = boxes.get(o.acct);
  try {
    if (!box) throw Object.assign(new Error('Contul nu e conectat'), { user: true });
    await box.send({ name: acc.business, to: o.to_addr, subject: o.subject, text: o.text, mid: o.mid, inReplyTo: m?.mid, refs: (m?.refs || '').split(' ').filter(Boolean), auto: !!o.auto });
    done(id);
  } catch (e) {
    console.error('mail send', e.code, e.responseCode || '');
    if (gmail.surelyNotSent(e)) {
      run("UPDATE mail_out SET status='draft', auto=0, why=? WHERE id=? AND status='sending'", 'Nu a plecat. ' + (e.responseCode ? 'Gmail a răspuns: ' + line(e.response, 160) : gmail.explain(e)), id);
    } else settle(id);
  }
}
const done = (id) => { run("UPDATE mail_out SET status='sent' WHERE id=?", id); const o = one('SELECT * FROM mail_out WHERE id=?', id); if (o) { recalc(o.thread); tellAuto(o); } };
const tellAuto = (o) => { if (o.auto) event('auto', 'a' + o.id, o.thread, `${account(o.acct).business}: am răspuns automat`, `${thread(o.thread)?.who_name}: ${o.text}`); };

// no proof that it left: look for it in Gmail, then let the user decide
const SETTLE = (process.env.LUMVI_MAIL_SETTLE || '3000,15000,40000').split(',').map(Number);
async function settle(id) {
  for (const ms of SETTLE) {
    await new Promise((r) => setTimeout(r, ms).unref?.());
    const o = one('SELECT * FROM mail_out WHERE id=?', id);
    if (!o || o.status !== 'sending') return;
    try { if (await boxes.get(o.acct).sentAlready(o.mid)) return done(id); } catch {}
  }
  run("UPDATE mail_out SET status='unknown', why='Nu știu sigur dacă a plecat. Uită-te în Gmail, la Trimise' WHERE id=? AND status='sending'", id);
}

// ---- notifications

const localHour = (now) => +new Date(now).toLocaleString('sv-SE', { timeZone: 'Europe/Bucharest' }).slice(11, 13);
export const quiet = (now, [from, to] = settings().quiet) => { const h = localHour(now); return from === to ? false : from < to ? h >= from && h < to : h >= from || h < to; };

function event(kind, key, threadId, title, text) {
  if (run('INSERT OR IGNORE INTO mail_events(kind,key,thread,title,text,created) VALUES(?,?,?,?,?,?)', kind, key, threadId, line(title, 120), line(text, 240), Date.now()).changes) wake();
}
function announce(msgId) {
  const m = one('SELECT * FROM mail_msgs WHERE id=?', msgId); if (!m) return;
  const t = thread(m.thread), acc = account(m.acct);
  if (t.kind === 'other' || !t.waiting || (t.kind === 'unsure' && m.spam) || m.date < acc.added) return;
  event('client', 'm' + m.id, t.id, `${acc.business}: ${t.kind === 'client' ? '' : 'posibil client, '}${t.who_name}`, `${t.subject}. ${m.text}`);
}
// what the phone should show; nothing is lost in quiet hours, it waits for the morning
export function events(since, now = Date.now()) {
  if (!enabled() || !db) return { cursor: 0, list: [] };
  const max = one('SELECT COALESCE(MAX(id),0) m FROM mail_events').m;
  if (!(since >= 0)) return { cursor: max, list: [] };
  if (quiet(now)) return { cursor: Math.min(since, max), list: [] };
  const list = all('SELECT * FROM mail_events WHERE id>? AND created>? ORDER BY id', since, now - 3 * DAY)
    .filter((e) => !e.thread || e.kind === 'auto' || (thread(e.thread)?.waiting && thread(e.thread).kind !== 'other')).map(({ id, kind, thread, title, text }) => ({ id, kind, thread, title, text }));
  return { cursor: max, list };
}

export function tick(now = Date.now()) {
  // silence would look like "no messages", so a lost account is news
  const lost = all('SELECT * FROM mail_accounts WHERE told=0 AND (down<? OR MAX(COALESCE(ok,added),?)<?)', now - 15 * 60000, boot, now - 20 * 60000);
  if (lost.length) {
    for (const a of lost) run('UPDATE mail_accounts SET told=1 WHERE id=?', a.id);
    event('account', `down${now}`, null, 'Nu mai primesc mesajele de la ' + lost.map((a) => a.business).join(', '), lost[0].err || 'Gmail nu mai răspunde');
  }
  for (const t of all("SELECT t.*, a.business, a.added FROM mail_threads t JOIN mail_accounts a ON a.id=t.acct WHERE t.waiting<? AND t.waiting>a.added AND t.reminded<t.waiting AND (t.kind='client' OR (t.kind='unsure' AND t.unread=1 AND t.spam=0))", now - DAY)) {
    run('UPDATE mail_threads SET reminded=? WHERE id=?', now, t.id);
    event('reminder', `r${t.id}:${t.waiting}`, t.id, `${t.business}: ${t.who_name} așteaptă de o zi`, t.subject);
  }
  const old = all("SELECT id FROM mail_threads WHERE (last<? AND (waiting IS NULL OR kind='other')) OR (kind='other' AND last<?)", now - KEEP_CLIENT, now - KEEP_OTHER);
  for (const { id } of old) tx(() => { run('DELETE FROM mail_msgs WHERE thread=?', id); run("DELETE FROM mail_out WHERE thread=?", id); run('DELETE FROM mail_threads WHERE id=?', id); });
  run('DELETE FROM mail_events WHERE created<?', now - KEEP_OTHER);
}

// ---- API, only for the owner

const ADDR = /^[\w.!#$%&'*+/=?^`{|}~-]+@[\w-]+(\.[\w-]+)+$/;
const view = (a) => ({ id: a.id, email: a.email, business: a.business, signature: a.signature, facts: a.facts, ok: a.ok, err: a.err, down: a.down, ready: !!boxes.get(a.id)?.ready, labels: boxes.get(a.id)?.labels || [] });
const summary = () => ({
  accounts: all('SELECT * FROM mail_accounts ORDER BY business').map(view), cats: all('SELECT * FROM mail_cats ORDER BY id'), settings: settings(), cap: AUTO_CAP,
  open: one("SELECT COUNT(*) n FROM mail_threads WHERE waiting IS NOT NULL AND kind<>'other'").n, sorting: one("SELECT COUNT(*) n FROM mail_msgs WHERE step='new'").n, aiError, missing: !gmail,
});
const LISTS = { open: "t.waiting IS NOT NULL AND t.kind<>'other' ORDER BY t.waiting", all: "t.kind<>'other' AND t.last_in>0 AND (t.archived=0 OR t.waiting IS NOT NULL) ORDER BY t.last DESC", other: "t.kind='other' ORDER BY t.last DESC" };

function detail(id) {
  const t = thread(id); if (!t) throw bad('Conversația nu mai există', 404);
  const acc = account(t.acct), ms = all('SELECT * FROM mail_msgs WHERE thread=? ORDER BY date', id), outs = all('SELECT * FROM mail_out WHERE thread=? ORDER BY created', id), d = outs.find((o) => o.status === 'draft');
  const last = ms.filter((m) => m.dir === 'in').at(-1);
  return {
    ...t, acct: view(acc), gmail: `https://mail.google.com/mail/?authuser=${encodeURIComponent(acc.email)}#all/${BigInt(t.thrid || 0).toString(16)}`,
    msgs: ms.map((m) => ({ id: m.id, dir: m.dir, name: m.from_name, addr: m.from_addr, date: m.date, text: m.text, cut: m.cut, files: JSON.parse(m.files), auto: outs.some((o) => o.msg === m.id && o.auto) })),
    outs: outs.filter((o) => o.status !== 'draft' && !o.msg).map(({ id, text, status, why, sent, auto, to_addr }) => ({ id, text, status, why, sent, auto, to: to_addr })),
    to: t.who_addr, reply: last ? subjectFor(last, acc) : t.subject, last: last?.id,
    toNote: !last || !t.who_addr ? '' : t.who_addr === last.reply_to && last.reply_to !== last.from_addr ? `Mesajul a venit de la ${last.from_addr}, dar cere răspunsul aici` : t.who_addr !== last.from_addr && t.who_addr !== last.reply_to ? 'Adresa e luată din textul mesajului, verific-o' : '',
    draft: d && { id: d.id, to: d.to_addr, subject: d.subject, text: d.text, why: d.why, missing: d.missing, check: unknownBits(d.text, [acc.facts, acc.signature, ...ms.map((m) => m.text)].join('\n')) },
    preparing: !!one("SELECT 1 x FROM mail_msgs WHERE thread=? AND step='draft'", id),
  };
}

export async function route(req, res, url, me, { json, send }) {
  if (!enabled() || me.id !== OWNER) return send(res, 403, { error: 'Doar proprietarul' });
  if (!me.strong) return send(res, 403, { error: 'Confirmă parola înainte', need: 'password' });
  const p = url.pathname.slice('/api/mail'.length), M = req.method, ok = (b = { ok: true }) => send(res, 200, b);
  try {
    if (p === '/state') return ok(summary());
    if (p === '/threads') {
      const q = url.searchParams, f = LISTS[q.get('f')] || LISTS.open, acct = +q.get('acct') || 0, s = `%${(q.get('q') || '').replace(/[%_\\]/g, '\\$&')}%`;
      return ok(all(`SELECT t.*, a.business, (SELECT COUNT(*) FROM mail_out o WHERE o.thread=t.id AND o.status='draft') draft, (SELECT COUNT(*) FROM mail_out o WHERE o.thread=t.id AND o.status='unknown') stuck FROM mail_threads t JOIN mail_accounts a ON a.id=t.acct
        WHERE (?=0 OR t.acct=?) AND (t.subject||' '||t.who_name||' '||t.who_addr||' '||t.snippet LIKE ? ESCAPE '\\') AND ${f} LIMIT 300`, acct, acct, s));
    }
    const tm = p.match(/^\/threads\/(\d+)(?:\/(\w+))?$/);
    if (tm) return ok(await onThread(+tm[1], tm[2], M, M === 'POST' ? await json(req) : {}));
    if (p === '/log') return ok(all("SELECT o.id,o.thread,o.to_addr,o.text,o.sent,o.status,a.business FROM mail_out o JOIN mail_accounts a ON a.id=o.acct WHERE o.auto=1 AND o.status<>'draft' ORDER BY o.sent DESC LIMIT 200"));
    if (p === '/settings' && M === 'PATCH') {
      const b = await json(req), s = settings(), hour = (h) => Number.isInteger(h) && h >= 0 && h < 24;
      if (typeof b.stop === 'boolean') s.stop = b.stop;
      if (b.quiet && hour(b.quiet[0]) && hour(b.quiet[1])) s.quiet = [b.quiet[0], b.quiet[1]];
      saveSettings(s); return ok(summary());
    }
    const om = p.match(/^\/outs\/([\w-]+)$/);
    if (om && M === 'POST') {
      const o = one("SELECT * FROM mail_out WHERE id=? AND status='unknown'", om[1]); if (!o) throw bad('S-a rezolvat deja', 409);
      if ((await json(req)).sent === true) done(o.id);
      else { run("DELETE FROM mail_out WHERE thread=? AND status='draft'", o.thread); run("UPDATE mail_out SET status='draft', auto=0, why='' WHERE id=?", o.id); }
      return ok(detail(o.thread));
    }
    if (p === '/accounts' && M === 'POST') return ok(await addAccount(await json(req)));
    const am = p.match(/^\/accounts\/(\d+)$/);
    if (am) {
      const a = account(+am[1]); if (!a) throw bad('Contul nu există', 404);
      if (M === 'DELETE') {
        boxes.get(a.id)?.stop(); boxes.delete(a.id);
        tx(() => { for (const t of ['msgs', 'out', 'threads']) run(`DELETE FROM mail_${t} WHERE acct=?`, a.id); run('DELETE FROM mail_accounts WHERE id=?', a.id); });
      } else if (M === 'PATCH') {
        const b = await json(req);
        if (b.pass) { const pass = appPass(b.pass); await tryLogin(a.email, pass); run('UPDATE mail_accounts SET pass=?, err=NULL, down=NULL, told=0 WHERE id=?', pass, a.id); boxes.get(a.id)?.stop(); open(account(a.id)); }
        run('UPDATE mail_accounts SET business=?, signature=?, facts=? WHERE id=?', line(b.business ?? a.business, 60) || a.business, String(b.signature ?? a.signature).slice(0, 1000).trim(), String(b.facts ?? a.facts).slice(0, 8000).trim(), a.id);
      }
      return ok(summary());
    }
    if (p === '/cats' && M === 'POST') {
      const b = await json(req); if (!line(b.name)) throw bad('Scrie un nume');
      if (!run('INSERT OR IGNORE INTO mail_cats(name,hint,mode) VALUES(?,?,?)', line(b.name, 60), line(b.hint), 'approve').changes) throw bad('Există deja o categorie cu acest nume');
      return ok(summary());
    }
    const cm = p.match(/^\/cats\/(\d+)$/);
    if (cm) {
      const c = one('SELECT * FROM mail_cats WHERE id=?', +cm[1]); if (!c) throw bad('Categoria nu există', 404);
      if (M === 'DELETE') { run('DELETE FROM mail_cats WHERE id=?', c.id); run('UPDATE mail_threads SET cat=NULL WHERE cat=?', c.id); }
      else if (M === 'PATCH') {
        const b = await json(req); if (b.mode && !MODES.includes(b.mode)) throw bad('Mod necunoscut');
        try { run('UPDATE mail_cats SET name=?, hint=?, mode=? WHERE id=?', line(b.name ?? c.name, 60) || c.name, line(b.hint ?? c.hint), b.mode || c.mode, c.id); } catch { throw bad('Există deja o categorie cu acest nume'); }
      }
      return ok(summary());
    }
    send(res, 404, { error: 'Nu există' });
  } catch (e) {
    if (e.status) throw e;
    if (e.user) throw bad(e.message, 502);
    throw e;
  }
}

const appPass = (s) => { const p = String(s || '').replace(/\s+/g, ''); if (!/^[a-z]{16}$/i.test(p)) throw bad('Parola pentru aplicații are 16 litere. Parola obișnuită a contului nu merge aici'); return p; };
async function tryLogin(email, pass) {
  if (!gmail) throw bad('Pe server lipsesc pachetele imapflow și nodemailer', 500);
  try { await gmail.check(email, pass); } catch (e) { throw bad(gmail.explain(e)); }
}
async function addAccount(b) {
  const email = String(b.email || '').trim().toLowerCase(), pass = appPass(b.pass), business = line(b.business, 60);
  if (!ADDR.test(email)) throw bad('Adresa nu e bună');
  if (!business) throw bad('Scrie numele afacerii');
  if (one('SELECT 1 x FROM mail_accounts WHERE email=?', email)) throw bad('Adresa e deja adăugată');
  await tryLogin(email, pass);
  const id = Number(run('INSERT INTO mail_accounts(email,business,signature,facts,pass,added) VALUES(?,?,?,?,?,?)', email, business, String(b.signature || business).slice(0, 1000).trim(), String(b.facts || '').slice(0, 8000).trim(), pass, Date.now() - 60000).lastInsertRowid); // a minute of slack, Gmail dates have whole seconds
  open(account(id));
  return summary();
}

async function onThread(id, act, method, b) {
  const t = thread(id); if (!t) throw bad('Conversația nu mai există', 404);
  if (!act || method !== 'POST') return detail(id);
  const box = boxes.get(t.acct), gids = (spam) => all("SELECT id FROM mail_msgs WHERE thread=? AND dir='in' AND spam=?", id, spam).map((m) => m.id.split(':')[1]);
  const gmailDo = async (op) => { for (const s of op.archive ? [0] : [0, 1]) if (gids(s).length) await box.change(gids(s), !!s, op); };
  if (act === 'read') {
    await gmailDo({ seen: b.read !== false });
    run("UPDATE mail_msgs SET seen=? WHERE thread=? AND dir='in'", b.read !== false ? 1 : 0, id); recalc(id);
  } else if (act === 'archive') {
    await gmailDo({ archive: true });
    run('UPDATE mail_threads SET archived=1, closed=last_in WHERE id=?', id); recalc(id);
  } else if (act === 'label') {
    const name = line(b.name, 100); if (!name || /[\\"]/.test(name)) throw bad('Alege o etichetă');
    await gmailDo({ label: name });
  } else if (act === 'close') {
    run('UPDATE mail_threads SET closed=? WHERE id=?', b.closed === false ? 0 : t.last_in, id); recalc(id);
  } else if (act === 'kind') {
    if (!['client', 'other'].includes(b.kind)) throw bad('Alege client sau nu');
    run("UPDATE mail_threads SET kind=?, sorted=1, why='Ales de tine' WHERE id=?", b.kind, id);
    run("UPDATE mail_msgs SET step='done' WHERE thread=? AND step='new'", id);
    if (b.kind === 'client') for (const m of all('SELECT * FROM mail_msgs WHERE thread=? AND cut=1', id)) {
      const full = await box?.one(m.id.split(':')[1], !!m.spam).catch(() => null);
      if (full) run('UPDATE mail_msgs SET text=?, cut=0 WHERE id=?', m.auto ? full.text : gmail.unquote(full.text), m.id);
    }
    recalc(id);
  } else if (act === 'cat') {
    if (b.cat !== null && !one('SELECT 1 x FROM mail_cats WHERE id=?', +b.cat)) throw bad('Categoria nu există');
    run('UPDATE mail_threads SET cat=? WHERE id=?', b.cat, id);
  } else if (act === 'draft') {
    const m = one("SELECT * FROM mail_msgs WHERE thread=? AND dir='in' ORDER BY date DESC, rowid DESC LIMIT 1", id);
    if (!m || !t.waiting) throw bad('Nu e niciun mesaj fără răspuns');
    try { await prepare(m, true); } catch (e) { throw bad('Nu am putut pregăti răspunsul: ' + e.message, 502); }
  } else if (act === 'send') await sendNow(t, b);
  else throw bad('Nu există', 404);
  return detail(id);
}

async function sendNow(t, b) {
  const to = String(b.to || '').trim().toLowerCase(), text = String(b.text || '').replace(/\r/g, '').trim(), subject = line(b.subject, 300);
  if (!/^[\w-]{8,64}$/.test(b.id || '')) throw bad('Cerere greșită');
  if (!ADDR.test(to)) throw bad('Adresa clientului nu e bună');
  if (!text) throw bad('Răspunsul e gol');
  if (/\[de completat/i.test(text)) throw bad('Mai ai ceva de completat în răspuns');
  const had = one('SELECT * FROM mail_out WHERE id=?', b.id);
  if (had && had.thread !== t.id) throw bad('Cerere greșită');
  // a second try of the same reply: it already left, only a changed text is news
  if (had && had.status !== 'draft') { if (had.text !== text) throw bad('Răspunsul a plecat deja la prima încercare. Textul schimbat nu a plecat', 409); return; }
  const acc = account(t.acct), m = one("SELECT * FROM mail_msgs WHERE thread=? AND dir='in' AND id=?", t.id, b.last || '') || one("SELECT * FROM mail_msgs WHERE thread=? AND dir='in' ORDER BY date DESC, rowid DESC LIMIT 1", t.id);
  if (!boxes.get(t.acct)) throw bad('Contul nu e conectat', 502);
  tx(() => {
    run("DELETE FROM mail_out WHERE thread=? AND status='draft' AND id<>?", t.id, b.id);
    if (!had) run('INSERT INTO mail_out(id,acct,thread,mid,status,created) VALUES(?,?,?,?,?,?)', b.id, acc.id, t.id, newMid(acc), 'draft', Date.now());
    run("UPDATE mail_out SET to_addr=?, subject=?, text=?, reply_msg=?, upto=?, auto=0 WHERE id=?", to, subject || `Re: ${t.subject}`, text.slice(0, 20000), m?.id ?? null, m?.date ?? 0, b.id);
  });
  await deliver(b.id);
}

export const _test = { boxes, settle, idle: async (now) => { while (await work(now)); } };
