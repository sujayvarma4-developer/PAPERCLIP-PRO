// Tests for src/consensus.mjs. No network, no real CLIs, no file writes.
// Reviewers are small stubs; one test uses the fake provider and the real bus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVerdict, runConsensus } from '../src/consensus.mjs';
import { createBus } from '../src/bus.mjs';
import { createProvider } from '../src/providers.mjs';

// A reviewer that always gives the same vote.
function fixedReviewer(id, approve, feedback = '') {
  return { id, review: async () => ({ approve, feedback }) };
}

// A reviewer that approves only once the draft contains `needle`.
function needsReviewer(id, needle) {
  return {
    id,
    review: async (draft) =>
      draft.includes(needle) ? { approve: true, feedback: '' } : { approve: false, feedback: 'add ' + needle },
  };
}

// A rework function that appends each rejecting reviewer's wish to the draft
// and records every call so tests can check what it received.
function appendingRework(calls = []) {
  const fn = async (draft, feedbackList, round) => {
    calls.push({ draft, feedbackList, round });
    return draft + ' ' + feedbackList.map((f) => f.feedback.replace(/^add /, '')).join(' ');
  };
  fn.calls = calls;
  return fn;
}

// A tiny bus stub that just records posted messages.
function recordingBus() {
  const posts = [];
  return { posts, post: (msg) => posts.push(msg) };
}

// ---------- parseVerdict ----------

test('parseVerdict: APPROVE with and without feedback', () => {
  assert.deepEqual(parseVerdict('APPROVE'), { approve: true, feedback: '' });
  assert.deepEqual(parseVerdict('  approve: looks good  '), { approve: true, feedback: 'looks good' });
  assert.deepEqual(parseVerdict('\n\nAPPROVED - nice work\nsecond line'), {
    approve: true,
    feedback: 'nice work\nsecond line',
  });
});

test('parseVerdict: REJECT takes the reason and all following lines', () => {
  assert.deepEqual(parseVerdict('REJECT: missing tests\nalso no docs'), {
    approve: false,
    feedback: 'missing tests\nalso no docs',
  });
  assert.deepEqual(parseVerdict('reject'), { approve: false, feedback: 'no reason given' });
  assert.deepEqual(parseVerdict('REJECT:   '), { approve: false, feedback: 'no reason given' });
  assert.deepEqual(parseVerdict('REJECTED: too slow'), { approve: false, feedback: 'too slow' });
});

test('parseVerdict: Markdown bold around the word still works', () => {
  assert.deepEqual(parseVerdict('**APPROVE**'), { approve: true, feedback: '' });
  assert.deepEqual(parseVerdict('**REJECT**: unsafe'), { approve: false, feedback: 'unsafe' });
});

test('parseVerdict: unclear or non-string input is a rejection', () => {
  const maybe = parseVerdict('I think this is fine');
  assert.equal(maybe.approve, false);
  assert.equal(maybe.feedback, 'unclear verdict: I think this is fine');

  // "approve" not at the start of the first line does not count.
  assert.equal(parseVerdict('I do not APPROVE').approve, false);
  assert.equal(parseVerdict('').approve, false);
  assert.equal(parseVerdict('   \n  ').approve, false);
  assert.equal(parseVerdict(undefined).approve, false);
  assert.equal(parseVerdict(null).feedback, 'unclear verdict: <null>');
  assert.equal(parseVerdict(42).feedback, 'unclear verdict: <number>');

  // Long unclear text is cut to 120 characters.
  const long = parseVerdict('x'.repeat(500));
  assert.equal(long.feedback, 'unclear verdict: ' + 'x'.repeat(120));
});

// ---------- runConsensus: happy paths ----------

test('all approve in round 1: no rework, approved', async () => {
  const rework = appendingRework();
  const result = await runConsensus({
    work: 'draft v1',
    reviewers: [fixedReviewer('a', true), fixedReviewer('b', true), fixedReviewer('c', true)],
    rework,
  });
  assert.equal(result.approved, true);
  assert.equal(result.rounds, 1);
  assert.equal(result.draft, 'draft v1');
  assert.equal(result.reason, 'unanimous approval in round 1');
  assert.equal(result.history.length, 1);
  assert.equal(result.history[0].votes.length, 3);
  assert.equal(rework.calls.length, 0);
});

test('one rejection triggers rework, then all approve in round 2', async () => {
  const rework = appendingRework();
  const result = await runConsensus({
    work: 'plan',
    reviewers: [fixedReviewer('lead', true), needsReviewer('safety', 'tests'), fixedReviewer('docs', true)],
    rework,
  });
  assert.equal(result.approved, true);
  assert.equal(result.rounds, 2);
  assert.equal(result.draft, 'plan tests');
  assert.equal(result.reason, 'unanimous approval in round 2');
  // rework got only the rejecting reviewer's feedback, and the failed round number.
  assert.equal(rework.calls.length, 1);
  assert.deepEqual(rework.calls[0], {
    draft: 'plan',
    feedbackList: [{ reviewer: 'safety', feedback: 'add tests' }],
    round: 1,
  });
  // history keeps the draft each round saw.
  assert.deepEqual(result.history.map((h) => h.draft), ['plan', 'plan tests']);
});

test('several reviewers reject for different reasons; rework continues until all approve', async () => {
  // Each rework only fixes the FIRST complaint, so it takes several rounds.
  const rework = async (draft, feedbackList) => draft + ' ' + feedbackList[0].feedback.replace(/^add /, '');
  const result = await runConsensus({
    work: 'v',
    reviewers: [needsReviewer('a', 'alpha'), needsReviewer('b', 'beta'), needsReviewer('c', 'gamma')],
    rework,
    maxRounds: 5,
  });
  assert.equal(result.approved, true);
  assert.equal(result.rounds, 4);
  assert.equal(result.draft, 'v alpha beta gamma');
  // Rounds 1..3 each had at least one rejection; round 4 is unanimous.
  for (const h of result.history.slice(0, 3)) {
    assert.ok(h.votes.some((v) => !v.approve));
  }
  assert.ok(result.history[3].votes.every((v) => v.approve));
});

test('reviewers receive the current draft and the round number', async () => {
  const seen = [];
  const reviewer = {
    id: 'r',
    review: async (draft, round) => {
      seen.push([draft, round]);
      return { approve: round === 3, feedback: 'again' };
    },
  };
  let n = 0;
  const result = await runConsensus({
    work: 'd0',
    reviewers: [reviewer],
    rework: async () => 'd' + ++n,
    maxRounds: 3,
  });
  assert.equal(result.approved, true);
  assert.deepEqual(seen, [['d0', 1], ['d1', 2], ['d2', 3]]);
});

// ---------- runConsensus: the round cap ----------

test('a reviewer who never approves stops exactly at maxRounds', async () => {
  const rework = appendingRework();
  const result = await runConsensus({
    work: 'w',
    reviewers: [fixedReviewer('lead', true), fixedReviewer('safety', false, 'no'), fixedReviewer('docs', false, 'no')],
    rework,
    maxRounds: 3,
  });
  assert.equal(result.approved, false);
  assert.equal(result.rounds, 3);
  assert.equal(result.history.length, 3);
  // rework runs between rounds only, never after the last round.
  assert.equal(rework.calls.length, 2);
  assert.equal(
    result.reason,
    'stopped after maxRounds=3 without unanimous approval; still rejected by: safety, docs',
  );
});

test('maxRounds defaults to 3', async () => {
  const result = await runConsensus({ work: 'w', reviewers: [fixedReviewer('x', false)], rework: async (d) => d });
  assert.equal(result.rounds, 3);
  assert.equal(result.approved, false);
});

test('maxRounds = 1 means one review and no rework at all', async () => {
  let reworked = false;
  const result = await runConsensus({
    work: 'w',
    reviewers: [fixedReviewer('x', false, 'bad')],
    rework: async () => {
      reworked = true;
      return 'w2';
    },
    maxRounds: 1,
  });
  assert.equal(result.approved, false);
  assert.equal(result.rounds, 1);
  assert.equal(result.draft, 'w');
  assert.equal(reworked, false);
});

test('maxRounds = 20 is allowed and is the hard ceiling', async () => {
  let reviews = 0;
  const result = await runConsensus({
    work: 'w',
    reviewers: [{ id: 'never', review: async () => (reviews++, { approve: false, feedback: 'no' }) }],
    rework: async (d) => d,
    maxRounds: 20,
  });
  assert.equal(result.rounds, 20);
  assert.equal(reviews, 20);
  assert.equal(result.approved, false);
});

test('the reason names only reviewers who still reject in the LAST round', async () => {
  // 'b' is fixed after round 1; 'c' never approves.
  const result = await runConsensus({
    work: 'w',
    reviewers: [fixedReviewer('a', true), needsReviewer('b', 'fix'), fixedReviewer('c', false, 'never')],
    rework: async (d) => d + ' fix',
    maxRounds: 2,
  });
  assert.equal(result.approved, false);
  assert.match(result.reason, /still rejected by: c$/);
});

// ---------- runConsensus: safe-by-default votes ----------

test('a reviewer that throws counts as a rejection with the error message', async () => {
  const result = await runConsensus({
    work: 'w',
    reviewers: [
      fixedReviewer('ok', true),
      { id: 'boom', review: async () => { throw new Error('model down'); } },
      { id: 'sync-boom', review: () => { throw new Error('sync fail'); } },
    ],
    rework: async (d) => d,
    maxRounds: 1,
  });
  assert.equal(result.approved, false);
  const votes = result.history[0].votes;
  assert.deepEqual(votes[1], { reviewer: 'boom', approve: false, feedback: 'review error: model down' });
  assert.deepEqual(votes[2], { reviewer: 'sync-boom', approve: false, feedback: 'review error: sync fail' });
  assert.match(result.reason, /still rejected by: boom, sync-boom$/);
});

test('a result without a boolean approve is a rejection (no truthy shortcuts)', async () => {
  const weird = [undefined, null, {}, { approve: 'yes' }, { approve: 1 }, 'APPROVE'];
  for (const value of weird) {
    const result = await runConsensus({
      work: 'w',
      reviewers: [{ id: 'weird', review: async () => value }],
      rework: async (d) => d,
      maxRounds: 1,
    });
    assert.equal(result.approved, false, 'should reject for ' + JSON.stringify(value));
    assert.match(result.history[0].votes[0].feedback, /^invalid review result/);
  }
});

test('reviewers run in parallel within a round', async () => {
  // Each reviewer waits for all others to start; this would deadlock if run one by one.
  const count = 5;
  let started = 0;
  let releaseAll;
  const allStarted = new Promise((resolve) => (releaseAll = resolve));
  const reviewers = Array.from({ length: count }, (_, i) => ({
    id: 'r' + i,
    review: async () => {
      started += 1;
      if (started === count) releaseAll();
      await allStarted;
      return { approve: true, feedback: '' };
    },
  }));
  let timer;
  const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('not parallel')), 1000)));
  try {
    const result = await Promise.race([runConsensus({ work: 'w', reviewers, rework: async (d) => d }), timeout]);
    assert.equal(result.approved, true);
  } finally {
    clearTimeout(timer); // do not keep the test process waiting
  }
});

test('votes keep reviewer order even when reviewers finish in a different order', async () => {
  const slow = { id: 'slow', review: () => new Promise((r) => setTimeout(() => r({ approve: true, feedback: '' }), 20)) };
  const fast = fixedReviewer('fast', true);
  const result = await runConsensus({ work: 'w', reviewers: [slow, fast], rework: async (d) => d });
  assert.deepEqual(result.history[0].votes.map((v) => v.reviewer), ['slow', 'fast']);
});

// ---------- runConsensus: errors ----------

test('if rework throws, the error propagates', async () => {
  await assert.rejects(
    runConsensus({
      work: 'w',
      reviewers: [fixedReviewer('x', false)],
      rework: async () => { throw new Error('rework failed'); },
    }),
    /rework failed/,
  );
});

test('rework that returns a non-string is a TypeError', async () => {
  await assert.rejects(
    runConsensus({ work: 'w', reviewers: [fixedReviewer('x', false)], rework: async () => 42 }),
    (err) => err instanceof TypeError && /rework must return a string/.test(err.message),
  );
});

test('bad arguments throw TypeError or RangeError with the module name', async () => {
  const good = { work: 'w', reviewers: [fixedReviewer('a', true)], rework: async (d) => d };
  const typeCases = [
    { ...good, reviewers: [] },
    { ...good, reviewers: 'a' },
    { ...good, reviewers: undefined },
    { ...good, reviewers: [{ id: '', review: async () => ({}) }] },
    { ...good, reviewers: [{ id: 'a' }] },
    { ...good, reviewers: [null] },
    { ...good, work: 5 },
    { ...good, rework: 'nope' },
    { ...good, bus: {} },
  ];
  for (const args of typeCases) {
    await assert.rejects(runConsensus(args), (err) => err instanceof TypeError && err.message.startsWith('consensus: '));
  }
  for (const maxRounds of [0, 21, -1, 1.5, NaN, '3', Infinity]) {
    await assert.rejects(
      runConsensus({ ...good, maxRounds }),
      (err) => err instanceof RangeError && err.message.startsWith('consensus: '),
      'maxRounds ' + String(maxRounds),
    );
  }
  // Called with no object at all.
  await assert.rejects(runConsensus(), TypeError);
});

// ---------- runConsensus: bus messages ----------

test('bus gets one vote per reviewer per round and one rework per rework', async () => {
  const bus = recordingBus();
  await runConsensus({
    work: 'w',
    reviewers: [fixedReviewer('lead', true), needsReviewer('safety', 'fix')],
    rework: async (d) => d + ' fix',
    maxRounds: 3,
    bus,
  });
  const summary = bus.posts.map((m) => [m.kind, m.from, m.to]);
  assert.deepEqual(summary, [
    ['approve', 'lead', 'integrator'],
    ['reject', 'safety', 'integrator'],
    ['rework', 'integrator', '*'],
    ['approve', 'lead', 'integrator'],
    ['approve', 'safety', 'integrator'],
  ]);
  assert.equal(bus.posts[0].text, 'approved'); // empty approve feedback -> 'approved'
  assert.equal(bus.posts[1].text, 'add fix');
  assert.match(bus.posts[2].text, /safety: add fix/);
  for (const m of bus.posts) assert.equal(typeof m.text, 'string');
});

test('no rework message after the last round', async () => {
  const bus = recordingBus();
  await runConsensus({ work: 'w', reviewers: [fixedReviewer('x', false, 'no')], rework: async (d) => d, maxRounds: 2, bus });
  assert.equal(bus.posts.filter((m) => m.kind === 'rework').length, 1);
  assert.equal(bus.posts.filter((m) => m.kind === 'reject').length, 2);
});

test('works with the real bus and the fake provider (all 10 style reviewers approve)', async () => {
  const bus = createBus();
  const provider = createProvider({ kind: 'fake' });
  const ids = ['lead', 'speed', 'consensus', 'safety', 'integrator', 'router', 'providers', 'subs', 'pdf', 'docs'];
  const reviewers = ids.map((id) => ({
    id,
    review: async (draft) => {
      const { text } = await provider.complete({
        model: 'claude-haiku-5-5',
        system: 'reviewer ' + id,
        prompt: '#REVIEW\nReply with APPROVE or REJECT: <reason> on the first line.\nDRAFT:\n' + draft,
        timeoutMs: 1000,
      });
      return parseVerdict(text);
    },
  }));
  const result = await runConsensus({ work: 'merged answer', reviewers, rework: async (d) => d, bus });
  assert.equal(result.approved, true);
  assert.equal(result.rounds, 1);
  assert.equal(bus.history({ kind: 'approve' }).length, 10);
  assert.equal(provider.calls.length, 10);
});

test('real bus with a fake provider that rejects once, then approves after rework', async () => {
  const bus = createBus();
  // The 'safety' reviewer rejects any draft that does not mention "tests".
  const provider = createProvider({
    kind: 'fake',
    replies: ({ prompt, system }) =>
      system === 'safety' && !prompt.includes('tests') ? 'REJECT: please add tests' : 'APPROVE',
  });
  const reviewers = ['lead', 'safety', 'docs'].map((id) => ({
    id,
    review: async (draft) => parseVerdict((await provider.complete({ model: 'm', system: id, prompt: '#REVIEW\n' + draft })).text),
  }));
  const result = await runConsensus({
    work: 'draft',
    reviewers,
    rework: async (d, feedback) => d + ' with tests (' + feedback.map((f) => f.reviewer).join(',') + ')',
    bus,
  });
  assert.equal(result.approved, true);
  assert.equal(result.rounds, 2);
  assert.equal(result.draft, 'draft with tests (safety)');
  assert.equal(bus.history({ kind: 'reject' }).length, 1);
  assert.equal(bus.history({ kind: 'rework' }).length, 1);
  assert.equal(bus.history({ kind: 'approve' }).length, 5);
});

test('a conditional approval counts as a rejection', () => {
  const conditional = [
    'APPROVE only if X is fixed', '**APPROVE** once tests pass', 'APPROVED: provided that Y', 'approve - if Z',
    'APPROVE \u2014 only if X', 'APPROVE \u2013 once Y', 'APPROVE (only if X)', 'APPROVE, but only if X',
    'APPROVE - but only if X', 'APPROVE when X is fixed', 'APPROVE when Y is fixed', 'APPROVE subject to X',
    'APPROVE as long as X', 'APPROVE pending X', 'APPROVE with changes: fix X', 'APPROVE with conditions: X',
    'Approve conditionally on X', 'APPROVE on condition that X', 'APPROVE NOT', 'APPROVE: not yet',
  ];
  for (const t of conditional) {
    const v = parseVerdict(t);
    assert.equal(v.approve, false, t);
    assert.match(v.feedback, /^conditional approval: [A-Za-z]/, t); // no leading ',' or '-'
  }
  assert.equal(parseVerdict('APPROVE, but only if X').feedback, 'conditional approval: but only if X');
  const plain = [
    'APPROVE', 'APPROVED: ok', 'APPROVE - it works, even if short', '**APPROVE** minor note only',
    '**APPROVE**', '__APPROVE__', 'APPROVED.', 'APPROVE: looks good', 'APPROVE - looks good', 'APPROVE - nothing to fix',
    'APPROVE: the only issue is style', 'APPROVE, but consider a table', 'APPROVE \u2014 clear and correct',
    'APPROVE: not perfect, but fine',
  ];
  for (const t of plain) {
    assert.equal(parseVerdict(t).approve, true, t);
  }
});

test('parseVerdict: the verdict word must be whole, and APPROVE with REJECT or "?" is unclear', () => {
  for (const t of ['APPROVE or REJECT', 'APPROVE or REJECT: REJECT bad', 'APPROVE? No.', 'APPROVEMENT', 'REJECTION']) {
    const v = parseVerdict(t);
    assert.equal(v.approve, false, t);
    assert.match(v.feedback, /^unclear verdict: /, t);
  }
  assert.deepEqual(parseVerdict('REJECTED: too slow'), { approve: false, feedback: 'too slow' });
});
