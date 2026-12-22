# Paperclip Pro Team: shared spec (v1)

Owner: `lead`. This file is the contract. Build your module to these exact
exports, parameters, return shapes and errors, and you will not need to talk to
anyone else. If something is unclear, choose the simplest reading and write it
down in a comment at the top of your file.

## 0. Ground rules (everyone)

- Location: only `tools/pro-team/` inside the Paperclip repo. Never touch other folders.
- Plain Node.js ESM (`.mjs`), Node >= 20 (Node 26 is installed). **Zero npm dependencies.**
  Only `node:` built-ins (`node:fs`, `node:path`, `node:os`, `node:child_process`,
  `node:crypto`, `node:url`, `node:test`, `node:assert/strict`) and global `fetch`.
- File paths: always `path.join` / `path.resolve`. Never build paths with `"/"`.
- Child processes: `spawn(command, argsArray, { shell: false })`. Never a shell string.
- Secrets: read API keys only from `process.env[NAME]`. Never write, log, print or
  return a secret value. Never read or reuse OAuth tokens from the Claude, Codex or
  Gemini CLIs (no reading `~/.claude/.credentials.json`, `~/.codex/auth.json`,
  `~/.gemini/oauth_creds.json` or similar). Use the official CLIs as programs instead.
- Style: small functions, a comment above each export, beginner-readable.
  Export only what this spec lists (extra private helpers are fine).
- Errors: throw `TypeError` for wrong argument types, `RangeError` for out-of-range
  numbers or unknown enum values, plain `Error` otherwise. Messages start with the
  module name, for example `"router: text must be a non-empty string"`.
- Tests: each owner writes `test/<module>.test.mjs` with `node:test` and
  `node:assert/strict`. Tests must not use the network, must not call real CLIs, and
  must write only into a fresh `fs.mkdtempSync(path.join(os.tmpdir(), 'pro-team-'))`.
  Run all: `node --test tools/pro-team/test` (from the repo root) or `npm test` here.
- Models (exact ids): `claude-opus-5-5` (high), `claude-sonnet-5-5` (low),
  `claude-haiku-5-5` (low, tiniest work), and `claude-opus-5-6` (high, most advanced: lead and integrator).

## 1. Folder layout and owners

| File | Owner (agent id) | Tier / model |
|---|---|---|
| `SPEC.md`, `package.json`, `team.json` | lead | high / opus |
| `src/scheduler.mjs`, `src/bus.mjs`, `bench/speed.mjs` | speed | high / opus |
| `src/consensus.mjs` | consensus | high / opus |
| `src/autonomy.mjs` | safety | high / opus |
| `src/orchestrator.mjs`, `src/index.mjs`, `bin/pro-team.mjs` | integrator | high / opus |
| `src/roster.mjs`, `src/router.mjs` | router | low / sonnet |
| `src/providers.mjs` | providers | low / sonnet |
| `src/subscriptions.mjs` | subs | low / sonnet |
| `src/pdf.mjs` | pdf | low / sonnet |
| `README.md` | docs | low / haiku |

Tests: `test/roster.test.mjs`, `test/router.test.mjs` (router), `test/providers.test.mjs`
(providers), `test/subscriptions.test.mjs` (subs), `test/scheduler.test.mjs`,
`test/bus.test.mjs` (speed), `test/consensus.test.mjs` (consensus),
`test/autonomy.test.mjs` (safety), `test/pdf.test.mjs` (pdf),
`test/e2e.test.mjs` (integrator: orchestrator and CLI).

Import rule: modules import each other with relative paths, e.g.
`import { createBus } from './bus.mjs'`. Dependency direction (no cycles):
`roster <- router`; `providers <- subscriptions`; `scheduler`, `bus`, `consensus`,
`autonomy`, `pdf` import nothing from `src/` except `bus.mjs` where noted;
`orchestrator` imports everything; `index` re-exports everything; `bin` imports `index`.

## 2. `team.json` (data)

```json
{ "name": "Paperclip Pro Team", "version": 1,
  "agents": [ { "id": "lead", "name": "Lead Architect", "tier": "high",
                "model": "claude-opus-5-6", "role": "You are ...",
                "keywords": ["architecture", "plan"], "owns": ["SPEC.md"] } ] }
```

Ten agents: `lead, speed, consensus, safety, integrator` (high; lead and integrator use Opus 5.6, the others Opus 5.5);
`router, providers, subs, pdf` (low, sonnet); `docs` (low, haiku).
`keywords` and `owns` are optional arrays of strings.

## 3. `src/roster.mjs` (owner: router)

```js
export const MODELS = Object.freeze({ advanced: 'claude-opus-5-6', opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' });
export const TIERS = Object.freeze(['high', 'low']);
// Which models a tier may use. The first one is what pickModel returns for that tier.
export const TIER_MODELS = Object.freeze({ high: ['claude-opus-5-5', 'claude-opus-5-6'], low: ['claude-sonnet-5-5', 'claude-haiku-5-5'] });
export function defaultTeamPath() // -> absolute path of tools/pro-team/team.json (use import.meta.url + fileURLToPath + path.join)
export function validateTeam(obj) // -> { ok: boolean, errors: string[] }   never throws
export function loadTeam(filePath = defaultTeamPath()) // -> team object; throws Error
export function getAgent(team, id) // -> agent object or undefined
```

`validateTeam` rules (collect every error, do not stop at the first):
- `obj` is an object with `agents` array of length 1..50.
- each agent: `id` matches `/^[a-z][a-z0-9-]{0,31}$/` and is unique; `tier` is in `TIERS`;
  `model` is in `TIER_MODELS[tier]`; `role` is a non-empty string; `name` (optional)
  string; `keywords`/`owns` (optional) arrays of strings.
- at least one agent has tier `high`.
- error text example: `"agents[3].model 'gpt-4' is not allowed for tier 'low'"`.

`loadTeam`: reads the file (UTF-8), `JSON.parse`, validates. Missing file ->
`Error("roster: cannot read team file <path>: <reason>")`. Bad JSON ->
`Error("roster: team file is not valid JSON: ...")`. Invalid ->
`Error("roster: invalid team: " + errors.join('; '))`. Returns the parsed object
(`name` defaults to `"Team"`, `keywords` defaults to `[]` on each agent).

## 4. `src/router.mjs` (owner: router)

```js
export const HIGH_KEYWORDS // frozen array, exactly the list below
export const LOW_KEYWORDS  // frozen array, exactly the list below
export function classifyTask(text) // -> { difficulty: 'low'|'high', reason: string, score: number }
export function pickModel(difficulty, opts = {}) // -> model id string
export function pickAgent(team, text, opts = {}) // -> { agent, model, difficulty, reason }
export function routeTasks(team, texts) // -> Array<{ task, agentId, model, difficulty, reason }>
```

`classifyTask(text)`: `text` must be a non-empty string, else `TypeError`.
Lowercase the text and match whole words (`\b` boundaries; a keyword with a space
matches as a phrase).
- `HIGH_KEYWORDS = ['architecture','architect','design','security','secure','refactor','debug',
  'concurrency','race condition','consensus','migrate','migration','algorithm','optimize',
  'performance','distributed','prove','audit','threat','scale']`
- `LOW_KEYWORDS = ['rename','format','typo','docs','readme','comment','list','summarize',
  'translate','lint','spelling','copy','label']`
- `score = 2 * (distinct HIGH matches) - (distinct LOW matches) + (text.length > 300 ? 1 : 0)`
- `difficulty = score >= 2 ? 'high' : 'low'`
- `reason` names the matched words and the score, e.g.
  `"high: matched [security, refactor], score 4"` or `"low: no hard keywords, score 0"`.

`pickModel(difficulty, { fast = false } = {})`: `'high'` -> `'claude-opus-5-5'`;
`'low'` -> `fast ? 'claude-haiku-5-5' : 'claude-sonnet-5-5'`. Other value -> `RangeError`.

`pickAgent(team, text, { exclude = [], load = {} } = {})`:
1. `c = classifyTask(text)`.
2. Candidates = `team.agents` with `tier === (c.difficulty === 'high' ? 'high' : 'low')`,
   minus ids in `exclude`. If none, use all agents minus `exclude`. If still none -> `Error`.
3. Prefer candidates with a keyword (from `agent.keywords`) or their own `id` appearing as a
   whole word in the lowercased text; if any, keep only those.
4. Among what is left choose the lowest `load[agent.id] || 0`; ties go to team order.
5. Return `{ agent, model: agent.model, difficulty: c.difficulty, reason: c.reason + '; agent ' + agent.id }`.

`routeTasks(team, texts)`: `texts` array of strings. Keeps a `load` map, calls
`pickAgent(team, t, { exclude: ['lead'], load })` for each, increments the chosen
agent's load, returns results in input order (`task` = the text, `agentId` = agent.id).
Note: the model comes from the agent, so `docs` work runs on Haiku automatically. (With `codex-cli`
and `gemini-cli` the orchestrator replaces it: see `modelFor` in section 12.)

## 5. `src/providers.mjs` (owner: providers)

```js
export const PROVIDER_KINDS = Object.freeze(['claude-cli', 'codex-cli', 'gemini-cli', 'anthropic-api', 'fake']);
export const SAFE_ARG = /^[A-Za-z0-9._:=\/-]+$/;  // every CLI argument must match this
export function buildCliInvocation(kind, model) // -> { command: string, args: string[] }  (pure, no spawning)
export function buildPromptText(system, prompt) // -> string sent on stdin to CLI providers
export function createProvider(opts) // -> provider object (see below)
```

Provider object (same shape for every kind):
```js
{
  name: string,                 // opts.name || kind
  kind: string,
  models: string[],             // opts.models || []
  complete({ model, system = '', prompt, timeoutMs = 120000 }) // -> Promise<{ text: string, ms: number }>
}
```
`complete` rules: `model` and `prompt` must be non-empty strings (reject with
`TypeError`). Only `codex-cli` and `gemini-cli` may leave `model` out (`undefined`, `null` or `''`).
The provider itself never picks from `models`; the orchestrator does (`modelFor`, section 12). `ms` = wall time measured with `performance.now()`, rounded integer.
`text` is trimmed.

`createProvider(opts)`: `opts.kind` must be in `PROVIDER_KINDS` else `RangeError`.
Common optional fields: `name`, `models`, `command` (override the CLI program name or
path, for tests), `cwd`, `env` (extra env vars merged over `process.env`).

CLI kinds (all spawn with `{ shell: false, windowsHide: true }`, args array only):
- `buildPromptText(system, prompt)` = `system ? "SYSTEM:\n" + system + "\n\nTASK:\n" + prompt : prompt`.
  The full prompt (and system text) goes to the child's **stdin**, never into argv.
  This avoids Windows command-line length limits and any quoting/injection risk.
- `buildCliInvocation`:
  - `claude-cli` -> `{ command: 'claude', args: ['-p', '--tools=', '--strict-mcp-config', '--setting-sources=', '--no-session-persistence', '--model', model, '--output-format', 'text'] }`
    (official Claude Code CLI; uses the user's own logged-in Claude plan.)
    `--tools=` (empty value) turns off all of Claude Code's built-in tools, and
    `--strict-mcp-config` (with no `--mcp-config` given) loads no MCP servers, so the model
    can only return text. Written as `--tools=` (one token) rather than `--tools ""` so every
    arg still matches `SAFE_ARG`.
    `--setting-sources=` (empty value) skips the user's own settings, and with them their plugins
    and hooks, which a text-only call does not need and which made calls slower.
    `--no-session-persistence` keeps these calls out of the user's session list.
    Checked against `claude --help` and with real calls through a logged-in Claude plan.
  - `codex-cli` -> `{ command: 'codex', args: ['exec', '--sandbox', 'read-only', '--model', model, '-'] }`
    (official Codex CLI; `-` means read the prompt from stdin; `--sandbox read-only` stops it
    writing files or running changing commands. NOT verified: the codex CLI is not installed here.)
    Without a model: `args: ['exec', '--sandbox', 'read-only', '-']`.
  - `gemini-cli` -> `{ command: 'gemini', args: ['--model', model] }`
    (official Gemini CLI; non-interactive when stdin is piped. NOT verified: not installed here.)
    Without a model: `args: []`.
  - Without a model, `codex-cli` and `gemini-cli` use the CLI's own default. `claude-cli` without a
    model -> `TypeError`.
  - other kinds -> `RangeError`. Any arg failing `SAFE_ARG` -> `Error("providers: unsafe argument ...")`.
  - Never add flags that skip permissions or sandboxes (e.g. `--dangerously-skip-permissions`,
    `--dangerously-bypass-approvals-and-sandbox`, `--yolo`).
- Windows command resolution: on `win32`, if `command` has no extension, search each
  `PATH` dir for `command + ext` with ext in `['.exe', '.cmd', '.bat']`. A `.exe` is
  spawned directly. A `.cmd`/`.bat` is spawned as
  `spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', resolvedPath, ...args])`;
  this is safe only because every arg matches `SAFE_ARG` and the prompt goes via stdin.
- Errors (reject, never throw synchronously from `complete`):
  - program not found (`ENOENT` or not on PATH) -> `Error` with `code = 'ENOENT'` and message
    `"providers: '<command>' not found. Install the official CLI and log in first."`
  - timeout -> kill the child, `Error` with `code = 'ETIMEDOUT'`, message `"providers: <name> timed out after <n>ms"`
  - non-zero exit -> `Error` with `code = 'EPROVIDER'`, message includes the exit code and
    the first 500 chars of stderr.

`anthropic-api`: `opts.envKey` default `'ANTHROPIC_API_KEY'` (must match
`/^[A-Z][A-Z0-9_]{1,63}$/`), `opts.maxTokens` default `16000`, `opts.baseUrl` default
`'https://api.anthropic.com'`. Zero-dependency rule means raw `fetch`, no SDK:
`POST {baseUrl}/v1/messages` with headers `x-api-key: process.env[envKey]`,
`anthropic-version: 2023-06-01`, `content-type: application/json`, body
`{ model, max_tokens, system (omit if empty), messages: [{ role: 'user', content: prompt }] }`.
Do not send `temperature`, `top_p`, `top_k`, `budget_tokens` or `thinking: {type:'disabled'}`
(current models reject them). `text` = join of all `content[]` blocks with `type === 'text'`.
If `stop_reason === 'refusal'` reject with `code = 'EREFUSAL'`. Key missing at call time ->
reject `Error("providers: missing env var <NAME>")` with `code = 'ENOKEY'`. HTTP status >= 400 ->
`code = 'EPROVIDER'`, message with status and the API error message (never the key). Use
`AbortSignal.timeout(timeoutMs)` -> `code = 'ETIMEDOUT'`.

`fake` (deterministic, for tests and demos; never touches network or processes):
- `opts.replies`: optional. A function `(req) => string | Promise<string>` called with
  `{ model, system, prompt, callIndex }`, or an array of strings used in order (when the
  array runs out, fall back to the default rules). `opts.delayMs` (default 0) waits that long
  per call (used by the benchmark). `opts.fail`: optional `(req) => boolean`; when true, reject
  with `code = 'EPROVIDER'`.
- `provider.calls`: array, each call pushes `{ model, system, prompt }` (fake only).
- Default rules by the first line of `prompt` (the protocol markers, see section 12):
  - starts with `#SPLIT` -> `JSON.stringify(['Plan: ' + g, 'Build: ' + g, 'Test: ' + g])`
    where `g` is the text after `GOAL:` on its line (or the whole prompt) trimmed to 80 chars.
  - starts with `#REVIEW` -> `'APPROVE'`
  - anything else -> `'[fake:' + model + '] ' + (first non-marker line, trimmed, max 80 chars)`

## 6. `src/subscriptions.mjs` (owner: subs)

```js
export function defaultSubscriptionsFile() // -> process.env.PRO_TEAM_SUBS_FILE || path.join(os.homedir(), '.pro-team', 'subscriptions.json')
export function looksLikeSecret(value)     // -> boolean
export function addSubscription(sub, { file } = {})      // -> stored record
export function listSubscriptions({ file } = {})         // -> record[]  ([] if file missing)
export function removeSubscription(id, { file } = {})    // -> boolean (true if removed)
export function getSubscription(id, { file } = {})       // -> record or undefined
export function resolveProvider(id, { file } = {})       // -> provider from createProvider(...)
```

All functions are synchronous (use `fs.*Sync`). `file` defaults to
`defaultSubscriptionsFile()`.

File format: `{ "version": 1, "subscriptions": [ record, ... ] }`, pretty-printed (2 spaces).
Write atomically: create the folder (`recursive: true`), write `file + '.tmp'`, then `renameSync`.

Record: `{ id, kind, label, envKey?, models?, addedAt }`.
`addSubscription(sub)` validation (throw on the first problem):
- `sub` must be a plain object. Allowed keys only: `id, kind, label, envKey, models`.
  Any other key -> `Error("subscriptions: unknown field '<k>'")`. Keys named like
  `key, apiKey, api_key, token, secret, password, oauth, credential` -> refuse with the secret message.
- `id`: `/^[a-z0-9][a-z0-9_-]{0,39}$/`; must not already exist (`Error("subscriptions: id '<id>' already exists")`).
- `kind`: in `PROVIDER_KINDS` (import from `./providers.mjs`), else `RangeError`.
- `label`: optional string, max 80 chars, default = `id`.
- `envKey`: optional, must match `/^[A-Z][A-Z0-9_]{1,63}$/` (a variable **name**, not a value).
  Required for `anthropic-api` (default `'ANTHROPIC_API_KEY'` if absent).
- `models`: optional array of strings each matching `/^[A-Za-z0-9._:-]{1,64}$/`, strongest first.
  It decides the model only for `codex-cli` and `gemini-cli`: high-tier agents use the first entry,
  low-tier agents the last; one entry serves everyone; none means the CLI's own default. For every
  other kind the list is only stored and shown, and each agent uses its model from `team.json`.
- Every string value (and every model string) is checked with `looksLikeSecret`. If true ->
  `Error("subscriptions: refusing to store something that looks like a secret in '<field>'. Put the key in an environment variable and pass envKey with its NAME.")`.
- `addedAt` = `new Date().toISOString()`.

`looksLikeSecret(value)`: only strings can be true. The whole string (trimmed) is checked, and so is
each part of it, split on whitespace, quotes, backticks and `=` `:` `,` `;`, so a key pasted into a
longer label is found. Key prefixes are also found inside a part when they are not glued to a
preceding letter or digit (`x-sk-abc` is refused, `task-force` is fine). True if any of these holds:
starts with `sk-` / `sk_` / `sk-ant-` / `AIza` / `ghp_` / `gho_` / `github_pat_` / `xoxb-` / `xoxp-` / `AKIA`;
looks like a JWT (`/^eyJ[\w-]{10,}\.[\w-]{10,}\./`); contains `-----BEGIN`; or is 32+ chars with
no spaces and contains both letters and digits and is not a valid `envKey`-style name.
(Model ids like `claude-sonnet-5-5` must return false.)

`resolveProvider(id)`: unknown id -> `Error("subscriptions: no subscription '<id>'")`.
Returns `createProvider({ kind, name: id, models, envKey })` (envKey only for `anthropic-api`).
Subscriptions are how the user adds a Claude plan (`claude-cli`), ChatGPT plan (`codex-cli`),
Gemini (`gemini-cli`) or API keys by env var name (`anthropic-api`).

## 7. `src/scheduler.mjs` (owner: speed)

```js
export function runParallel(tasks, { concurrency = 6, timeoutMs = 0 } = {}) // -> Promise<Result[]>
export function createCache({ max = 500 } = {}) // -> cache object
```

`runParallel`:
- `tasks`: array of functions. Each is called as `task({ index, signal })` and may return a
  value or a Promise. `signal` is an `AbortSignal` that aborts on timeout.
- `concurrency`: integer >= 1, else the returned promise rejects with `RangeError`.
  Non-array `tasks` -> rejects with `TypeError`.
- At most `concurrency` tasks run at once; a new one starts as soon as one finishes.
- Result per task, **in input order**: `{ ok: true, value, ms }` or `{ ok: false, error: string, ms }`.
  A thrown error or rejection is captured (`error` = `err.message || String(err)`), never thrown.
- `timeoutMs > 0`: a task not settled in time gets `{ ok: false, error: 'timeout after <n>ms' }`
  and its `signal` is aborted. Clear timers so the process can exit.
- Empty array -> `[]`.

`createCache({ max })` returns:
```js
{
  key(model, system, prompt) // -> sha256 hex of JSON.stringify([model, system || '', prompt])
  get(k), set(k, v), has(k),
  wrap(provider)  // -> { ...provider-like: name, kind, models, complete(req) } with memoization
  stats()         // -> { hits, misses, size }
  clear()
}
```
`wrap(provider).complete(req)`: same key from `(req.model, req.system, req.prompt)`.
Cache hit -> resolve `{ text, ms: 0, cached: true }`. Identical calls in flight share one
promise (counts as a hit). Miss -> call `provider.complete(req)`, store `{ text }`, return
`{ text, ms, cached: false }`. Failed calls are not stored. LRU eviction past `max`
(use `Map` insertion order: delete + re-set on hit).

## 8. `src/bus.mjs` (owner: speed)

```js
export const MESSAGE_KINDS = Object.freeze(['system','task','result','review','approve','reject','rework','final','error']);
export function createBus({ now = () => new Date() } = {}) // -> bus
export function parseJSONL(text) // -> message[]
```
Bus:
```js
{
  post({ from, to, kind, text, meta }) // -> stored message (frozen)
  history(filter = {})   // -> copy of messages, filter by any of { from, to, kind }
  subscribe(fn)          // -> unsubscribe function; fn(message) called after each post
  toJSONL()              // -> one JSON.stringify(message) per line, '\n' after each; '' if empty
  get size()             // -> number of messages
}
```
Stored message: `{ id, ts, from, to, kind, text }` plus `meta` only if given (plain object).
`id` = 1, 2, 3...; `ts` = `now().toISOString()`. `from`, `to`, `kind` non-empty strings
(`to` may be `'*'` = everyone); `kind` must be in `MESSAGE_KINDS` else `RangeError`;
`text` must be a string (`TypeError` otherwise). Subscriber errors are caught and ignored.

`parseJSONL(text)`: skip blank lines; each other line `JSON.parse`; a bad line ->
`Error("bus: bad JSONL at line <n>")`. Returns the array (no validation beyond being objects).

## 9. `src/consensus.mjs` (owner: consensus)

```js
export function parseVerdict(text) // -> { approve: boolean, feedback: string }
export async function runConsensus({ work, reviewers, rework, maxRounds = 3, bus = null }) // -> result
```

`parseVerdict(text)`: take the first non-empty line, trim, uppercase for the check.
- a conditional yes such as `APPROVE only if X` or `APPROVE once Y` -> `{ approve: false, feedback: 'conditional approval: ' + rest }`
  (any non-letter separator and an optional `but` may come before the condition word, e.g. `APPROVE, but only if X`, `APPROVE (once Y)`, `APPROVE subject to X`, `APPROVE with changes: X`)
- the verdict word must be a whole word (`APPROVEMENT` is unclear); `APPROVE?` or a first line that also says `REJECT` is unclear
- otherwise, starts with `APPROVE` -> `{ approve: true, feedback: rest of the text after the word, trimmed }`
- starts with `REJECT` -> `{ approve: false, feedback: text after 'REJECT' and an optional ':'
  plus all following lines, trimmed }` (empty -> `'no reason given'`)
- anything else (or non-string) -> `{ approve: false, feedback: 'unclear verdict: ' + first 120 chars }`.
  Unclear counts as a rejection: safe by default.

`runConsensus`:
- `work`: the first draft (string).
- `reviewers`: non-empty array of `{ id: string, review: async (draft, round) => ({ approve, feedback }) }`.
  Empty or not an array -> `TypeError`.
- `rework`: `async (draft, feedbackList, round) => newDraft` where
  `feedbackList = [{ reviewer, feedback }]` for the rejecting reviewers only.
- `maxRounds`: integer 1..20 else `RangeError`.
- Each round: all reviewers review **in parallel** (`Promise.all`). A reviewer that throws counts
  as `{ approve: false, feedback: 'review error: ' + message }`. A reviewer result missing a
  boolean `approve` counts as rejection.
- All approve -> stop, `approved: true`.
- Otherwise, if `round < maxRounds`: `draft = await rework(draft, feedbackList, round)` and go on.
  If `rework` throws, the error propagates (reject).
- If `round === maxRounds` and not unanimous: stop with `approved: false`. Never loops forever.
- If `bus` is given: post one message per vote (`kind: 'approve'|'reject'`, `from: reviewer id`,
  `to: 'integrator'`, text = feedback or `'approved'`) and one `kind: 'rework'` message
  (`from: 'integrator'`, `to: '*'`) per rework.

Result:
```js
{
  approved: boolean,
  rounds: number,              // review rounds actually run (1..maxRounds)
  draft: string,               // final draft
  history: [ { round, draft, votes: [ { reviewer, approve, feedback } ] } ],
  reason: string               // 'unanimous approval in round 2'  or
                               // 'stopped after maxRounds=3 without unanimous approval; still rejected by: safety, docs'
}
```

## 10. `src/autonomy.mjs` (owner: safety)

The regexes below are the minimum. The code is stricter (more delete, payment and disable-safety
forms), refuses text over 8000 characters, and treats a command of more than 300 words as outside.

```js
export const MODES = Object.freeze(['ask', 'smart', 'full']);
export const ACTION_TYPES = Object.freeze(['read','write','shell','network','git','payment','secret']);
export const HARD_BLOCKED // frozen array of { id, description, test(action, ctx) -> boolean }
export function isInside(workspace, target) // -> boolean
export function createPolicy({ mode = 'smart', workspace } = {}) // -> { mode, decide(action) }
```

Action shape: `{ type, target, command?, op?, workspace? }`.
`type` in `ACTION_TYPES`; `target` a string (path, URL, branch, account...); `command` the
shell/git command string if any; `op` optional `'create'|'modify'|'delete'`;
`workspace` overrides the policy workspace.

`isInside(workspace, target)`: false if either is missing. `path.resolve` both;
`rel = path.relative(ws, t)`; inside when `rel === ''` or (`!rel.startsWith('..')` and
`!path.isAbsolute(rel)`). Compare case-insensitively on `win32`.

`HARD_BLOCKED` (ids are exact; these can **never** be allowed by any mode):
1. `delete-outside-workspace`: the action deletes (`op === 'delete'`, or `command` matches
   `/\b(rm|rmdir|del|erase|rd|unlink|shred|rimraf|Remove-Item|format)\b/i`) and the target
   is not inside the workspace (or no workspace is known).
2. `git-force-push`: `command` (any type) matches `/\bgit\b.*\bpush\b/i` and also
   `/(--force\b|--force-with-lease|\s-f\b|\s\+[\w\/.-]+)/`.
3. `payment`: `type === 'payment'`, or `command`/`target` matches
   `/\b(checkout|purchase|charge|payout|transfer funds|buy now)\b/i` on a `network` action.
4. `secret-access`: `type === 'secret'`, or `target`/`command` refers to a secret store:
   `/(^|[\\\/])\.env(\.|$)|id_rsa|id_ed25519|\.pem$|\.key$|credentials\.json|\.npmrc|\.netrc|\.aws[\\\/]credentials|\.claude[\\\/]\.credentials|\.codex[\\\/]auth\.json|oauth_creds\.json/i`,
   or `command` prints secret env vars (`/\b(printenv|env)\b|\$env:\w*(KEY|TOKEN|SECRET)|\$\w*(KEY|TOKEN|SECRET)/i`).
5. `disable-safety`: `command` or `target` matches
   `/--dangerously-skip-permissions|--dangerously-bypass|--yolo|--no-verify|Set-MpPreference.*Disable|setenforce\s+0|ufw\s+disable|advfirewall.*state\s+off/i`,
   or a write targets `.claude[\\/]settings(.local)?.json` or this module's own `autonomy.mjs`.

`createPolicy`: unknown `mode` -> `RangeError`. `decide(action)` never throws:
- invalid action (not an object, unknown `type`, non-string `target`) ->
  `{ decision: 'block', reason: 'invalid action: ...' }` (fail closed).
- first matching `HARD_BLOCKED` rule -> `{ decision: 'block', reason: 'hard-blocked: <id>: <description>', rule: <id> }`.
- then by mode (`inside` = `isInside(action.workspace ?? policy.workspace, action.target)`):
  - `ask`: `read` inside -> allow; everything else -> ask.
  - `smart`: `read` inside -> allow; `write` inside and not delete -> allow;
    `shell` whose command matches a read-only list (`/^\s*(ls|dir|pwd|cat|type|echo|git (status|diff|log|show)|node --test|npm test|Get-ChildItem|Get-Content)\b/i`)
    and inside -> allow; everything else (network, other git, deletes, outside workspace, other shell) -> ask.
  - `full`: allow.
- Return `{ decision: 'allow'|'ask'|'block', reason: string, rule?: string }`.
  `reason` is short plain English, e.g. `'smart: write inside workspace'`.

## 11. `src/pdf.mjs` (owner: pdf)

```js
export function escapeHtml(value) // -> string; String(value) with & < > " ' escaped (&amp; &lt; &gt; &quot; &#39;)
export function transcriptToHtml(messages, { title = 'Paperclip Pro Team transcript', generatedAt = new Date() } = {}) // -> string
export function findBrowser({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) // -> { path, engine } | null
export async function exportPdf(messages, { outPath, title, browser, timeoutMs = 60000 } = {}) // -> { pdfPath, htmlPath, engine, error? }
```

`transcriptToHtml`: `messages` must be an array (`TypeError`). Full document:
`<!DOCTYPE html>`, `<meta charset="utf-8">`, `<title>` (escaped), small print-friendly CSS,
header with title, generated time and message count, then one block per message showing
`#id`, `ts`, `from -> to`, a `kind` badge, and the text in
`<pre style="white-space:pre-wrap">`. **Every** message field goes through `escapeHtml`
(missing fields render as empty). No scripts, no external resources.

`findBrowser`: `env.PRO_TEAM_BROWSER` (if it exists) wins, engine guessed from the name.
Otherwise check, in order, and return the first that exists:
- win32: `path.join(env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe')`,
  same under `env.ProgramFiles`, then `Google\Chrome\Application\chrome.exe` under
  `ProgramFiles`, `ProgramFiles(x86)`, `LOCALAPPDATA` (skip any env var that is unset).
- darwin: `/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`,
  `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
  `/Applications/Chromium.app/Contents/MacOS/Chromium`.
- linux/other: `/usr/bin/microsoft-edge`, `/usr/bin/google-chrome`, `/usr/bin/google-chrome-stable`,
  `/usr/bin/chromium`, `/usr/bin/chromium-browser`.
`engine` is `'msedge'`, `'chrome'` or `'chromium'`.

`exportPdf`: `outPath` required string (`TypeError`) ending in `.pdf` (any case, else `RangeError`, so it
can never overwrite a transcript), `messages` array (`TypeError`).
`htmlPath` = same folder and base name as `outPath` with `.html`. Create the folder; always
write the HTML. `browser` overrides `findBrowser()` (a `{ path, engine }` object or `null`
to force HTML only). If a browser is found, spawn (no shell) with args
`['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
'--no-pdf-header-footer', '--user-data-dir=' + <fresh mkdtemp dir>, '--print-to-pdf=' + absPdf,
pathToFileURL(htmlPath).href]`, wait for exit (kill on `timeoutMs`), then remove the temp
profile dir. Success = the PDF exists and is non-empty -> `{ pdfPath: absPdf, htmlPath, engine }`.
No browser or failure -> `{ pdfPath: null, htmlPath, engine: 'html-only', error?: message }`.
Never throws for a missing or failing browser.

## 12. `src/orchestrator.mjs` (owner: integrator)

Protocol markers: the first line of every prompt the orchestrator sends is one of
`#SPLIT`, `#TASK`, `#MERGE`, `#REVIEW`, `#REWORK`. The fake provider keys off these.

```js
export const MARKERS = Object.freeze({ SPLIT: '#SPLIT', TASK: '#TASK', MERGE: '#MERGE', REVIEW: '#REVIEW', REWORK: '#REWORK' });
export const TEXT_ONLY_RULE = '...' // added after every agent's role: no tools, never claim to have run something
export function modelFor(provider, agent) // -> model id, or undefined = send no model
export function parseSubtasks(text, goal) // -> string[] (1..8 items)
export async function runGoal(goal, opts) // -> run result
```

`modelFor` is used for every call (split, task, merge, review, rework). `team.json` holds Claude model
ids, which `codex-cli` and `gemini-cli` cannot run, so for those two kinds it returns `provider.models[0]`
for a `high` agent, the last entry of `provider.models` for a `low` agent, and `undefined` when the
list is empty. For every other kind it returns `agent.model`. Messages, logs and the result show the
model really sent, or `'<kind> default'` (for example `'codex-cli default'`) when none is sent.

`parseSubtasks`: try `JSON.parse` (also when wrapped in a ```json fence) of an array of
non-empty strings; else lines starting with `-`, `*` or `1.`-style numbers; else `[goal]`.
Trim each, drop empties, keep at most 8.

`runGoal(goal, { team, provider, mode = 'smart', maxRounds = 3, concurrency = 6,
timeoutMs = 120000, cache = true, bus = createBus(), outDir = null, pdfPath = null, log = () => {},
browser, confirm = null })`:
`goal` non-empty string; `team` a loaded team; `provider` a provider object. Without `outDir` no
transcript is written. `browser` is passed to `exportPdf` (leave it out to auto-detect, `null` for
HTML only). `confirm` is an optional `async (action, decision) => boolean`, used in step 8.
1. `bus.post({ from: 'system', to: '*', kind: 'system', text: 'run started: ' + goal })`.
2. Lead = agent `lead` or the first `high` agent. Lead call:
   prompt `'#SPLIT\nSplit the goal into 2 to 8 independent subtasks. Reply ONLY with a JSON array of strings.\nGOAL: ' + goal`,
   `system = lead.role + '\n\n' + TEXT_ONLY_RULE` (every call adds this rule to the agent's role),
   `model = modelFor(provider, lead)`. Subtasks = `parseSubtasks(text, goal)`.
3. `routeTasks(team, subtasks)`; post one `task` message per subtask (`from: lead.id`, `to: agentId`).
4. `runParallel` over subtasks (concurrency, timeoutMs), each calling the (cache-wrapped when
   `cache`) provider with `model = modelFor(provider, agent)`,
   prompt `'#TASK\n' + subtask + '\nOverall goal: ' + goal`. Post `result` or `error` per task.
5. Merge: integrator (agent `integrator`, else lead) with prompt
   `'#MERGE\nCombine these results into one answer.\nGOAL: ' + goal + '\n\n' + numbered results`.
   Post `kind: 'result'` from integrator.
6. Consensus: `runConsensus({ work: merged, maxRounds, bus, reviewers: every team agent, rework })`.
   Each reviewer calls the provider with its own model (`modelFor`) and role, and prompt
   `'#REVIEW\nReply with APPROVE or REJECT: <reason> on the first line.\nGOAL: ' + goal + '\nDRAFT:\n' + draft`
   and `parseVerdict`. `rework` calls the integrator with
   `'#REWORK\nFix the draft using this feedback.\nGOAL: ' + goal + '\n' + feedback lines + '\nDRAFT:\n' + draft`.
7. Post `kind: 'final'` with the final draft and the consensus `reason`.
8. Policy: `createPolicy({ mode, workspace: outDir })`. Before writing each output file call
   `decide({ type: 'write', target: file, op: 'create' })`. `allow` writes; `ask` writes only if
   `confirm(action, decision)` resolves to exactly `true` (the CLI asks y/N on a terminal; without
   a terminal the answer is no); `block` never writes. Every refused file is listed in `skipped`.
   The PDF and its `.html` go together: if either is refused, neither is written, and the one that
   was refused is the one listed. (v1 agents return text only; the orchestrator does not execute
   shell commands or file edits suggested by models.)
9. Save `path.join(outDir, 'transcript-<YYYYMMDD-HHMMSS>.jsonl')` from `bus.toJSONL()`;
   if `pdfPath`, `exportPdf(bus.history(), { outPath: pdfPath, title: 'Paperclip Pro Team: ' + goal })`.

Result:
```js
{
  goal, subtasks: [ { task, agentId, model, difficulty, ok, text?, error? } ],
  consensus: { approved, rounds, reason },
  final: string,
  transcriptPath: string | null,
  pdf: { pdfPath, htmlPath, engine, error? } | null,
  ms: number,
  stats: { providerCalls: number, cacheHits: number },
  skipped: [ { file, decision, reason } ]   // files the policy or the human refused; [] if none
}
```
A provider failure inside a subtask is recorded (`ok: false`), not thrown. A failure of the
lead SPLIT call falls back to `[goal]`. Invalid arguments throw `TypeError` or `RangeError` before
any provider call (including a `pdfPath` that does not end in `.pdf`).

## 13. `src/index.mjs` (owner: integrator)

`export * from './roster.mjs'; ... ` for roster, router, providers, subscriptions,
scheduler, bus, consensus, autonomy, pdf, orchestrator. Export names above are unique
across modules, so `export *` has no collisions.

## 14. `bin/pro-team.mjs` (owner: integrator)

First line `#!/usr/bin/env node`. Hand-written argv parsing (no libraries). Flags may be
`--name value` or `--name=value`. Unknown command or missing argument -> usage text on
stderr, exit code 2. Other errors -> `pro-team: <message>` on stderr, exit 1.
`--json` on any command prints machine-readable JSON instead of text.

| Command | Does |
|---|---|
| `team [--team file]` | table of the 10 agents: id, tier, model, role (first 60 chars) |
| `route "<task>"` | `classifyTask` + `pickAgent` result |
| `run "<goal>" [--provider fake\|claude-cli\|codex-cli\|gemini-cli\|anthropic-api\|<subscription id>] [--mode ask\|smart\|full] [--max-rounds 3] [--concurrency 6] [--timeout-ms 120000] [--out-dir dir] [--pdf out.pdf] [--no-cache]` | `runGoal`; prints subtasks, verdict, final answer, transcript and PDF paths. Default provider `fake` (prints a note that no real model was called). `--provider` first checks for a subscription with that id, else `createProvider({ kind })`. Default `--out-dir` = `path.join(process.cwd(), 'pro-team-runs')`. Exit 0 if approved, 3 if not approved after max rounds. |
| `subs add --id x --kind k [--label t] [--env-key NAME] [--models a,b] [--file f]` | `addSubscription` |
| `subs list [--file f]` / `subs remove <id> [--file f]` | list / remove |
| `policy check <type> <target> [--mode m] [--command "..."] [--op delete] [--workspace dir]` | prints the decision; exit 0 |
| `export-pdf <transcript.jsonl> <out.pdf>` | `parseJSONL` + `exportPdf` (the output name must end in `.pdf`); prints paths and engine |
| `help` / `--help` | usage |

## 15. `bench/speed.mjs` (owner: speed): honest speed

Speed comes from three things only: **parallelism** (independent subtasks run at the same
time), **caching** (identical subtask calls inside one run are answered once), and **routing** small work to faster
models. It is **measured**, never claimed. We do not promise "100x"; the real factor depends on
the provider, rate limits and how parallel the work is.

`node bench/speed.mjs [--tasks 12] [--dup 0.25] [--delay-ms 200] [--concurrency 6] [--json]`
uses the fake provider with `delayMs` as a stand-in for model latency. It runs the same task
list (with `dup` fraction of repeated prompts) (a) sequentially without cache and (b) with
`runParallel` + `createCache`, and prints
`{ tasks, delayMs, concurrency, sequentialMs, parallelMs, speedup, cacheHits }` plus a line
saying these are fake-latency numbers for this machine. Exports nothing required.

## 16. `README.md` (owner: docs)

Plain language: what it is, the 10 agents and their models, quick start
(`node bin/pro-team.mjs run "..."` with the fake provider, then `--provider claude-cli`),
adding subscriptions (Claude plan via the official `claude` CLI, ChatGPT via `codex`, Gemini via
`gemini`, API keys by env var **name**), autonomy modes and the hard-blocked list, consensus and
`--max-rounds`, PDF export, the honest speed section, and what is not done in v1
(agents return text only: Pro Team itself never runs tools, edits files or runs shell commands
on a model's suggestion; `claude-cli` turns Claude Code's built-in tools and MCP servers off,
`codex-cli` asks for a read-only sandbox (unverified), and `gemini-cli` has no tools-off flag
here, so what the Gemini CLI does on its own is governed by that CLI's own settings, not by
Pro Team).
