// orchestrator.mjs - runs one goal through the whole team (owner: integrator).
//
// The flow of runGoal, step by step:
//   1. the lead splits the goal into subtasks        (#SPLIT)
//   2. the router gives each subtask to an agent/model (hard -> Opus, easy -> Sonnet/Haiku)
//   3. all subtasks run in parallel                  (#TASK, runParallel + cache)
//   4. the integrator merges the results             (#MERGE)
//   5. EVERY agent reviews the merged draft; if any one rejects, the integrator
//      reworks it and everyone reviews again, at most maxRounds times (#REVIEW / #REWORK)
//   6. the transcript (every bus message) is saved as JSONL, and optionally as PDF.
//
// Every step is posted to the message bus, so the transcript shows the whole conversation.
//
// Choices where SPEC.md section 12 is silent (simplest reading, written down):
//   - outDir is optional. Without it nothing is written (transcriptPath stays null).
//     pdfPath is resolved with path.resolve, so pass an absolute path to be clear.
//   - Only #TASK calls go through the cache (as the spec says). Reviews and reworks
//     always call the provider, so a reviewer never gets a stale "cached" opinion.
//   - stats.providerCalls counts real provider calls (cache hits are not counted).
//   - If the MERGE call fails, the numbered results themselves become the draft.
//   - If a REWORK call fails, the error is posted and the old draft is reviewed again
//     (the run is not thrown away). The round limit still stops the loop.
//   - Writes go through the autonomy policy. 'allow' writes. 'ask' writes only if
//     opts.confirm(action, decision) resolves to true (the CLI asks the human).
//     'block' never writes. Every skipped file is listed in result.skipped.
//   - opts.browser is passed to exportPdf (null = HTML only, undefined = auto-detect).
//   - team.json holds Claude model ids. codex-cli and gemini-cli cannot run those, so for
//     them the model comes from provider.models instead (see modelFor).
//   - v1 agents return TEXT ONLY. Nothing a model says is ever executed here.

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { routeTasks } from './router.mjs';
import { runParallel, createCache } from './scheduler.mjs';
import { createBus } from './bus.mjs';
import { runConsensus, parseVerdict } from './consensus.mjs';
import { createPolicy } from './autonomy.mjs';
import { exportPdf } from './pdf.mjs';

// First line of every prompt we send. The fake provider keys off these.
export const MARKERS = Object.freeze({
  SPLIT: '#SPLIT', TASK: '#TASK', MERGE: '#MERGE', REVIEW: '#REVIEW', REWORK: '#REWORK',
});

const MAX_SUBTASKS = 8;

// Added to every agent's role. In a real run an agent without tools wrote a pretend tool call
// and invented its result, and most reviewers believed it. This rule stops that.
export const TEXT_ONLY_RULE = 'You have NO tools here: you cannot run commands, open files or browse. '
  + 'Never write tool calls and never claim that you ran, measured or rendered something. '
  + 'When asked to write, return only the finished text, with no notes about yourself or your process. '
  + 'When reviewing, reject a draft that contains tool calls, work notes or test results nobody could have produced.';

// These CLIs run other companies' models, so the Claude ids in team.json mean nothing to them.
const NON_CLAUDE_KINDS = new Set(['codex-cli', 'gemini-cli']);

// The model id to send for this agent. For codex-cli and gemini-cli: the first entry of
// provider.models for high-tier agents, the last entry for low-tier agents, or undefined when
// the list is empty (then no model is sent and the CLI uses its own default).
// Every other kind uses the agent's model from team.json.
export function modelFor(provider, agent) {
  if (!NON_CLAUDE_KINDS.has(provider.kind)) return agent.model;
  const models = Array.isArray(provider.models) ? provider.models : [];
  return agent.tier === 'high' ? models[0] : models[models.length - 1];
}

// Turn the lead's reply into a list of 1..8 subtask strings.
// Tries a JSON array first (also inside a ```json fence), then a bullet or
// numbered list, and falls back to [goal] so a run always has work to do.
export function parseSubtasks(text, goal) {
  const clean = (items) => items
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter((s) => s !== '')
    .slice(0, MAX_SUBTASKS);

  const raw = typeof text === 'string' ? text.trim() : '';
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  for (const candidate of [fenced ? fenced[1].trim() : null, raw]) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed) && parsed.every((s) => typeof s === 'string')) {
        const items = clean(parsed);
        if (items.length > 0) return items;
      }
    } catch { /* not JSON, try the next form */ }
  }

  const listed = raw.split(/\r?\n/)
    .map((line) => line.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/))
    .filter(Boolean)
    .map((m) => m[1]);
  const items = clean(listed);
  if (items.length > 0) return items;

  return [String(goal).trim()];
}

// Local time as YYYYMMDD-HHMMSS, for transcript file names.
function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return date.getFullYear() + p(date.getMonth() + 1) + p(date.getDate()) + '-'
    + p(date.getHours()) + p(date.getMinutes()) + p(date.getSeconds());
}

// A file name that does not exist yet: base.jsonl, base-2.jsonl, base-3.jsonl ...
function freeFileName(dir, base, ext) {
  let candidate = path.join(dir, base + ext);
  for (let n = 2; fs.existsSync(candidate); n += 1) candidate = path.join(dir, base + '-' + n + ext);
  return candidate;
}

function errorText(err) {
  return (err && err.message) || String(err);
}

// Check the arguments of runGoal and throw TypeError / RangeError early.
function validate(goal, opts) {
  if (typeof goal !== 'string' || goal.trim() === '') throw new TypeError('orchestrator: goal must be a non-empty string');
  if (!opts || typeof opts !== 'object') throw new TypeError('orchestrator: opts must be an object');
  const { team, provider, maxRounds, concurrency, timeoutMs, outDir, pdfPath } = opts;
  if (!team || !Array.isArray(team.agents) || team.agents.length === 0) {
    throw new TypeError('orchestrator: team must be a loaded team with agents');
  }
  if (!provider || typeof provider.complete !== 'function') {
    throw new TypeError('orchestrator: provider must have a complete() function');
  }
  if (maxRounds !== undefined && (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 20)) {
    throw new RangeError('orchestrator: maxRounds must be an integer 1..20');
  }
  if (concurrency !== undefined && (!Number.isInteger(concurrency) || concurrency < 1)) {
    throw new RangeError('orchestrator: concurrency must be an integer >= 1');
  }
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1)) {
    throw new RangeError('orchestrator: timeoutMs must be an integer >= 1');
  }
  if (outDir !== undefined && outDir !== null && typeof outDir !== 'string') throw new TypeError('orchestrator: outDir must be a string');
  if (pdfPath !== undefined && pdfPath !== null && typeof pdfPath !== 'string') throw new TypeError('orchestrator: pdfPath must be a string');
  // exportPdf refuses other names too, but only after the whole (paid) run. Refuse here, before any call.
  if (pdfPath && !/\.pdf$/i.test(pdfPath)) throw new RangeError('orchestrator: pdfPath must end in .pdf');
}

// Run one goal through the whole team. See the comment at the top of this file.
export async function runGoal(goal, opts = {}) {
  validate(goal, opts);
  const {
    team, provider, mode = 'smart', maxRounds = 3, concurrency = 6, timeoutMs = 120000,
    cache = true, bus = createBus(), outDir = null, pdfPath = null, log = () => {},
    browser, confirm = null,
  } = opts;
  const policy = createPolicy({ mode, workspace: outDir ? path.resolve(outDir) : undefined }); // RangeError on bad mode
  const t0 = performance.now();

  // Count every real provider call; wrap with the cache for #TASK calls.
  let providerCalls = 0;
  const counted = { ...provider, complete: (req) => { providerCalls += 1; return provider.complete(req); } };
  const cacheObj = cache ? createCache() : null;
  const taskProvider = cacheObj ? cacheObj.wrap(counted) : counted;
  const ask = (p, agent, prompt) => p.complete({
    model: modelFor(provider, agent), system: agent.role + '\n\n' + TEXT_ONLY_RULE, prompt, timeoutMs,
  });
  // The same model as text, for messages, logs and the result.
  const modelLabel = (agent) => modelFor(provider, agent) || provider.kind + ' default';

  const lead = team.agents.find((a) => a.id === 'lead') || team.agents.find((a) => a.tier === 'high') || team.agents[0];
  const integrator = team.agents.find((a) => a.id === 'integrator') || lead;
  const byId = new Map(team.agents.map((a) => [a.id, a]));

  // 1. Start, then let the lead split the goal.
  bus.post({ from: 'system', to: '*', kind: 'system', text: 'run started: ' + goal });
  log('split: asking ' + lead.id + ' (' + modelLabel(lead) + ')');
  let subtasks;
  try {
    const prompt = MARKERS.SPLIT + '\nSplit the goal into 2 to 8 independent subtasks. Reply ONLY with a JSON array of strings.\nGOAL: ' + goal;
    const reply = await ask(counted, lead, prompt);
    subtasks = parseSubtasks(reply.text, goal);
  } catch (err) {
    bus.post({ from: lead.id, to: '*', kind: 'error', text: 'split failed, using the goal as one task: ' + errorText(err) });
    subtasks = [goal.trim()];
  }

  // 2. Route each subtask to an agent and model. (Fallback: the lead does it.)
  let routes;
  try {
    routes = routeTasks(team, subtasks);
  } catch {
    routes = subtasks.map((task) => ({ task, agentId: lead.id, model: lead.model, difficulty: 'high', reason: 'fallback: no other agent' }));
  }
  // Show the model that is really sent, which is not always the one in team.json.
  routes = routes.map((r) => ({ ...r, model: modelLabel(byId.get(r.agentId) || lead) }));
  for (const r of routes) {
    bus.post({ from: lead.id, to: r.agentId, kind: 'task', text: r.task, meta: { model: r.model, difficulty: r.difficulty } });
  }
  log('tasks: ' + routes.map((r) => r.agentId + '/' + r.model).join(', '));

  // 3. Run every subtask in parallel. A failure is recorded, not thrown.
  const results = await runParallel(routes.map((r) => async () => {
    const agent = byId.get(r.agentId) || lead;
    const reply = await ask(taskProvider, agent, MARKERS.TASK + '\n' + r.task + '\nOverall goal: ' + goal);
    return reply.text;
  }), { concurrency, timeoutMs });
  const subtaskResults = routes.map((r, i) => {
    const res = results[i];
    bus.post(res.ok
      ? { from: r.agentId, to: integrator.id, kind: 'result', text: res.value }
      : { from: r.agentId, to: integrator.id, kind: 'error', text: 'task failed: ' + res.error });
    const base = { task: r.task, agentId: r.agentId, model: r.model, difficulty: r.difficulty, ok: res.ok };
    return res.ok ? { ...base, text: res.value } : { ...base, error: res.error };
  });

  // 4. The integrator merges the results into one draft.
  const numbered = subtaskResults
    .map((s, i) => (i + 1) + '. [' + s.agentId + '] ' + s.task + '\n' + (s.ok ? s.text : 'FAILED: ' + s.error))
    .join('\n\n');
  let merged;
  try {
    const reply = await ask(counted, integrator, MARKERS.MERGE + '\nCombine these results into one answer.\nGOAL: ' + goal + '\n\n' + numbered);
    merged = reply.text || numbered;
  } catch (err) {
    bus.post({ from: integrator.id, to: '*', kind: 'error', text: 'merge failed, using the raw results: ' + errorText(err) });
    merged = numbered;
  }
  bus.post({ from: integrator.id, to: '*', kind: 'result', text: merged });

  // 5. Every agent reviews; any rejection means rework and another round.
  log('review: ' + team.agents.length + ' reviewers, up to ' + maxRounds + ' rounds');
  const reviewers = team.agents.map((agent) => ({
    id: agent.id,
    review: async (draft) => {
      const prompt = MARKERS.REVIEW + '\nReply with APPROVE or REJECT: <reason> on the first line.\nGOAL: ' + goal + '\nDRAFT:\n' + draft;
      const reply = await ask(counted, agent, prompt);
      return parseVerdict(reply.text);
    },
  }));
  const rework = async (draft, feedbackList, round) => {
    const lines = feedbackList.map((f) => '- ' + f.reviewer + ': ' + f.feedback).join('\n');
    try {
      const reply = await ask(counted, integrator, MARKERS.REWORK + '\nFix the draft using this feedback.\nGOAL: ' + goal + '\n' + lines + '\nDRAFT:\n' + draft);
      const next = reply.text || draft;
      bus.post({ from: integrator.id, to: '*', kind: 'result', text: next, meta: { reworkOfRound: round } });
      return next;
    } catch (err) {
      bus.post({ from: integrator.id, to: '*', kind: 'error', text: 'rework failed, keeping the old draft: ' + errorText(err) });
      return draft;
    }
  };
  const verdict = await runConsensus({ work: merged, reviewers, rework, maxRounds, bus });
  log('consensus: ' + verdict.reason);

  // 6. Final message.
  bus.post({ from: integrator.id, to: '*', kind: 'final', text: 'Consensus: ' + verdict.reason + '\n\n' + verdict.draft });

  // 7. Save files, each one checked by the autonomy policy first.
  const skipped = [];
  const mayWrite = async (file) => {
    const action = { type: 'write', target: file, op: 'create' };
    const d = policy.decide(action);
    if (d.decision === 'allow') return true;
    if (d.decision === 'ask' && typeof confirm === 'function' && (await confirm(action, d)) === true) return true;
    skipped.push({ file, decision: d.decision, reason: d.reason });
    log('not written (' + d.decision + '): ' + file + ' - ' + d.reason);
    return false;
  };

  let transcriptPath = null;
  if (outDir) {
    const dir = path.resolve(outDir);
    const file = freeFileName(dir, 'transcript-' + stamp(), '.jsonl');
    if (await mayWrite(file)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, bus.toJSONL(), 'utf8');
      transcriptPath = file;
    }
  }

  let pdf = null;
  if (pdfPath) {
    const absPdf = path.resolve(pdfPath);
    const parsed = path.parse(absPdf);
    const htmlSibling = path.join(parsed.dir, parsed.name + '.html'); // exportPdf writes this too
    if ((await mayWrite(absPdf)) && (await mayWrite(htmlSibling))) {
      const pdfOpts = { outPath: absPdf, title: 'Paperclip Pro Team: ' + goal };
      if (browser !== undefined) pdfOpts.browser = browser;
      pdf = await exportPdf(bus.history(), pdfOpts);
    }
  }

  return {
    goal,
    subtasks: subtaskResults,
    consensus: { approved: verdict.approved, rounds: verdict.rounds, reason: verdict.reason },
    final: verdict.draft,
    transcriptPath,
    pdf,
    ms: Math.round(performance.now() - t0),
    stats: { providerCalls, cacheHits: cacheObj ? cacheObj.stats().hits : 0 },
    skipped,
  };
}
