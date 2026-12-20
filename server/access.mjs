// Who can reach the server, with what password, and for how long.
import crypto from 'node:crypto';
import net from 'node:net';

export const SESSION_MS = 30 * 864e5;

export function hashPass(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
export function checkPass(pw, stored) {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pw, salt, 32));
}

// null when the password is good enough, else what is wrong with it
export function weak(pw, name = '') {
  if (typeof pw !== 'string' || pw.length < 10) return 'Parola trebuie să aibă minim 10 caractere';
  if (/^\d+$/.test(pw)) return 'Pune și litere, nu doar cifre';
  if (name.length > 2 && pw.toLowerCase().includes(name.toLowerCase())) return 'Nu pune numele tău în parolă';
  if (new Set(pw).size < 5 || /parol|passw|lumvi|qwert|asdfg|12345|abcde/i.test(pw)) return 'Parola e prea ușor de ghicit';
  return null;
}

export const newClaim = () => crypto.randomBytes(5).toString('hex').toUpperCase().replace(/(.{5})/, '$1-');
export const sameCode = (a, b) => { const n = (s) => crypto.createHash('sha256').update(String(s || '').toUpperCase().replace(/[^0-9A-F]/g, '')).digest(); return crypto.timingSafeEqual(n(a), n(b)); };

const home = new net.BlockList();
for (const [a, n] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]]) home.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]]) home.addSubnet(a, n, 'ipv6');
const isHome = (ip) => { const a = ip.trim().replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.)/i, ''); const v = net.isIP(a); return !!v && home.check(a, v === 6 ? 'ipv6' : 'ipv4'); };

// only the home network and Tailscale, also when a tunnel or a proxy is pointed here by mistake
export function outside(req) {
  if (process.env.LUMVI_PUBLIC === '1') return false;
  if (req.headers['cf-connecting-ip'] || req.headers['tailscale-funnel-request']) return true;
  return ![req.socket.remoteAddress || '', ...(req.headers['x-forwarded-for'] || '').split(',').filter((s) => s.trim())].every(isHome);
}
