// Copy the text files of each project repo to the server so Codex can read them (read-only snapshot, skips unchanged repos).
// usage: node tools/push-repos.mjs <user@server> <lumvi data dir on the server>/repos   (repos listed in tools/projects.json)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

const [host, dest] = process.argv.slice(2);
if (!dest) { console.error('usage: push-repos.mjs <user@server> <dir>   e.g. me@192.168.1.10 lumvi/data/repos'); process.exit(1); }
const MAX = 300e3;
const cfg = JSON.parse(fs.readFileSync(new URL('./projects.json', import.meta.url)));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const remote = Object.fromEntries(execFileSync('ssh', [host, `mkdir -p ${dest}; cd ${dest} && for d in */; do echo "\${d%/} $(cat "$d.lumvi-stamp" 2>/dev/null)"; done`], { encoding: 'utf8' })
  .split('\n').filter(Boolean).map((l) => l.split(' ')));

let sent = 0, kb = 0;
for (const dir of Object.keys(cfg.repos)) {
  const abs = path.join(os.homedir(), dir);
  if (!fs.existsSync(path.join(abs, '.git'))) continue;
  // tracked, non-binary, small files (git grep -I skips binaries), working-tree content
  let files = [];
  try { files = git(abs, 'grep', '-I', '-l', '-z', '', '--', '.').split('\0').filter((f) => f && fs.statSync(path.join(abs, f), { throwIfNoEntry: false })?.size < MAX); } catch {}
  if (!files.length) continue;
  let head = ''; try { head = git(abs, 'rev-parse', 'HEAD'); } catch {}
  const stamp = crypto.createHash('sha1').update(head + git(abs, 'status', '--porcelain') + files.length).digest('hex').slice(0, 12);
  if (remote[dir] === stamp) continue;
  const tar = spawnSync('tar', ['czf', '-', '--null', '-T', '-'], { cwd: abs, input: files.join('\0'), maxBuffer: 1 << 30 });
  const d = `${dest}/${dir}`;
  const r = spawnSync('ssh', [host, `rm -rf '${d}.new' && mkdir -p '${d}.new' && tar xzf - -C '${d}.new' && echo ${stamp} > '${d}.new/.lumvi-stamp' && rm -rf '${d}' && mv '${d}.new' '${d}'`], { input: tar.stdout });
  if (r.status) { console.error(dir, r.stderr.toString().trim()); continue; }
  sent++; kb += tar.stdout.length / 1024;
  console.log(`${dir}: ${files.length} fișiere, ${Math.round(tar.stdout.length / 1024)} KB`);
}
console.log(`${sent} repo-uri trimise (${Math.round(kb / 1024)} MB), restul neschimbate`);
