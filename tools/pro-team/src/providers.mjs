// providers.mjs: one small interface ("complete") over many model back-ends.
//
// Reading notes (decisions where the spec left room):
// - CLI providers send the whole prompt on stdin; argv holds only safe flags.
// - No permission-skipping flags are ever added (see buildCliInvocation).
// - We never read or reuse login tokens of the Claude/Codex/Gemini CLIs; we just
//   run the official programs and let them use their own login.
// - Only the `claude` CLI form was checked against `claude --help`. The codex and
//   gemini argument forms (including codex's --sandbox read-only) follow the spec and were NOT verified (CLIs not installed here).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const PROVIDER_KINDS = Object.freeze(['claude-cli', 'codex-cli', 'gemini-cli', 'anthropic-api', 'fake']);
export const SAFE_ARG = /^[A-Za-z0-9._:=\/-]+$/;

// Flags that would skip permissions or sandboxes. Refused even if someone passes them.
const FORBIDDEN_FLAGS = /dangerously|--yolo|skip-permissions|bypass/i;

// Build the program name and argument list for a CLI kind. Pure: never spawns.
// codex-cli and gemini-cli may run without a model (the CLI then uses its own default); the
// other kinds need one.
const MODEL_OPTIONAL = new Set(['codex-cli', 'gemini-cli']);
const noModel = (m) => m === undefined || m === null || m === '';
function checkModel(kind, model) {
  if (MODEL_OPTIONAL.has(kind) && noModel(model)) return;
  if (typeof model !== 'string' || model === '') throw new TypeError('providers: model must be a non-empty string');
}

export function buildCliInvocation(kind, model) {
  checkModel(kind, model);
  let command;
  let args;
  if (kind === 'claude-cli') {
    command = 'claude';
    // '--tools=' (empty value = no built-in tools) and '--strict-mcp-config' (no MCP
    // servers) keep the model a plain text generator.
    // '--setting-sources=' skips the user's personal plugins and hooks, which are useless for a
    // text-only call and made each call about 3.5x slower (measured once: 18.5s -> 5.2s).
    // '--no-session-persistence' keeps these calls out of the user's session list.
    // Verified with real calls through a logged-in Claude plan.
    args = ['-p', '--tools=', '--strict-mcp-config', '--setting-sources=', '--no-session-persistence', '--model', model, '--output-format', 'text'];
  } else if (kind === 'codex-cli') {
    command = 'codex';
    args = ['exec', '--sandbox', 'read-only', ...(noModel(model) ? [] : ['--model', model]), '-']; // read-only sandbox flag: UNVERIFIED
  } else if (kind === 'gemini-cli') {
    command = 'gemini';
    args = noModel(model) ? [] : ['--model', model];
  } else {
    throw new RangeError(`providers: '${kind}' is not a CLI provider kind`);
  }
  for (const a of args) {
    if (!SAFE_ARG.test(a) || FORBIDDEN_FLAGS.test(a)) throw new Error(`providers: unsafe argument '${a}'`);
  }
  return { command, args };
}

// Text sent on stdin to CLI providers.
export function buildPromptText(system, prompt) {
  return system ? 'SYSTEM:\n' + system + '\n\nTASK:\n' + prompt : prompt;
}

// Create a provider object for opts.kind.
export function createProvider(opts = {}) {
  if (opts === null || typeof opts !== 'object') throw new TypeError('providers: opts must be an object');
  const { kind } = opts;
  if (!PROVIDER_KINDS.includes(kind)) {
    throw new RangeError(`providers: unknown kind '${kind}'. Use one of: ${PROVIDER_KINDS.join(', ')}`);
  }
  const base = { name: opts.name || kind, kind, models: Array.isArray(opts.models) ? [...opts.models] : [] };
  let impl;
  if (kind === 'fake') impl = fakeImpl(opts, base);
  else if (kind === 'anthropic-api') impl = apiImpl(opts, base);
  else impl = cliImpl(opts, base);
  const provider = {
    ...base,
    // Validates the request, then runs the back-end. Always returns a promise.
    async complete(req) {
      if (req === null || typeof req !== 'object') throw new TypeError('providers: request must be an object');
      const { model, system = '', prompt, timeoutMs = 120000 } = req;
      checkModel(kind, model);
      if (typeof prompt !== 'string' || prompt === '') throw new TypeError('providers: prompt must be a non-empty string');
      const t0 = performance.now();
      const text = await impl({ model, system, prompt, timeoutMs });
      return { text: String(text).trim(), ms: Math.round(performance.now() - t0) };
    },
  };
  if (kind === 'fake') provider.calls = impl.calls;
  return provider;
}

// ---------- fake ----------

function fakeImpl(opts, base) {
  const calls = [];
  let callIndex = 0;
  const delayMs = opts.delayMs || 0;
  const run = async ({ model, system, prompt }) => {
    const req = { model, system, prompt, callIndex: callIndex++ };
    calls.push({ model, system, prompt });
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    if (typeof opts.fail === 'function' && opts.fail(req)) {
      throw withCode(new Error(`providers: ${base.name} fake failure`), 'EPROVIDER');
    }
    if (typeof opts.replies === 'function') return await opts.replies(req);
    if (Array.isArray(opts.replies) && req.callIndex < opts.replies.length) return opts.replies[req.callIndex];
    return fakeDefault(model, prompt);
  };
  run.calls = calls;
  return run;
}

function fakeDefault(model, prompt) {
  const first = prompt.split('\n')[0].trim();
  if (first.startsWith('#SPLIT')) {
    const m = prompt.match(/^GOAL:(.*)$/m);
    const g = (m ? m[1] : prompt).trim().slice(0, 80);
    return JSON.stringify(['Plan: ' + g, 'Build: ' + g, 'Test: ' + g]);
  }
  if (first.startsWith('#REVIEW')) return 'APPROVE';
  const lines = prompt.split('\n').map((l) => l.trim());
  const line = lines.find((l) => l !== '' && !l.startsWith('#')) || '';
  return '[fake:' + model + '] ' + line.slice(0, 80);
}

// ---------- CLI ----------

// On Windows, find command + .exe/.cmd/.bat on PATH. Returns a full path or null.
function resolveWindowsCommand(command, env) {
  if (path.extname(command) !== '') return command;
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of ['.exe', '.cmd', '.bat']) {
      const full = path.join(dir, command + ext);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

function cliImpl(opts, base) {
  return ({ model, system, prompt, timeoutMs }) => new Promise((resolve, reject) => {
    let inv;
    try { inv = buildCliInvocation(base.kind, model); } catch (e) { return reject(e); }
    const command = opts.command || inv.command;
    const env = { ...process.env, ...(opts.env || {}) };
    const notFound = () => withCode(
      new Error(`providers: '${command}' not found. Install the official CLI and log in first.`), 'ENOENT');

    let file = command;
    let args = inv.args;
    if (process.platform === 'win32') {
      const resolved = resolveWindowsCommand(command, env);
      if (!resolved) return reject(notFound());
      if (/\.(cmd|bat)$/i.test(resolved)) {
        // Safe only because every arg matched SAFE_ARG and the prompt goes via stdin.
        file = env.ComSpec || 'cmd.exe';
        args = ['/d', '/s', '/c', resolved, ...inv.args];
      } else {
        file = resolved;
      }
    }

    let child;
    try {
      child = spawn(file, args, { shell: false, windowsHide: true, cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return reject(e.code === 'ENOENT' ? notFound() : e);
    }
    let out = '';
    let err = '';
    let done = false;
    const finish = (fn, value) => { if (done) return; done = true; clearTimeout(timer); fn(value); };
    const timer = setTimeout(() => {
      child.kill();
      finish(reject, withCode(new Error(`providers: ${base.name} timed out after ${timeoutMs}ms`), 'ETIMEDOUT'));
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish(reject, e.code === 'ENOENT' ? notFound() : e));
    child.on('close', (code) => {
      if (code === 0) return finish(resolve, out);
      finish(reject, withCode(new Error(`providers: ${base.name} exited with code ${code}: ${err.slice(0, 500)}`), 'EPROVIDER'));
    });
    // The child may exit before reading stdin (EPIPE); the close handler reports it.
    child.stdin.on('error', () => {});
    child.stdin.end(buildPromptText(system, prompt));
  });
}

// ---------- Anthropic API (raw fetch) ----------

function apiImpl(opts, base) {
  const envKey = opts.envKey || 'ANTHROPIC_API_KEY';
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(envKey)) throw new RangeError('providers: envKey must be an env var NAME like ANTHROPIC_API_KEY');
  const maxTokens = opts.maxTokens || 16000;
  const baseUrl = String(opts.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  return async ({ model, system, prompt, timeoutMs }) => {
    const key = process.env[envKey];
    if (!key) throw withCode(new Error(`providers: missing env var ${envKey}`), 'ENOKEY');
    const body = { model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] };
    if (system) body.system = system;
    let res;
    try {
      res = await fetch(baseUrl + '/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
        throw withCode(new Error(`providers: ${base.name} timed out after ${timeoutMs}ms`), 'ETIMEDOUT');
      }
      throw withCode(new Error(`providers: ${base.name} request failed: ${String(e && e.message).replaceAll(key, '***')}`), 'EPROVIDER');
    }
    const raw = await res.text();
    let data = null;
    try { data = JSON.parse(raw); } catch { /* not JSON */ }
    if (res.status >= 400) {
      const msg = (data && data.error && data.error.message) || raw.slice(0, 300);
      throw withCode(new Error(`providers: ${base.name} HTTP ${res.status}: ${String(msg).replaceAll(key, '***')}`), 'EPROVIDER');
    }
    if (!data) throw withCode(new Error(`providers: ${base.name} returned invalid JSON`), 'EPROVIDER');
    if (data.stop_reason === 'refusal') throw withCode(new Error(`providers: ${base.name} refused the request`), 'EREFUSAL');
    const blocks = Array.isArray(data.content) ? data.content : [];
    return blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('');
  };
}

function withCode(err, code) {
  err.code = code;
  return err;
}
