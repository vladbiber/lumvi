// Import/refresh projects into Lumvi: git info from ~ repos + descriptions from projects.json.
// usage: node tools/import-projects.mjs <server> <profile> <password>   (or LUMVI_TOKEN=<session token> instead of the password)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';

const [server, name, password] = process.argv.slice(2);
if (!password && !process.env.LUMVI_TOKEN) { console.error('usage: import-projects.mjs <server> <profile> <password>'); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(new URL('./projects.json', import.meta.url)));
const pm = (() => { try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.projmon/data.json'))).meta; } catch { return {}; } })();
const PM_STATUS = { active: 'activ', paused: 'pauza', idea: 'idee', done: 'gata' };
const git = (cwd, ...a) => { try { return execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const id = (s) => 'proj-' + crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const webUrl = (r) => r && r.replace(/^git@github\.com:/, 'https://github.com/').replace(/\.git$/, '');

const { token, error } = process.env.LUMVI_TOKEN ? { token: process.env.LUMVI_TOKEN }
  : await (await fetch(server + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, password }) })).json();
if (!token) { console.error(error); process.exit(1); }
const H = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
const existing = Object.fromEntries((await (await fetch(server + '/api/sync', { headers: H })).json()).items.map((i) => [i.id, i]));

// default tags: from category, explicit lists in projects.json, and GitHub visibility
const gh = (remote) => { try { return execFileSync('gh', ['repo', 'view', remote, '--json', 'visibility', '-q', '.visibility'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const tagsFor = (key, category, remote) => {
  const t = Object.entries(cfg.tags || {}).filter(([, l]) => l.includes(key)).map(([k]) => k);
  if (/^Site/.test(category)) t.push('Site-uri');
  if (/Window Manager|Compositor|Shell desktop/.test(category)) t.push('WM', 'Linux');
  if (/Distro|Telefon \/ Linux|TUI/.test(category)) t.push('Linux');
  if (remote && gh(remote) === 'PUBLIC') t.push('Open source');
  return [...new Set(t)];
};

const out = [];
for (const [dir, [title, category, body]] of Object.entries(cfg.repos)) {
  const abs = path.join(os.homedir(), dir);
  if (!fs.existsSync(path.join(abs, '.git'))) continue;
  const [hash, msg, date] = git(abs, 'log', '-1', '--format=%h%x1f%s%x1f%cI').split('\x1f');
  const changed = git(abs, 'status', '--porcelain').split('\n').filter(Boolean).length;
  const ahead = +(git(abs, 'rev-list', '--count', '@{upstream}..HEAD') || 0);
  const g = { branch: git(abs, 'rev-parse', '--abbrev-ref', 'HEAD'), hash, msg, date, dirty: changed > 0, changed, ahead, remote: webUrl(git(abs, 'remote', 'get-url', 'origin')) };
  const meta = pm[Buffer.from(abs).toString('base64url')] || {};
  const days = date ? (Date.now() - new Date(date)) / 864e5 : 999;
  const pid = id(abs), cur = existing[pid];
  const tags = cur?.tags ?? tagsFor(dir, category, g.remote);
  out.push(cur ? { ...cur, tags, git: g, path: abs, updated: Date.now() } : {
    id: pid, kind: 'project', title, category, tags, body: body || meta.description || '', path: abs, git: g,
    status: PM_STATUS[meta.status] && days < 45 ? PM_STATUS[meta.status] : days < 30 ? 'activ' : 'pauza',
    progress: meta.progress ?? null, created: Date.now(), updated: Date.now(),
  });
}
for (const [title, category, body, status] of cfg.extra) {
  const pid = id('extra:' + title);
  const cur = existing[pid];
  if (cur && !cur.tags) out.push({ ...cur, tags: tagsFor(title, category), updated: Date.now() });
  if (!cur) out.push({ id: pid, kind: 'project', title, category, body, status, tags: tagsFor(title, category), progress: null, created: Date.now(), updated: Date.now() });
}
// gh calls can outlast the server's keep-alive, so the reused socket may be closed: retry once on a fresh one
const post = () => fetch(server + '/api/sync', { method: 'POST', headers: H, body: JSON.stringify({ items: out }) });
const res = await (await post().catch(post)).json();
console.log(`${res.ok.filter(Boolean).length}/${out.length} proiecte importate/actualizate`);
