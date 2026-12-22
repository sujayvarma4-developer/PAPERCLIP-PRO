// Tests for src/scheduler.mjs (owner: speed).
// No network, no real CLIs, no files: only plain stub tasks and stub providers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runParallel, createCache } from '../src/scheduler.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- runParallel ----------

test('runParallel: empty array gives []', async () => {
  assert.deepEqual(await runParallel([]), []);
});

test('runParallel: bad arguments reject with TypeError / RangeError', async () => {
  await assert.rejects(runParallel('nope'), TypeError);
  await assert.rejects(runParallel(null), TypeError);
  await assert.rejects(runParallel([], { concurrency: 0 }), RangeError);
  await assert.rejects(runParallel([], { concurrency: 1.5 }), RangeError);
  await assert.rejects(runParallel([], { concurrency: '2' }), RangeError);
  await assert.rejects(runParallel([], { timeoutMs: -1 }), RangeError);
  await assert.rejects(runParallel([], { timeoutMs: Infinity }), RangeError);
});

test('runParallel: results come back in input order, not finish order', async () => {
  const delays = [40, 5, 25, 0, 15];
  const tasks = delays.map((d, i) => async () => { await sleep(d); return 'v' + i; });
  const results = await runParallel(tasks, { concurrency: 5 });
  assert.deepEqual(results.map((r) => r.value), ['v0', 'v1', 'v2', 'v3', 'v4']);
  for (const r of results) {
    assert.equal(r.ok, true);
    assert.equal(Number.isInteger(r.ms), true);
    assert.ok(r.ms >= 0);
  }
});

test('runParallel: passes index and an AbortSignal to each task', async () => {
  const seen = [];
  const tasks = [0, 1, 2].map(() => ({ index, signal }) => {
    seen.push(index);
    assert.ok(signal instanceof AbortSignal);
    assert.equal(signal.aborted, false);
    return index * 10;
  });
  const results = await runParallel(tasks, { concurrency: 2 });
  assert.deepEqual(results.map((r) => r.value), [0, 10, 20]);
  assert.deepEqual(seen.sort(), [0, 1, 2]);
});

test('runParallel: never more than `concurrency` tasks at once', async () => {
  let active = 0;
  let peak = 0;
  const tasks = Array.from({ length: 12 }, () => async () => {
    active += 1;
    peak = Math.max(peak, active);
    await sleep(5);
    active -= 1;
    return true;
  });
  const results = await runParallel(tasks, { concurrency: 3 });
  assert.equal(peak, 3);
  assert.equal(results.every((r) => r.ok), true);
});

test('runParallel: a free slot starts the next task at once (no waiting for a batch)', async () => {
  const startedAt = [];
  const endedAt = [];
  const t0 = Date.now();
  // Slot A runs one slow task (600ms); slot B should run the three quick ones meanwhile.
  // We compare against the slow task's OWN end time, not a fixed number of ms,
  // so a busy CPU during the full test suite cannot make this test fail.
  const tasks = [600, 10, 10, 10].map((d, i) => async () => {
    startedAt[i] = Date.now() - t0;
    await sleep(d);
    endedAt[i] = Date.now() - t0;
    return i;
  });
  await runParallel(tasks, { concurrency: 2 });
  assert.ok(
    startedAt[3] < endedAt[0],
    'task 3 started at ' + startedAt[3] + 'ms but the slow task ended at ' + endedAt[0] + 'ms',
  );
});

test('runParallel: running in parallel is really faster than one by one', async () => {
  const tasks = Array.from({ length: 10 }, () => () => sleep(50));
  const t0 = Date.now();
  await runParallel(tasks, { concurrency: 10 });
  const took = Date.now() - t0;
  // One by one would be about 500ms; in parallel it is about 50ms.
  assert.ok(took < 300, 'took ' + took + 'ms');
});

test('runParallel: errors are captured, never thrown', async () => {
  const tasks = [
    () => { throw new Error('sync boom'); },
    async () => { throw new Error('async boom'); },
    () => Promise.reject('plain string'),
    'not a function',
    () => 'fine',
  ];
  const results = await runParallel(tasks, { concurrency: 2 });
  assert.deepEqual(results[0], { ok: false, error: 'sync boom', ms: results[0].ms });
  assert.equal(results[1].error, 'async boom');
  assert.equal(results[2].error, 'plain string');
  assert.equal(results[3].ok, false);
  assert.match(results[3].error, /task 3 is not a function/);
  assert.deepEqual(results[4], { ok: true, value: 'fine', ms: results[4].ms });
});

test('runParallel: timeout marks the task, aborts its signal, and frees the slot', async () => {
  let abortedSignal = null;
  const hung = ({ signal }) => {
    abortedSignal = signal;
    return new Promise(() => {}); // never settles: a stuck model call
  };
  const quick = () => sleep(5).then(() => 'ok');
  const t0 = Date.now();
  // concurrency 1: if the hung task kept its slot, the quick tasks would never run.
  const results = await runParallel([hung, quick, quick], { concurrency: 1, timeoutMs: 50 });
  const took = Date.now() - t0;

  assert.equal(results[0].ok, false);
  assert.equal(results[0].error, 'timeout after 50ms');
  assert.ok(results[0].ms >= 45);
  assert.equal(abortedSignal.aborted, true);
  assert.deepEqual(results.slice(1).map((r) => r.value), ['ok', 'ok']);
  assert.ok(took < 1000, 'took ' + took + 'ms');
});

test('runParallel: a task that finishes after its timeout does not change the result', async () => {
  const late = async () => { await sleep(60); throw new Error('too late'); };
  const results = await runParallel([late], { timeoutMs: 20 });
  await sleep(70); // let the late rejection happen; it must not be unhandled
  assert.equal(results[0].error, 'timeout after 20ms');
});

test('runParallel: a long timeout on quick tasks does not keep timers alive', async () => {
  // If timers were not cleared, this test file would hang for 60s at exit.
  const results = await runParallel([() => 1, () => 2], { timeoutMs: 60000 });
  assert.deepEqual(results.map((r) => r.value), [1, 2]);
});

// ---------- createCache ----------

// A stub provider that answers after `delayMs` and counts its calls.
function stubProvider({ delayMs = 0, fail = () => false } = {}) {
  const provider = {
    name: 'stub',
    kind: 'fake',
    models: ['claude-haiku-5-5'],
    calls: [],
    async complete({ model, system = '', prompt }) {
      provider.calls.push({ model, system, prompt });
      if (delayMs) await sleep(delayMs);
      if (fail({ model, system, prompt })) {
        const err = new Error('stub failed');
        err.code = 'EPROVIDER';
        throw err;
      }
      return { text: 'answer to ' + prompt, ms: delayMs };
    },
  };
  return provider;
}

test('createCache: bad max is a RangeError, bad provider is a TypeError', () => {
  assert.throws(() => createCache({ max: 0 }), RangeError);
  assert.throws(() => createCache({ max: 2.5 }), RangeError);
  assert.throws(() => createCache().wrap({}), TypeError);
  assert.throws(() => createCache().wrap(null), TypeError);
});

test('createCache: key is sha256 hex and treats missing system as empty', () => {
  const cache = createCache();
  const k = cache.key('m', '', 'p');
  assert.match(k, /^[0-9a-f]{64}$/);
  assert.equal(cache.key('m', undefined, 'p'), k);
  assert.equal(cache.key('m', null, 'p'), k);
  assert.notEqual(cache.key('m', 'sys', 'p'), k);
  assert.notEqual(cache.key('m2', '', 'p'), k);
});

test('createCache: wrap keeps name, kind, models and extra fields', () => {
  const provider = stubProvider();
  const wrapped = createCache().wrap(provider);
  assert.equal(wrapped.name, 'stub');
  assert.equal(wrapped.kind, 'fake');
  assert.deepEqual(wrapped.models, ['claude-haiku-5-5']);
  assert.equal(wrapped.calls, provider.calls);
  assert.notEqual(wrapped.complete, provider.complete);
});

test('createCache: a repeated call is answered from the cache', async () => {
  const provider = stubProvider();
  const cache = createCache();
  const wrapped = cache.wrap(provider);
  const req = { model: 'claude-haiku-5-5', system: 's', prompt: 'hello' };

  const first = await wrapped.complete(req);
  assert.deepEqual(first, { text: 'answer to hello', ms: 0, cached: false });
  const second = await wrapped.complete({ ...req });
  assert.deepEqual(second, { text: 'answer to hello', ms: 0, cached: true });

  assert.equal(provider.calls.length, 1);
  assert.deepEqual(cache.stats(), { hits: 1, misses: 1, size: 1 });

  // A different system text is a different call.
  await wrapped.complete({ ...req, system: 'other' });
  assert.equal(provider.calls.length, 2);
});

test('createCache: identical calls in flight share one provider call', async () => {
  const provider = stubProvider({ delayMs: 30 });
  const cache = createCache();
  const wrapped = cache.wrap(provider);
  const req = { model: 'm', prompt: 'same' };

  const answers = await Promise.all([wrapped.complete(req), wrapped.complete(req), wrapped.complete(req)]);
  assert.equal(provider.calls.length, 1);
  assert.deepEqual(answers.map((a) => a.text), ['answer to same', 'answer to same', 'answer to same']);
  assert.deepEqual(answers.map((a) => a.cached), [false, true, true]);
  assert.deepEqual(cache.stats(), { hits: 2, misses: 1, size: 1 });
});

test('createCache: failed calls are not stored, so the next call tries again', async () => {
  let failNext = true;
  const provider = stubProvider({ fail: () => failNext });
  const cache = createCache();
  const wrapped = cache.wrap(provider);

  await assert.rejects(wrapped.complete({ model: 'm', prompt: 'x' }), /stub failed/);
  assert.equal(cache.stats().size, 0);

  failNext = false;
  const ok = await wrapped.complete({ model: 'm', prompt: 'x' });
  assert.equal(ok.cached, false);
  assert.equal(provider.calls.length, 2);
  assert.equal(cache.stats().size, 1);
});

test('createCache: a failure in flight reaches every waiting caller', async () => {
  const provider = stubProvider({ delayMs: 20, fail: () => true });
  const wrapped = createCache().wrap(provider);
  const req = { model: 'm', prompt: 'x' };
  const results = await Promise.allSettled([wrapped.complete(req), wrapped.complete(req)]);
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'rejected']);
  assert.equal(provider.calls.length, 1);
});

test('createCache: LRU drops the least recently used entry past max', () => {
  const cache = createCache({ max: 2 });
  cache.set('a', { text: 'A' });
  cache.set('b', { text: 'B' });
  assert.deepEqual(cache.get('a'), { text: 'A' }); // a is now the newest
  cache.set('c', { text: 'C' }); // b is the oldest, so b goes
  assert.equal(cache.has('a'), true);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('c'), true);
  assert.equal(cache.get('missing'), undefined);
  assert.equal(cache.stats().size, 2);
});

test('createCache: LRU also applies to wrapped calls (a hit refreshes the entry)', async () => {
  const provider = stubProvider();
  const cache = createCache({ max: 2 });
  const wrapped = cache.wrap(provider);
  await wrapped.complete({ model: 'm', prompt: 'a' });
  await wrapped.complete({ model: 'm', prompt: 'b' });
  await wrapped.complete({ model: 'm', prompt: 'a' }); // hit: a becomes newest
  await wrapped.complete({ model: 'm', prompt: 'c' }); // evicts b
  assert.equal(cache.has(cache.key('m', '', 'a')), true);
  assert.equal(cache.has(cache.key('m', '', 'b')), false);
  assert.equal(provider.calls.length, 3);
});

test('createCache: clear() empties entries and resets stats', async () => {
  const provider = stubProvider();
  const cache = createCache();
  const wrapped = cache.wrap(provider);
  await wrapped.complete({ model: 'm', prompt: 'x' });
  await wrapped.complete({ model: 'm', prompt: 'x' });
  cache.clear();
  assert.deepEqual(cache.stats(), { hits: 0, misses: 0, size: 0 });
  await wrapped.complete({ model: 'm', prompt: 'x' });
  assert.equal(provider.calls.length, 2);
});

test('createCache: works together with runParallel (cache + parallel = fewer calls)', async () => {
  const provider = stubProvider({ delayMs: 20 });
  const cache = createCache();
  const wrapped = cache.wrap(provider);
  const prompts = ['a', 'b', 'a', 'c', 'b', 'a'];
  const results = await runParallel(
    prompts.map((p) => () => wrapped.complete({ model: 'm', prompt: p })),
    { concurrency: 6 },
  );
  assert.equal(results.every((r) => r.ok), true);
  assert.deepEqual(results.map((r) => r.value.text), prompts.map((p) => 'answer to ' + p));
  assert.equal(provider.calls.length, 3);
  assert.deepEqual(cache.stats(), { hits: 3, misses: 3, size: 3 });
});
