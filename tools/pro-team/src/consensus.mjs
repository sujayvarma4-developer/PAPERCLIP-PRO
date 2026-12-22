// consensus.mjs - unanimous review with a rework loop (owner: consensus).
//
// Idea in one sentence: every reviewer looks at the draft; if ALL of them
// approve we are done, otherwise the draft is reworked using the rejecting
// reviewers' feedback and reviewed again, at most `maxRounds` times.
//
// Safety by default: anything that is not a clear "yes" counts as "no".
// That includes a reviewer that throws, a reviewer that returns something
// without a boolean `approve`, and a verdict line we cannot understand.
//
// Choices where SPEC.md section 9 left room (simplest reading, written down):
// 1. parseVerdict ignores leading Markdown decoration on the first line
//    (`*`, `_`, `` ` ``, `#`, `>`), so "**APPROVE**" works like "APPROVE".
//    Models often add bold text; this does not make anything unclear pass.
// 2. The whole first word is the verdict word: "APPROVED: ok" and
//    "REJECTED: bad" give feedback "ok" and "bad" (not "D: ok").
// 3. For a non-string input the "first 120 chars" part is "<type>",
//    for example "unclear verdict: <undefined>".
// 4. `work` must be a string, `rework` must be a function, and `bus` must be
//    null or an object with a `post` function; otherwise TypeError.
//    `rework` must return a string; otherwise TypeError (it propagates).
// 5. maxRounds that is not an integer in 1..20 (including '3' as a string)
//    is a RangeError, because the spec says "integer 1..20 else RangeError".
// 6. Votes are posted to the bus in reviewer order (not finish order), so
//    transcripts are the same on every run.
// 7. A conditional yes on the first line ("APPROVE only if X", "APPROVE (once Y is fixed)",
//    "APPROVE, but only if X", "APPROVE subject to X", "APPROVE with changes: X")
//    is a rejection, because the condition is not met yet. The verdict word must be a
//    whole word ("APPROVEMENT" is unclear), and "APPROVE?" or a first line that also
//    says REJECT ("APPROVE or REJECT: ...") is unclear, so also a rejection.
// 8. There is no per-review timeout here; the provider's timeoutMs covers it.

// Longest piece of an unclear verdict we copy into the feedback.
const UNCLEAR_PREVIEW_CHARS = 120;
// Hard limits for maxRounds so the loop can never run forever.
const MIN_ROUNDS = 1;
const MAX_ROUNDS = 20;

// The verdict word must be a whole word: "APPROVEMENT" or "REJECTION" is not a verdict.
const APPROVE_WORD = /^APPROVED?(?![A-Z0-9])/i;
const REJECT_WORD = /^REJECT(?:ED)?(?![A-Z0-9])/i;
// "APPROVE?" (a question) or a first line that also says REJECT ("APPROVE or REJECT")
// is not a clear yes, so it is unclear.
const QUESTION_AFTER_WORD = /^APPROVED?[\s*_`]*\?/i;
const REJECT_LATER = /\bREJECT(?:ED|S|ING)?\b/i;
// "APPROVE", then any separator that is not a letter or digit (space, ':', ',', '-',
// en/em dash, '(', '.', ';', Markdown), then an optional "but", then a condition word,
// is a conditional yes, so it counts as a no. Plain notes such as "APPROVE, but consider
// a table" or "APPROVE: the only issue is style" are still approvals.
const CONDITIONAL = new RegExp(
  '^APPROVED?[^A-Z0-9]+(?:BUT\\s+)?(?:' +
    [
      'ONLY\\s+(?:IF|WHEN|AFTER|ONCE|UNTIL)',
      'IF', 'WHEN', 'ONCE', 'AFTER', 'UNLESS', 'UNTIL', 'PENDING',
      'PROVIDED', 'PROVIDING', 'ASSUMING',
      'SUBJECT\\s+TO', 'AS\\s+LONG\\s+AS', 'ON\\s+(?:THE\\s+)?CONDITIONS?',
      'CONDITIONAL(?:LY)?', 'WITH\\s+(?:CHANGES|CONDITIONS?|RESERVATIONS)',
      'NOT(?=[^A-Z0-9]*$)', 'NOT\\s+YET',
    ].join('|') +
    ')\\b',
  'i',
);
// Separators dropped from the front of the conditional feedback ("APPROVE, only if X" -> "only if X").
const LEADING_SEPARATORS = /^[^A-Za-z0-9]+/;

// Remove Markdown characters that models like to put in front of the word.
function stripLeadingDecoration(line) {
  return line.replace(/^[\s*_`#>]+/, '');
}

// Return "rest of the text" after the verdict word and an optional ':' or '-'.
// `firstLine` is the cleaned first line, `restLines` are the lines after it.
function feedbackAfterWord(firstLine, restLines) {
  const cleanedFirst = firstLine
    .replace(/^[A-Za-z]+/, '') // drop the verdict word itself
    .replace(/^[\s*_`]+/, '') // drop decoration after it, as in "**REJECT**: x"
    .replace(/^[:\-]/, '') // drop one optional ':' or '-'
    .replace(/[\s*_`]+$/, ''); // drop trailing decoration
  return [cleanedFirst, ...restLines].join('\n').trim();
}

// Read a model's reply and decide if it is an approval.
// Returns { approve: boolean, feedback: string }. Never throws.
export function parseVerdict(text) {
  if (typeof text !== 'string') {
    return { approve: false, feedback: 'unclear verdict: <' + (text === null ? 'null' : typeof text) + '>' };
  }
  const lines = text.split(/\r?\n/);
  const firstIndex = lines.findIndex((line) => line.trim() !== '');
  if (firstIndex === -1) {
    return { approve: false, feedback: 'unclear verdict: ' };
  }
  const firstLine = stripLeadingDecoration(lines[firstIndex].trim());
  const restLines = lines.slice(firstIndex + 1);

  if (APPROVE_WORD.test(firstLine) && (QUESTION_AFTER_WORD.test(firstLine) || REJECT_LATER.test(firstLine))) {
    return {
      approve: false,
      feedback: 'unclear verdict: ' + text.trim().slice(0, UNCLEAR_PREVIEW_CHARS),
    };
  }
  if (CONDITIONAL.test(firstLine)) {
    const rest = feedbackAfterWord(firstLine, restLines).replace(LEADING_SEPARATORS, '');
    return { approve: false, feedback: 'conditional approval: ' + rest };
  }
  if (APPROVE_WORD.test(firstLine)) {
    return { approve: true, feedback: feedbackAfterWord(firstLine, restLines) };
  }
  if (REJECT_WORD.test(firstLine)) {
    const feedback = feedbackAfterWord(firstLine, restLines);
    return { approve: false, feedback: feedback === '' ? 'no reason given' : feedback };
  }
  return {
    approve: false,
    feedback: 'unclear verdict: ' + text.trim().slice(0, UNCLEAR_PREVIEW_CHARS),
  };
}

// Check every argument of runConsensus and throw a clear error if one is wrong.
function validateArgs({ work, reviewers, rework, maxRounds, bus }) {
  if (typeof work !== 'string') {
    throw new TypeError('consensus: work must be a string');
  }
  if (!Array.isArray(reviewers) || reviewers.length === 0) {
    throw new TypeError('consensus: reviewers must be a non-empty array');
  }
  reviewers.forEach((reviewer, index) => {
    if (!reviewer || typeof reviewer.id !== 'string' || reviewer.id.trim() === '') {
      throw new TypeError('consensus: reviewers[' + index + '].id must be a non-empty string');
    }
    if (typeof reviewer.review !== 'function') {
      throw new TypeError('consensus: reviewers[' + index + '].review must be a function');
    }
  });
  if (typeof rework !== 'function') {
    throw new TypeError('consensus: rework must be a function');
  }
  if (!Number.isInteger(maxRounds) || maxRounds < MIN_ROUNDS || maxRounds > MAX_ROUNDS) {
    throw new RangeError('consensus: maxRounds must be an integer from 1 to 20');
  }
  if (bus !== null && (typeof bus !== 'object' || typeof bus.post !== 'function')) {
    throw new TypeError('consensus: bus must be null or an object with a post function');
  }
}

// Ask one reviewer for a vote. Any problem turns into a rejection vote,
// so a broken reviewer can never approve by accident.
async function collectVote(reviewer, draft, round) {
  let result;
  try {
    // Promise.resolve().then(...) also catches a reviewer that throws synchronously.
    result = await Promise.resolve().then(() => reviewer.review(draft, round));
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    return { reviewer: reviewer.id, approve: false, feedback: 'review error: ' + message };
  }
  const feedback = result && typeof result.feedback === 'string' ? result.feedback : '';
  if (!result || typeof result.approve !== 'boolean') {
    return {
      reviewer: reviewer.id,
      approve: false,
      feedback: 'invalid review result: approve must be a boolean' + (feedback ? '; ' + feedback : ''),
    };
  }
  return { reviewer: reviewer.id, approve: result.approve, feedback };
}

// Post each vote to the bus (if there is one), in reviewer order.
function postVotes(bus, votes) {
  if (!bus) return;
  for (const vote of votes) {
    const fallback = vote.approve ? 'approved' : 'no reason given';
    bus.post({
      from: vote.reviewer,
      to: 'integrator',
      kind: vote.approve ? 'approve' : 'reject',
      text: vote.feedback || fallback,
    });
  }
}

// Run review rounds until every reviewer approves or maxRounds is reached.
// Returns { approved, rounds, draft, history, reason }.
export async function runConsensus({ work, reviewers, rework, maxRounds = 3, bus = null } = {}) {
  validateArgs({ work, reviewers, rework, maxRounds, bus });

  let draft = work;
  const history = [];

  for (let round = 1; round <= maxRounds; round += 1) {
    // All reviewers look at the same draft at the same time (parallel).
    const votes = await Promise.all(reviewers.map((reviewer) => collectVote(reviewer, draft, round)));
    history.push({ round, draft, votes });
    postVotes(bus, votes);

    const rejections = votes.filter((vote) => vote.approve !== true);
    if (rejections.length === 0) {
      return { approved: true, rounds: round, draft, history, reason: 'unanimous approval in round ' + round };
    }

    if (round === maxRounds) {
      const names = rejections.map((vote) => vote.reviewer).join(', ');
      return {
        approved: false,
        rounds: round,
        draft,
        history,
        reason: 'stopped after maxRounds=' + maxRounds + ' without unanimous approval; still rejected by: ' + names,
      };
    }

    // Someone said no: fix the draft with only the rejecting reviewers' feedback.
    const feedbackList = rejections.map((vote) => ({
      reviewer: vote.reviewer,
      feedback: vote.feedback || 'no reason given',
    }));
    if (bus) {
      const lines = feedbackList.map((item) => '- ' + item.reviewer + ': ' + item.feedback);
      bus.post({
        from: 'integrator',
        to: '*',
        kind: 'rework',
        text: 'round ' + round + ' rejected by ' + feedbackList.length + ' reviewer(s); reworking:\n' + lines.join('\n'),
      });
    }
    const newDraft = await rework(draft, feedbackList, round);
    if (typeof newDraft !== 'string') {
      throw new TypeError('consensus: rework must return a string');
    }
    draft = newDraft;
  }

  // Not reachable: the loop always returns at round === maxRounds.
  throw new Error('consensus: internal error, loop ended without a result');
}
