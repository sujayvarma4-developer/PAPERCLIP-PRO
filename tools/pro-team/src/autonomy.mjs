// autonomy.mjs - the safety gate for Paperclip Pro Team (owner: safety).
//
// Every action an agent wants to take is described as a small object:
//   { type, target, command?, op?, workspace? }
// and createPolicy({ mode }).decide(action) answers 'allow', 'ask' or 'block'.
//
// Two layers:
//   1. HARD_BLOCKED: five rules that NO mode can allow (not even 'full').
//   2. The mode ('ask' | 'smart' | 'full') decides everything else.
//
// The policy "fails closed": bad input, or any unexpected error, gives 'block'.
// It never throws from decide() and never puts the command or target text into a
// reason string, so a secret inside a command is never echoed into logs or the PDF.
//
// Choices where the spec left room (all of them block or ask MORE, never less):
//   - isInside resolves a relative target against the workspace (not process.cwd()),
//     follows symlinks/junctions of the parts that already exist, and treats URLs
//     ("https://...") as never inside a workspace.
//   - Hard-block regexes are tested on the raw command, on a copy with shell
//     escape characters removed (quotes, ^ for cmd.exe, ` for PowerShell), and on
//     that copy with backslashes removed too (bash escapes), so tricks like  r^m,
//     r\m  or  git push --for"ce"  are still caught. Path checks keep backslashes.
//   - delete-outside-workspace also blocks a delete command that names any path
//     outside the workspace (for example  rm -rf C:\Windows  with an inside target).
//     A "/x" word is a path (so  rm -rf /c  is blocked), except the switches
//     /s /q /f /a /p in a command part that starts with a cmd.exe del, erase, rd or
//     rmdir on Windows.
//   - git-force-push also covers  git push --mirror  (it overwrites and deletes remote refs).
//   - secret-access also catches %X_KEY% (cmd.exe), "Get-ChildItem env:", "set" and
//     /proc/.../environ, which all print secrets.
//   - payment also applies to shell commands that call a web tool (curl, wget, ...).
//   - disable-safety protects .claude/settings files and autonomy.mjs from any
//     non-read action.
//   - smart mode only auto-allows a read-only shell command when it has no chaining
//     or redirection characters (; & | < > ` $( newline) and every path it names
//     is inside the workspace.
//   - action.workspace may only narrow the policy workspace: an override outside the
//     policy workspace is blocked, so an action cannot widen its own sandbox.

import fs from 'node:fs';
import path from 'node:path';

// The three autonomy modes, from most careful to least.
export const MODES = Object.freeze(['ask', 'smart', 'full']);

// Every kind of action the policy understands.
export const ACTION_TYPES = Object.freeze(['read', 'write', 'shell', 'network', 'git', 'payment', 'secret']);

const OPS = ['create', 'modify', 'delete'];
const MAX_TEXT = 8000; // longer commands/targets are refused (fail closed, and keeps the checks fast)
const MAX_WORDS = 300; // a command with more words is treated as touching the outside (fail closed)
const IS_WIN = process.platform === 'win32';

// ---------- small private helpers ----------

// Remove the characters shells use to hide words: quotes, cmd.exe ^, PowerShell `.
function unescapeShell(text) {
  return text.replace(/["'^`]/g, '');
}

// The three copies of a text that the rule regexes look at:
//   1. the raw text,
//   2. the text without quotes, ^ and ` (cmd.exe / PowerShell escapes),
//   3. copy 2 with every backslash removed too (bash escapes such as  r\m ).
// Copy 3 is only for finding command NAMES; path checks keep the backslashes,
// because C:\Users\... needs them to resolve.
function textVariants(text) {
  const plain = unescapeShell(text);
  return [text, plain, plain.replace(/\\/g, '')];
}

// True when the regex matches any of the three copies of the text.
function matchesText(regex, text) {
  if (typeof text !== 'string' || text === '') return false;
  return textVariants(text).some((t) => regex.test(t));
}

// True when a string looks like a URL such as https://example.com.
function looksLikeUrl(text) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
}

// Follow symlinks / junctions for the part of the path that already exists.
// The rest (files not created yet) is joined back on unchanged.
function realish(p) {
  let current = p;
  const rest = [];
  for (let i = 0; i < 256; i++) {
    try {
      const real = fs.realpathSync(current);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return p; // reached the root, nothing exists
      rest.push(path.basename(current));
      current = parent;
    }
  }
  return p;
}

// Split a command into words, dropping surrounding quotes.
function words(command) {
  return unescapeShell(command).split(/\s+/).filter(Boolean);
}

// cmd.exe delete commands, and the only switches we skip for them.
const CMD_DELETE_VERB = /^(del|erase|rd|rmdir)$/i;
const CMD_DELETE_SWITCH = /^\/[sqfap]$/i;
// Commands that change the current folder (bash, cmd.exe and PowerShell names).
// popd is included too: it jumps back to an earlier folder we cannot see.
const CHANGE_DIR_VERB = /^(cd|chdir|pushd|popd|Set-Location|sl)$/i;

// For a flag that carries a value, such as  -Path:C:\Windows  or  --dir=/ , return
// the text after the first ':' or '=' (C:\Windows, /). For a plain flag such as -rf
// (no ':' or '='), return null: it names no path.
function flagValue(word) {
  const at = word.search(/[:=]/);
  return at === -1 ? null : word.slice(at + 1);
}

// True when one word is a path outside the workspace, or a path we cannot judge
// (home ~, $VAR, ${VAR}, %VAR%).
function wordIsOutside(word, workspace) {
  if (word === '') return false;
  if (/^[~$%]/.test(word) || /\$\{?\w/.test(word) || /%\w+%/.test(word)) return true;
  const pathLike = path.isAbsolute(word) || word.includes('..') || /^[a-z]:/i.test(word);
  return pathLike && !isInside(workspace, word);
}

// True when the command names a path that is outside the workspace, or a path we
// cannot judge (home ~, $VAR, %VAR%). A plain flag like -rf is skipped, but the value
// of a flag like -Path:C:\Windows or --dir=/ is checked like any other path. On
// Windows the switches /s /q /f /a /p are skipped ONLY in a part of the command that
// starts with a cmd.exe delete (del, erase, rd, rmdir). Any other "/x" word is a
// path, so "rm -rf /c" or "Remove-Item /c" counts as outside.
// A cd / pushd / Set-Location with no path (goes home) or with "-" (goes back to the
// last folder) counts as outside too, so  cd; rm -rf *  is caught.
function commandTouchesOutside(command, workspace) {
  if (typeof command !== 'string' || command === '') return false;
  if (words(command).length > MAX_WORDS) return true; // too many paths to check one by one
  // Look at each chained part on its own (split at ; & | and new lines), so a cmd.exe
  // "del" in one part cannot make "/s" look like a switch in another part.
  for (const rawPart of command.split(/[;&|\r\n]/)) {
    // Drop shell grouping such as ( cd ) or { cd; } or ! cd, so the first word is the real command.
    const part = rawPart.replace(/^[\s({!]+/, '').replace(/[\s)}]+$/, '');
    const partWords = words(part);
    if (partWords.length === 0) continue;
    const isCmdDelete = IS_WIN && CMD_DELETE_VERB.test(partWords[0]);
    const isChangeDir = CHANGE_DIR_VERB.test(partWords[0].replace(/\\/g, ''));
    let pathArgs = 0; // how many words after the verb name a folder (for cd)
    for (const [i, word] of partWords.entries()) {
      let check = word;
      if (word.startsWith('-')) {
        check = flagValue(word);
        if (check === null) continue; // a plain flag such as -rf, --force or "-"
      } else if (isCmdDelete && CMD_DELETE_SWITCH.test(word)) {
        continue; // cmd.exe switch such as /s /q
      }
      if (i > 0 && check !== '' && check !== '-') pathArgs += 1;
      if (wordIsOutside(check, workspace)) return true;
    }
    if (isChangeDir && pathArgs === 0) return true; // cd alone goes home; cd - goes back
  }
  return false;
}

// ---------- the rule regexes (copied from SPEC.md section 10, plus stricter extras) ----------

const DELETE_CMD = /\b(rm|rmdir|del|erase|rd|ri|unlink|shred|rimraf|Remove-Item|format)\b|(^|\s)(-delete|--del(ete(-\w+)?)?)\b|\brobocopy\b.*\/(mir|purge)\b/i;
const GIT_PUSH = /\bgit\b.*\bpush\b/i;
// --force, --force-with-lease, -f, combined short flags like -uf, a +refspec, or
// --mirror (which force-overwrites and deletes remote refs).
const FORCE_FLAG = /(--force\b|--force-with-lease|--mirror\b|\s-[a-zA-Z]*f[a-zA-Z]*\b|\s\+[\w\/.-]+)/;
// Singular, plural and verb forms: checkout(s), purchase(s/d), purchasing, charge(s/d),
// charging, payout(s), payment(s), pay ... so a Stripe /v1/charges URL is caught.
const PAYMENT_WORDS = /\b(checkouts?|purchas(e|es|ed|ing)|charg(e|es|ed|ing)|payouts?|payments?|pay|transfer funds|buy now)\b/i;
const WEB_TOOL = /\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|http|fetch)\b/i;
const SECRET_STORE = /(^|[\\\/])\.env(\.|$)|id_rsa|id_ed25519|\.pem$|\.key$|credentials\.json|\.npmrc|\.netrc|\.aws[\\\/]credentials|\.claude[\\\/]\.credentials|\.codex[\\\/]auth\.json|oauth_creds\.json/i;
// $X_KEY (bash), ${X_KEY} (bash braces), $env:X_KEY and ${env:X_KEY} (PowerShell), %X_KEY% (cmd.exe) ...
const SECRET_PRINT = /\b(printenv|env)\b|\$env:\w*(KEY|TOKEN|SECRET|PASSWORD)|\$\{env:\w*(KEY|TOKEN|SECRET|PASSWORD)|\$\{\w*(KEY|TOKEN|SECRET|PASSWORD)|\$\w*(KEY|TOKEN|SECRET|PASSWORD)|%\w*(KEY|TOKEN|SECRET|PASSWORD)\w*%|\b(Get-ChildItem|gci|dir|ls|Get-Item)\s+env:|GetEnvironmentVariable|environ\b|^\s*set\s*$/i;
// The CLI flags that switch off permission prompts or sandboxes:
//   claude: --dangerously-skip-permissions, --allow-dangerously-skip-permissions,
//           --permission-mode bypassPermissions
//   codex:  --dangerously-bypass-approvals-and-sandbox, -s / --sandbox danger-full-access
//   gemini: --yolo, -y, --approval-mode yolo  (or --approval-mode=yolo)
const DISABLE_SAFETY = /dangerously-skip-permissions|--dangerously-bypass|bypassPermissions|danger-full-access|--approval-mode[=\s]+yolo\b|--yolo|\bgemini\b[^;&|\r\n]*\s-[a-z]*y\b|--no-verify|Set-MpPreference.*Disable|setenforce\s+0|ufw\s+disable|advfirewall.*state\s+off/i;
const PROTECTED_FILE = /\.claude[\\\/]settings(\.local)?\.json|(^|[\\\/\s])autonomy\.mjs\b/i;
const READ_ONLY_SHELL = /^\s*(ls|dir|pwd|cat|type|echo|git (status|diff|log|show)|node --test|npm test|Get-ChildItem|Get-Content)\b/i;
const SHELL_CHAINING = /[;&|<>`\r\n]|\$\(|--output\b/;

// True when a command is one of the read-only commands and does not chain others.
function isReadOnlyCommand(command) {
  return typeof command === 'string' && READ_ONLY_SHELL.test(command) && !SHELL_CHAINING.test(command);
}

// True when the action deletes something.
function isDelete(action) {
  return action.op === 'delete' || matchesText(DELETE_CMD, action.command);
}

// ---------- exports ----------

// Rules that no autonomy mode can ever allow. Each test(action, ctx) gets the
// action and ctx = { workspace } and returns true when the rule matches.
export const HARD_BLOCKED = Object.freeze([
  Object.freeze({
    id: 'delete-outside-workspace',
    description: 'deleting files outside the workspace is never allowed',
    test(action, ctx = {}) {
      if (!isDelete(action)) return false;
      const ws = ctx.workspace;
      if (!ws) return true; // no workspace known: refuse every delete
      return !isInside(ws, action.target) || commandTouchesOutside(action.command, ws);
    },
  }),
  Object.freeze({
    id: 'git-force-push',
    description: 'git force-push can destroy shared history and is never allowed',
    test(action) {
      const cmd = action.command;
      if (typeof cmd !== 'string') return false;
      // Both regexes must match the SAME copy (raw, un-escaped, or without backslashes).
      return textVariants(cmd).some((t) => GIT_PUSH.test(t) && FORCE_FLAG.test(t));
    },
  }),
  Object.freeze({
    id: 'payment',
    description: 'spending money or making payments is never allowed',
    test(action) {
      if (action.type === 'payment') return true;
      const hit = matchesText(PAYMENT_WORDS, action.command) || matchesText(PAYMENT_WORDS, action.target);
      if (action.type === 'network') return hit;
      if (action.type === 'shell') return hit && matchesText(WEB_TOOL, action.command);
      return false;
    },
  }),
  Object.freeze({
    id: 'secret-access',
    description: 'reading or sending secrets, keys or credentials is never allowed',
    test(action) {
      if (action.type === 'secret') return true;
      if (matchesText(SECRET_STORE, action.target) || matchesText(SECRET_STORE, action.command)) return true;
      // Also check each word, because $ in SECRET_STORE anchors to the end of the text.
      if (typeof action.command === 'string' && words(action.command).some((w) => SECRET_STORE.test(w))) return true;
      return matchesText(SECRET_PRINT, action.command);
    },
  }),
  Object.freeze({
    id: 'disable-safety',
    description: 'turning off safety checks, permissions or protections is never allowed',
    test(action) {
      if (matchesText(DISABLE_SAFETY, action.command) || matchesText(DISABLE_SAFETY, action.target)) return true;
      if (action.type === 'read') return false; // reading the settings is fine
      if (matchesText(PROTECTED_FILE, action.target)) return true;
      return !isReadOnlyCommand(action.command) && matchesText(PROTECTED_FILE, action.command);
    },
  }),
]);

// True when target is the workspace itself or a path inside it.
// False when either is missing, when target is a URL, or when it escapes with "..".
export function isInside(workspace, target) {
  if (typeof workspace !== 'string' || typeof target !== 'string') return false;
  if (workspace === '' || target === '' || looksLikeUrl(target) || looksLikeUrl(workspace)) return false;
  if (workspace.includes('\0') || target.includes('\0')) return false;
  let ws = realish(path.resolve(workspace));
  let t = realish(path.resolve(ws, target));
  if (IS_WIN) {
    ws = ws.toLowerCase();
    t = t.toLowerCase();
  }
  const rel = path.relative(ws, t);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Check an action's shape. Returns an error text, or '' when it is fine.
// The text never contains the action's own values (they might hold secrets).
function invalidReason(a) {
  if (a === null || typeof a !== 'object' || Array.isArray(a)) return 'action must be an object';
  if (!ACTION_TYPES.includes(a.type)) return 'unknown action type';
  if (typeof a.target !== 'string') return 'target must be a string';
  if (a.command !== undefined && typeof a.command !== 'string') return 'command must be a string';
  if (a.op !== undefined && !OPS.includes(a.op)) return 'op must be create, modify or delete';
  if (a.workspace !== undefined && (typeof a.workspace !== 'string' || a.workspace === '')) return 'workspace must be a non-empty string';
  if (a.target.length > MAX_TEXT || (a.command ?? '').length > MAX_TEXT) return 'target or command is too long';
  return '';
}

// The mode step, used after the hard-block list found nothing.
function decideByMode(mode, a, ws) {
  const inside = isInside(ws, a.target);
  if (mode === 'full') return { decision: 'allow', reason: 'full: allowed (hard-block list checked)' };
  if (a.type === 'read' && inside) return { decision: 'allow', reason: `${mode}: read inside workspace` };
  if (mode === 'ask') return { decision: 'ask', reason: 'ask: every action except reads inside the workspace needs approval' };
  // smart mode
  if (a.type === 'write' && inside && !isDelete(a)) return { decision: 'allow', reason: 'smart: write inside workspace' };
  if (a.type === 'shell' && inside && isReadOnlyCommand(a.command) && !commandTouchesOutside(a.command, ws)) {
    return { decision: 'allow', reason: 'smart: read-only shell command inside workspace' };
  }
  if (!inside) return { decision: 'ask', reason: 'smart: target is outside the workspace' };
  if (isDelete(a)) return { decision: 'ask', reason: 'smart: deletes need approval' };
  return { decision: 'ask', reason: `smart: ${a.type} actions need approval` };
}

// Build a policy for one autonomy mode. decide(action) returns
// { decision: 'allow'|'ask'|'block', reason, rule? } and never throws.
export function createPolicy(options = {}) {
  if (options === null || typeof options !== 'object') throw new TypeError('autonomy: options must be an object');
  const { mode = 'smart', workspace } = options;
  if (typeof mode !== 'string') throw new TypeError('autonomy: mode must be a string');
  if (!MODES.includes(mode)) throw new RangeError('autonomy: unknown mode, use ask, smart or full');
  if (workspace !== undefined && typeof workspace !== 'string') throw new TypeError('autonomy: workspace must be a string');
  const policyWs = workspace ? path.resolve(workspace) : undefined;

  function decide(input) {
    try {
      // Copy each field once, so a tricky object cannot change its answer later.
      const a = (input === null || typeof input !== 'object')
        ? input
        : { type: input.type, target: input.target, command: input.command, op: input.op, workspace: input.workspace };
      const bad = invalidReason(a);
      if (bad) return { decision: 'block', reason: `invalid action: ${bad}` };

      let ws = policyWs;
      if (a.workspace !== undefined) {
        if (policyWs && !isInside(policyWs, a.workspace)) {
          return { decision: 'block', reason: 'invalid action: workspace override is outside the policy workspace' };
        }
        ws = path.resolve(a.workspace);
      }

      for (const rule of HARD_BLOCKED) {
        if (rule.test(a, { workspace: ws })) {
          return { decision: 'block', reason: `hard-blocked: ${rule.id}: ${rule.description}`, rule: rule.id };
        }
      }
      return decideByMode(mode, a, ws);
    } catch {
      return { decision: 'block', reason: 'invalid action: could not be checked safely' };
    }
  }

  return Object.freeze({ mode, decide });
}
