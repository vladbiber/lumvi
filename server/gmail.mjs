// One Gmail mailbox over IMAP and SMTP with an app password. Never deletes: the only writes are \Seen, labels and sending.
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

// LUMVI_IMAP / LUMVI_SMTP = host:port of the fake mailbox, plain text, tests and development only
const local = (v) => v && { host: v.split(':')[0], port: +v.split(':')[1], secure: false };
const IMAP = local(process.env.LUMVI_IMAP) || { host: 'imap.gmail.com', port: 993, secure: true };
const SMTP = local(process.env.LUMVI_SMTP) || { host: 'smtp.gmail.com', port: 465, secure: true };
const POLL_MS = +process.env.LUMVI_MAIL_POLL || 60000;
const BACKFILL_DAYS = 14, BATCH = 40, MAX_TEXT = 20000;
const HEADERS = ['from', 'reply-to', 'references', 'in-reply-to', 'return-path', 'auto-submitted', 'precedence', 'list-id', 'list-unsubscribe', 'x-auto-response-suppress', 'x-autoreply', 'feedback-id', 'content-type'];

const imap = (email, pass) => {
  const c = new ImapFlow({ ...IMAP, doSTARTTLS: IMAP.secure ? undefined : false, auth: { user: email, pass }, logger: false, connectionTimeout: 30000, greetingTimeout: 15000, disableAutoEnable: true, clientInfo: { name: 'Lumvi' } });
  c.on('error', () => {});
  return c;
};
const smtp = (email, pass) => nodemailer.createTransport({ ...SMTP, ignoreTLS: !SMTP.secure, auth: { user: email, pass }, connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 45000, disableFileAccess: true, disableUrlAccess: true });

export const explain = (e) => {
  if (e?.authenticationFailed || e?.code === 'EAUTH') return /application-specific/i.test(`${e.response} ${e.message}`)
    ? 'Google cere o parolă pentru aplicații, nu parola contului'
    : 'Google nu acceptă parola pentru aplicații. Fă una nouă și pune-o aici';
  if (e?.user) return e.message;
  return 'Nu mă pot conecta la Gmail: ' + String(e?.response || e?.code || e?.message || e).slice(0, 120);
};
const userError = (m) => Object.assign(new Error(m), { user: true });

async function folders(client) {
  const list = await client.list(), by = (u) => list.find((b) => b.specialUse === u)?.path;
  if (!by('\\All')) throw userError('Gmail nu arată dosarul „Toate mesajele”. În Gmail, la Setări, Etichete, bifează „Afișează în IMAP” la „Toate mesajele”');
  return { all: by('\\All'), junk: by('\\Junk'), labels: list.filter((b) => !b.specialUse && !b.flags.has('\\Noselect') && b.path !== 'INBOX').map((b) => b.path) };
}

// both directions must work before an account is saved
export async function check(email, pass) {
  const c = imap(email, pass);
  try { await c.connect(); await folders(c); } finally { c.close(); }
  const t = smtp(email, pass);
  try { await t.verify(); } finally { t.close(); }
}

export function unhead(buf) {
  const h = {};
  for (const l of String(buf || '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) h[l.slice(0, i).toLowerCase()] ??= l.slice(i + 1).trim(); }
  return h;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', bull: '-', copy: '(c)', euro: '€' };
export const unhtml = (s) => s.replace(/<!--[\s\S]*?-->|<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, '').replace(/\s+/g, ' ')
  .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d|\/table)\b[^>]*>/gi, '\n').replace(/<\/t[dh]>/gi, ' ').replace(/<[^>]*>/g, '')
  .replace(/&(#x?[\da-f]+|\w+);/gi, (m, e) => { if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m; const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1); return n > 31 && n < 0x110000 ? String.fromCodePoint(n) : ''; })
  .replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// drop the quoted older messages, they are already in the conversation
export function unquote(text) {
  const cut = text.search(/^[ \t>]*(On [^\n]{5,200}(\n[^\n]{0,120})?wrote:|(În|In|Pe) [^\n]{5,200}(\n[^\n]{0,120})?a scris:|-{2,} ?(Original Message|Mesaj original|Mesajul original)|(From|De la): [^\n]+\n(Sent|Date|Trimis|Data): )/mi);
  const out = (cut >= 0 ? text.slice(0, cut) : text).split('\n').filter((l) => !/^\s*>/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return out || text.trim();
}

function parts(node, out = { text: null, html: null, files: [] }) {
  if (node.childNodes) { for (const c of node.childNodes) parts(c, out); return out; }
  const name = node.dispositionParameters?.filename || node.parameters?.name;
  if (node.disposition === 'attachment' || (name && node.type !== 'text/plain' && node.type !== 'text/html')) { if (name) out.files.push({ name: String(name).slice(0, 200), size: node.size || 0 }); }
  else if (node.type === 'text/plain') out.text ??= node.part || '1';
  else if (node.type === 'text/html') out.html ??= node.part || '1';
  return out;
}

export class Mailbox {
  // onMail(box, msgs, cursor) must store both in one transaction; cursor(box) returns {validity, uid} or null
  constructor({ email, pass, cursor, onMail, onState }) { Object.assign(this, { email, pass, cursor, onMail, onState, stopped: false, labels: [] }); }

  start() { this.loop = this.run(); }
  stop() { this.stopped = true; this.client?.close(); this.kick?.(); }

  async run() {
    let pause = 5000;
    while (!this.stopped) {
      const c = this.client = imap(this.email, this.pass);
      let closed = false;
      c.on('close', () => { closed = true; this.kick?.(); });
      c.on('exists', () => { this.fresh = true; this.kick?.(); });
      try {
        await c.connect();
        this.box = await folders(c); this.labels = this.box.labels;
        while (!this.stopped && !closed) {
          this.fresh = false;
          if (this.box.junk) await this.pull('junk');
          await this.pull('all');
          this.ready = true; pause = 5000;
          this.onState(null);
          if (!this.fresh && !closed && !this.stopped) await this.nap(POLL_MS);
        }
        if (!this.stopped) throw new Error('Gmail a închis conexiunea');
      } catch (e) {
        if (!this.stopped) this.onState(e);
        // a refused password is tried rarely, so Google does not lock the account
        if (e.authenticationFailed) pause = 15 * 60000;
      }
      this.ready = false; c.close();
      if (!this.stopped) await this.nap(pause);
      pause = Math.min(pause * 2, 5 * 60000);
    }
  }
  nap(ms) { return new Promise((r) => { const t = setTimeout(r, ms); this.kick = () => { clearTimeout(t); r(); }; }); }

  async locked(path, fn) {
    if (!this.client?.usable || !this.box) throw userError('Contul nu e conectat acum. Încearcă din nou peste un minut');
    const lock = await this.client.getMailboxLock(path);
    try { return await fn(this.client); } finally { lock.release(); }
  }

  pull(which) {
    return this.locked(this.box[which], async (c) => {
      const validity = String(c.mailbox.uidValidity), next = c.mailbox.uidNext || 1, cur = this.cursor(which);
      let uids;
      if (cur?.validity === validity) uids = (await c.search({ uid: `${cur.uid + 1}:*` }, { uid: true }) || []).filter((u) => u > cur.uid);
      else uids = await c.search({ since: new Date(Date.now() - BACKFILL_DAYS * 864e5) }, { uid: true });
      if (!uids) throw new Error('Gmail nu a răspuns la căutare');
      uids.sort((a, b) => a - b);
      for (let i = 0; i < uids.length; i += BATCH) {
        const part = uids.slice(i, i + BATCH);
        this.onMail(await this.read(c, part, which === 'junk'), which, { validity, uid: part.at(-1) });
      }
      if (!uids.length && cur?.validity !== validity) this.onMail([], which, { validity, uid: next - 1 });
    });
  }

  async read(c, uids, spam) {
    const out = [];
    const metas = uids.length ? await c.fetchAll(uids.join(','), { uid: true, threadId: true, labels: true, flags: true, internalDate: true, envelope: true, bodyStructure: true, headers: HEADERS }, { uid: true }) : [];
    for (const m of metas.sort((a, b) => a.uid - b.uid)) {
      const labels = m.labels || new Set();
      if (labels.has('\\Draft') || m.flags?.has('\\Draft')) continue;
      const env = m.envelope || {}, p = m.bodyStructure ? parts(m.bodyStructure) : { files: [] }, h = unhead(m.headers);
      let text = p.text ? await this.text(c, m.uid, p.text) : '';
      if (text.length < 3 && p.html) text = unhtml(await this.text(c, m.uid, p.html));
      out.push({
        gid: m.emailId, thrid: m.threadId, spam, seen: !!m.flags?.has('\\Seen'), sent: labels.has('\\Sent'),
        from: env.from?.[0] || {}, to: [...(env.to || []), ...(env.cc || [])].map((a) => (a.address || '').toLowerCase()).filter(Boolean), onlyTo: (env.to || []).map((a) => (a.address || '').toLowerCase()),
        replyTo: h['reply-to'] ? env.replyTo?.[0] || null : null, subject: env.subject || '', date: +new Date(m.internalDate) || Date.now(),
        mid: env.messageId || '', refs: [...new Set(`${h.references || ''} ${h['in-reply-to'] || ''}`.match(/<[^<>\s]+>/g) || [])].slice(-30),
        headers: h, files: p.files.slice(0, 20), text: text.slice(0, MAX_TEXT),
      });
    }
    return out;
  }

  async text(c, uid, part) {
    const { content } = await c.download(uid, part, { uid: true, maxBytes: 300000 });
    if (!content) return '';
    const chunks = [];
    for await (const d of content) chunks.push(d);
    return Buffer.concat(chunks).toString('utf8').replace(/\r\n/g, '\n').trim();
  }

  // older messages of a Gmail conversation that started before the account was added
  thread(thrid) {
    return this.locked(this.box?.all, async (c) => this.read(c, ((await c.search({ threadId: thrid }, { uid: true })) || []).slice(-20), false));
  }
  one(gid, spam) { return this.locked(this.box?.[spam ? 'junk' : 'all'], async (c) => (await this.read(c, (await c.search({ emailId: gid }, { uid: true })) || [], spam))[0]); }

  // op: {seen} | {archive} | {label}; returns only after Gmail confirmed
  async change(gids, spam, op) {
    return this.locked(this.box?.[spam ? 'junk' : 'all'], async (c) => {
      if (op.label && !this.labels.includes(op.label)) { await c.mailboxCreate(op.label); this.labels.push(op.label); }
      const uids = [];
      for (const g of gids) uids.push(...((await c.search({ emailId: g }, { uid: true })) || []));
      if (!uids.length) return;
      const set = uids.join(','), o = { uid: true };
      const ok = op.seen === true ? await c.messageFlagsAdd(set, ['\\Seen'], o)
        : op.seen === false ? await c.messageFlagsRemove(set, ['\\Seen'], o)
        : op.archive ? await c.messageFlagsRemove(set, ['\\Inbox'], { ...o, useLabels: true })
        : await c.messageFlagsAdd(set, [op.label], { ...o, useLabels: true });
      if (!ok) throw userError('Gmail nu a acceptat schimbarea');
      if (op.archive) for (const m of await c.fetchAll(set, { uid: true, labels: true }, o)) if (m.labels?.has('\\Inbox')) throw userError('Gmail nu a arhivat mesajul');
    });
  }

  // did a message with this id reach the mailbox? (Gmail files everything it sends under All Mail)
  async sentAlready(mid) { return !!(await this.locked(this.box?.all, (c) => c.search({ header: { 'message-id': mid } }, { uid: true })))?.length; }

  async send({ name, to, subject, text, mid, inReplyTo, refs, auto }) {
    const t = smtp(this.email, this.pass);
    try {
      await t.sendMail({
        from: { name: name || '', address: this.email }, to: { name: '', address: to }, subject, text, messageId: mid,
        ...(inReplyTo && { inReplyTo, references: [...new Set([...refs, inReplyTo])].join(' ') }),
        ...(auto && { headers: { 'Auto-Submitted': 'auto-replied' } }),
      });
    } finally { t.close(); }
  }
}

const NOT_SENT = new Set(['EAUTH', 'ENOAUTH', 'EDNS', 'EENVELOPE', 'ETLS', 'ECONFIG']);
const NO_ROUTE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
// true only when the message surely did not leave; a dropped line or a timeout is not proof
export const surelyNotSent = (e) => !!(e.responseCode >= 400 || NOT_SENT.has(e.code) || NO_ROUTE.has(e.originalCode) || NO_ROUTE.has(e.code) || e.user);
