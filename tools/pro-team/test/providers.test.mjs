// Tests for providers.mjs. No real CLIs, no internet: a tiny fake CLI script and a
// localhost HTTP server stand in. Files go only in a temp dir.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  PROVIDER_KINDS, SAFE_ARG, buildCliInvocation, buildPromptText, createProvider,
} from '../src/providers.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-team-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// Fake CLI: prints JSON {args, stdin}. FAKE_MODE=fail -> exit 3 + stderr; hang -> never ends.
const scriptPath = path.join(tmp, 'fakecli.mjs');
fs.writeFileSync(scriptPath, `
let s = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { s += d; });
process.stdin.on('end', () => {
  if (process.env.FAKE_MODE === 'fail') { process.stderr.write('boom ' + 'x'.repeat(900)); process.exit(3); }
  if (process.env.FAKE_MODE === 'hang') { setInterval(() => {}, 1000); return; }
  process.stdout.write('  ' + JSON.stringify({ args: process.argv.slice(2), stdin: s }) + '\\n');
});
`);
const win = process.platform === 'win32';
const wrapper = path.join(tmp, win ? 'fakecli.cmd' : 'fakecli.sh');
if (win) {
  fs.writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
} else {
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 });
}

test('PROVIDER_KINDS and SAFE_ARG', () => {
  assert.deepEqual([...PROVIDER_KINDS], ['claude-cli', 'codex-cli', 'gemini-cli', 'anthropic-api', 'fake']);
  assert.ok(SAFE_ARG.test('claude-opus-5-5'));
  assert.ok(!SAFE_ARG.test('a b'));
  assert.ok(!SAFE_ARG.test('a&b'));
});

test('buildCliInvocation gives the spec forms and never skip-permission flags', () => {
  assert.deepEqual(buildCliInvocation('claude-cli', 'claude-sonnet-5-5'),
    { command: 'claude', args: ['-p', '--tools=', '--strict-mcp-config', '--setting-sources=', '--no-session-persistence', '--model', 'claude-sonnet-5-5', '--output-format', 'text'] });
  assert.deepEqual(buildCliInvocation('codex-cli', 'gpt-x'), { command: 'codex', args: ['exec', '--sandbox', 'read-only', '--model', 'gpt-x', '-'] });
  assert.deepEqual(buildCliInvocation('gemini-cli', 'gemini-pro'), { command: 'gemini', args: ['--model', 'gemini-pro'] });
  for (const k of ['claude-cli', 'codex-cli', 'gemini-cli']) {
    assert.doesNotMatch(buildCliInvocation(k, 'm').args.join(' '), /dangerous|yolo|bypass|skip/i);
  }
});

test('buildCliInvocation rejects unsafe model, bad kind', () => {
  assert.throws(() => buildCliInvocation('claude-cli', 'x; calc'), /unsafe argument/);
  assert.throws(() => buildCliInvocation('claude-cli', 'a b'), /unsafe argument/);
  assert.throws(() => buildCliInvocation('claude-cli', '--dangerously-skip-permissions'), /unsafe argument/);
  assert.throws(() => buildCliInvocation('fake', 'm'), RangeError);
  assert.throws(() => buildCliInvocation('claude-cli', ''), TypeError);
});

test('buildPromptText', () => {
  assert.equal(buildPromptText('', 'hi'), 'hi');
  assert.equal(buildPromptText('sys', 'hi'), 'SYSTEM:\nsys\n\nTASK:\nhi');
});

test('createProvider validates kind and defaults', () => {
  assert.throws(() => createProvider({ kind: 'nope' }), RangeError);
  assert.throws(() => createProvider({}), RangeError);
  const p = createProvider({ kind: 'fake' });
  assert.equal(p.name, 'fake');
  assert.deepEqual(p.models, []);
  const q = createProvider({ kind: 'claude-cli', name: 'mine', models: ['a'] });
  assert.equal(q.name, 'mine');
  assert.deepEqual(q.models, ['a']);
});

test('fake: complete validates input', async () => {
  const p = createProvider({ kind: 'fake' });
  await assert.rejects(p.complete({ prompt: 'x' }), TypeError);
  await assert.rejects(p.complete({ model: 'm', prompt: '' }), TypeError);
  await assert.rejects(p.complete({ model: '', prompt: 'x' }), TypeError);
});

test('fake: default rules', async () => {
  const p = createProvider({ kind: 'fake' });
  const split = await p.complete({ model: 'm', prompt: '#SPLIT\nSplit it.\nGOAL: ship it' });
  assert.deepEqual(JSON.parse(split.text), ['Plan: ship it', 'Build: ship it', 'Test: ship it']);
  assert.equal((await p.complete({ model: 'm', prompt: '#REVIEW\nx' })).text, 'APPROVE');
  const t = await p.complete({ model: 'claude-haiku-5-5', prompt: '#TASK\nwrite docs\nOverall goal: g' });
  assert.equal(t.text, '[fake:claude-haiku-5-5] write docs');
  assert.ok(Number.isInteger(t.ms));
  assert.equal(p.calls.length, 3);
  assert.deepEqual(p.calls[0], { model: 'm', system: '', prompt: '#SPLIT\nSplit it.\nGOAL: ship it' });
});

test('fake: replies array then fallback, function replies, fail', async () => {
  const p = createProvider({ kind: 'fake', replies: ['one', 'two'] });
  assert.equal((await p.complete({ model: 'm', prompt: 'a' })).text, 'one');
  assert.equal((await p.complete({ model: 'm', prompt: 'b' })).text, 'two');
  assert.equal((await p.complete({ model: 'm', prompt: 'c' })).text, '[fake:m] c');

  const f = createProvider({ kind: 'fake', replies: async (r) => `  #${r.callIndex}:${r.prompt}  ` });
  assert.equal((await f.complete({ model: 'm', prompt: 'z' })).text, '#0:z');

  const bad = createProvider({ kind: 'fake', fail: (r) => r.prompt === 'no' });
  await assert.rejects(bad.complete({ model: 'm', prompt: 'no' }), { code: 'EPROVIDER' });
  assert.equal((await bad.complete({ model: 'm', prompt: 'yes' })).text, '[fake:m] yes');
});

test('fake: delayMs waits', async () => {
  const p = createProvider({ kind: 'fake', delayMs: 40 });
  const r = await p.complete({ model: 'm', prompt: 'x' });
  assert.ok(r.ms >= 30, `ms was ${r.ms}`);
});

test('cli: prompt goes via stdin, args are the safe list', async () => {
  const p = createProvider({ kind: 'claude-cli', command: wrapper });
  const r = await p.complete({ model: 'claude-sonnet-5-5', system: 'be brief', prompt: 'hello (quoted) & "stuff"' });
  const got = JSON.parse(r.text);
  assert.deepEqual(got.args, ['-p', '--tools=', '--strict-mcp-config', '--setting-sources=', '--no-session-persistence', '--model', 'claude-sonnet-5-5', '--output-format', 'text']);
  assert.equal(got.stdin, 'SYSTEM:\nbe brief\n\nTASK:\nhello (quoted) & "stuff"');
  assert.ok(Number.isInteger(r.ms));
});

test('cli: unsafe model rejects (does not throw synchronously)', async () => {
  const p = createProvider({ kind: 'codex-cli', command: wrapper });
  const promise = p.complete({ model: 'x y', prompt: 'p' });
  await assert.rejects(promise, /unsafe argument/);
});

test('cli: non-zero exit gives EPROVIDER with code and truncated stderr', async () => {
  const p = createProvider({ kind: 'gemini-cli', command: wrapper, env: { FAKE_MODE: 'fail' } });
  await assert.rejects(p.complete({ model: 'm', prompt: 'p' }), (e) => {
    assert.equal(e.code, 'EPROVIDER');
    assert.match(e.message, /3/);
    assert.match(e.message, /boom/);
    assert.ok(e.message.length < 700);
    return true;
  });
});

test('cli: timeout kills the child with ETIMEDOUT', async () => {
  const p = createProvider({ kind: 'claude-cli', name: 'slow', command: wrapper, env: { FAKE_MODE: 'hang' } });
  await assert.rejects(p.complete({ model: 'm', prompt: 'p', timeoutMs: 500 }),
    (e) => e.code === 'ETIMEDOUT' && /slow timed out after 500ms/.test(e.message));
});

test('cli: missing program gives ENOENT with a helpful message', async () => {
  const p = createProvider({ kind: 'claude-cli', command: 'pro-team-no-such-cli-xyz' });
  await assert.rejects(p.complete({ model: 'm', prompt: 'p' }), (e) => {
    assert.equal(e.code, 'ENOENT');
    assert.match(e.message, /'pro-team-no-such-cli-xyz' not found\. Install the official CLI and log in first\./);
    return true;
  });
});

// ---------- anthropic-api against a local server ----------

function startServer(handler) {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, headers: req.headers, body: body ? JSON.parse(body) : null });
        handler(req, res);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

test('anthropic-api: request shape and text joining', async () => {
  const s = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ stop_reason: 'end_turn', content: [
      { type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Hello ' }, { type: 'text', text: 'world ' }] }));
  });
  process.env.PRO_TEAM_TEST_KEY = 'test-key-value';
  try {
    const p = createProvider({ kind: 'anthropic-api', baseUrl: s.url, envKey: 'PRO_TEAM_TEST_KEY', maxTokens: 123 });
    const r = await p.complete({ model: 'claude-opus-5-5', system: 'sys', prompt: 'hi' });
    assert.equal(r.text, 'Hello world');
    const q = s.seen[0];
    assert.equal(q.url, '/v1/messages');
    assert.equal(q.method, 'POST');
    assert.equal(q.headers['x-api-key'], 'test-key-value');
    assert.equal(q.headers['anthropic-version'], '2023-06-01');
    assert.deepEqual(q.body, { model: 'claude-opus-5-5', max_tokens: 123, system: 'sys', messages: [{ role: 'user', content: 'hi' }] });
    await p.complete({ model: 'm', prompt: 'no system' });
    assert.ok(!('system' in s.seen[1].body));
    for (const bad of ['temperature', 'top_p', 'top_k', 'thinking']) assert.ok(!(bad in s.seen[1].body));
  } finally {
    delete process.env.PRO_TEAM_TEST_KEY;
    s.server.close();
  }
});

test('anthropic-api: missing key, HTTP error without leaking key, refusal', async () => {
  const p0 = createProvider({ kind: 'anthropic-api', envKey: 'PRO_TEAM_ABSENT_KEY' });
  await assert.rejects(p0.complete({ model: 'm', prompt: 'p' }), { code: 'ENOKEY', message: 'providers: missing env var PRO_TEAM_ABSENT_KEY' });

  let mode = 'error';
  const s = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (mode === 'error') {
      res.statusCode = 429;
      res.end(JSON.stringify({ error: { message: 'rate limited for secret-abc-123' } }));
    } else {
      res.end(JSON.stringify({ stop_reason: 'refusal', content: [] }));
    }
  });
  process.env.PRO_TEAM_TEST_KEY = 'secret-abc-123';
  try {
    const p = createProvider({ kind: 'anthropic-api', baseUrl: s.url, envKey: 'PRO_TEAM_TEST_KEY' });
    await assert.rejects(p.complete({ model: 'm', prompt: 'p' }), (e) => {
      assert.equal(e.code, 'EPROVIDER');
      assert.match(e.message, /429/);
      assert.match(e.message, /rate limited/);
      assert.doesNotMatch(e.message, /secret-abc-123/);
      return true;
    });
    mode = 'refuse';
    await assert.rejects(p.complete({ model: 'm', prompt: 'p' }), { code: 'EREFUSAL' });
  } finally {
    delete process.env.PRO_TEAM_TEST_KEY;
    s.server.close();
  }
});

test('anthropic-api: timeout gives ETIMEDOUT; bad envKey is RangeError', async () => {
  const s = await startServer(() => { /* never answer */ });
  process.env.PRO_TEAM_TEST_KEY = 'k';
  try {
    const p = createProvider({ kind: 'anthropic-api', baseUrl: s.url, envKey: 'PRO_TEAM_TEST_KEY' });
    await assert.rejects(p.complete({ model: 'm', prompt: 'p', timeoutMs: 200 }), { code: 'ETIMEDOUT' });
  } finally {
    delete process.env.PRO_TEAM_TEST_KEY;
    s.server.closeAllConnections();
    s.server.close();
  }
  assert.throws(() => createProvider({ kind: 'anthropic-api', envKey: 'sk-ant-realkey' }), RangeError);
});

test('claude-cli invocation turns tools and MCP off and stays SAFE_ARG', () => {
  const { args } = buildCliInvocation('claude-cli', 'claude-opus-5-5');
  assert.ok(args.includes('--tools='));
  assert.ok(args.includes('--strict-mcp-config'));
  for (const a of args) assert.ok(SAFE_ARG.test(a), a);
  const codex = buildCliInvocation('codex-cli', 'm1').args;
  assert.deepEqual(codex.slice(1, 3), ['--sandbox', 'read-only']);
});

test('codex-cli and gemini-cli accept a missing model and drop --model; other kinds still need one', async () => {
  assert.deepEqual(buildCliInvocation('codex-cli'), { command: 'codex', args: ['exec', '--sandbox', 'read-only', '-'] });
  assert.deepEqual(buildCliInvocation('codex-cli', null), { command: 'codex', args: ['exec', '--sandbox', 'read-only', '-'] });
  assert.deepEqual(buildCliInvocation('gemini-cli', ''), { command: 'gemini', args: [] });
  assert.throws(() => buildCliInvocation('claude-cli'), TypeError);
  assert.throws(() => buildCliInvocation('claude-cli', undefined), TypeError);
  assert.throws(() => buildCliInvocation('codex-cli', 5), TypeError);
  assert.throws(() => buildCliInvocation('gemini-cli', 'a b'), /unsafe argument/);
  assert.throws(() => buildCliInvocation('codex-cli', '--yolo'), /unsafe argument/);
  const p = createProvider({ kind: 'codex-cli', command: wrapper });
  const got = JSON.parse((await p.complete({ prompt: 'hi' })).text);
  assert.deepEqual(got.args, ['exec', '--sandbox', 'read-only', '-']);
  await assert.rejects(createProvider({ kind: 'claude-cli', command: wrapper }).complete({ prompt: 'hi' }), TypeError);
  await assert.rejects(createProvider({ kind: 'fake' }).complete({ prompt: 'hi' }), TypeError);
});
