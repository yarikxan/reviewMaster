// Explicit opt-in experiment: two model turns in a new disposable Git repo.
// Never resumes a user's existing thread. No application/source data is sent.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkCodex } from '../bridge/codex-executor.mjs';
import { randomUUID } from 'node:crypto';

try {
  const executable = process.argv[2]; if (!executable || !path.isAbsolute(executable)) throw new Error('Usage: node scripts/codex-resume-probe.mjs <absolute-codex-executable>');
  const preflight = await checkCodex(executable);
  const parent = path.resolve('.test-artifacts'); await mkdir(parent, { recursive: true });
  const workspace = await mkdtemp(path.join(parent, 'codex-resume-'));
  await promisify(execFile)('git', ['init', workspace], { windowsHide: true });
  const marker = `reviewmaster-probe-${randomUUID()}`;
  async function run(args, prompt) {
    return new Promise((resolve, reject) => {
      const child = spawn(executable, args, { cwd: workspace, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let bytes = '', errors = false;
      const timer = setTimeout(() => { errors = true; child.kill('SIGINT'); reject(new Error('Probe timed out; inspect/stop the probe executor locally before retry.')); }, 120000);
      child.stdout.on('data', chunk => { if (bytes.length < 1024 * 1024) bytes += chunk; }); child.stderr.resume();
      child.once('error', () => { clearTimeout(timer); reject(new Error('Probe launch failed.')); });
      child.once('close', code => { clearTimeout(timer); if (code || errors) reject(new Error('Codex probe failed; no integration readiness is implied.')); else resolve(bytes.split('\n').filter(Boolean).map(line => JSON.parse(line))); });
      child.stdin.on('error', () => {}); child.stdin.end(prompt);
    });
  }
  const common = ['exec', '--json', '--sandbox', 'read-only', '-C', workspace, '-c', 'approval_policy="on-request"'];
  const first = await run([...common, '-'], `Remember this test marker: ${marker}. Respond with it, without using tools or modifying files.`);
  const threadId = first.find(event => event.type === 'thread.started')?.thread_id;
  if (!threadId) throw new Error('No persisted thread ID in Codex output.');
  const second = await run([...common, 'resume', threadId, '-'], 'Return the test marker remembered in the previous turn. Do not use tools or modify files.');
  if (!JSON.stringify(second).includes(marker)) throw new Error('Resume did not preserve the expected context.');
  const summary = { ...preflight, passed: true, exactThreadResume: true, interactiveWindowSynchronization: 'not tested', publicationWorkflow: 'not tested' };
  await writeFile(path.join(workspace, 'probe-result.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
} catch (e) { console.error(e.message); process.exitCode = 1; }
