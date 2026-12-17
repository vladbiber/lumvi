// WhatsApp as a linked device (Baileys). Only hands messages to Jarvis; stores nothing but the login.
import fs from 'node:fs';
import path from 'node:path';

let sock, qr = null, st = 'pornește', me = null, B;
const groups = new Map();

export const status = () => ({ state: st, me, qr: !!qr });

export async function qrSvg() {
  if (!qr) return null;
  const QR = (await import('qrcode')).default;
  return QR.toString(qr, { type: 'svg', margin: 1 });
}

export function text(m) {
  const x = m?.message;
  if (!x) return '';
  const inner = x.ephemeralMessage?.message || x.viewOnceMessage?.message || x;
  return inner.conversation || inner.extendedTextMessage?.text || inner.imageMessage?.caption || inner.videoMessage?.caption || inner.documentMessage?.caption || '';
}

export async function start({ dataDir, onMessage }) {
  B ||= await import('baileys');
  const dir = path.join(dataDir, 'wa-auth');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { state, saveCreds } = await B.useMultiFileAuthState(dir);
  const { version } = await B.fetchLatestBaileysVersion().catch(() => ({}));
  const logger = (await import('pino')).default({ level: 'silent' });
  sock = B.makeWASocket({ auth: state, version, logger, browser: B.Browsers.ubuntu('Lumvi Jarvis'), markOnlineOnConnect: false, syncFullHistory: false, shouldSyncHistoryMessage: () => false });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', (u) => {
    if (u.qr) { qr = u.qr; st = 'scanează codul'; }
    if (u.connection === 'open') { qr = null; st = 'conectat'; me = sock.user?.id?.split(':')[0] || null; }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      if (code === B.DisconnectReason.loggedOut) { st = 'deconectat de pe telefon'; fs.rmSync(dir, { recursive: true, force: true }); }
      else st = 'se reconectează';
      setTimeout(() => start({ dataDir, onMessage }).catch((e) => { st = 'eroare: ' + e.message; }), code === B.DisconnectReason.loggedOut ? 2000 : 5000);
    }
  });
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      if (m.key.fromMe) continue;
      const jid = m.key.remoteJid;
      if (!jid || jid === 'status@broadcast' || jid.endsWith('@newsletter')) continue;
      let chat = m.pushName || jid.split('@')[0];
      if (jid.endsWith('@g.us')) {
        if (!groups.has(jid)) groups.set(jid, (await sock.groupMetadata(jid).catch(() => null))?.subject || 'Grup');
        chat = groups.get(jid);
      }
      const inner = m.message?.ephemeralMessage?.message || m.message?.viewOnceMessage?.message || m.message;
      const media = inner?.imageMessage ? () => B.downloadMediaMessage({ ...m, message: inner }, 'buffer', {}) : null;
      onMessage({ jid, chat, who: m.pushName || 'cineva', text: text(m), key: m.key, media }).catch((e) => console.error('jarvis msg', e.message));
    }
  });
}

// alternative to the QR: WhatsApp → Linked devices → Link with phone number instead
export async function pair(phone) {
  if (!sock || st === 'conectat') throw new Error(st === 'conectat' ? 'Deja conectat' : 'WhatsApp nu a pornit încă');
  const c = await sock.requestPairingCode(phone);
  return c.match(/.{1,4}/g).join('-');
}

export async function send(jid, body, quoted, img) {
  if (st !== 'conectat') throw new Error('WhatsApp neconectat');
  const cap = body ? { caption: body } : {};
  const msg = !img ? { text: body } : img.type === 'application/pdf' ? { document: img.buf, mimetype: img.type, fileName: img.name, ...cap } : { image: img.buf, mimetype: img.type, ...cap };
  await sock.sendMessage(jid, msg, quoted ? { quoted: { key: quoted, message: { conversation: '' } } } : {});
}
