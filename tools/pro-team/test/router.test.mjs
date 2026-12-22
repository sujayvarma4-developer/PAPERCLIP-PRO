import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTeam, MODELS } from '../src/roster.mjs';
import { HIGH_KEYWORDS, LOW_KEYWORDS, classifyTask, pickModel, pickAgent, routeTasks } from '../src/router.mjs';

const team = loadTeam();

test('keyword lists are frozen and exact size', () => {
  assert.equal(HIGH_KEYWORDS.length, 20);
  assert.equal(LOW_KEYWORDS.length, 13);
  assert.ok(Object.isFrozen(HIGH_KEYWORDS) && Object.isFrozen(LOW_KEYWORDS));
});

test('classifyTask: bad input throws TypeError', () => {
  for (const bad of ['', '   ', null, 5, undefined]) assert.throws(() => classifyTask(bad), TypeError);
});

test('classifyTask: high work goes high', () => {
  const c = classifyTask('Security audit and refactor of the login code');
  assert.equal(c.difficulty, 'high');
  assert.equal(c.score, 6);
  assert.match(c.reason, /^high: matched hard \[security, refactor, audit\]/);
});

test('classifyTask: easy work goes low', () => {
  const c = classifyTask('Fix a typo in the readme');
  assert.equal(c.difficulty, 'low');
  assert.equal(c.score, -2);
});

test('classifyTask: no keywords is low, score 0', () => {
  const c = classifyTask('Make tea');
  assert.deepEqual(c, { difficulty: 'low', reason: 'low: no hard keywords, score 0', score: 0 });
});

test('classifyTask: one hard word alone is high (score 2); low word cancels it', () => {
  assert.equal(classifyTask('please debug this').difficulty, 'high');
  assert.equal(classifyTask('debug and list').score, 1);
  assert.equal(classifyTask('debug and list').difficulty, 'low');
});

test('classifyTask: whole words only, phrases work, distinct counting', () => {
  assert.equal(classifyTask('the designer is nice').score, 0); // designer is not design
  assert.equal(classifyTask('a race condition appears').difficulty, 'high');
  assert.equal(classifyTask('race   condition').score, 0); // phrase needs single space
  assert.equal(classifyTask('security security security').score, 2); // distinct
  assert.equal(classifyTask('SECURITY').difficulty, 'high'); // case-insensitive
});

test('classifyTask: long text adds 1', () => {
  assert.equal(classifyTask('x'.repeat(301)).score, 1);
  assert.equal(classifyTask('x'.repeat(300)).score, 0);
  assert.equal(classifyTask('scale ' + 'x'.repeat(300)).score, 3);
});

test('pickModel', () => {
  assert.equal(pickModel('high'), MODELS.opus);
  assert.equal(pickModel('high', { fast: true }), MODELS.opus);
  assert.equal(pickModel('low'), MODELS.sonnet);
  assert.equal(pickModel('low', { fast: true }), MODELS.haiku);
  assert.throws(() => pickModel('medium'), RangeError);
});

test('pickAgent: hard task gets an Opus agent, easy task a low agent', () => {
  const hard = pickAgent(team, 'Design a distributed consensus algorithm');
  assert.equal(hard.agent.tier, 'high');
  assert.ok([MODELS.opus, MODELS.advanced].includes(hard.model));
  assert.equal(hard.difficulty, 'high');
  assert.match(hard.reason, /; agent \w+$/);
  const easy = pickAgent(team, 'Summarize the notes');
  assert.equal(easy.agent.tier, 'low');
  assert.ok(![MODELS.opus, MODELS.advanced].includes(easy.model));
});

test('pickAgent: keyword preference, docs runs on Haiku', () => {
  assert.equal(pickAgent(team, 'Fix a typo in the readme').agent.id, 'docs');
  assert.equal(pickAgent(team, 'Fix a typo in the readme').model, MODELS.haiku);
  assert.equal(pickAgent(team, 'Security policy for secrets').agent.id, 'safety');
});

test('pickAgent: load and exclude, ties go to team order', () => {
  const t = 'Summarize this';
  const first = pickAgent(team, t).agent.id;
  assert.equal(first, 'router'); // first low agent in team order
  assert.equal(pickAgent(team, t, { load: { router: 3 } }).agent.id, 'providers');
  assert.equal(pickAgent(team, t, { exclude: ['router'] }).agent.id, 'providers');
});

test('pickAgent: falls back to all agents when the tier is excluded; errors when none', () => {
  const lows = team.agents.filter((a) => a.tier === 'low').map((a) => a.id);
  const r = pickAgent(team, 'Summarize this', { exclude: lows });
  assert.equal(r.agent.tier, 'high');
  assert.throws(() => pickAgent(team, 'x', { exclude: team.agents.map((a) => a.id) }), /router:/);
});

test('routeTasks: skips lead, spreads load, keeps order and shape', () => {
  const texts = ['Summarize a', 'Summarize b', 'Summarize c', 'Summarize d', 'Summarize e', 'Summarize f'];
  const out = routeTasks(team, texts);
  assert.equal(out.length, 6);
  assert.deepEqual(out.map((r) => r.task), texts);
  assert.ok(out.every((r) => r.agentId !== 'lead'));
  // 5 low agents with no keyword hits: each gets one, then the sixth wraps to the first.
  assert.deepEqual(out.map((r) => r.agentId), ['router', 'providers', 'subs', 'pdf', 'docs', 'router']);
  assert.deepEqual(Object.keys(out[0]).sort(), ['agentId', 'difficulty', 'model', 'reason', 'task']);
});

test('routeTasks: hard tasks never go to lead even when "design" is a lead keyword', () => {
  const out = routeTasks(team, ['Design the architecture', 'Audit the security']);
  assert.ok(out.every((r) => r.agentId !== 'lead' && [MODELS.opus, MODELS.advanced].includes(r.model)));
  assert.throws(() => routeTasks(team, 'nope'), TypeError);
  assert.deepEqual(routeTasks(team, []), []);
});
