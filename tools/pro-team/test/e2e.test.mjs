// e2e.test.mjs - the whole team, end to end (owner: integrator).
// Uses only the fake provider: no network, no real CLIs. Writes only into fresh temp dirs.
// The CLI tests spawn `node bin/pro-team.mjs` (Node itself, not a model CLI).

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  loadTeam, createProvider, createBus, parseJSONL, transcriptToHtml, runGoal, parseSubtasks, MARKERS, TEXT_ONLY_RULE,
} from '../src/index.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'pro-team.mjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pro-team-'));
}

// Run the CLI with a private subscriptions file so the user's real one is never touched.
const CLI_DIR = tempDir();
after(() => fs.rmSync(CLI_DIR, { recursive: true, force: true }));
function cli(args) {
  const env = { ...process.env, PRO_TEAM_SUBS_FILE: path.join(CLI_DIR, 'subs.json') };
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, timeout: 60000 });
}

// Run the CLI as if a person sat at a terminal: stdin claims to be a TTY, and each
// [y/N] question gets the next answer. PRO_TEAM_BROWSER points at node, which refuses the
// browser flags, so no real browser opens and the PDF export stays HTML-only.
function cliWithAnswers(args, answers) {
  const fakeTty = 'data:text/javascript,' + encodeURIComponent("Object.defineProperty(process.stdin, 'isTTY', { value: true });");
  const env = { ...process.env, PRO_TEAM_SUBS_FILE: path.join(CLI_DIR, 'subs.json'), PRO_TEAM_BROWSER: process.execPath };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', fakeTty, BIN, ...args], { env, timeout: 60000 });
    let stdout = '';
    let stderr = '';
    let asked = 0;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => {
      stderr += d;
      const questions = stderr.split('[y/N]').length - 1;
      while (asked < questions) { child.stdin.write((answers[asked] ?? 'n') + '\n'); asked += 1; }
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr, asked }));
  });
}

const HARD = 'Design the distributed architecture';
const EASY = 'Fix a typo in the README';
const EASY2 = 'Summarize the docs';
const GOAL = 'Ship <script>alert("x")</script> & "login" safely';

// A scripted fake team member: answers each protocol marker in a fixed way.
// The safety agent rejects the first draft; after a rework everyone approves.
function scriptedProvider(team) {
  const safetyRole = team.agents.find((a) => a.id === 'safety').role;
  let inFlightTasks = 0;
  const stats = { maxParallelTasks: 0, reviewsBySystem: new Map() };
  const fake = createProvider({
    kind: 'fake',
    delayMs: 20,
    replies: ({ model, system, prompt }) => {
      const first = prompt.split('\n')[0];
      if (first === MARKERS.SPLIT) return JSON.stringify([HARD, EASY, EASY2]);
      if (first === MARKERS.TASK) return 'done by ' + model + ': ' + prompt.split('\n')[1];
      if (first === MARKERS.MERGE) return 'MERGED DRAFT for ' + GOAL;
      if (first === MARKERS.REWORK) return 'REWORKED DRAFT with a safety note';
      if (first === MARKERS.REVIEW) {
        assert.ok(system.endsWith(TEXT_ONLY_RULE), 'every agent gets the no-pretend-tools rule');
        stats.reviewsBySystem.set(system, (stats.reviewsBySystem.get(system) || 0) + 1);
        if (system.startsWith(safetyRole) && !prompt.includes('REWORKED')) return 'REJECT: add a safety note';
        return 'APPROVE looks good';
      }
      return 'unexpected prompt';
    },
  });
  // Measure how many #TASK calls run at the same moment (proves parallel work).
  const provider = {
    ...fake,
    async complete(req) {
      const isTask = req.prompt.startsWith(MARKERS.TASK);
      if (isTask) { inFlightTasks += 1; stats.maxParallelTasks = Math.max(stats.maxParallelTasks, inFlightTasks); }
      try { return await fake.complete(req); } finally { if (isTask) inFlightTasks -= 1; }
    },
  };
  return { provider, stats };
}

test('full run: 10 agents, routing, parallel tasks, reject then rework then unanimous approval, JSONL, escaped HTML', async () => {
  const team = loadTeam();
  assert.equal(team.agents.length, 10);
  const { provider, stats } = scriptedProvider(team);
  const dir = tempDir();
  const bus = createBus();

  const result = await runGoal(GOAL, { team, provider, bus, outDir: dir, mode: 'smart', maxRounds: 3 });

  // Routing: hard work to Opus, easy work to cheaper models, never to the lead.
  assert.deepEqual(result.subtasks.map((s) => s.task), [HARD, EASY, EASY2]);
  const [hard, easy, easy2] = result.subtasks;
  assert.equal(hard.difficulty, 'high');
  assert.equal(hard.model, 'claude-opus-5-5');
  assert.equal(easy.difficulty, 'low');
  assert.equal(easy.agentId, 'docs');
  assert.equal(easy.model, 'claude-haiku-5-5');
  assert.equal(easy2.difficulty, 'low');
  assert.ok(['claude-sonnet-5-5', 'claude-haiku-5-5'].includes(easy2.model));
  assert.ok(result.subtasks.every((s) => s.ok && s.agentId !== 'lead'));
  assert.equal(stats.maxParallelTasks, 3, 'all three subtasks ran at the same time');

  // Consensus: safety rejects round 1, every agent approves round 2.
  assert.equal(result.consensus.approved, true);
  assert.equal(result.consensus.rounds, 2);
  assert.equal(result.consensus.reason, 'unanimous approval in round 2');
  assert.equal(result.final, 'REWORKED DRAFT with a safety note');
  assert.equal(stats.reviewsBySystem.size, 10, 'each of the 10 agents reviewed');
  assert.ok([...stats.reviewsBySystem.values()].every((n) => n === 2), 'each agent reviewed in both rounds');

  // The conversation on the bus.
  const rejects = bus.history({ kind: 'reject' });
  assert.equal(rejects.length, 1);
  assert.equal(rejects[0].from, 'safety');
  assert.equal(rejects[0].text, 'add a safety note');
  assert.equal(bus.history({ kind: 'approve' }).length, 9 + 10);
  assert.equal(bus.history({ kind: 'rework' }).length, 1);
  assert.equal(bus.history({ kind: 'task' }).length, 3);
  assert.equal(bus.history({ kind: 'final' }).length, 1);

  // Stats: 1 split + 3 tasks + 1 merge + 10 reviews + 1 rework + 10 reviews.
  assert.equal(result.stats.providerCalls, 26);
  assert.equal(result.stats.cacheHits, 0);

  // Transcript JSONL inside the temp dir, and it reads back to the same messages.
  assert.ok(result.transcriptPath.startsWith(dir));
  assert.match(path.basename(result.transcriptPath), /^transcript-\d{8}-\d{6}\.jsonl$/);
  const back = parseJSONL(fs.readFileSync(result.transcriptPath, 'utf8'));
  assert.equal(back.length, bus.size);
  assert.deepEqual(back, JSON.parse(JSON.stringify(bus.history())));
  assert.deepEqual(result.skipped, []);
  assert.equal(result.pdf, null);

  // HTML transcript: the goal's <script> must come out escaped, never as a tag.
  const html = transcriptToHtml(back, { title: 'Paperclip Pro Team: ' + GOAL });
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(!html.includes('<script>'), 'no raw script tag');
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &quot;login&quot;'));
  fs.rmSync(dir, { recursive: true, force: true });
});

// A stand-in for a model CLI (never a real one). Each call writes its arguments and its stdin
// to its own file in RECORD_DIR, then answers by marker. The Safety Officer rejects the first
// draft, so one run makes all five call types: split, task, merge, review and rework.
function makeStandInCli(dir) {
  const script = path.join(dir, 'standin.mjs');
  fs.writeFileSync(script, `
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
let stdin = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { stdin += d; });
process.stdin.on('end', () => {
  const marker = stdin.match(/^#(SPLIT|TASK|MERGE|REVIEW|REWORK)$/m)[0];
  fs.writeFileSync(path.join(process.env.RECORD_DIR, randomUUID() + '.json'),
    JSON.stringify({ args: process.argv.slice(2), marker, stdin }));
  let reply = 'DRAFT';
  if (marker === '#SPLIT') reply = JSON.stringify(${JSON.stringify([HARD, EASY])});
  if (marker === '#REWORK') reply = 'REWORKED';
  if (marker === '#REVIEW') reply = stdin.includes('You are the Safety Officer') && !stdin.includes('REWORKED') ? 'REJECT: fix it' : 'APPROVE';
  process.stdout.write(reply);
});
`);
  const win = process.platform === 'win32';
  const command = path.join(dir, win ? 'standin.cmd' : 'standin.sh');
  if (win) fs.writeFileSync(command, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  else fs.writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return command;
}

// Run a team through the stand-in CLI. Every call starts a real process, so five of the ten
// agents are enough (both tiers, every Claude model in team.json). Returns one record per CLI call:
// { args, marker, model (the value after --model, or null), tier (of the agent that called) }.
async function runThroughStandIn(kind, models) {
  const dir = tempDir();
  try {
    const recordDir = path.join(dir, 'calls');
    fs.mkdirSync(recordDir);
    const full = loadTeam();
    const team = { ...full, agents: full.agents.filter((a) => ['lead', 'safety', 'integrator', 'router', 'docs'].includes(a.id)) };
    const provider = createProvider({ kind, models, command: makeStandInCli(dir), env: { RECORD_DIR: recordDir } });
    const bus = createBus();
    const logs = [];
    const result = await runGoal('Ship it', { team, provider, bus, log: (l) => logs.push(l) });
    const calls = fs.readdirSync(recordDir).map((f) => {
      const c = JSON.parse(fs.readFileSync(path.join(recordDir, f), 'utf8'));
      const at = c.args.indexOf('--model');
      const agent = team.agents.find((a) => c.stdin.startsWith('SYSTEM:\n' + a.role));
      return { args: c.args, marker: c.marker, model: at === -1 ? null : c.args[at + 1], tier: agent.tier };
    });
    assert.equal(result.consensus.rounds, 2);
    assert.equal(result.consensus.approved, true);
    assert.equal(calls.length, 1 + 2 + 1 + 5 + 1 + 5);
    assert.deepEqual([...new Set(calls.map((c) => c.marker))].sort(), Object.values(MARKERS).sort(), 'all five call types ran');
    return { calls, result, logs, taskModels: bus.history({ kind: 'task' }).map((m) => m.meta.model) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('codex-cli with one model: every call gets only that model, and it is the one shown', async () => {
  const { calls, result, logs, taskModels } = await runThroughStandIn('codex-cli', ['gpt-5']);
  for (const c of calls) assert.deepEqual(c.args, ['exec', '--sandbox', 'read-only', '--model', 'gpt-5', '-']);
  assert.deepEqual(result.subtasks.map((s) => s.model), ['gpt-5', 'gpt-5']);
  assert.deepEqual(taskModels, ['gpt-5', 'gpt-5']);
  assert.ok(logs.includes('split: asking lead (gpt-5)'));
  assert.doesNotMatch(logs.join('\n'), /claude-/);
});

test('codex-cli and gemini-cli with several models: first for high-tier agents, last for low-tier agents', async () => {
  for (const kind of ['codex-cli', 'gemini-cli']) {
    const { calls, result, taskModels } = await runThroughStandIn(kind, ['big-1', 'mid-1', 'small-1']);
    for (const c of calls) assert.equal(c.model, c.tier === 'high' ? 'big-1' : 'small-1', kind + ' ' + c.marker);
    assert.deepEqual(result.subtasks.map((s) => [s.difficulty, s.model]), [['high', 'big-1'], ['low', 'small-1']]);
    assert.deepEqual(taskModels, ['big-1', 'small-1']);
  }
});

test('codex-cli and gemini-cli without models: no --model flag at all, shown as the CLI default', async () => {
  const expected = { 'codex-cli': ['exec', '--sandbox', 'read-only', '-'], 'gemini-cli': [] };
  for (const kind of Object.keys(expected)) {
    const { calls, result, logs, taskModels } = await runThroughStandIn(kind, undefined);
    for (const c of calls) assert.deepEqual(c.args, expected[kind], kind + ' ' + c.marker);
    assert.deepEqual(result.subtasks.map((s) => s.model), [kind + ' default', kind + ' default']);
    assert.deepEqual(taskModels, [kind + ' default', kind + ' default']);
    assert.ok(logs.includes('split: asking lead (' + kind + ' default)'));
  }
});

test('claude-cli still gets each agent\'s model from team.json, even when the provider lists models', async () => {
  const { calls, result } = await runThroughStandIn('claude-cli', ['other-model']);
  const modelsOf = (marker) => [...new Set(calls.filter((c) => c.marker === marker).map((c) => c.model))].sort();
  assert.deepEqual(modelsOf(MARKERS.SPLIT), ['claude-opus-5-6']);
  assert.deepEqual(modelsOf(MARKERS.MERGE), ['claude-opus-5-6']);
  assert.deepEqual(modelsOf(MARKERS.REWORK), ['claude-opus-5-6']);
  assert.deepEqual(modelsOf(MARKERS.REVIEW), ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-5']);
  assert.deepEqual(result.subtasks.map((s) => s.model), ['claude-opus-5-5', 'claude-haiku-5-5']);
});

test('maxRounds stops the loop when one reviewer never approves', async () => {
  const team = loadTeam();
  const docsRole = team.agents.find((a) => a.id === 'docs').role;
  const provider = createProvider({
    kind: 'fake',
    replies: ({ system, prompt }) => (prompt.startsWith('#REVIEW') && system.startsWith(docsRole) ? 'REJECT: still unclear' : 'APPROVE'),
  });
  const result = await runGoal('Write a plan', { team, provider, maxRounds: 2 });
  assert.equal(result.consensus.approved, false);
  assert.equal(result.consensus.rounds, 2);
  assert.match(result.consensus.reason, /still rejected by: docs$/);
  assert.equal(result.transcriptPath, null, 'no outDir means nothing written');
});

test('a failing subtask is recorded, and a failing split falls back to the goal', async () => {
  const team = loadTeam();
  const provider = createProvider({ kind: 'fake', fail: ({ prompt }) => prompt.startsWith('#SPLIT') || prompt.startsWith('#TASK') });
  const result = await runGoal('Rename a label', { team, provider });
  assert.deepEqual(result.subtasks.map((s) => s.task), ['Rename a label']);
  assert.equal(result.subtasks[0].ok, false);
  assert.match(result.subtasks[0].error, /fake failure/);
  assert.equal(result.consensus.approved, true);
});

test('policy guards writes: ask mode without confirm skips, with confirm writes; HTML-only PDF', async () => {
  const team = loadTeam();
  const dir = tempDir();
  const skipped = await runGoal('Summarize the docs', { team, provider: createProvider({ kind: 'fake' }), outDir: dir, mode: 'ask' });
  assert.equal(skipped.transcriptPath, null);
  assert.equal(skipped.skipped[0].decision, 'ask');
  assert.deepEqual(fs.readdirSync(dir), []);

  const asked = [];
  const written = await runGoal('Summarize the docs', {
    team, provider: createProvider({ kind: 'fake' }), outDir: dir, mode: 'ask',
    pdfPath: path.join(dir, 'run.pdf'), browser: null,
    confirm: async (action) => { asked.push(action.target); return true; },
  });
  assert.ok(fs.existsSync(written.transcriptPath));
  assert.equal(written.pdf.engine, 'html-only');
  assert.equal(written.pdf.pdfPath, null);
  assert.ok(fs.readFileSync(written.pdf.htmlPath, 'utf8').startsWith('<!DOCTYPE html>'));
  assert.equal(asked.length, 3, 'asked for transcript, pdf and html');

  // A PDF outside the workspace is never written in smart mode without a yes.
  const outsideDir = tempDir();
  const outside = path.join(outsideDir, 'x.pdf');
  const res = await runGoal('Summarize the docs', { team, provider: createProvider({ kind: 'fake' }), outDir: dir, pdfPath: outside, browser: null });
  assert.equal(res.pdf, null);
  assert.ok(!fs.existsSync(outside));
  assert.ok(res.skipped.some((s) => s.file === outside));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

test('runGoal rejects bad arguments', async () => {
  const team = loadTeam();
  const provider = createProvider({ kind: 'fake' });
  await assert.rejects(runGoal('', { team, provider }), TypeError);
  await assert.rejects(runGoal('x', { team }), TypeError);
  await assert.rejects(runGoal('x', { team, provider, maxRounds: 0 }), RangeError);
  await assert.rejects(runGoal('x', { team, provider, mode: 'yolo' }), RangeError);
});

test('runGoal refuses a pdfPath that does not end in .pdf before any provider call', async () => {
  const team = loadTeam();
  const provider = createProvider({ kind: 'fake' });
  await assert.rejects(runGoal('x', { team, provider, pdfPath: 'report' }), { name: 'RangeError', message: /must end in \.pdf/ });
  await assert.rejects(runGoal('x', { team, provider, pdfPath: 'run.jsonl' }), RangeError);
  assert.equal(provider.calls.length, 0, 'no model call was spent');
});

test('parseSubtasks reads JSON, fenced JSON, lists, and falls back to the goal', () => {
  assert.deepEqual(parseSubtasks('["a"," b ",""]', 'g'), ['a', 'b']);
  assert.deepEqual(parseSubtasks('Here:\n```json\n["x","y"]\n```', 'g'), ['x', 'y']);
  assert.deepEqual(parseSubtasks('- one\n* two\n3. three\n4) four', 'g'), ['one', 'two', 'three', 'four']);
  assert.deepEqual(parseSubtasks('no list here', ' g '), ['g']);
  assert.equal(parseSubtasks(JSON.stringify(Array.from({ length: 12 }, (_, i) => 't' + i)), 'g').length, 8);
});

test('CLI: no arguments prints help and exits 0; unknown command exits 2', () => {
  const r = cli([]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage:/);
  const bad = cli(['frobnicate']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown command/);
  assert.equal(cli(['run', 'x', '--bogus']).status, 2);
});

test('CLI: team, route, policy and run with --json', () => {
  const team = JSON.parse(cli(['team', '--json']).stdout);
  assert.equal(team.agents.length, 10);

  const easy = JSON.parse(cli(['route', 'fix a typo in README', '--json']).stdout);
  assert.equal(easy.difficulty, 'low');
  assert.equal(easy.model, 'claude-haiku-5-5');
  const hard = JSON.parse(cli(['route', 'design a distributed consensus architecture', '--json']).stdout);
  assert.equal(hard.difficulty, 'high');
  assert.equal(hard.model, 'claude-opus-5-5');

  const pol = cli(['policy', 'check', 'shell', 'repo', '--mode', 'full', '--command', 'git push --force', '--json']);
  assert.equal(pol.status, 0);
  assert.equal(JSON.parse(pol.stdout).rule, 'git-force-push');

  const dir = tempDir();
  const run = cli(['run', 'Plan the docs', '--out-dir', dir, '--max-rounds=2', '--json']);
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.equal(out.consensus.approved, true);
  assert.ok(fs.existsSync(out.transcriptPath));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CLI: smart mode asks before a PDF outside --out-dir; yes writes, no or no terminal skips', async () => {
  const dir = tempDir();
  const outsideDir = tempDir();
  const pdf = path.join(outsideDir, 'talk.pdf');
  const html = path.join(outsideDir, 'talk.html');
  const args = ['run', 'Plan the docs', '--out-dir', dir, '--pdf', pdf, '--json'];
  try {
    const no = await cliWithAnswers(args, ['n']);
    assert.equal(no.status, 0, no.stderr);
    assert.equal(no.asked, 1, 'asked about the PDF only: the transcript is inside --out-dir');
    assert.equal(JSON.parse(no.stdout).skipped[0].file, pdf);
    assert.deepEqual(fs.readdirSync(outsideDir), []);

    const piped = cli(args); // no terminal: nobody can say yes
    assert.equal(piped.status, 0, piped.stderr);
    assert.equal(JSON.parse(piped.stdout).skipped[0].decision, 'ask');
    assert.deepEqual(fs.readdirSync(outsideDir), []);

    const yes = await cliWithAnswers(args, ['y', 'y']);
    assert.equal(yes.status, 0, yes.stderr);
    assert.equal(yes.asked, 2, 'asked for the PDF and for its HTML file');
    assert.deepEqual(JSON.parse(yes.stdout).skipped, []);
    assert.ok(fs.existsSync(html));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('CLI: subs add/list/remove refuses secrets and uses a private file', () => {
  const dir = tempDir();
  const file = path.join(dir, 'subs.json');
  assert.equal(cli(['subs', 'add', '--id', 'myclaude', '--kind', 'claude-cli', '--file', file]).status, 0);
  const list = JSON.parse(cli(['subs', 'list', '--file', file, '--json']).stdout);
  assert.deepEqual(list.map((s) => s.id), ['myclaude']);
  const secret = cli(['subs', 'add', '--id', 'bad', '--kind', 'anthropic-api', '--label', 'sk-ant-abcdefghijklmnop', '--file', file]);
  assert.equal(secret.status, 1);
  assert.match(secret.stderr, /looks like a secret/);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-ant-'));
  assert.equal(cli(['subs', 'remove', 'myclaude', '--file', file]).status, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
