// Paperclip Pro screen: a small local web server (this computer only) plus one window.
// It runs the approved module in tools/pro-team without changing it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadTeam, defaultTeamPath, listSubscriptions, addSubscription, removeSubscription, findBrowser, PROVIDER_KINDS } from '../tools/pro-team/src/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PAPERCLIP_PORT) || 47615;
const HOST = `127.0.0.1:${PORT}`;
const OPEN = !process.argv.includes('--no-open');
const outDir = path.resolve(process.env.PAPERCLIP_OUT || path.join(here, '..', 'pro-team-output', 'my-runs'));
// Other websites cannot read this token, so they cannot start a run through your browser.
const token = crypto.randomBytes(24).toString('hex');

const team = loadTeam(defaultTeamPath());
let run = null;                 // { events, running, child, pdf }
const streams = new Set();
let lastSeen = Date.now();

// Is the official program (claude, codex, gemini) on this computer? This cannot tell if you are signed in.
function installed(command) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  return String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean)
    .some((dir) => exts.some((ext) => fs.existsSync(path.join(dir, command + ext))));
}
const PROGRAM = { 'claude-cli': ['claude', 'Claude Code'], 'codex-cli': ['codex', 'Codex'], 'gemini-cli': ['gemini', 'Gemini CLI'] };

// What is still missing before this kind can be used. Empty text means nothing is missing that we can see.
function missing(kind, envKey) {
  if (PROGRAM[kind]) return installed(PROGRAM[kind][0]) ? '' : PROGRAM[kind][1] + ' is not installed on this computer.';
  if (kind === 'anthropic-api') return process.env[envKey] ? '' : 'Windows has no setting named ' + envKey + '. Add it, then open Paperclip Pro again.';
  return '';
}

function providers() {
  const list = [{ id: 'claude-cli', kind: 'claude-cli', label: 'Claude plan', missing: missing('claude-cli') }];
  try {
    for (const s of listSubscriptions()) list.push({ id: s.id, kind: s.kind, label: s.label || s.id, saved: true, missing: missing(s.kind, s.envKey) });
  } catch { /* unreadable list: show the defaults */ }
  list.push({ id: 'fake', kind: 'fake', label: 'No AI (test)', missing: '' });
  return list;
}

// Save a subscription. Only a name and settings are kept, never a password or key.
function addPlan({ kind, label, models, envKey }) {
  if (!['codex-cli', 'gemini-cli', 'anthropic-api'].includes(kind)) throw new Error('Choose which AI to add.');
  const name = typeof label === 'string' ? label.trim() : '';
  if (!name || name.length > 40) throw new Error('Give it a name (up to 40 letters).');
  const used = [...PROVIDER_KINDS, ...providers().map((x) => x.id)];
  if (providers().some((x) => x.label.toLowerCase() === name.toLowerCase())) throw new Error('You already have one with that name.');
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'plan';
  let id = base; for (let n = 2; used.includes(id); n += 1) id = base + '-' + n;
  const record = { id, kind, label: name };
  if (kind === 'anthropic-api') record.envKey = String(envKey || '').trim() || 'ANTHROPIC_API_KEY';
  else {
    const list = String(models || '').split(',').map((m) => m.trim()).filter(Boolean);
    if (list.length) record.models = list;
  }
  try { addSubscription(record); } catch (err) {
    if (/looks like a secret/.test(err.message)) throw new Error('That looks like a real key or password. Do not type it here. Nothing was saved.');
    if (/envKey must be/.test(err.message)) throw new Error('The setting name must be in CAPITALS, like ANTHROPIC_API_KEY.');
    if (/bad model id/.test(err.message)) throw new Error('Model names can only have letters, numbers and . _ : -');
    throw new Error(err.message.replace(/^subscriptions: /, ''));
  }
  return id;
}

function emit(event) {
  run.events.push(event);
  for (const res of streams) res.write(JSON.stringify(event) + '\n');
}

function finish(event) {
  if (!run || !run.running) return;
  run.running = false;
  emit(event);
}

function startRun({ goal, mode, provider, maxRounds }) {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  const name = `run-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.pdf`;
  const child = fork(path.join(here, 'run-child.mjs'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  run = { events: [], running: true, child, pdf: null };
  const mine = run;
  emit({ type: 'start', goal, mode, provider, maxRounds });
  child.on('message', (e) => {
    if (run !== mine || !mine.running) return;
    if (e.type === 'done') { mine.pdf = e.pdf; finish({ ...e, pdf: Boolean(e.pdf), folder: outDir }); }
    else if (e.type === 'failed') finish(e);
    else emit(e);
  });
  child.on('error', (err) => { if (run === mine) finish({ type: 'failed', text: err.message }); });
  child.on('exit', () => { if (run === mine) finish({ type: 'failed', text: 'The team stopped unexpectedly.' }); });
  child.send({ goal, mode, provider, maxRounds, outDir, pdfPath: path.join(outDir, name) });
}

function stopRun() {
  if (!run || !run.running) return;
  const pid = run.child.pid;
  finish({ type: 'stopped' });
  // Stop our own run process and the Claude calls it started, nothing else.
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else run.child.kill();
}

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, {
    'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'",
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 50000) throw new Error('too long'); }
  return JSON.parse(raw);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== HOST) return send(res, 403, { error: 'wrong host' });
    const url = new URL(req.url, 'http://' + HOST);
    if (req.method === 'GET' && url.pathname === '/ping') return send(res, 200, { app: 'paperclip-pro' });
    if (req.method === 'GET' && url.pathname === '/') {
      const html = fs.readFileSync(path.join(here, 'index.html'), 'utf8').replace('%TOKEN%', token);
      return send(res, 200, html, 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && (url.pathname === '/scene.js' || url.pathname === '/ui.js')) {
      return send(res, 200, fs.readFileSync(path.join(here, url.pathname.slice(1))), 'text/javascript; charset=utf-8');
    }
    const given = Buffer.from(String(req.headers['x-token'] || url.searchParams.get('t') || ''));
    if (given.length !== token.length || !crypto.timingSafeEqual(given, Buffer.from(token))) return send(res, 403, { error: 'no access' });

    if (req.method === 'GET' && url.pathname === '/info') {
      return send(res, 200, { agents: team.agents.map(({ id, name, model, tier }) => ({ id, name, model, tier })), providers: providers() });
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      res.write(JSON.stringify({ type: 'hello' }) + '\n');
      if (run) for (const e of run.events) res.write(JSON.stringify(e) + '\n');
      streams.add(res);
      req.on('close', () => { streams.delete(res); lastSeen = Date.now(); });
      return undefined;
    }
    if (req.method === 'GET' && url.pathname === '/pdf') {
      if (!run || !run.pdf || !fs.existsSync(run.pdf)) return send(res, 404, 'No PDF yet', 'text/plain');
      return send(res, 200, fs.readFileSync(run.pdf), 'application/pdf');
    }
    if (req.method === 'POST' && url.pathname === '/run') {
      const b = await readJson(req);
      const goal = typeof b.goal === 'string' ? b.goal.trim() : '';
      if (!goal || goal.length > 8000) return send(res, 400, { error: 'Type what the team should do (up to 8000 characters).' });
      if (!['smart', 'full'].includes(b.mode)) return send(res, 400, { error: 'Unknown control mode.' });
      const plan = providers().find((x) => x.id === b.provider);
      if (!plan) return send(res, 400, { error: 'Unknown AI plan.' });
      if (plan.missing) return send(res, 400, { error: plan.label + ' is not ready. ' + plan.missing });
      if (![3, 5, 10].includes(b.maxRounds)) return send(res, 400, { error: 'Unknown number of rounds.' });
      if (run && run.running) return send(res, 409, { error: 'The team is already working.' });
      startRun({ goal, mode: b.mode, provider: b.provider, maxRounds: b.maxRounds });
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/subs/add') { const id = addPlan(await readJson(req)); return send(res, 200, { id, providers: providers() }); }
    if (req.method === 'POST' && url.pathname === '/subs/remove') { const { id } = await readJson(req); removeSubscription(String(id)); return send(res, 200, { providers: providers() }); }
    if (req.method === 'POST' && url.pathname === '/stop') { stopRun(); return send(res, 200, { ok: true }); }
    return send(res, 404, { error: 'not found' });
  } catch (err) {
    if (!res.headersSent) return send(res, 400, { error: err.message });
    return res.end();
  }
});

function openWindow() {
  if (!OPEN) return;
  const url = 'http://' + HOST + '/';
  const b = findBrowser();
  if (b) spawn(b.path, ['--app=' + url, '--window-size=1400,860'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  else console.log('Open this address in your browser: ' + url);
}

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    const other = await fetch('http://' + HOST + '/ping').then((r) => r.json()).catch(() => null);
    if (other && other.app === 'paperclip-pro') { console.log('Paperclip Pro is already open. Showing it again.'); openWindow(); return; }
  }
  console.error('Paperclip Pro could not start: ' + err.message);
  process.exitCode = 1;
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('\n  Paperclip Pro is open in its own window.\n  Closing this black window stops it. It also stops by itself after you close the Paperclip window.\n');
  openWindow();
  // No window for a minute and no work running: stop.
  setInterval(() => { if (streams.size === 0 && !(run && run.running) && Date.now() - lastSeen > 60000) process.exit(0); }, 5000);
});
process.on('exit', () => { if (run && run.running) run.child.kill(); });
