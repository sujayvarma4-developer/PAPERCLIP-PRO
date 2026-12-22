#!/usr/bin/env node
// pro-team - command line for Paperclip Pro Team (owner: integrator).
// Hand-written argv parsing, no libraries. Run with no arguments for help.
//
// Exit codes: 0 ok, 1 error, 2 usage error, 3 run finished without unanimous approval.
//
// Choices where SPEC.md section 14 is silent (simplest reading, written down):
//   - No arguments prints help on stdout and exits 0 (same as `help`).
//   - Unknown flags are a usage error (exit 2), so a typo never silently changes a run.
//   - `run --pdf x.pdf`: a relative PDF path is placed inside --out-dir, so the
//     autonomy policy sees it as "inside the workspace".
//   - When the policy says "ask" for a file write, `run` asks y/N on the terminal:
//     in ask mode for every file, in smart mode only for files outside --out-dir
//     (such as an absolute --pdf path). full mode never asks.
//     Without a terminal (piped stdin) the answer is "no" and the file is skipped.
//   - Progress lines go to stderr, so `--json` output on stdout stays clean.
//   - `route` excludes `lead`, the same as `run` does when it routes subtasks.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import {
  loadTeam, defaultTeamPath, classifyTask, pickAgent, createProvider, PROVIDER_KINDS,
  addSubscription, listSubscriptions, removeSubscription, getSubscription, resolveProvider,
  createPolicy, parseJSONL, exportPdf, runGoal,
} from '../src/index.mjs';

const USAGE = `pro-team - Paperclip Pro Team: 10 agents, model routing, parallel work, unanimous review

Usage:
  pro-team team [--team file]
  pro-team route "<task>" [--team file]
  pro-team run "<goal>" [--provider fake|claude-cli|codex-cli|gemini-cli|anthropic-api|<subscription id>]
                [--mode ask|smart|full] [--max-rounds 3] [--concurrency 6] [--timeout-ms 120000]
                [--out-dir dir] [--pdf out.pdf] [--no-cache] [--team file]
  pro-team subs add --id x --kind k [--label t] [--env-key NAME] [--models a,b] [--file f]
  pro-team subs list [--file f]
  pro-team subs remove <id> [--file f]
  pro-team policy check <type> <target> [--mode m] [--command "..."] [--op delete] [--workspace dir]
  pro-team export-pdf <transcript.jsonl> <out.pdf>
  pro-team help

Add --json to any command for machine-readable output.
The default provider is "fake": no real model is called. Use --provider claude-cli to use
your own logged-in Claude plan through the official Claude Code CLI.
codex-cli and gemini-cli never get the Claude model ids from team.json. Save a subscription with
--models strongest,...,lightest: high-tier agents use the first model, low-tier agents the last.
Without --models no model is sent and the CLI uses its own default.
Modes: ask = ask before every write, smart = allow safe work inside the workspace (--out-dir)
and ask before writing outside it, full = allow everything except the hard-blocked list
(delete outside workspace, force-push, payments, secrets, disabling safety), which no mode
can allow. Without a terminal nobody can answer, so a write that needs a yes is skipped.
`;

// Flags that take no value. Every other known flag takes one value.
const BOOLEAN_FLAGS = new Set(['json', 'no-cache', 'help']);
const VALUE_FLAGS = new Set([
  'team', 'provider', 'mode', 'max-rounds', 'concurrency', 'timeout-ms', 'out-dir', 'pdf',
  'id', 'kind', 'label', 'env-key', 'models', 'file', 'command', 'op', 'workspace',
]);

// A usage problem: print the usage text and exit 2.
class UsageError extends Error {}

// Split argv into positional words and a flags object.
// Supports --name value, --name=value and boolean --name.
function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--' ) { positional.push(...argv.slice(i + 1)); break; }
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (BOOLEAN_FLAGS.has(name)) {
      if (eq !== -1) throw new UsageError('flag --' + name + ' takes no value');
      flags[name] = true;
    } else if (VALUE_FLAGS.has(name)) {
      let value;
      if (eq !== -1) value = arg.slice(eq + 1);
      else if (i + 1 < argv.length) { i += 1; value = argv[i]; }
      else throw new UsageError('flag --' + name + ' needs a value');
      flags[name] = value;
    } else {
      throw new UsageError('unknown flag --' + name);
    }
  }
  return { positional, flags };
}

// Read an integer flag, or the default when it is absent.
function intFlag(flags, name, fallback) {
  if (flags[name] === undefined) return fallback;
  const n = Number(flags[name]);
  if (!Number.isInteger(n)) throw new UsageError('--' + name + ' must be a whole number');
  return n;
}

function print(text) { process.stdout.write(text + '\n'); }
function printJson(value) { print(JSON.stringify(value, null, 2)); }
function progress(text) { process.stderr.write('[pro-team] ' + text + '\n'); }

// Pad a cell to a fixed width for simple text tables.
function pad(text, width) { return String(text).padEnd(width); }

// ---------- commands ----------

function cmdTeam({ flags }) {
  const team = loadTeam(flags.team || defaultTeamPath());
  if (flags.json) return printJson(team);
  print(team.name + ' (' + team.agents.length + ' agents)');
  print(pad('id', 12) + pad('tier', 6) + pad('model', 19) + 'role');
  for (const a of team.agents) {
    const role = a.role.length > 60 ? a.role.slice(0, 57) + '...' : a.role;
    print(pad(a.id, 12) + pad(a.tier, 6) + pad(a.model, 19) + role);
  }
  return 0;
}

function cmdRoute({ positional, flags }) {
  const task = positional[1];
  if (!task) throw new UsageError('route needs a task in quotes');
  const team = loadTeam(flags.team || defaultTeamPath());
  const c = classifyTask(task);
  const r = pickAgent(team, task, { exclude: ['lead'] });
  const out = { task, difficulty: c.difficulty, score: c.score, agentId: r.agent.id, model: r.model, reason: r.reason };
  if (flags.json) return printJson(out);
  print('difficulty: ' + out.difficulty + ' (score ' + out.score + ')');
  print('agent:      ' + out.agentId);
  print('model:      ' + out.model);
  print('reason:     ' + out.reason);
  return 0;
}

// Pick the provider: a saved subscription with that id wins, else a provider kind.
function chooseProvider(name) {
  if (getSubscription(name)) return { provider: resolveProvider(name), from: 'subscription' };
  if (PROVIDER_KINDS.includes(name)) return { provider: createProvider({ kind: name }), from: 'kind' };
  throw new UsageError("unknown provider '" + name + "'. Use one of " + PROVIDER_KINDS.join(', ') + ' or a subscription id');
}

// Ask y/N on the terminal. runGoal calls this only for "ask" decisions. No terminal means "no".
async function askHuman(action, decision) {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question('[pro-team] ' + decision.reason + '. Write ' + action.target + '? [y/N] ');
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function cmdRun({ positional, flags }) {
  const goal = positional[1];
  if (!goal) throw new UsageError('run needs a goal in quotes');
  const team = loadTeam(flags.team || defaultTeamPath());
  const providerName = flags.provider || 'fake';
  const { provider } = chooseProvider(providerName);
  const outDir = path.resolve(flags['out-dir'] || path.join(process.cwd(), 'pro-team-runs'));
  let pdfPath = null;
  if (flags.pdf) pdfPath = path.isAbsolute(flags.pdf) ? flags.pdf : path.join(outDir, flags.pdf);
  const mode = flags.mode || 'smart';
  const log = flags.json ? () => {} : progress;

  if (provider.kind === 'fake' && !flags.json) progress('note: provider "fake" - no real model is called. Use --provider claude-cli for real work.');
  const result = await runGoal(goal, {
    team, provider, mode, outDir, pdfPath, log,
    maxRounds: intFlag(flags, 'max-rounds', 3),
    concurrency: intFlag(flags, 'concurrency', 6),
    timeoutMs: intFlag(flags, 'timeout-ms', 120000),
    cache: !flags['no-cache'],
    confirm: askHuman,
  });

  if (flags.json) {
    printJson(result);
  } else {
    print('Goal: ' + result.goal);
    print('Subtasks:');
    result.subtasks.forEach((s, i) => {
      print('  ' + (i + 1) + '. [' + s.agentId + ' / ' + s.model + ', ' + s.difficulty + '] ' + s.task + (s.ok ? '' : '  FAILED: ' + s.error));
    });
    print('Verdict: ' + (result.consensus.approved ? 'APPROVED' : 'NOT APPROVED') + ' - ' + result.consensus.reason);
    print('Final answer:\n' + result.final);
    print('Transcript: ' + (result.transcriptPath || '(not written)'));
    if (result.pdf) print('PDF: ' + (result.pdf.pdfPath || '(none, ' + (result.pdf.error || 'no browser') + ')') + '  HTML: ' + result.pdf.htmlPath);
    for (const s of result.skipped) print('Skipped ' + s.file + ': ' + s.decision + ' - ' + s.reason);
    print('Time: ' + result.ms + 'ms, provider calls: ' + result.stats.providerCalls + ', cache hits: ' + result.stats.cacheHits);
  }
  return result.consensus.approved ? 0 : 3;
}

function cmdSubs({ positional, flags }) {
  const sub = positional[1];
  const opts = flags.file ? { file: flags.file } : {};
  if (sub === 'add') {
    if (!flags.id || !flags.kind) throw new UsageError('subs add needs --id and --kind');
    const record = { id: flags.id, kind: flags.kind };
    if (flags.label !== undefined) record.label = flags.label;
    if (flags['env-key'] !== undefined) record.envKey = flags['env-key'];
    if (flags.models !== undefined) record.models = flags.models.split(',').map((m) => m.trim()).filter(Boolean);
    const stored = addSubscription(record, opts);
    if (flags.json) return printJson(stored);
    print('added ' + stored.id + ' (' + stored.kind + ')' + (stored.envKey ? ', key read from env var ' + stored.envKey : ''));
    return 0;
  }
  if (sub === 'list') {
    const list = listSubscriptions(opts);
    if (flags.json) return printJson(list);
    if (list.length === 0) print('no subscriptions yet');
    for (const s of list) {
      print(pad(s.id, 16) + pad(s.kind, 15) + (s.label || '') + (s.envKey ? '  env:' + s.envKey : '') + (s.models ? '  models:' + s.models.join(',') : ''));
    }
    return 0;
  }
  if (sub === 'remove') {
    const id = positional[2];
    if (!id) throw new UsageError('subs remove needs an id');
    const removed = removeSubscription(id, opts);
    if (flags.json) return printJson({ id, removed });
    print(removed ? 'removed ' + id : 'no subscription ' + id);
    return 0;
  }
  throw new UsageError('subs needs add, list or remove');
}

function cmdPolicy({ positional, flags }) {
  if (positional[1] !== 'check') throw new UsageError('use: policy check <type> <target>');
  const [, , type, target] = positional;
  if (!type || target === undefined) throw new UsageError('policy check needs <type> and <target>');
  const policy = createPolicy({ mode: flags.mode || 'smart', workspace: path.resolve(flags.workspace || process.cwd()) });
  const action = { type, target };
  if (flags.command !== undefined) action.command = flags.command;
  if (flags.op !== undefined) action.op = flags.op;
  const d = policy.decide(action);
  if (flags.json) return printJson(d);
  print(d.decision + ': ' + d.reason);
  return 0;
}

async function cmdExportPdf({ positional, flags }) {
  const [, input, output] = positional;
  if (!input || !output) throw new UsageError('export-pdf needs <transcript.jsonl> <out.pdf>');
  const messages = parseJSONL(fs.readFileSync(input, 'utf8'));
  const res = await exportPdf(messages, { outPath: output });
  if (flags.json) return printJson(res);
  print('HTML: ' + res.htmlPath);
  print('PDF:  ' + (res.pdfPath || '(none)') + '  engine: ' + res.engine + (res.error ? '  error: ' + res.error : ''));
  return 0;
}

const COMMANDS = { team: cmdTeam, route: cmdRoute, run: cmdRun, subs: cmdSubs, policy: cmdPolicy, 'export-pdf': cmdExportPdf };

// Run the CLI and return an exit code.
async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
    const command = parsed.positional[0];
    if (!command || command === 'help' || parsed.flags.help) { process.stdout.write(USAGE); return 0; }
    const handler = COMMANDS[command];
    if (!handler) throw new UsageError("unknown command '" + command + "'");
    const code = await handler(parsed);
    return typeof code === 'number' ? code : 0;
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write('pro-team: ' + err.message + '\n\n' + USAGE);
      return 2;
    }
    process.stderr.write('pro-team: ' + ((err && err.message) || String(err)) + '\n');
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
