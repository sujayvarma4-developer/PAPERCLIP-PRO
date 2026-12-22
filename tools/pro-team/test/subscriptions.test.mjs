import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  defaultSubscriptionsFile, looksLikeSecret, addSubscription, listSubscriptions,
  removeSubscription, getSubscription, resolveProvider,
} from '../src/subscriptions.mjs';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-team-'));
  return { dir, file: path.join(dir, 'sub', 'subscriptions.json') };
}

test('looksLikeSecret flags keys but not model ids or env names', () => {
  for (const s of ['sk-ant-abc', 'sk_live_x', 'AIzaSyAbc', 'ghp_abc', 'gho_abc', 'github_pat_x',
    'xoxb-1', 'xoxp-1', 'AKIAABCDEF', '-----BEGIN PRIVATE KEY-----',
    'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY3.sig', 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5']) {
    assert.equal(looksLikeSecret(s), true, s);
  }
  for (const s of ['claude-sonnet-5-5', 'claude-opus-5-5', 'ANTHROPIC_API_KEY', 'my-claude-plan', '', 42, null]) {
    assert.equal(looksLikeSecret(s), false, String(s));
  }
  // A 40-char env-var-style name with digits is still a name, not a secret.
  assert.equal(looksLikeSecret('MY_VERY_LONG_ENV_VARIABLE_NAME_NUMBER_2'), false);
});

test('defaultSubscriptionsFile honours PRO_TEAM_SUBS_FILE', () => {
  const old = process.env.PRO_TEAM_SUBS_FILE;
  process.env.PRO_TEAM_SUBS_FILE = 'x.json';
  try { assert.equal(defaultSubscriptionsFile(), 'x.json'); } finally {
    if (old === undefined) delete process.env.PRO_TEAM_SUBS_FILE; else process.env.PRO_TEAM_SUBS_FILE = old;
  }
  assert.ok(defaultSubscriptionsFile().endsWith(path.join('.pro-team', 'subscriptions.json')) || old);
});

test('add, list, get, remove round trip', () => {
  const { file } = tmpFile();
  assert.deepEqual(listSubscriptions({ file }), []);
  const rec = addSubscription({ id: 'my-claude', kind: 'claude-cli', models: ['claude-sonnet-5-5'] }, { file });
  assert.equal(rec.label, 'my-claude');
  assert.ok(!Number.isNaN(Date.parse(rec.addedAt)));
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.version, 1);
  assert.equal(onDisk.subscriptions.length, 1);
  assert.ok(!fs.existsSync(file + '.tmp'));
  assert.equal(getSubscription('my-claude', { file }).kind, 'claude-cli');
  assert.equal(getSubscription('nope', { file }), undefined);
  assert.equal(removeSubscription('my-claude', { file }), true);
  assert.equal(removeSubscription('my-claude', { file }), false);
  assert.deepEqual(listSubscriptions({ file }), []);
});

test('duplicate id and bad fields are refused', () => {
  const { file } = tmpFile();
  addSubscription({ id: 'a', kind: 'fake' }, { file });
  assert.throws(() => addSubscription({ id: 'a', kind: 'fake' }, { file }), /id 'a' already exists/);
  assert.throws(() => addSubscription({ id: 'Bad Id', kind: 'fake' }, { file }), /id must match/);
  assert.throws(() => addSubscription({ id: 'b', kind: 'gpt' }, { file }), RangeError);
  assert.throws(() => addSubscription({ id: 'b', kind: 'fake', extra: 1 }, { file }), /unknown field 'extra'/);
  assert.throws(() => addSubscription({ id: 'b', kind: 'fake', label: 'x'.repeat(81) }, { file }), /label/);
  assert.throws(() => addSubscription({ id: 'b', kind: 'anthropic-api', envKey: 'lower' }, { file }), /envKey/);
  assert.throws(() => addSubscription({ id: 'b', kind: 'fake', models: ['bad model!'] }, { file }), /bad model/);
  assert.throws(() => addSubscription('str', { file }), TypeError);
  assert.throws(() => addSubscription([], { file }), TypeError);
  assert.equal(listSubscriptions({ file }).length, 1);
});

test('secrets are refused and never reach the file', () => {
  const { file } = tmpFile();
  const secret = 'sk-ant-api03-REALLYSECRETVALUE1234567890';
  for (const bad of [
    { id: 'x', kind: 'anthropic-api', envKey: secret },
    { id: 'x', kind: 'fake', label: secret },
    { id: 'x', kind: 'fake', models: [secret] },
    { id: secret, kind: 'fake' },
    { id: 'x', kind: 'fake', apiKey: secret },
    { id: 'x', kind: 'fake', token: 'abc' },
    { id: 'x', kind: 'fake', password: 'abc' },
    { id: 'x', kind: 'fake', oauth: {} },
  ]) {
    assert.throws(() => addSubscription(bad, { file }), /looks like a secret/);
  }
  assert.ok(!fs.existsSync(file), 'nothing may be written');
});

test('anthropic-api defaults envKey; others have none', () => {
  const { file } = tmpFile();
  assert.equal(addSubscription({ id: 'api', kind: 'anthropic-api' }, { file }).envKey, 'ANTHROPIC_API_KEY');
  assert.equal(addSubscription({ id: 'cx', kind: 'codex-cli' }, { file }).envKey, undefined);
  assert.equal(addSubscription({ id: 'api2', kind: 'anthropic-api', envKey: 'MY_KEY' }, { file }).envKey, 'MY_KEY');
});

test('resolveProvider builds a provider and rejects unknown ids', () => {
  const { file } = tmpFile();
  addSubscription({ id: 'f1', kind: 'fake', models: ['m1'] }, { file });
  const p = resolveProvider('f1', { file });
  assert.equal(p.name, 'f1');
  assert.equal(p.kind, 'fake');
  assert.deepEqual(p.models, ['m1']);
  assert.throws(() => resolveProvider('zzz', { file }), /no subscription 'zzz'/);
});

test('a corrupt file throws instead of being overwritten', () => {
  const { dir, file } = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not json');
  assert.throws(() => addSubscription({ id: 'a', kind: 'fake' }, { file }), /not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('secrets hidden inside a longer string are found', () => {
  for (const s of ['my key sk-ant-api03-abcdefghijklmnop1234567890', 'token=ghp_abcdefghijkl', 'k:AKIAABCDEFGHIJ',
    'use "AIzaSyABCDEFGHIJKL" here', 'a b a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5 c']) {
    assert.equal(looksLikeSecret(s), true, s);
  }
  for (const s of ['my team plan', 'task-force risk-free', 'llama3:8b', 'Work account (Claude Max)']) {
    assert.equal(looksLikeSecret(s), false, s);
  }
});

test('a key pasted into label or models is refused and not written', () => {
  const { file } = tmpFile();
  const key = 'sk-ant-api03-abcdefghijklmnop1234567890';
  assert.throws(() => addSubscription({ id: 'a', kind: 'fake', label: `my key ${key}` }, { file }), /looks like a secret/);
  assert.throws(() => addSubscription({ id: 'a', kind: 'fake', models: [`x ${key}`] }, { file }), /looks like a secret/);
  assert.ok(!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').includes(key));
});
