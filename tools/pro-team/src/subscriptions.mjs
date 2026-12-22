// subscriptions.mjs: a tiny registry of the providers/accounts the user added.
// It stores ONLY names (ids, kinds, env var NAMES). It never stores a secret value:
// looksLikeSecret() refuses anything that looks like a key, token or password.
// Decisions: a corrupt file throws instead of being silently overwritten;
// secret-looking field names are refused before unknown-field errors.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROVIDER_KINDS, createProvider } from './providers.mjs';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const MODEL_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const ALLOWED_KEYS = ['id', 'kind', 'label', 'envKey', 'models'];
// Field names that suggest someone is trying to pass a secret value.
const SECRET_FIELD_RE = /^(key|apikey|api_key|token|secret|password|oauth|credential)$/i;
const SECRET_PREFIXES = ['sk-', 'sk_', 'sk-ant-', 'AIza', 'ghp_', 'gho_', 'github_pat_', 'xoxb-', 'xoxp-', 'AKIA'];

function secretMessage(field) {
  return `subscriptions: refusing to store something that looks like a secret in '${field}'. Put the key in an environment variable and pass envKey with its NAME.`;
}

// Where subscriptions are kept (override with PRO_TEAM_SUBS_FILE).
export function defaultSubscriptionsFile() {
  return process.env.PRO_TEAM_SUBS_FILE || path.join(os.homedir(), '.pro-team', 'subscriptions.json');
}

// Key-like prefixes anywhere in a string, but not glued to a longer word (so "task-force" is fine).
const SECRET_ANYWHERE_RE = /(?<![A-Za-z0-9])(sk-|sk_|ghp_|gho_|github_pat_|xoxb-|xoxp-|AKIA[A-Z0-9]{8,}|AIza[\w-]{10,})/;

function tokenLooksLikeSecret(value) {
  if (SECRET_PREFIXES.some((p) => value.startsWith(p))) return true;
  if (/^eyJ[\w-]{10,}\.[\w-]{10,}\./.test(value)) return true;
  // Long, no spaces, mixes letters and digits, and is not a plain ENV_NAME.
  return value.length >= 32 && /[A-Za-z]/.test(value) && /\d/.test(value) && !ENV_NAME_RE.test(value);
}

// True when a string, or any part of it, looks like an API key, token, JWT or private key.
export function looksLikeSecret(value) {
  if (typeof value !== 'string') return false;
  if (value.includes('-----BEGIN')) return true;
  if (SECRET_ANYWHERE_RE.test(value)) return true;
  if (tokenLooksLikeSecret(value.trim())) return true;
  return value.split(/[\s'"`=:,;]+/).some((t) => t && tokenLooksLikeSecret(t));
}

// Reads the file; a missing file means "no subscriptions yet".
function readStore(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, subscriptions: [] };
    throw new Error(`subscriptions: cannot read ${file}: ${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new Error(`subscriptions: ${file} is not valid JSON: ${err.message}`);
  }
  if (!data || !Array.isArray(data.subscriptions)) {
    throw new Error(`subscriptions: ${file} has no subscriptions list`);
  }
  return data;
}

// Atomic write: temp file first, then rename over the real one.
function writeStore(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

// Adds a subscription after strict validation; returns the stored record.
export function addSubscription(sub, { file = defaultSubscriptionsFile() } = {}) {
  if (!isPlainObject(sub)) throw new TypeError('subscriptions: subscription must be a plain object');
  for (const k of Object.keys(sub)) {
    if (SECRET_FIELD_RE.test(k)) throw new Error(secretMessage(k));
    if (!ALLOWED_KEYS.includes(k)) throw new Error(`subscriptions: unknown field '${k}'`);
  }
  // Check every string value for secrets before anything else.
  for (const k of ALLOWED_KEYS) {
    if (k === 'models') continue;
    if (looksLikeSecret(sub[k])) throw new Error(secretMessage(k));
  }
  if (sub.models !== undefined) {
    if (!Array.isArray(sub.models)) throw new TypeError('subscriptions: models must be an array of strings');
    for (const m of sub.models) {
      if (typeof m === 'string' && looksLikeSecret(m)) throw new Error(secretMessage('models'));
    }
  }

  if (typeof sub.id !== 'string' || !ID_RE.test(sub.id)) {
    throw new Error("subscriptions: id must match /^[a-z0-9][a-z0-9_-]{0,39}$/");
  }
  if (!PROVIDER_KINDS.includes(sub.kind)) {
    throw new RangeError(`subscriptions: unknown kind '${sub.kind}'. Use one of: ${PROVIDER_KINDS.join(', ')}`);
  }
  if (sub.label !== undefined && (typeof sub.label !== 'string' || sub.label.length > 80)) {
    throw new Error('subscriptions: label must be a string of at most 80 characters');
  }
  let envKey = sub.envKey;
  if (envKey === undefined && sub.kind === 'anthropic-api') envKey = 'ANTHROPIC_API_KEY';
  if (envKey !== undefined && (typeof envKey !== 'string' || !ENV_NAME_RE.test(envKey))) {
    throw new Error('subscriptions: envKey must be an environment variable NAME like ANTHROPIC_API_KEY');
  }
  if (sub.models !== undefined) {
    for (const m of sub.models) {
      if (typeof m !== 'string' || !MODEL_RE.test(m)) {
        throw new Error(`subscriptions: bad model id '${String(m).slice(0, 40)}'`);
      }
    }
  }

  const store = readStore(file);
  if (store.subscriptions.some((s) => s.id === sub.id)) {
    throw new Error(`subscriptions: id '${sub.id}' already exists`);
  }
  const record = { id: sub.id, kind: sub.kind, label: sub.label ?? sub.id };
  if (envKey !== undefined) record.envKey = envKey;
  if (sub.models !== undefined) record.models = [...sub.models];
  record.addedAt = new Date().toISOString();
  store.version = 1;
  store.subscriptions.push(record);
  writeStore(file, store);
  return record;
}

// All stored subscriptions ([] when the file does not exist).
export function listSubscriptions({ file = defaultSubscriptionsFile() } = {}) {
  return readStore(file).subscriptions;
}

// Removes one subscription; true if it existed.
export function removeSubscription(id, { file = defaultSubscriptionsFile() } = {}) {
  const store = readStore(file);
  const next = store.subscriptions.filter((s) => s.id !== id);
  if (next.length === store.subscriptions.length) return false;
  store.subscriptions = next;
  writeStore(file, store);
  return true;
}

// One subscription by id, or undefined.
export function getSubscription(id, { file = defaultSubscriptionsFile() } = {}) {
  return listSubscriptions({ file }).find((s) => s.id === id);
}

// Turns a stored subscription into a ready-to-use provider.
export function resolveProvider(id, { file = defaultSubscriptionsFile() } = {}) {
  const sub = getSubscription(id, { file });
  if (!sub) throw new Error(`subscriptions: no subscription '${id}'`);
  const opts = { kind: sub.kind, name: sub.id, models: sub.models };
  if (sub.kind === 'anthropic-api') opts.envKey = sub.envKey;
  return createProvider(opts);
}
