// Fake Gmail for tests and development: IMAP with the X-GM extensions and SMTP, in memory, plain text.
// node tools/fake-gmail.mjs starts it with sample mail on 18143 (IMAP) and 18465 (SMTP); any 16-letter password works.
import net from 'node:net';

const q = (s) => s == null ? 'NIL' : /[\r\n"\\\u0080-\uffff]/.test(s) ? `"=?UTF-8?B?${Buffer.from(String(s)).toString('base64')}?="` : `"${s}"`;
const addrs = (l) => l?.length ? '(' + l.map((a) => { const [u, h] = a.addr.split('@'); return `(${q(a.name)} NIL ${q(u)} ${q(h)})`; }).join('') + ')' : 'NIL';
const b64 = (s) => Buffer.from(s).toString('base64').replace(/.{76}/g, '$&\r\n');
const day = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

export async function fakeGmail({ imap = 0, smtp = 0 } = {}) {
  const g = { users: {}, log: [], sends: [], mode: 'ok', password: 'abcdabcdabcdabcd', socks: new Set() };
  let gid = 1700000000000000000n;
  const user = (e) => (g.users[e] ??= { all: [], junk: [], labels: ['Facturi'], uid: 100, validity: 7, watch: new Set() });

  // m: {from:{name,addr}, to:[{addr}], subject, text, html, files:[name], headers:{}, inReplyTo, refs, mid, date, spam, sent, thrid, seen}
  g.add = (email, m) => {
    const u = user(email), box = m.spam ? u.junk : u.all, id = String(++gid);
    const before = m.inReplyTo && u.all.find((x) => x.mid === m.inReplyTo);
    const x = { to: [{ addr: email }], headers: {}, files: [], subject: '', text: '', ...m, id, thrid: m.thrid || before?.thrid || id, uid: ++u.uid, date: new Date(m.date || (g.clock = Math.max(Date.now(), (g.clock || 0) + 1000))), mid: m.mid || `<${id}@mail.test>`, flags: new Set(m.seen || m.sent ? ['\\Seen'] : []), labels: new Set(m.sent ? ['\\Sent'] : m.archived ? [] : ['\\Inbox']) };
    box.push(x);
    for (const w of u.watch) w(box);
    return x;
  };
  g.find = (email, id) => [...user(email).all, ...user(email).junk].find((x) => x.id === id);
  g.kick = () => { for (const s of g.socks) s.destroy(); };
  // answer inside the same conversation, as if the owner wrote it in the Gmail app
  g.ownerReplies = (email, m, text) => g.add(email, { from: { name: '', addr: email }, to: [m.from], subject: 'Re: ' + m.subject, text, inReplyTo: m.mid, refs: m.mid, sent: true });

  const heads = (m) => ({ from: `${m.from.name ? `=?UTF-8?B?${Buffer.from(m.from.name).toString('base64')}?= ` : ''}<${m.from.addr}>`, 'message-id': m.mid, ...(m.replyTo && { 'reply-to': `<${m.replyTo.addr}>` }), ...(m.inReplyTo && { 'in-reply-to': m.inReplyTo }), ...(m.refs && { references: m.refs }), ...m.headers });
  const tree = (m) => {
    const list = [];
    if (m.text || !m.html) list.push(['TEXT', 'PLAIN', m.text]);
    if (m.html) list.push(['TEXT', 'HTML', m.html]);
    for (const f of m.files) list.push(['APPLICATION', 'PDF', 'x', f]);
    return list;
  };
  const leaf = ([a, b, body, file]) => `("${a}" "${b}" ${a === 'TEXT' ? '("CHARSET" "UTF-8")' : 'NIL'} NIL NIL "BASE64" ${b64(body).length}${a === 'TEXT' ? ' 1' : ''} NIL ${file ? `("ATTACHMENT" ("FILENAME" ${q(file)}))` : 'NIL'} NIL NIL)`;
  const struct = (m) => { const t = tree(m); return t.length === 1 ? leaf(t[0]) : `(${t.map(leaf).join('')} "MIXED" NIL NIL NIL)`; };
  const label = (l) => l.startsWith('\\') ? `"\\${l}"` : q(l);

  const imapServer = net.createServer((s) => {
    g.socks.add(s); s.on('close', () => { g.socks.delete(s); if (u) u.watch.delete(news); }); s.on('error', () => {});
    let buf = Buffer.alloc(0), held = null, u = null, box = null, idle = null, told = 0;
    const w = (l) => s.writable && s.write(l + '\r\n');
    const news = () => { if (idle && box && box.length !== told) w(`* ${told = box.length} EXISTS`); };
    w('* OK Gimap fake ready');
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (held?.need) {
          if (buf.length < held.need) return;
          held.text += JSON.stringify(buf.subarray(0, held.need).toString()); buf = buf.subarray(held.need); held.need = 0;
        }
        const i = buf.indexOf('\r\n'); if (i < 0) return;
        let l = (held?.text || '') + buf.subarray(0, i).toString(); buf = buf.subarray(i + 2); held = null;
        const lit = l.match(/\{(\d+)(\+?)\}$/);
        if (lit) { if (!lit[2]) w('+ go'); held = { text: l.slice(0, lit.index), need: +lit[1] }; continue; }
        cmd(l);
      }
    });
    const pick = (set) => box.filter((m) => set.split(',').some((r) => { const [a, b] = r.split(':'); const hi = b === '*' ? Infinity : +(b ?? a); const top = box.at(-1)?.uid; return (m.uid >= +a && m.uid <= hi) || (b === '*' && m.uid === top) || (a === '*' && m.uid === top); }));
    function cmd(l) {
      if (idle) { if (/^DONE$/i.test(l)) { w(idle + ' OK idle done'); idle = null; } return; }
      const [, tag, verb, rest = ''] = l.match(/^(\S+) (UID \S+|\S+) ?(.*)$/s) || [];
      if (!tag) return;
      const V = verb.toUpperCase(), ok = (t = 'done') => w(`${tag} OK ${t}`);
      g.log.push(V === 'LOGIN' ? 'LOGIN' : `${V} ${rest}`);
      if (V === 'CAPABILITY') { w('* CAPABILITY IMAP4rev1 UNSELECT IDLE NAMESPACE X-GM-EXT-1 UIDPLUS SPECIAL-USE'); return ok(); }
      if (V === 'LOGIN') {
        const [e, p] = [...rest.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
        if (p !== g.password) return w(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)`);
        u = user(e); u.watch.add(news); return ok();
      }
      if (V === 'NAMESPACE') { w('* NAMESPACE (("" "/")) NIL NIL'); return ok(); }
      if (V === 'LIST') {
        w('* LIST (\\HasNoChildren) "/" "INBOX"');
        if (!u.hideAll) w('* LIST (\\All \\HasNoChildren) "/" "[Gmail]/Toate mesajele"');
        w('* LIST (\\HasNoChildren \\Junk) "/" "[Gmail]/Spam"');
        for (const x of u.labels) w(`* LIST (\\HasNoChildren) "/" ${q(x)}`);
        return ok();
      }
      if (V === 'LSUB') return ok();
      if (V === 'CREATE') { u.labels.push(rest.replace(/^"|"$/g, '')); return ok(); }
      if (V === 'SELECT' || V === 'EXAMINE') {
        box = /Spam/.test(rest) ? u.junk : u.all;
        w('* FLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen)'); w('* OK [PERMANENTFLAGS (\\Seen \\Flagged \\*)] ok');
        w(`* OK [UIDVALIDITY ${u.validity}] ok`); w(`* ${told = box.length} EXISTS`); w('* 0 RECENT'); w(`* OK [UIDNEXT ${u.uid + 1}] ok`);
        return w(`${tag} OK [READ-WRITE] selected`);
      }
      if (V === 'IDLE') { idle = tag; w('+ idling'); return news(); }
      if (V === 'LOGOUT') { w('* BYE'); ok(); return s.end(); }
      if (V === 'UID SEARCH') {
        const m1 = rest.match(/X-GM-MSGID "?(\d+)/), m2 = rest.match(/X-GM-THRID "?(\d+)/), m3 = rest.match(/HEADER "?MESSAGE-ID"? "?([^"\s]+)/i), m4 = rest.match(/SINCE "?([\w-]+)/), m5 = rest.match(/UID ([\d:*,]+)/);
        let r = box;
        if (m5) r = pick(m5[1]);
        if (m1) r = r.filter((m) => m.id === m1[1]);
        if (m2) r = r.filter((m) => m.thrid === m2[1]);
        if (m3) r = r.filter((m) => m.mid === m3[1]);
        if (m4) r = r.filter((m) => day(m.date) >= Date.parse(m4[1].replace(/-/g, ' ') + ' UTC'));
        w('* SEARCH' + r.map((m) => ' ' + m.uid).join('')); return ok();
      }
      if (V === 'UID STORE') {
        const [, set, op, what] = rest.match(/^(\S+) ([+-]?[\w.-]+) \((.*)\)$/);
        for (const m of pick(set)) {
          const target = /X-GM-LABELS/.test(op) ? m.labels : m.flags;
          for (const [, a, b] of what.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)) op[0] === '-' ? target.delete((a ?? b).replace('\\\\', '\\')) : target.add((a ?? b).replace('\\\\', '\\'));
          w(`* ${box.indexOf(m) + 1} FETCH (UID ${m.uid} FLAGS (${[...m.flags].join(' ')}))`);
        }
        return ok();
      }
      if (V === 'UID FETCH' || V === 'FETCH') {
        const [, set, items] = rest.match(/^(\S+) (.*)$/s);
        for (const m of V === 'FETCH' ? box.filter((_, i) => String(i + 1) === set) : pick(set)) {
          const out = [`UID ${m.uid}`, `X-GM-MSGID ${m.id}`]; const lits = [];
          if (/X-GM-THRID/.test(items)) out.push(`X-GM-THRID ${m.thrid}`);
          if (/X-GM-LABELS/.test(items)) out.push(`X-GM-LABELS (${[...m.labels].map(label).join(' ')})`);
          if (/FLAGS/.test(items)) out.push(`FLAGS (${[...m.flags].join(' ')})`);
          if (/INTERNALDATE/.test(items)) { const p = m.date.toUTCString().split(' '); out.push(`INTERNALDATE "${p[1]}-${p[2]}-${p[3]} ${p[4]} +0000"`); }
          if (/ENVELOPE/.test(items)) out.push(`ENVELOPE (${q(m.date.toUTCString())} ${q(m.subject)} ${addrs([m.from])} ${addrs([m.from])} ${addrs([m.replyTo || m.from])} ${addrs(m.to)} ${addrs(m.cc)} NIL ${q(m.inReplyTo)} ${q(m.mid)})`);
          if (/BODYSTRUCTURE/.test(items)) out.push(`BODYSTRUCTURE ${struct(m)}`);
          if (/RFC822.SIZE/.test(items)) out.push('RFC822.SIZE 1000');
          for (const [, sec, from, len] of items.matchAll(/BODY\.PEEK\[([^\]]*)\](?:<(\d+)\.(\d+)>)?/g)) {
            const t = tree(m); let body;
            const mime = ([a, b, , f]) => `Content-Type: ${a.toLowerCase()}/${b.toLowerCase()}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n${f ? `Content-Disposition: attachment; filename="${f}"\r\n` : ''}\r\n`;
            if (/^HEADER\.FIELDS/i.test(sec)) { const want = sec.toLowerCase().match(/[\w-]+/g); body = Object.entries(heads(m)).filter(([k]) => want.includes(k.toLowerCase())).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n'; }
            else if (/^HEADER$/i.test(sec)) body = mime(t[0]);
            else if (/\.MIME$/i.test(sec)) body = mime(t[parseInt(sec) - 1]);
            else body = b64(t[/^TEXT$/i.test(sec) ? 0 : +sec - 1][2]);
            let b = Buffer.from(body); if (from !== undefined) b = b.subarray(+from, +from + +len);
            lits.push([`BODY[${sec}]${from !== undefined ? `<${from}>` : ''} {${b.length}}\r\n`, b]);
          }
          s.write(`* ${box.indexOf(m) + 1} FETCH (${out.join(' ')}`);
          for (const [h, b] of lits) { s.write(' ' + h); s.write(b); }
          w(')');
        }
        return ok();
      }
      ok();
    }
  });

  // mode: ok | reject (550) | drop (keeps the mail, then cuts the line) | lose (cuts the line, keeps nothing) | hang (keeps the mail, never answers)
  const smtpServer = net.createServer((s) => {
    g.socks.add(s); s.on('close', () => g.socks.delete(s)); s.on('error', () => {});
    let buf = '', data = null, from = '', to = [], step = 0, who = '';
    const w = (l) => s.writable && s.write(l + '\r\n');
    w('220 fake ESMTP');
    s.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data !== null) { if (l === '.') { const raw = data; data = null; take(raw); } else data += l.replace(/^\./, '') + '\r\n'; continue; }
        if (step === 1) { who = Buffer.from(l, 'base64').toString(); step = 2; w('334 UGFzc3dvcmQ6'); continue; }
        if (step === 2) { step = 0; w(Buffer.from(l, 'base64').toString() === g.password ? '235 ok' : '535-5.7.8 Username and Password not accepted'); continue; }
        if (/^EHLO/i.test(l)) { w('250-fake'); w('250 AUTH PLAIN LOGIN'); }
        else if (/^AUTH PLAIN/i.test(l)) { const p = Buffer.from(l.slice(11), 'base64').toString().split('\0'); who = p[1]; w(p[2] === g.password ? '235 ok' : '535 5.7.8 Username and Password not accepted'); }
        else if (/^AUTH LOGIN/i.test(l)) { step = 1; w('334 VXNlcm5hbWU6'); }
        else if (/^MAIL FROM/i.test(l)) { from = l.match(/<(.*?)>/)[1]; to = []; w('250 ok'); }
        else if (/^RCPT TO/i.test(l)) { to.push(l.match(/<(.*?)>/)[1]); w('250 ok'); }
        else if (/^DATA/i.test(l)) { data = ''; w('354 go'); }
        else if (/^QUIT/i.test(l)) { w('221 bye'); s.end(); }
        else w('250 ok');
      }
    });
    const take = (raw) => {
      if (g.mode === 'reject') return w('550 5.7.1 blocked by policy');
      if (g.mode === 'lose') return s.destroy();
      const [head, ...body] = raw.split('\r\n\r\n'), h = {};
      for (const l of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) { const i = l.indexOf(':'); h[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim(); }
      const enc = h['content-transfer-encoding'] || '7bit', b = body.join('\r\n\r\n');
      const text = enc === 'base64' ? Buffer.from(b, 'base64').toString() : enc === 'quoted-printable' ? Buffer.from(b.replace(/=\r\n/g, '').replace(/=([\dA-F]{2})/g, (_, x) => String.fromCharCode(parseInt(x, 16))), 'latin1').toString() : Buffer.from(b, 'latin1').toString();
      const word = (v = '') => v.replace(/=\?UTF-8\?([BQ])\?(.*?)\?=\s*/gi, (_, e, t) => e.toUpperCase() === 'B' ? Buffer.from(t, 'base64').toString() : Buffer.from(t.replace(/_/g, ' ').replace(/=([\dA-F]{2})/g, (_, x) => String.fromCharCode(parseInt(x, 16))), 'latin1').toString());
      const mail = { from, to, subject: word(h.subject), text: text.trim(), mid: h['message-id'], inReplyTo: h['in-reply-to'], headers: h };
      g.sends.push(mail);
      g.add(who, { from: { name: '', addr: from }, to: to.map((addr) => ({ addr })), subject: mail.subject, text: mail.text, mid: mail.mid, inReplyTo: mail.inReplyTo, refs: h.references, sent: true, headers: h['auto-submitted'] ? { 'auto-submitted': h['auto-submitted'] } : {} });
      if (g.mode === 'drop') return s.destroy();
      if (g.mode === 'hang') return;
      w('250 2.0.0 OK');
    };
  });
  const listen = (srv, port) => new Promise((r) => srv.listen(port, '127.0.0.1', () => r(srv.address().port)));
  g.imap = await listen(imapServer, imap); g.smtp = await listen(smtpServer, smtp);
  g.close = () => { g.kick(); imapServer.close(); smtpServer.close(); };
  return g;
}

if (process.argv[1] === import.meta.filename) {
  const g = await fakeGmail({ imap: 18143, smtp: 18465 }), H = 36e5, now = Date.now();
  const A = 'atelier@exemplu.test', B = 'fotografie@exemplu.test';
  const add = (e, h, name, addr, subject, text, o = {}) => g.add(e, { from: { name, addr }, subject, text, date: now - h * H, ...o });
  const a = add(A, 52, 'Ioana Pop', 'ioana@client.test', 'Masă din stejar', 'Bună ziua,\n\nAș dori o masă din stejar de 180 x 90 cm. Cât ar costa și în cât timp e gata?\n\nMulțumesc,\nIoana', { files: ['schita.pdf'] });
  add(A, 20, 'Formular site', A, 'Mesaj nou de pe site', 'Nume: Radu Ene\nEmail: radu@client.test\nTelefon: 0700 000 000\nMesaj: Faceți și rafturi la comandă?', { to: [{ addr: A }] });
  add(A, 5, 'Mihai Stan', 'mihai@client.test', 'Program', 'Bună, până la ce oră sunteți deschis sâmbăta?');
  add(A, 4, 'Știri pentru ateliere', 'newsletter@reclame.test', 'Reduceri de iarnă', 'Reducere la toate sculele.', { headers: { 'list-unsubscribe': '<https://reclame.test>' } });
  const c = add(A, 90, 'Dan Rusu', 'dan@client.test', 'Scaune', 'Aveți scaune pe stoc?');
  g.add(A, { from: { name: '', addr: A }, to: [{ addr: 'dan@client.test' }], subject: 'Re: Scaune', text: 'Bună ziua, da, avem patru scaune.', inReplyTo: c.mid, refs: c.mid, sent: true, date: now - 80 * H });
  add(B, 9, 'Elena Marin', 'elena@client.test', 'Ședință foto botez', 'Bună! Sunteți liberi pe 14 martie pentru un botez? Ce pachete aveți?');
  add(B, 2, 'Vlad Ionescu', 'vladi@client.test', 'Nemulțumit de poze', 'Am primit pozele și sunt foarte nemulțumit. Vreau banii înapoi.', { spam: true });
  console.log(`IMAP ${g.imap}, SMTP ${g.smtp}, conturi ${A} și ${B}, parola ${g.password}`, a.id);
}
