import { setTimeout as delay } from 'node:timers/promises';
import { loadBridgeConfig } from './config.mjs';
import { readConfig } from '../server/config.mjs';
import { Storage } from '../server/storage.mjs';
import { ReviewBridge } from './bridge.mjs';
import { CodexExecutor, checkCodex } from './codex-executor.mjs';
import { validateRouteId, validateSessionId } from '../server/validation.mjs';
import { probe } from '../scripts/ensure-server.mjs';

const usage = 'Usage: node bridge/cli.mjs <check|register|status|serve|once|reconcile|retry> --config <private.json> [--session <id> --submission <uuid> --version <n> --executor-stopped]';
const [command, ...args] = process.argv.slice(2); const options = {};
try {
  if (!['check', 'register', 'status', 'serve', 'once', 'reconcile', 'retry'].includes(command)) throw new Error(usage);
  for (let index = 0; index < args.length; index++) {
    const name = args[index]; if (!['--config', '--session', '--submission', '--version', '--executor-stopped'].includes(name) || name in options) throw new Error(usage);
    if (name === '--executor-stopped') options[name] = true;
    else { const value = args[++index]; if (!value || value.startsWith('--')) throw new Error(usage); options[name] = value; }
  }
  if (!options['--config']) throw new Error(usage);
  const config = await loadBridgeConfig(options['--config']);
  if (command === 'check') { console.log(JSON.stringify(await checkCodex(config.codexExecutable))); }
  else {
    const storage = await new Storage(readConfig().dataDir).init();
    const sessionId = options['--session']; if (sessionId) validateSessionId(sessionId);
    if (command === 'status') {
      if (!sessionId) throw new Error(usage);
      console.log(JSON.stringify(await storage.workflow.snapshot(sessionId), null, 2));
    } else {
      if (options['--submission']) validateRouteId(options['--submission'], 'comment');
      if (command === 'once' && Boolean(sessionId) !== Boolean(options['--submission'])) throw new Error('Manual authorization requires both --session and the exact --submission UUID.');
      const bridge = await new ReviewBridge({ storage, config, executor: new CodexExecutor({ dataDir: storage.dataDir }) }).open();
      let stopping = false;
      const stop = () => { stopping = true; bridge.interrupt(); };
      process.once('SIGINT', stop); process.once('SIGTERM', stop);
      try {
        if (['serve', 'once'].includes(command)) {
          const serverConfig = readConfig();
          if (Number(new URL(config.serverUrl).port || 80) !== serverConfig.port || !['127.0.0.1', '::1', '0.0.0.0', '::'].includes(serverConfig.host)) throw new Error('Bridge URL must match the configured server port and an available loopback listener.');
          if (!await probe(serverConfig)) throw new Error('ReviewMaster is not ready. Run node scripts/ensure-server.mjs first.');
          await checkCodex(config.codexExecutable);
        }
        if (command === 'register') { await bridge.register(); console.log('Local registrations saved.'); }
        else if (['reconcile', 'retry'].includes(command)) {
          const version = Number(options['--version']); if (!sessionId || !Number.isSafeInteger(version) || version < 1) throw new Error(usage);
          const result = command === 'reconcile' ? await storage.workflow.reconcile(sessionId, { expectedWorkflowVersion: version, executorStopped: options['--executor-stopped'] === true }) : await storage.workflow.action(sessionId, { expectedWorkflowVersion: version, action: 'retry' });
          console.log(JSON.stringify(result));
        } else if (command === 'once') console.log(JSON.stringify(await bridge.tick(sessionId ? { sessionId, submissionId: options['--submission'].toLowerCase() } : undefined)));
        else {
          console.log('Review Bridge ready. Waiting without model requests.');
          let lastSummary = '';
          while (!stopping) {
            const result = await bridge.tick();
            const summary = result.executed || result.blocked ? JSON.stringify({ state: result.workflow?.state ?? 'blocked', code: result.workflow?.lastRun?.code ?? 'EXECUTION_UNCERTAIN' }) : '';
            if (summary && summary !== lastSummary) console.log(summary); lastSummary = summary;
            if (!stopping) await delay(config.pollMs);
          }
        }
      } finally { await bridge.close(); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
    }
  }
} catch (e) { console.error(e instanceof Error && e.message.startsWith('Usage:') ? e.message : e.code ? `Bridge operation failed (${e.code}). Inspect local state and configuration.` : e.message); process.exitCode = 1; }
