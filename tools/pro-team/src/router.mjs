// router.mjs - decides how hard a task is and which agent/model gets it.
// Rule: hard work -> Opus (high tier), everyday work -> Sonnet/Haiku (low tier).
// Owner: router. Uses fixed keyword lists, so results are predictable.
import { MODELS } from './roster.mjs';

export const HIGH_KEYWORDS = Object.freeze([
  'architecture', 'architect', 'design', 'security', 'secure', 'refactor', 'debug',
  'concurrency', 'race condition', 'consensus', 'migrate', 'migration', 'algorithm', 'optimize',
  'performance', 'distributed', 'prove', 'audit', 'threat', 'scale',
]);
export const LOW_KEYWORDS = Object.freeze([
  'rename', 'format', 'typo', 'docs', 'readme', 'comment', 'list', 'summarize',
  'translate', 'lint', 'spelling', 'copy', 'label',
]);

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// True if `word` (a word or phrase) appears in already-lowercased `text` as whole word(s).
function hasWord(text, word) {
  const w = String(word).toLowerCase().trim();
  if (!w) return false;
  return new RegExp('\\b' + escapeRegExp(w) + '\\b').test(text);
}

// Score a task: score = 2*high - low + (long text ? 1 : 0); high when score >= 2.
export function classifyTask(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new TypeError('router: text must be a non-empty string');
  }
  const lower = text.toLowerCase();
  const high = HIGH_KEYWORDS.filter((k) => hasWord(lower, k));
  const low = LOW_KEYWORDS.filter((k) => hasWord(lower, k));
  const score = 2 * high.length - low.length + (text.length > 300 ? 1 : 0);
  const difficulty = score >= 2 ? 'high' : 'low';
  let reason;
  if (high.length > 0 || low.length > 0) {
    const parts = [];
    if (high.length) parts.push(`hard [${high.join(', ')}]`);
    if (low.length) parts.push(`easy [${low.join(', ')}]`);
    reason = `${difficulty}: matched ${parts.join(' ')}, score ${score}`;
  } else {
    reason = `${difficulty}: no ${difficulty === 'high' ? 'keywords' : 'hard keywords'}, score ${score}`;
  }
  return { difficulty, reason, score };
}

// Choose a model id for a difficulty. fast:true sends low work to Haiku.
// MODELS.advanced (Opus 5.6) is not returned here: the lead and integrator use it through team.json.
export function pickModel(difficulty, { fast = false } = {}) {
  if (difficulty === 'high') return MODELS.opus;
  if (difficulty === 'low') return fast ? MODELS.haiku : MODELS.sonnet;
  throw new RangeError(`router: unknown difficulty '${String(difficulty)}'`);
}

// Pick the best agent for a task: right tier, keyword match, then least loaded.
export function pickAgent(team, text, { exclude = [], load = {} } = {}) {
  const c = classifyTask(text);
  const agents = team && Array.isArray(team.agents) ? team.agents : [];
  const allowed = agents.filter((a) => !exclude.includes(a.id));
  const wantTier = c.difficulty === 'high' ? 'high' : 'low';
  let candidates = allowed.filter((a) => a.tier === wantTier);
  if (candidates.length === 0) candidates = allowed;
  if (candidates.length === 0) throw new Error('router: no agent available');

  const lower = text.toLowerCase();
  const matching = candidates.filter((a) =>
    hasWord(lower, a.id) || (Array.isArray(a.keywords) && a.keywords.some((k) => hasWord(lower, k))));
  if (matching.length > 0) candidates = matching;

  let best = candidates[0];
  for (const a of candidates) {
    if ((load[a.id] || 0) < (load[best.id] || 0)) best = a; // strict <, so ties keep team order
  }
  return { agent: best, model: best.model, difficulty: c.difficulty, reason: c.reason + '; agent ' + best.id };
}

// Route a list of tasks, never to 'lead' (it plans), spreading work by load.
export function routeTasks(team, texts) {
  if (!Array.isArray(texts)) throw new TypeError('router: texts must be an array');
  const load = {};
  return texts.map((t) => {
    const r = pickAgent(team, t, { exclude: ['lead'], load });
    load[r.agent.id] = (load[r.agent.id] || 0) + 1;
    return { task: t, agentId: r.agent.id, model: r.model, difficulty: r.difficulty, reason: r.reason };
  });
}
