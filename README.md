# Paperclip Pro Team

A team of 10 Claude agents that work on one task together. Every agent must approve the result. If one says no, the work is fixed and all 10 vote again, up to a limit you choose.

![Start screen](docs/start-screen.png)

## What it does

- **10 agents:** 2 on Opus 5.6, 3 on Opus 5.5, 4 on Sonnet 5.5 and 1 on Haiku 5.5. Hard work goes to Opus, easy work to Sonnet or Haiku.
- **Votes:** the task is finished when all 10 approve, or when the vote limit (3, 5 or 10 rounds) is reached.
- **Live screen:** see the agents talk and vote. When an agent does something, its neuron lights up.
- **PDF:** every finished job saves the whole conversation as a PDF.
- **Subscriptions:** add ChatGPT (Codex), Gemini or a Claude API key. Passwords and keys are never stored.

![The team at work](docs/team-working.png)

## Start it (Windows)

You need [Node.js](https://nodejs.org) 20 or newer (tested with version 26), Microsoft Edge or Google Chrome, and [Claude Code](https://claude.com/claude-code) installed and signed in.

1. Download this project (green **Code** button, then **Download ZIP**) and unzip it.
2. Double-click `Paperclip-Pro.cmd`.
3. Type what the team should do and press Enter.

It uses your own Claude plan. A small job made 18 Claude calls in our tests. To try it without using any AI, choose **No AI (test)**.

There is also a text version: `Paperclip-Pro-text.cmd`. All commands are described in [tools/pro-team/README.md](tools/pro-team/README.md).

## Folders

| Folder | What is inside |
|---|---|
| `app` | The screen: a small local server, the page and the neuron background |
| `tools/pro-team` | The 10-agent team, with tests |
| `pro-team-output` | Your results. Made on your computer and never uploaded |

## Tests

```
cd tools/pro-team
node --test test
```

## Good to know

- Only tested on Windows, with a Claude plan. ChatGPT, Gemini and the Claude API were not tested with real accounts.
- The agents only write text. They cannot open files, browse or run commands.
- The safety list is a text check, not a real sandbox.
- The fonts load from Google Fonts. Without internet, simpler fonts are used.
- The page is only reachable from your own computer.

## Credits

Inspired by the open-source project [Paperclip](https://github.com/paperclipai/paperclip). This is a separate project, and it is not made or supported by the Paperclip team. The code was written with Claude Code.
