# Paperclip Pro Team

Paperclip Pro Team is an agent-team orchestrator. You give it one goal. It splits the goal into
small subtasks, sends each subtask to one of the 9 worker agents (the lead splits the goal and plans the work; like every agent, it also votes in each review round), runs the work in parallel, and then makes
every agent review the combined answer. If any agent rejects it, the answer is reworked and
reviewed again, until all agents approve or a round limit is reached. The whole conversation can
be exported as a PDF.

**Where it lives:** this is a module inside the Paperclip repository, in the folder
`tools/pro-team`. It is a command-line tool. It is **not** wired into the Paperclip web UI yet.

Everything is plain Node.js (ES modules, `.mjs` files). It has **zero npm dependencies**, so there
is nothing to install with `npm` or `pnpm`.

---

## 1. Setup for beginners (Windows 11)

### Step 1: Install Node.js 20 or newer

1. Go to https://nodejs.org and download the **LTS** installer for Windows.
2. Run the installer and keep the default options.
3. Open a new PowerShell window and check the version:

   ```powershell
   node --version
   ```

   You should see `v20` or a higher number.

### Step 2: Open the module folder

```powershell
cd tools\pro-team
```

Every command below is run from this folder.

### Step 3: Check that the tool works (no model needed)

The default provider is `fake`. It is a built-in stand-in that never calls a real model and never
touches the network. Use it first to learn the commands:

```powershell
node bin\pro-team.mjs help
node bin\pro-team.mjs team
node bin\pro-team.mjs run "Write a short readme for a todo app"
```

### Step 4 (optional): Use your Claude subscription through Claude Code

`claude-cli` uses the official **Claude Code** command-line tool and your own logged-in plan.

1. Install Claude Code by following the official instructions from Anthropic.
2. Run `claude` once in a terminal and log in with your account. This is done by you, in the
   official tool. Pro Team never reads or copies the login files.
3. Run Pro Team with that provider:

   ```powershell
   node bin\pro-team.mjs run "Review the README for mistakes" --provider claude-cli
   ```

### Step 5 (optional): ChatGPT and Gemini plans

- ChatGPT plan: install the official Codex CLI (`codex`) and log in with it. Save it as a
  subscription with `--models` set to the model ids your plan offers, strongest first and lightest
  last (see `--models` in section 2), then use it with `--provider`.
- Gemini: install the official Gemini CLI (`gemini`) and log in with it. Save it as a subscription
  with `--models` in the same way (see section 2), then use it with `--provider`.

For example, for the ChatGPT plan: `node bin\pro-team.mjs subs add --id my-gpt --kind codex-cli --models <strong-model>,<light-model>`,
then `node bin\pro-team.mjs run "..." --provider my-gpt`. If you skip `--models`, no model is sent
and the CLI uses its own default for every agent.

If a program is missing, Pro Team does not stop the whole run. The subtask that needs it is marked
`FAILED` with a message such as `providers: 'codex' not found. Install the official CLI and log in first.`
The run still goes on to the review step. If the team does not approve, the run exits with code `3`
(NOT APPROVED). Install the program, log in, and run again.

### Step 6 (optional): API keys by environment variable name

Pro Team never stores an API key in a file. You put the key into an environment variable in your
own terminal, and you tell Pro Team only the **name** of that variable.

```powershell
$env:ANTHROPIC_API_KEY = "paste-your-key-here"   # set only in this window; do not commit it
node bin\pro-team.mjs subs add --id my-api --kind anthropic-api --env-key ANTHROPIC_API_KEY
node bin\pro-team.mjs run "Summarize this module" --provider my-api
```

Do not write keys into `team.json`, into a subscriptions file, or into any file in the repository.

---

## 2. Commands

All commands accept `--json` for machine-readable output. Add `--team <file>` to use a different
team file (the default is `team.json` in this folder).

| Command | What it does | Example |
|---|---|---|
| `help` / `--help` | Shows the usage text. | `node bin\pro-team.mjs help` |
| `team` | Shows the 10 agents: id, tier, model, and role. | `node bin\pro-team.mjs team` |
| `route "<task>"` | Shows how one task is classified and which agent and model get it. | `node bin\pro-team.mjs route "rename a variable and fix a typo"` |
| `run "<goal>"` | Runs the full team: split, work in parallel, merge, review, and rework. | `node bin\pro-team.mjs run "Plan a CSV importer" --provider fake --max-rounds 3` |
| `subs add` | Registers a subscription (a provider you may use). Optional: `--label`, `--env-key`, `--models a,b` (see Subscriptions below). | `node bin\pro-team.mjs subs add --id claude-plan --kind claude-cli --label "My Claude plan"` |
| `subs list` | Lists registered subscriptions. | `node bin\pro-team.mjs subs list` |
| `subs remove <id>` | Removes one subscription. | `node bin\pro-team.mjs subs remove claude-plan` |
| `policy check` | Asks the safety policy what it would decide for one action. | `node bin\pro-team.mjs policy check write "C:/Windows/old.txt" --command "del C:/Windows/old.txt" --op delete --mode full --workspace "C:/work/pro-team"` (blocked, even in `full` mode) |
| `export-pdf` | Turns a saved transcript (`.jsonl`) into a PDF (or an HTML file if no browser is found). | `node bin\pro-team.mjs export-pdf pro-team-runs\transcript-20261222-120000.jsonl pro-team-runs\talk.pdf` |

### The `run` options

| Option | Default | Meaning |
|---|---|---|
| `--provider` | `fake` | `fake`, `claude-cli`, `codex-cli`, `gemini-cli`, `anthropic-api`, or the id of one of your subscriptions. |
| `--mode` | `smart` | Autonomy mode: `ask`, `smart`, or `full` (see section 4). |
| `--max-rounds` | `3` | How many review rounds are allowed before the run stops. |
| `--concurrency` | `6` | How many subtasks run at the same time. |
| `--timeout-ms` | `120000` | Time limit for one model call. |
| `--out-dir` | `pro-team-runs` in your current folder | Where the transcript is saved. |
| `--pdf` | none | Path of a PDF to write at the end of the run. A relative path is written inside the `--out-dir` folder (default `pro-team-runs`); an absolute path is used as given, but in `smart` and `ask` mode a path outside `--out-dir` asks y/N on a terminal (the HTML file written next to it is checked the same way). Without a terminal it is skipped (listed under `Skipped`) and not written; skipping does not change the exit code, which is `0` when the team approves and `3` when not. The name must end in `.pdf`. |
| `--no-cache` | off | Turns off the answer cache, so identical subtask calls inside the run are sent again. |

`run` exits with code `0` when the team approves the answer, and with code `3` when it does not
approve after the maximum number of rounds.

**`--mode ask` without a terminal.** `ask` asks you y/N before each file write, on the terminal.
In a piped or scripted run (no terminal, for example `echo ... | node bin\pro-team.mjs run ... --mode ask`),
there is nobody to answer, so every write is refused. The run lists the transcript and any PDF under
`Skipped`, prints `Transcript: (not written)`, and does not save them. To save files from a script, use
`--mode smart` for files inside `--out-dir`, or `--mode full` (the hard-block list still applies), or run `ask` in a real terminal. In smart mode a `--pdf` path outside `--out-dir` is still skipped without a terminal.

### Policy check: types and operations

`policy check <type> <target>` takes one of these action types:

| Type | Meaning |
|---|---|
| `read` | Reading a file or folder. |
| `write` | Creating or changing a file. |
| `shell` | Running a command (pass it with `--command`). |
| `network` | Anything that reaches the network. |
| `git` | A git action. |
| `payment` | Anything that moves money. |
| `secret` | Reading a secret file or secret value. |

`--op` is **not** a type. It takes one of `create`, `modify` or `delete`, and it describes what a
`write` does to the file. So `policy check write old.txt --op delete` is correct. `policy check delete ...`
is rejected as an invalid action (the output says `block: invalid action: unknown action type`, and the
command still exits with code `0`, so read the first word of the output, not only the exit code).

### Subscriptions

A subscription is a saved name that points to a provider kind. The list is saved in
`.pro-team\subscriptions.json` in your user folder (set `PRO_TEAM_SUBS_FILE` to use another file). It is
not meant to hold secrets: text that looks like a common kind of key is refused.

| `--kind` | What it uses | Needs |
|---|---|---|
| `claude-cli` | Your Claude plan through the official `claude` program | `claude` installed and logged in |
| `codex-cli` | Your ChatGPT plan through the official `codex` program | `codex` installed and logged in |
| `gemini-cli` | Gemini through the official `gemini` program | `gemini` installed and logged in |
| `anthropic-api` | The Anthropic API | an environment variable with the key (pass its name with `--env-key`) |

**`--models` (optional, comma-separated).** Use it for `codex-cli` and `gemini-cli`, whose programs
cannot run the Claude ids in `team.json`. List the model ids your plan offers, strongest first and
lightest last: high-tier agents use the first model and low-tier agents use the last. If you give
only one model, both tiers use it. Without `--models`, no model is sent and the CLI uses its own
default for every agent. For `claude-cli`, `anthropic-api` and other kinds, `--models` does not
change the model: it is only stored and shown in `subs list`.

Example (use the model ids your own plan offers; these placeholders are not checked):

```powershell
node bin\pro-team.mjs subs add --id my-gpt --kind codex-cli --models <strong-model>,<light-model>
node bin\pro-team.mjs run "Plan a CSV importer" --provider my-gpt
```

This was tested with stand-in programs, not with the real Codex and Gemini CLIs.

Subscription ids use lowercase letters, digits, `-` and `_` (up to 40 characters).

---

## 3. The 10-agent roster

The roster is in `team.json`. Routing uses the tier to choose the agent (hard work goes to a high-tier agent, easy work to a low-tier agent). With `claude-cli`, `anthropic-api` and `fake`, each agent then uses the model listed for it in team.json. `codex-cli` and `gemini-cli` cannot run Claude models, so they use the `--models` list of your subscription instead: high-tier agents get the first entry, low-tier agents the last, and an empty list sends no model so the CLI's own default is used (see Subscriptions in section 2). The team file is checked so each tier only uses its own models.

| Agent id | Name | Tier | Model | Job |
|---|---|---|---|---|
| `lead` | Lead Architect | high | `claude-opus-5-6` | Splits the goal into subtasks and owns the plan. |
| `speed` | Speed Engineer | high | `claude-opus-5-5` | Scheduling, caching and benchmarks. |
| `consensus` | Consensus Engineer | high | `claude-opus-5-5` | Review rounds and voting. |
| `safety` | Safety Officer | high | `claude-opus-5-5` | Autonomy modes and the hard-block list. |
| `integrator` | Integrator | high | `claude-opus-5-6` | Merges results and rewrites the answer after a rejection. |
| `router` | Router | low | `claude-sonnet-5-5` | Task classification and agent choice. |
| `providers` | Provider Engineer | low | `claude-sonnet-5-5` | Connects the model providers. |
| `subs` | Subscriptions Manager | low | `claude-sonnet-5-5` | Subscription records. |
| `pdf` | Transcript Publisher | low | `claude-sonnet-5-5` | PDF and HTML export. |
| `docs` | Docs Writer | low | `claude-haiku-5-5` | Documentation and small text jobs. |

Models in use: `claude-opus-5-6` does the most advanced work (planning, merging and rework) and
`claude-opus-5-5` does the other hard work; both are the high tier. `claude-sonnet-5-5` and `claude-haiku-5-5` are the
low tier. Each tier may only use its own models, and the team file is checked when it loads.

### How work is routed

`classifyTask` gives every task a score. Hard words such as `architecture`, `security`,
`refactor`, `debug`, `migrate` and `performance` add 2 each. Easy words such as `rename`,
`format`, `typo`, `docs`, `readme` and `summarize` subtract 1 each. A long text (over 300
characters) adds 1. A score of 2 or more means **high** difficulty. Anything else is **low**.
`route` shows the score and the matched words.

---

## 4. Autonomy modes and the hard-block list

Autonomy controls how often Pro Team asks before acting. For `run`, the workspace is the `--out-dir` folder. Check any action with:

```powershell
node bin\pro-team.mjs policy check write notes.txt --mode smart
```

| Mode | What is allowed without asking |
|---|---|
| `ask` | Only reading inside the workspace. Everything else asks. |
| `smart` (default) | Reading inside the workspace, writing new or changed files inside the workspace, and a small list of read-only shell commands (for example `ls`, `git status`, `node --test`) inside the workspace. Network, other git actions, deletes and anything outside the workspace ask. |
| `full` | Everything, **except** the hard-block list below. |

**The hard-block list.** No mode can allow these, not even `full`. Pro Team checks the text of each
action against these rules before it allows anything. The check is a **pattern check on the action
text**, not a real sandbox. Hidden or indirect commands can slip past it, for example a glob such as
`cat .en?` (which can read `.env`) or an interpreter such as `python -c "import shutil; shutil.rmtree(...)"`.
The real protection in v1 is that Pro Team never runs commands a model suggests (see the honest note below).
The rules are:

1. `delete-outside-workspace`: deleting anything that is not inside the workspace folder.
2. `git-force-push`: any `git push` with a force flag (`--force`, `--force-with-lease`, `-f`, or a `+ref`).
3. `payment`: checkout, purchase, charge, payout, transfer funds, or buy now.
4. `secret-access`: reading secret files (`.env`, `id_rsa`, `.pem`, `.key`, `credentials.json`,
   `.npmrc`, `.netrc`, AWS or Claude or Codex credential files, `oauth_creds.json`), or printing
   secret environment variables.
5. `disable-safety`: the `--dangerously-skip-permissions` style flags, `--no-verify`, turning off
   the firewall or antivirus, or changing `.claude/settings.json` or the safety module itself.

Pro Team also never adds flags that skip permissions to the official CLIs, and it never reads or
reuses the login files of the Claude, Codex or Gemini programs.

**Honest note:** Pro Team itself never runs commands or edits files that a model suggests. Its own file
writes are the transcript (`.jsonl`, which is checked by the policy first), the PDF or HTML export,
and the subscriptions file. None of them comes from a model's suggestion. The Claude CLI runs with its built-in tools and MCP servers turned off (`--tools=` and
`--strict-mcp-config`). Codex is started with `--sandbox read-only` (this flag is not verified on this machine). Gemini is
started with no sandbox or tools-off flag, so the Gemini CLI's own settings decide what it may do.

---

## 5. How consensus works

1. The integrator merges the subtask answers into one draft.
2. **Every** agent in the team reviews the draft at the same time. Each one answers `APPROVE`, or
   `REJECT: <reason>` on the first line.
3. If all agents approve, the run stops with `approved: true`.
4. If anyone rejects, the integrator reworks the draft using only the rejecting agents' reasons,
   and the review starts again.
5. An answer that is unclear counts as a rejection. A reviewer that crashes also counts as a
   rejection. Safe by default.
6. After `--max-rounds` rounds (default 3, allowed 1 to 20) the run stops. It never loops forever.
   The result then says that it was still rejected, and by whom.

Every vote and every rework is recorded in the transcript, but only if the transcript can be written.
A run with no terminal in `--mode ask` cannot write it (see section 2), so in that case the run reports
`Transcript: (not written)`.

---

## 6. Getting the PDF

Two ways:

1. Give `run` a PDF path:

   ```powershell
   node bin\pro-team.mjs run "Plan a small library app" --pdf library.pdf
   ```

   A bare file name like `library.pdf` is written inside `pro-team-runs` (the default `--out-dir`),
   so the PDF ends up at `pro-team-runs\library.pdf`.

2. Export an old transcript:

   ```powershell
   node bin\pro-team.mjs export-pdf pro-team-runs\transcript-20261222-120000.jsonl pro-team-runs\talk.pdf
   ```

The PDF is made by a headless Microsoft Edge or Google Chrome found on your computer. If neither
is found, Pro Team writes an `.html` file with the same content and says so. You can choose a
browser with the environment variable `PRO_TEAM_BROWSER` set to the full path of the program.
The HTML is written together with the PDF. If the PDF path is refused or skipped (see the --pdf row in section 2), neither file is written, and the run lists the refused file under Skipped. The transcript (.jsonl) is checked separately, so a refused PDF does not stop it from being saved. In `ask` mode it is saved only if you answer yes, so without a terminal it is not saved.

---

## 7. Speed: what is measured

Pro Team does **not** promise a fixed "100x" speed-up. The real gain depends on your provider,
its rate limits, and how many subtasks can really run side by side. The module gets speed from three
things only:

- **Parallel work:** independent subtasks run at the same time (`--concurrency`).
- **Caching:** inside one run, identical subtask calls (same agent, model and text) are answered once
  (turn it off with `--no-cache`). Split, merge, review and rework calls are never cached, and nothing is
  kept between runs, so running the same goal again sends every call again.
- **Routing:** small work goes to the faster, cheaper models.

To measure the effect on your machine:

```powershell
node bench\speed.mjs --tasks 20 --dup 0.25 --delay-ms 200 --concurrency 6
node bench\speed.mjs --json
```

The benchmark uses the fake provider with a fixed delay as a stand-in for model latency. Its
numbers describe this machine with fake latency. They are not a measure of a real model. Use them
to see how much parallelism and caching help, not as a promise.

---

## 8. Running the tests

```powershell
node --test test
```

The tests do not use the network, do not call real CLIs, and write only into a fresh temporary
folder.

---

## 9. Known limits

- Not wired into the Paperclip web UI. It is a command-line module only.
- Pro Team never runs commands or edits files that a model suggests. The `claude-cli` provider runs
  with built-in tools and MCP turned off. Codex is started with `--sandbox read-only` (this flag is not verified on this machine). Gemini is
  started with no sandbox or tools-off flag, so the Gemini CLI's own settings decide what it may do.
- The hard-block list is a pattern check on the action text. Hidden commands (such as a glob like
  `cat .en?` or an interpreter like `python -c "..."`) can slip past it. Do not treat it as a security
  boundary.
- Agents only write text, so they cannot test or measure anything. They are told never to pretend they
  did, but a model can still be wrong: check important facts yourself.
- For speed, `claude-cli` calls skip your personal Claude Code plugins, hooks and settings.
- The 10 agents are model calls with different roles. They are not separate running programs.
- The speed numbers come from `bench/speed.mjs` with fake latency. A real speed-up depends on the
  provider and on rate limits. There is no fixed "100x" claim.
- Real providers (`claude-cli`, `codex-cli`, `gemini-cli`, `anthropic-api`) need the official
  programs or a key you set yourself, and their own usage limits and costs apply.
- For `claude-cli` and `anthropic-api`, the model ids are the ones in the roster (`claude-opus-5-6`,
  `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`). If a provider does not accept one of
  them, that call fails with an error that is recorded for that subtask. `codex-cli` and `gemini-cli`
  use the subscription's `--models` list, or the program's own default when there is none.
- Consensus stops at `--max-rounds`. A run that is not approved exits with code `3`.
- PDF export needs Microsoft Edge or Google Chrome installed. Without one you get HTML only.
- Only the commands in section 2 exist. Anything else is not implemented yet.
