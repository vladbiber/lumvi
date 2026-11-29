#!/usr/bin/env node
// Runs Jarvis jobs with this machine's Claude Code. Usage: JARVIS_URL=http://host/lumvi JARVIS_KEY=... node jarvis-runner.mjs laptop|server
import { spawn } from 'node:child_process';
import os from 'node:os';

const URL_ = (process.env.JARVIS_URL || '').replace(/\/$/, '');
const KEY = process.env.JARVIS_KEY || '';
const NAME = process.argv[2] || 'laptop';
const CLAUDE = process.env.CLAUDE_BIN || 'claude';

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

function run(job) {
  return new Promise((resolve) => {
    const args = ['-p', job.prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions', '--append-system-prompt', job.system];
    if (job.session) args.push('--resume', job.session);
    if (job.schema) args.push('--json-schema', JSON.stringify(job.schema));
    const ch = spawn(CLAUDE, args, { cwd: os.homedir(), env: { ...process.env, JARVIS_URL: URL_, JARVIS_KEY: KEY }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '', err = '', result = null, pending = [];
    const tick = setInterval(() => { if (pending.length) api('/' + job.id, { log: pending.splice(0) }).catch(() => {}); }, 3000);
    ch.stdout.on('data', (d) => {
      buf += d; const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) {
        let e; try { e = JSON.parse(l); } catch { continue; }
        if (e.type === 'result') result = e;
        const m = describe(e); if (m) pending.push(m);
      }
    });
    ch.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
    ch.on('error', (e) => { err = e.message; });
    ch.on('close', () => {
      clearInterval(tick);
      const done = result && !result.is_error
        ? { text: result.result, structured: result.structured_output || null, session: result.session_id }
        : { error: (result?.result || err || 'Claude Code s-a oprit').slice(0, 1500), session: result?.session_id };
      resolve({ log: pending, done });
    });
  });
}

async function loop() {
  if (!URL_ || !KEY) { console.error('Setează JARVIS_URL și JARVIS_KEY'); process.exit(1); }
  for (;;) {
    try {
      const { job } = await api('/next');
      if (!job) continue;
      console.log(new Date().toISOString(), 'job', job.kind, job.id);
      await api('/' + job.id, await run(job));
    } catch (e) {
      console.error('runner', e.message);
      await new Promise((r) => setTimeout(r, 10000));
    }
  }
}
if (process.argv[1]?.endsWith('jarvis-runner.mjs')) loop();
