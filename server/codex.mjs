// Codex jobs: `codex exec` in a read-only sandbox, answer forced into a JSON schema; the client applies it.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BIN = process.env.CODEX_BIN || path.join(os.homedir(), '.local/codex/bin/codex');
const TIMEOUT = 6 * 60 * 1000;
const COLORS = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'black'];
const PAPER = ['yellow', 'cream', 'pink', 'blue', 'green', 'white'];
const S = (o) => ({ type: 'object', additionalProperties: false, required: Object.keys(o), properties: o });
const str = { type: 'string' }, num = { type: 'number' };
export const SCHEMA = S({
  reply: str,
  cards: { type: 'array', items: S({ key: str, type: { type: 'string', enum: ['note', 'label', 'link'] }, title: str, text: str, url: str, color: { type: 'string', enum: PAPER }, x: num, y: num }) },
  links: { type: 'array', items: S({ from: str, to: str, color: { type: 'string', enum: COLORS }, label: str }) },
  tasks: { type: 'array', items: S({ title: str, due: str }) },
  notes: { type: 'array', items: S({ title: str, body: str }) },
});

const jobs = new Map();
let dataDir, schemaFile;
export function init({ dataDir: d }) {
  dataDir = d;
  schemaFile = path.join(d, 'codex-schema.json');
  fs.writeFileSync(schemaFile, JSON.stringify(SCHEMA));
  setInterval(() => { for (const [id, j] of jobs) if (Date.now() - j.started > 3600e3) jobs.delete(id); }, 600e3).unref();
}

export function buildPrompt({ prompt, board, legend, project, hasRepo, today }) {
  const lines = [
    'Ești Codex în Lumvi, aplicația de notițe a utilizatorului. Ai voie doar să citești: nu modifica fișiere și nu rula comenzi care schimbă ceva.',
    project ? (hasRepo ? `Directorul curent e o copie a proiectului „${project}”. Citește din el ce-ți trebuie.` : `Proiectul ales e „${project}”, dar copia lui nu e pe server; lucrează din ce știi de pe tablă.`) : 'Nu ai fișiere de citit.',
    board ? `Tabla de detectiv „${board.title}” are acum (JSON): ${JSON.stringify({ cards: board.cards, links: board.links })}` : '',
    legend ? `Culorile sforilor înseamnă: ${legend.map((l) => `${l.c} = ${l.label}`).join(', ')}.` : '',
    `Azi e ${today}.`,
    `Cererea utilizatorului: ${prompt}`,
    'Răspunde în română, scurt și concret. Ce pui în cards apare pe tablă ca bilețele: key unic scurt, title scurt, text de 1-3 rânduri; type label = titlu mare de secțiune, link = doar dacă ai un URL real.',
    'Așază cardurile lizibil: x între 0 și 2400, y între 0 și 1600, la cel puțin 300px pe orizontală și 220px pe verticală unul de altul, grupate pe teme.',
    'links leagă key-uri noi sau id-uri de carduri existente, cu culoarea care se potrivește legendei și o etichetă de 1-3 cuvinte (sau "").',
    'tasks devin sarcini reale (due "" sau YYYY-MM-DD sau YYYY-MM-DDTHH:MM), notes devin notițe. Pune-le doar dacă utilizatorul le cere sau sunt pași clari de făcut.',
    'reply = 1-2 propoziții despre ce ai făcut. Câmpurile de care nu ai nevoie rămân "" sau [].',
  ];
  return lines.filter(Boolean).join('\n\n');
}

// one progress line per codex event worth showing
export function describe(ev) {
  const it = ev.item;
  if (ev.type === 'item.started' && it?.type === 'command_execution') {
    const c = String(it.command || '').replace(/^\/bin\/(ba)?sh -lc /, '').replace(/^["']|["']$/g, '');
    return 'Citește: ' + c.slice(0, 90);
  }
  if (ev.type === 'item.completed' && it?.type === 'reasoning' && it.text) return it.text.replace(/\*\*/g, '').split('\n')[0].slice(0, 120);
  if (ev.type === 'turn.failed' || ev.type === 'error') return 'Eroare: ' + String(ev.error?.message || ev.message || '').slice(0, 160);
  return null;
}

function start(owner, body) {
  const id = crypto.randomUUID();
  const project = /^[\w.-]+$/.test(body.project || '') ? body.project : '';
  const repo = project && path.join(dataDir, 'repos', project);
  const hasRepo = !!repo && fs.existsSync(repo);
  const cwd = hasRepo ? repo : fs.mkdtempSync(path.join(os.tmpdir(), 'lumvi-codex-'));
  const out = path.join(os.tmpdir(), `lumvi-codex-${id}.json`);
  const job = { id, owner, status: 'running', log: [hasRepo ? `Deschide proiectul ${project}` : 'Pornește Codex'], started: Date.now() };
  jobs.set(id, job);
  const prompt = buildPrompt({ ...body, project, hasRepo, today: new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' }) });
  const ch = spawn(BIN, ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--json', '--output-schema', schemaFile, '-o', out, '-C', cwd, prompt], { stdio: ['ignore', 'pipe', 'pipe'] });
  job.stop = () => ch.kill('SIGTERM');
  const kill = setTimeout(() => { job.log.push('A durat prea mult, l-am oprit'); ch.kill('SIGTERM'); }, TIMEOUT);
  let buf = '', err = '';
  ch.stdout.on('data', (d) => {
    buf += d; const lines = buf.split('\n'); buf = lines.pop();
    for (const l of lines) { try { const m = describe(JSON.parse(l)); if (m) job.log = [...job.log, m].slice(-40); } catch {} }
  });
  ch.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  ch.on('error', (e) => { job.status = 'error'; job.error = 'Codex nu pornește: ' + e.message; });
  ch.on('close', (code) => {
    clearTimeout(kill);
    if (!hasRepo) fs.rm(cwd, { recursive: true, force: true }, () => {});
    try {
      job.result = JSON.parse(fs.readFileSync(out, 'utf8'));
      job.status = 'done';
    } catch {
      job.status = 'error';
      job.error ||= job.log.findLast((l) => l.startsWith('Eroare')) || `Codex s-a oprit (${code}). ${err.split('\n').filter((l) => !/^\d{4}-/.test(l)).slice(-2).join(' ')}`.trim();
    }
    fs.rm(out, { force: true }, () => {});
  });
  return job;
}

export async function route(req, res, url, me, { json, send }) {
  if (url.pathname === '/api/codex' && req.method === 'POST') {
    const body = await json(req);
    if (typeof body.prompt !== 'string' || !body.prompt.trim()) return send(res, 400, { error: 'Scrie ce vrei să facă' });
    if ([...jobs.values()].some((j) => j.owner === me.id && j.status === 'running')) return send(res, 429, { error: 'Codex lucrează deja la ceva pentru tine' });
    const j = start(me.id, { prompt: body.prompt.slice(0, 4000), board: body.board, legend: body.legend, project: body.project });
    return send(res, 200, { id: j.id });
  }
  const m = url.pathname.match(/^\/api\/codex\/([\w-]+)$/);
  const j = m && jobs.get(m[1]);
  if (!j || j.owner !== me.id) return send(res, 404, { error: 'Nu există' });
  if (req.method === 'DELETE') { j.stop?.(); jobs.delete(j.id); return send(res, 200, { ok: true }); }
  const { owner, stop, ...pub } = j;
  return send(res, 200, pub);
}
