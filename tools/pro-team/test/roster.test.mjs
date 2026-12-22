import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODELS, TIERS, TIER_MODELS, defaultTeamPath, validateTeam, loadTeam, getAgent } from '../src/roster.mjs';

const good = () => ({ agents: [
  { id: 'a', tier: 'high', model: MODELS.opus, role: 'r' },
  { id: 'b', tier: 'low', model: MODELS.haiku, role: 'r' },
] });

test('constants', () => {
  assert.equal(MODELS.advanced, 'claude-opus-5-6');
  assert.equal(MODELS.opus, 'claude-opus-5-5');
  assert.deepEqual([...TIER_MODELS.high], ['claude-opus-5-5', 'claude-opus-5-6']);
  assert.deepEqual([...TIERS], ['high', 'low']);
  assert.deepEqual([...TIER_MODELS.low], ['claude-sonnet-5-5', 'claude-haiku-5-5']);
  assert.ok(Object.isFrozen(MODELS));
});

test('validateTeam accepts a good team', () => {
  assert.deepEqual(validateTeam(good()), { ok: true, errors: [] });
});

test('validateTeam never throws on junk and reports', () => {
  for (const junk of [null, undefined, 5, 'x', [], {}, { agents: 'no' }, { agents: [] }]) {
    const r = validateTeam(junk);
    assert.equal(r.ok, false);
    assert.ok(r.errors.length > 0);
  }
});

test('validateTeam collects every error with the spec wording', () => {
  const t = { agents: [
    { id: 'ok', tier: 'high', model: MODELS.opus, role: 'r' },
    { id: 'ok', tier: 'low', model: MODELS.sonnet, role: 'r' },
    { id: 'Bad Id', tier: 'low', model: MODELS.sonnet, role: 'r' },
    { id: 'x', tier: 'low', model: 'gpt-4', role: 'r' },
    { id: 'y', tier: 'mid', model: MODELS.opus, role: '' },
    { id: 'z', tier: 'low', model: MODELS.haiku, role: 'r', keywords: 'no', owns: [1] },
  ] };
  const { ok, errors } = validateTeam(t);
  assert.equal(ok, false);
  assert.ok(errors.includes("agents[3].model 'gpt-4' is not allowed for tier 'low'"));
  assert.ok(errors.some((e) => e.includes('agents[1].id') && e.includes('duplicated')));
  assert.ok(errors.some((e) => e.includes('agents[2].id')));
  assert.ok(errors.some((e) => e.includes('agents[4].tier')));
  assert.ok(errors.some((e) => e.includes('agents[4].role')));
  assert.ok(errors.some((e) => e.includes('agents[5].keywords')));
  assert.ok(errors.some((e) => e.includes('agents[5].owns')));
});

test('validateTeam: opus is not allowed on a low agent, sonnet not on high', () => {
  assert.equal(validateTeam({ agents: [
    { id: 'a', tier: 'high', model: MODELS.sonnet, role: 'r' },
  ] }).ok, false);
  const r = validateTeam({ agents: [{ id: 'a', tier: 'low', model: MODELS.opus, role: 'r' }] });
  assert.ok(r.errors.some((e) => e.includes('at least one agent must have tier high')));
});

test('validateTeam: more than 50 agents fails', () => {
  const agents = Array.from({ length: 51 }, (_, i) => ({ id: 'a' + i, tier: 'high', model: MODELS.opus, role: 'r' }));
  assert.equal(validateTeam({ agents }).ok, false);
});

test('the shipped team.json is valid, has 10 agents and the right models', () => {
  const team = loadTeam();
  assert.equal(team.agents.length, 10);
  assert.equal(path.basename(defaultTeamPath()), 'team.json');
  assert.equal(getAgent(team, 'lead').model, MODELS.advanced);
  assert.equal(getAgent(team, 'integrator').model, MODELS.advanced);
  assert.equal(getAgent(team, 'safety').model, MODELS.opus);
  assert.equal(getAgent(team, 'docs').model, MODELS.haiku);
  assert.equal(getAgent(team, 'router').model, MODELS.sonnet);
  assert.equal(team.agents.filter((a) => a.tier === 'high').length, 5);
});

test('loadTeam errors: missing, bad JSON, invalid; defaults applied', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-team-'));
  try {
    assert.throws(() => loadTeam(path.join(dir, 'nope.json')), /roster: cannot read team file/);
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{oops');
    assert.throws(() => loadTeam(bad), /roster: team file is not valid JSON/);
    const inv = path.join(dir, 'inv.json');
    fs.writeFileSync(inv, JSON.stringify({ agents: [] }));
    assert.throws(() => loadTeam(inv), /roster: invalid team: /);
    const ok = path.join(dir, 'ok.json');
    fs.writeFileSync(ok, JSON.stringify(good()));
    const t = loadTeam(ok);
    assert.equal(t.name, 'Team');
    assert.deepEqual(t.agents[0].keywords, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getAgent', () => {
  const t = good();
  assert.equal(getAgent(t, 'b').id, 'b');
  assert.equal(getAgent(t, 'zzz'), undefined);
  assert.equal(getAgent(null, 'a'), undefined);
});
