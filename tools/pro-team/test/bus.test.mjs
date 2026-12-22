// Tests for src/bus.mjs (owner: speed).
// No network, no real CLIs. One test writes a JSONL file into a fresh temp dir.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MESSAGE_KINDS, createBus, parseJSONL } from '../src/bus.mjs';

// A clock that ticks one second per call, so timestamps are predictable.
function fixedClock(start = Date.UTC(2026, 0, 2, 3, 4, 5)) {
  let t = start;
  return () => {
    const d = new Date(t);
    t += 1000;
    return d;
  };
}

test('MESSAGE_KINDS is the exact frozen list from the spec', () => {
  assert.deepEqual([...MESSAGE_KINDS],
    ['system', 'task', 'result', 'review', 'approve', 'reject', 'rework', 'final', 'error']);
  assert.equal(Object.isFrozen(MESSAGE_KINDS), true);
});

test('post: stores frozen messages with ids 1, 2, 3 and ISO timestamps', () => {
  const bus = createBus({ now: fixedClock() });
  const a = bus.post({ from: 'lead', to: 'router', kind: 'task', text: 'route this' });
  const b = bus.post({ from: 'router', to: '*', kind: 'result', text: 'done', meta: { model: 'claude-sonnet-5-5' } });

  assert.deepEqual(a, { id: 1, ts: '2026-01-02T03:04:05.000Z', from: 'lead', to: 'router', kind: 'task', text: 'route this' });
  assert.equal('meta' in a, false);
  assert.equal(b.id, 2);
  assert.equal(b.ts, '2026-01-02T03:04:06.000Z');
  assert.deepEqual(b.meta, { model: 'claude-sonnet-5-5' });
  assert.equal(Object.isFrozen(a), true);
  assert.equal(Object.isFrozen(b.meta), true);
  assert.equal(bus.size, 2);
});

test('post: the caller changing meta later does not change history', () => {
  const bus = createBus();
  const meta = { votes: ['a'] };
  bus.post({ from: 'x', to: 'y', kind: 'review', text: 't', meta });
  meta.votes.push('b');
  assert.deepEqual(bus.history()[0].meta, { votes: ['a'] });
});

test('post: meta null or undefined means no meta field', () => {
  const bus = createBus();
  const m = bus.post({ from: 'x', to: 'y', kind: 'system', text: '', meta: null });
  assert.equal('meta' in m, false);
});

test('post: bad input throws TypeError / RangeError and stores nothing', () => {
  const bus = createBus();
  const good = { from: 'a', to: 'b', kind: 'task', text: 't' };
  assert.throws(() => bus.post({ ...good, from: '' }), TypeError);
  assert.throws(() => bus.post({ ...good, to: 5 }), TypeError);
  assert.throws(() => bus.post({ ...good, kind: undefined }), TypeError);
  assert.throws(() => bus.post({ ...good, kind: 'shout' }), RangeError);
  assert.throws(() => bus.post({ ...good, text: 42 }), TypeError);
  assert.throws(() => bus.post({ ...good, meta: [1, 2] }), TypeError);
  assert.throws(() => bus.post({ ...good, meta: new Date() }), TypeError);
  const circular = {};
  circular.self = circular;
  assert.throws(() => bus.post({ ...good, meta: circular }), TypeError);
  assert.throws(() => bus.post(), TypeError);
  assert.equal(bus.size, 0);
  assert.throws(() => createBus({ now: 'later' }), TypeError);
});

test('history: returns a copy and filters by from / to / kind', () => {
  const bus = createBus();
  bus.post({ from: 'lead', to: 'router', kind: 'task', text: '1' });
  bus.post({ from: 'safety', to: 'integrator', kind: 'reject', text: '2' });
  bus.post({ from: 'docs', to: 'integrator', kind: 'approve', text: '3' });
  bus.post({ from: 'integrator', to: '*', kind: 'rework', text: '4' });

  const all = bus.history();
  assert.equal(all.length, 4);
  all.pop();
  assert.equal(bus.size, 4, 'changing the copy must not change the bus');

  assert.deepEqual(bus.history({ to: 'integrator' }).map((m) => m.text), ['2', '3']);
  assert.deepEqual(bus.history({ kind: 'reject' }).map((m) => m.from), ['safety']);
  assert.deepEqual(bus.history({ from: 'docs', kind: 'approve' }).map((m) => m.id), [3]);
  assert.deepEqual(bus.history({ from: 'nobody' }), []);
  assert.equal(bus.history(null).length, 4);
});

test('subscribe: called after each post; unsubscribe stops it', () => {
  const bus = createBus();
  const seen = [];
  const stop = bus.subscribe((m) => seen.push(m.id));
  bus.post({ from: 'a', to: 'b', kind: 'task', text: 'x' });
  bus.post({ from: 'a', to: 'b', kind: 'task', text: 'y' });
  stop();
  stop(); // calling it twice is harmless
  bus.post({ from: 'a', to: 'b', kind: 'task', text: 'z' });
  assert.deepEqual(seen, [1, 2]);
  assert.throws(() => bus.subscribe('nope'), TypeError);
});

test('subscribe: a throwing or rejecting subscriber does not break post or others', async () => {
  const bus = createBus();
  const seen = [];
  bus.subscribe(() => { throw new Error('bad listener'); });
  bus.subscribe(async () => { throw new Error('bad async listener'); });
  bus.subscribe((m) => seen.push(m.text));
  const m = bus.post({ from: 'a', to: 'b', kind: 'error', text: 'still works' });
  assert.equal(m.id, 1);
  assert.deepEqual(seen, ['still works']);
  await new Promise((resolve) => setImmediate(resolve)); // no unhandled rejection
});

test('subscribe: a subscriber that always posts back is stopped, not infinite', () => {
  const bus = createBus();
  bus.subscribe((m) => bus.post({ from: 'echo', to: m.from, kind: 'result', text: 'echo' }));
  bus.post({ from: 'a', to: 'echo', kind: 'task', text: 'start' });
  // The first post plus a bounded chain of echoes; the loop ended by itself.
  assert.ok(bus.size > 1 && bus.size <= 40, 'size was ' + bus.size);
});

test('toJSONL and parseJSONL round-trip, including a temp file on disk', () => {
  const bus = createBus({ now: fixedClock() });
  assert.equal(bus.toJSONL(), '');
  bus.post({ from: 'lead', to: '*', kind: 'system', text: 'line one\nline "two"' });
  bus.post({ from: 'pdf', to: 'lead', kind: 'final', text: 'done', meta: { pages: 2 } });

  const jsonl = bus.toJSONL();
  assert.equal(jsonl.split('\n').length, 3); // two lines, each ending with '\n'
  assert.ok(jsonl.endsWith('\n'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-team-'));
  try {
    const file = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(file, jsonl, 'utf8');
    const back = parseJSONL(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(back, bus.history());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseJSONL: skips blank lines, accepts CRLF, reports the bad line number', () => {
  assert.deepEqual(parseJSONL(''), []);
  assert.deepEqual(parseJSONL('{"a":1}\r\n\r\n  \n{"b":2}\n'), [{ a: 1 }, { b: 2 }]);
  assert.throws(() => parseJSONL('{"a":1}\n\n{oops}\n'), /bus: bad JSONL at line 3/);
  assert.throws(() => parseJSONL('{"a":1}\n[1,2]\n'), /bus: bad JSONL at line 2/);
  assert.throws(() => parseJSONL('42'), /bus: bad JSONL at line 1/);
  assert.throws(() => parseJSONL(null), TypeError);
});
