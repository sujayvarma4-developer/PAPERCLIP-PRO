// roster.mjs - the team file: which agents exist, their tier and model.
// Owner: router. No dependencies except node: built-ins.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Exact model ids. advanced = the hardest roles (lead, integrator), opus = other hard work,
// sonnet and haiku = everyday work.
export const MODELS = Object.freeze({ advanced: 'claude-opus-5-6', opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' });
export const TIERS = Object.freeze(['high', 'low']);
// Which models each tier may use. The first one is what pickModel returns for that tier.
export const TIER_MODELS = Object.freeze({
  high: Object.freeze(['claude-opus-5-5', 'claude-opus-5-6']),
  low: Object.freeze(['claude-sonnet-5-5', 'claude-haiku-5-5']),
});

const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

// Absolute path of tools/pro-team/team.json (this file is in tools/pro-team/src).
export function defaultTeamPath() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, '..', 'team.json');
}

function isStringArray(v) {
  return Array.isArray(v) && v.every((s) => typeof s === 'string');
}

// Check a team object. Collects every error; never throws.
export function validateTeam(obj) {
  const errors = [];
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, errors: ['team must be an object'] };
  }
  const agents = obj.agents;
  if (!Array.isArray(agents)) {
    return { ok: false, errors: ['agents must be an array'] };
  }
  if (agents.length < 1 || agents.length > 50) {
    errors.push(`agents must have 1 to 50 entries, got ${agents.length}`);
  }
  const seen = new Set();
  let hasHigh = false;
  agents.forEach((a, i) => {
    const p = `agents[${i}]`;
    if (a === null || typeof a !== 'object' || Array.isArray(a)) {
      errors.push(`${p} must be an object`);
      return;
    }
    if (typeof a.id !== 'string' || !ID_PATTERN.test(a.id)) {
      errors.push(`${p}.id '${String(a.id)}' is invalid (use lowercase letters, digits, dashes)`);
    } else if (seen.has(a.id)) {
      errors.push(`${p}.id '${a.id}' is duplicated`);
    } else {
      seen.add(a.id);
    }
    const tierOk = TIERS.includes(a.tier);
    if (!tierOk) {
      errors.push(`${p}.tier '${String(a.tier)}' must be one of ${TIERS.join(', ')}`);
    } else {
      if (a.tier === 'high') hasHigh = true;
      if (!TIER_MODELS[a.tier].includes(a.model)) {
        errors.push(`${p}.model '${String(a.model)}' is not allowed for tier '${a.tier}'`);
      }
    }
    if (typeof a.role !== 'string' || a.role.trim() === '') {
      errors.push(`${p}.role must be a non-empty string`);
    }
    if (a.name !== undefined && typeof a.name !== 'string') errors.push(`${p}.name must be a string`);
    if (a.keywords !== undefined && !isStringArray(a.keywords)) errors.push(`${p}.keywords must be an array of strings`);
    if (a.owns !== undefined && !isStringArray(a.owns)) errors.push(`${p}.owns must be an array of strings`);
  });
  if (agents.length > 0 && !hasHigh) errors.push('at least one agent must have tier high');
  return { ok: errors.length === 0, errors };
}

// Read, parse and validate a team file. Throws Error with a clear message.
export function loadTeam(filePath = defaultTeamPath()) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`roster: cannot read team file ${filePath}: ${err.message}`);
  }
  let team;
  try {
    team = JSON.parse(raw);
  } catch (err) {
    throw new Error(`roster: team file is not valid JSON: ${err.message}`);
  }
  const { ok, errors } = validateTeam(team);
  if (!ok) throw new Error('roster: invalid team: ' + errors.join('; '));
  if (typeof team.name !== 'string') team.name = 'Team';
  for (const a of team.agents) {
    if (!Array.isArray(a.keywords)) a.keywords = [];
  }
  return team;
}

// Find an agent by id; undefined if missing.
export function getAgent(team, id) {
  if (!team || !Array.isArray(team.agents)) return undefined;
  return team.agents.find((a) => a.id === id);
}
