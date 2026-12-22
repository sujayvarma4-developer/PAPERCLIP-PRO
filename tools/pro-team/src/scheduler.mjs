// scheduler.mjs (owner: speed)
//
// Two speed tools for the team, built from Node built-ins only:
//   1. runParallel: run many async tasks at once, with a concurrency limit and
//      an optional per-task timeout. It never throws for a failing task; every
//      task gets a result object, in the same order as the input.
//   2. createCache: remember provider answers so an identical call (same model,
//      system text and prompt) is answered once, and identical calls that are
//      still running share one promise instead of starting a second call.
//
// Choices made where SPEC.md section 7 is silent (simplest reading):
//   - timeoutMs must be a finite number >= 0 (0 means "no timeout"), else RangeError.
//   - An entry of `tasks` that is not a function gives { ok: false, error } for that
//     entry only; the other tasks still run.
//   - When a task times out, its slot is freed at once, so one hung task can never
//     block the queue (no deadlock). The task's signal is aborted so it can stop;
//     if it settles later, that late value or error is ignored.
//   - createCache: max must be an integer >= 1, else RangeError. get(k) counts as
//     "use" for LRU (the entry moves to the newest end). has(k) does not.
//   - wrap(provider) copies the provider's own fields (so the fake provider's
//     `calls` array is still reachable) and replaces only complete().
//   - clear() also forgets calls in flight; a call that finishes after clear()
//     still answers its caller but is not stored.

import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';

// Milliseconds since `start`, rounded to a whole number.
function elapsed(start) {
  return Math.round(performance.now() - start);
}

// Turn anything that was thrown into a readable message.
function errorText(err) {
  if (err && typeof err.message === 'string' && err.message) return err.message;
  return String(err);
}

// Run one task. Resolves (never rejects) to { ok, value | error, ms }.
function runOne(task, index, timeoutMs) {
  const start = performance.now();
  const controller = new AbortController();

  return new Promise((resolve) => {
    let done = false;
    let timer = null;

    // Settle exactly once, and always clear the timer so the process can exit.
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve({ ...result, ms: elapsed(start) });
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        const message = 'timeout after ' + timeoutMs + 'ms';
        controller.abort(new Error(message));
        finish({ ok: false, error: message });
      }, timeoutMs);
    }

    if (typeof task !== 'function') {
      finish({ ok: false, error: 'scheduler: task ' + index + ' is not a function' });
      return;
    }

    let outcome;
    try {
      // A task may return a plain value or a Promise; Promise.resolve handles both.
      outcome = Promise.resolve(task({ index, signal: controller.signal }));
    } catch (err) {
      finish({ ok: false, error: errorText(err) });
      return;
    }
    outcome.then(
      (value) => finish({ ok: true, value }),
      (err) => finish({ ok: false, error: errorText(err) }),
    );
  });
}

// Run `tasks` (an array of functions) with at most `concurrency` running at once.
// Each task is called as task({ index, signal }). Resolves to one result per task,
// in input order: { ok: true, value, ms } or { ok: false, error: string, ms }.
export async function runParallel(tasks, { concurrency = 6, timeoutMs = 0 } = {}) {
  if (!Array.isArray(tasks)) {
    throw new TypeError('scheduler: tasks must be an array of functions');
  }
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('scheduler: concurrency must be an integer >= 1');
  }
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError('scheduler: timeoutMs must be a number >= 0 (0 = no timeout)');
  }
  if (tasks.length === 0) return [];

  const results = new Array(tasks.length);
  let next = 0; // index of the next task to start

  // A worker keeps taking the next task until none are left. Running
  // `concurrency` workers means at most that many tasks run at the same time,
  // and a new task starts as soon as any worker becomes free.
  async function worker() {
    while (next < tasks.length) {
      const index = next;
      next += 1;
      results[index] = await runOne(tasks[index], index, timeoutMs);
    }
  }

  const workerCount = Math.min(concurrency, tasks.length);
  const workers = [];
  for (let i = 0; i < workerCount; i += 1) workers.push(worker());
  await Promise.all(workers);
  return results;
}

// Create a memo cache for provider calls, with LRU eviction past `max` entries.
export function createCache({ max = 500 } = {}) {
  if (!Number.isInteger(max) || max < 1) {
    throw new RangeError('scheduler: cache max must be an integer >= 1');
  }

  const entries = new Map(); // key -> stored value; Map order = oldest first
  const inFlight = new Map(); // key -> Promise of the provider's answer
  let hits = 0;
  let misses = 0;
  let generation = 0; // bumped by clear() so late answers are not stored

  // Same inputs always give the same key: sha256 of the JSON array.
  function key(model, system, prompt) {
    return createHash('sha256')
      .update(JSON.stringify([model, system || '', prompt]))
      .digest('hex');
  }

  // Read a value and mark it as recently used.
  function get(k) {
    if (!entries.has(k)) return undefined;
    const value = entries.get(k);
    entries.delete(k);
    entries.set(k, value);
    return value;
  }

  // Store a value; drop the oldest entries if we are over `max`.
  function set(k, v) {
    entries.delete(k);
    entries.set(k, v);
    while (entries.size > max) {
      const oldest = entries.keys().next().value;
      entries.delete(oldest);
    }
  }

  function has(k) {
    return entries.has(k);
  }

  // Return a provider-like object whose complete() uses this cache.
  function wrap(provider) {
    if (!provider || typeof provider.complete !== 'function') {
      throw new TypeError('scheduler: wrap needs a provider with a complete() function');
    }

    async function complete(req = {}) {
      const k = key(req.model, req.system, req.prompt);

      // 1. Already answered: no provider call at all.
      if (entries.has(k)) {
        hits += 1;
        return { text: get(k).text, ms: 0, cached: true };
      }

      // 2. Same call is running right now: wait for it instead of calling again.
      if (inFlight.has(k)) {
        hits += 1;
        const shared = await inFlight.get(k);
        return { text: shared.text, ms: 0, cached: true };
      }

      // 3. New call. Failed calls are not stored, so the next try calls again.
      misses += 1;
      const myGeneration = generation;
      const call = Promise.resolve().then(() => provider.complete(req));
      inFlight.set(k, call);
      try {
        const answer = await call;
        if (generation === myGeneration) set(k, { text: answer.text });
        return { text: answer.text, ms: answer.ms, cached: false };
      } finally {
        if (inFlight.get(k) === call) inFlight.delete(k);
      }
    }

    return { ...provider, name: provider.name, kind: provider.kind, models: provider.models, complete };
  }

  function stats() {
    return { hits, misses, size: entries.size };
  }

  function clear() {
    entries.clear();
    inFlight.clear();
    hits = 0;
    misses = 0;
    generation += 1;
  }

  return { key, get, set, has, wrap, stats, clear };
}
