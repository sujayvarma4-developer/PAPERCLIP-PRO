#!/usr/bin/env node
// bench/speed.mjs - measure the speedup, do not claim it (SPEC.md section 15).
//
// Uses the FAKE provider with delayMs as a stand-in for model latency, so the numbers
// show what parallelism and caching do on this machine. Real speedups depend on the
// provider, its rate limits and how parallel the work really is.
//
// Usage: node bench/speed.mjs [--tasks 12] [--dup 0.25] [--delay-ms 200] [--concurrency 6] [--json]
//
// It runs the same task list three ways:
//   (a) sequential, no cache          - one call after another (the baseline)
//   (b) runParallel, no cache         - only parallelism
//   (c) runParallel + createCache     - parallelism plus "identical prompts answered once"
// `parallelMs` and `speedup` in the output are for (c), as the spec asks; (b) is printed
// too so you can see how much comes from each part.
//
// Choice: default --tasks is 12 (same as SPEC.md section 15).
// A "dup" task repeats the previous task's prompt exactly, spread through the list.

import { performance } from 'node:perf_hooks';
import { createProvider } from '../src/providers.mjs';
import { runParallel, createCache } from '../src/scheduler.mjs';

// Read --name value / --name=value flags with numeric defaults.
function readOptions(argv) {
  const opts = { tasks: 12, dup: 0.25, 'delay-ms': 200, concurrency: 6, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { opts.json = true; continue; }
    const m = arg.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (!m || !(m[1] in opts) || m[1] === 'json') throw new Error('bench: unknown argument ' + arg);
    const raw = m[2] !== undefined ? m[2] : argv[++i];
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) throw new Error('bench: --' + m[1] + ' must be a number >= 0');
    opts[m[1]] = n;
  }
  if (!Number.isInteger(opts.tasks) || opts.tasks < 1) throw new Error('bench: --tasks must be an integer >= 1');
  if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1) throw new Error('bench: --concurrency must be an integer >= 1');
  if (opts.dup > 1) throw new Error('bench: --dup must be between 0 and 1');
  return opts;
}

// Build the prompt list. About `dup` of them repeat the previous prompt.
function buildPrompts(count, dup) {
  const prompts = [];
  const dupEvery = dup > 0 ? Math.max(2, Math.round(1 / dup)) : 0;
  for (let i = 0; i < count; i += 1) {
    const isDup = dupEvery > 0 && i > 0 && (i + 1) % dupEvery === 0;
    prompts.push(isDup ? prompts[i - 1] : '#TASK\nbench task ' + i);
  }
  return prompts;
}

const MODEL = 'claude-sonnet-5-5';

async function main() {
  const opts = readOptions(process.argv.slice(2));
  const delayMs = opts['delay-ms'];
  const prompts = buildPrompts(opts.tasks, opts.dup);

  // (a) sequential, no cache
  const seqProvider = createProvider({ kind: 'fake', delayMs });
  let t = performance.now();
  for (const prompt of prompts) await seqProvider.complete({ model: MODEL, prompt });
  const sequentialMs = Math.round(performance.now() - t);

  // (b) parallel, no cache
  const parProvider = createProvider({ kind: 'fake', delayMs });
  t = performance.now();
  const parResults = await runParallel(prompts.map((prompt) => () => parProvider.complete({ model: MODEL, prompt })),
    { concurrency: opts.concurrency });
  const parallelNoCacheMs = Math.round(performance.now() - t);

  // (c) parallel + cache
  const rawProvider = createProvider({ kind: 'fake', delayMs });
  const cache = createCache();
  const cached = cache.wrap(rawProvider);
  t = performance.now();
  const cachedResults = await runParallel(prompts.map((prompt) => () => cached.complete({ model: MODEL, prompt })),
    { concurrency: opts.concurrency });
  const parallelMs = Math.round(performance.now() - t);

  const failed = [...parResults, ...cachedResults].filter((r) => !r.ok).length;
  const round2 = (n) => Math.round(n * 100) / 100;
  const result = {
    tasks: opts.tasks,
    delayMs,
    concurrency: opts.concurrency,
    sequentialMs,
    parallelNoCacheMs,
    parallelMs,
    speedup: round2(sequentialMs / Math.max(1, parallelMs)),
    speedupParallelOnly: round2(sequentialMs / Math.max(1, parallelNoCacheMs)),
    cacheHits: cache.stats().hits,
    providerCalls: { sequential: seqProvider.calls.length, parallel: parProvider.calls.length, parallelCached: rawProvider.calls.length },
    failed,
  };

  if (opts.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    process.stdout.write(JSON.stringify(result) + '\n');
    process.stdout.write('measured speedup: ' + result.speedup + 'x (parallel + cache), '
      + result.speedupParallelOnly + 'x (parallel only), sequential ' + sequentialMs + 'ms vs ' + parallelMs + 'ms\n');
  }
  // The note goes to stderr in --json mode so stdout stays valid JSON.
  (opts.json ? process.stderr : process.stdout).write('note: fake-latency numbers (' + delayMs + 'ms per call) on this machine, not real model speed. '
    + 'The ideal parallel-only factor here is about min(tasks, concurrency) = ' + Math.min(opts.tasks, opts.concurrency) + 'x.\n');
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write('bench: ' + ((err && err.message) || String(err)) + '\n');
  process.exitCode = 1;
});
