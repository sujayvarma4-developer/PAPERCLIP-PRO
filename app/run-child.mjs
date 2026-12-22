// Runs one goal through the 10 agents and reports every step to server.mjs.
import { runGoal, loadTeam, defaultTeamPath, createProvider, createBus, resolveProvider, getSubscription } from '../tools/pro-team/src/index.mjs';

const say = (e) => new Promise((r) => process.send(e, r));
process.on('disconnect', () => process.exit(1)); // the screen's server is gone
process.once('message', async ({ goal, mode, provider: name, maxRounds, outDir, pdfPath }) => {
  try {
    const provider = getSubscription(name) ? resolveProvider(name)
      : createProvider(name === 'fake' ? { kind: 'fake', delayMs: 900 } : { kind: name });
    const bus = createBus();
    bus.subscribe((m) => { say({ type: 'msg', id: m.id, from: m.from, to: m.to, kind: m.kind, text: m.text }); });
    const r = await runGoal(goal, {
      team: loadTeam(defaultTeamPath()), provider, mode, maxRounds, outDir, pdfPath, bus,
      log: (text) => { say({ type: 'log', text }); },
    });
    await say({ type: 'done', approved: r.consensus.approved, rounds: r.consensus.rounds, reason: r.consensus.reason,
      final: r.final, ms: r.ms, calls: r.stats.providerCalls, pdf: r.pdf && r.pdf.pdfPath });
    process.exit(0);
  } catch (err) {
    await say({ type: 'failed', text: (err && err.message) || String(err) });
    process.exit(1);
  }
});
