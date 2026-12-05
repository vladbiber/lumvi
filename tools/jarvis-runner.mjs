#!/usr/bin/env node
// Runs Jarvis jobs with this machine's Claude Code. Usage: JARVIS_URL=http://host/lumvi JARVIS_KEY=... node jarvis-runner.mjs laptop|server
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const URL_ = (process.env.JARVIS_URL || '').replace(/\/$/, '');
const KEY = process.env.JARVIS_KEY || '';
const NAME = process.argv[2] || 'laptop';
const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const CODEX = process.env.CODEX_BIN || 'codex';

const api = (p, body) => fetch(`${URL_}/api/jarvis/runner${p}${p.includes('?') ? '&' : '?'}runner=${NAME}`, {
  method: body ? 'POST' : 'GET', headers: { 'x-jarvis-key': KEY, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
}).then((r) => r.json());

export function describe(e) {
  if (e.type === 'assistant') for (const c of e.message?.content || []) {
    if (c.type === 'tool_use') return `${c.name}: ${String(c.input?.command || c.input?.file_path || c.input?.description || c.input?.url || '').slice(0, 100)}`;
    if (c.type === 'text' && c.text.trim()) return c.text.trim().split('\n')[0].slice(0, 160);
  }
  return null;
}

// Codex exec --json events -> log line, final text, thread id, error
export function codexEvent(e, r) {
  if (e.type === 'thread.started') r.session = e.thread_id;
  if (e.type === 'turn.failed' || e.type === 'error') r.error = e.error?.message || e.message || 'Codex a dat eroare';
  const it = e.type === 'item.completed' && e.item;
  if (!it) return null;
  if (it.type === 'agent_message') { r.text = it.text; return it.text.trim().split('\n')[0].slice(0, 160); }
  if (it.type === 'command_execution') return `Bash: ${String(it.command || '').slice(0, 100)}`;
  if (it.type === 'file_change') return `Edit: ${(it.changes || []).map((c) => c.path).join(', ').slice(0, 100)}`;
  return null;
}

function stream(bin, args, onEvent) {
  return new Promise((resolve) => {
    const ch = spawn(bin, args, { cwd: os.homedir(), env: { ...process.env, JARVIS_URL: URL_, JARVIS_KEY: KEY }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '', err = '';
    const pending = [];
    let beat = Date.now();
    // the server fails a job silent for 10 min, so beat once a minute even with no news
    const tick = setInterval(() => { if (stream.job && (pending.length || Date.now() - beat > 60000)) { beat = Date.now(); api('/' + stream.job, { log: pending.splice(0) }).catch(() => {}); } }, 3000);
    ch.stdout.on('data', (d) => {
      buf += d; const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) {
        let e; try { e = JSON.parse(l); } catch { continue; }
        const m = onEvent(e); if (m) pending.push(m);
      }
    });
    ch.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
    ch.on('error', (e) => { err = e.message; });
    ch.on('close', () => { clearInterval(tick); resolve({ log: pending, err }); });
  });
}

// attached photos are fetched to a temp dir that lives only for this job
async function fetchImgs(ids) {
  if (!ids?.length) return { files: [], dir: null };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-img-'));
  const files = [];
  for (const id of ids) {
    const r = await fetch(`${URL_}/api/jarvis/runner/img/${id}`, { headers: { 'x-jarvis-key': KEY } });
    if (r.ok) { const f = path.join(dir, path.basename(id)); fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); files.push(f); }
  }
  return { files, dir };
}

async function run(job) {
  const { files, dir } = await fetchImgs(job.imgs);
  try { return await runWith(job, files); } finally { if (dir) fs.rmSync(dir, { recursive: true, force: true }); }
}

async function runWith(job, files) {
  stream.job = job.id;
  if (job.model === 'codex') {
    const pics = files.filter((f) => /\.(jpg|png|webp)$/.test(f)), docs = files.filter((f) => !pics.includes(f));
    const prompt = `${job.session ? job.prompt : `${job.system}\n\n${job.prompt}`}${docs.length ? `\n\nFișiere atașate: ${docs.join(' ')}` : ''}`;
    const flags = ['--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', ...pics.flatMap((f) => ['-i', f]), '--'];
    const r = {};
    const { log, err } = await stream(CODEX, job.session ? ['exec', 'resume', ...flags, job.session, prompt] : ['exec', ...flags, prompt], (e) => codexEvent(e, r));
    const done = r.text && !r.error ? { text: r.text, structured: null, session: r.session } : { error: (r.error || err || 'Codex s-a oprit').slice(0, 1500), session: r.session };
    return { log, done };
  }
  const prompt = files.length ? `${job.prompt}\n\nFișiere atașate: ${files.join(' ')}` : job.prompt;
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions', '--append-system-prompt', job.system];
  if (job.model) args.push('--model', job.model);
  if (job.session) args.push('--resume', job.session);
  if (job.schema) args.push('--json-schema', JSON.stringify(job.schema));
  let result = null;
  const { log, err } = await stream(CLAUDE, args, (e) => { if (e.type === 'result') result = e; return describe(e); });
  const done = result && !result.is_error
    ? { text: result.result, structured: result.structured_output || null, session: result.session_id }
    : { error: (result?.result || err || 'Claude Code s-a oprit').slice(0, 1500), session: result?.session_id };
  return { log, done };
}

async function loop() {
  if (!URL_ || !KEY) { console.error('Setează JARVIS_URL și JARVIS_KEY'); process.exit(1); }
  for (;;) {
    try {
      const { job } = await api('/next');
      if (!job) continue;
      console.log(new Date().toISOString(), 'job', job.kind, job.id);
      const out = await run(job);
      // a lost final report would leave the job running until the server gives up on it
      for (let i = 0; ; i++) { try { await api('/' + job.id, out); break; } catch (e) { if (i === 5) throw e; await new Promise((r) => setTimeout(r, 5000 * (i + 1))); } }
    } catch (e) {
      console.error('runner', e.message);
      await new Promise((r) => setTimeout(r, 10000));
    }
  }
}
if (process.argv[1]?.endsWith('jarvis-runner.mjs')) loop();
