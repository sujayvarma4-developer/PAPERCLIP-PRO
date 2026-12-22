// Simple start screen for Paperclip Pro Team. Double-click "Paperclip-Pro-text.cmd" to open it.
import { createInterface } from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const root = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(root, 'tools', 'pro-team', 'bin', 'pro-team.mjs');
const outDir = path.join(root, 'pro-team-output', 'my-runs');

const rl = createInterface({ input: process.stdin, output: process.stdout });
const lines = rl[Symbol.asyncIterator]();
const ask = async (q) => { process.stdout.write(q); const r = await lines.next(); return r.done ? '' : r.value.trim(); };

console.log('\n  PAPERCLIP PRO TEAM - 10 Claude agents, and all of them must approve\n');
console.log('  This uses your own Claude plan. One job took from 30 seconds to 10 minutes in tests.\n');
const goal = await ask('What should the team do?\n> ');
if (!goal) { console.log('Nothing typed, so nothing was started.'); process.exit(0); }
const mode = /^f/i.test(await ask('\nControl: press Enter for smart, or type f for full control\n> ')) ? 'full' : 'smart';
rl.close();

const d = new Date(); const p = (n) => String(n).padStart(2, '0');
const name = `run-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.pdf`;
console.log('\nWorking... keep this window open.\n');
// The goal is passed as one argument (no shell), so nothing typed here can run as a command.
const code = await new Promise((resolve) => {
  spawn(process.execPath, [cli, 'run', goal, '--provider', 'claude-cli', '--mode', mode, '--out-dir', outDir, '--pdf', name], { stdio: 'inherit', cwd: root })
    .on('error', () => resolve(1)).on('close', resolve);
});
const pdf = path.join(outDir, name);
console.log(code === 0 ? '\nAll 10 agents approved.' : code === 3 ? '\nFinished, but NOT all agents approved.' : '\nSomething went wrong. Read the message above.');
if (fs.existsSync(pdf)) {
  console.log('Conversation PDF: ' + pdf);
  if (process.stdin.isTTY) spawn('explorer.exe', [pdf], { detached: true, stdio: 'ignore' }).unref();
}
process.exitCode = code;
