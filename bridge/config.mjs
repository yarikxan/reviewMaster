import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { compileSchema, checkSchema } from '../server/validation.mjs';
import { inside } from '../agent/implementation-review/scripts/fingerprint.mjs';

const check = compileSchema(JSON.parse(await readFile(new URL('../schemas/bridge-config.schema.json', import.meta.url), 'utf8')));
export async function loadBridgeConfig(file) {
  const value = JSON.parse(await readFile(file, 'utf8')); return validateBridgeConfig(value);
}
export async function validateBridgeConfig(input) {
  checkSchema(check, input); const config = structuredClone(input);
  const url = new URL(config.serverUrl);
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash || url.pathname !== '/' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) throw new Error('Bridge serverUrl must be a loopback HTTP origin without credentials or paths.');
  config.serverUrl = url.origin;
  config.controlDir ??= path.join(homedir(), '.reviewmaster-bridge');
  if (!path.isAbsolute(config.controlDir) || !path.isAbsolute(config.codexExecutable)) throw new Error('Controller directory and executable must be absolute local paths.');
  config.allowedRoots = await Promise.all(config.allowedRoots.map(async root => {
    if (!path.isAbsolute(root)) throw new Error('Allowed roots must be absolute.'); return realpath(root);
  }));
  const ids = new Set(), sessions = new Set();
  for (const reg of config.registrations) {
    if (ids.has(reg.id) || sessions.has(reg.sessionId)) throw new Error('Registration and session IDs must be unique.'); ids.add(reg.id); sessions.add(reg.sessionId);
    if (!path.isAbsolute(reg.workspace) || !config.profiles[reg.profile]) throw new Error('Workspace/profile is not allowlisted.');
    reg.workspace = await realpath(reg.workspace);
    if (!(await stat(reg.workspace)).isDirectory() || !config.allowedRoots.some(root => { const rel = path.relative(root, reg.workspace); return !rel.startsWith('..') && !path.isAbsolute(rel); })) throw new Error('Workspace is outside allowed roots.');
    if (reg.enabled && !reg.exclusiveUse) throw new Error('Automatic resume requires explicit exclusiveUse acknowledgement.');
  }
  config.pollMs ??= 1000; config.timeoutMs ??= 3600000;
  config.integrationMode ??= 'cli';
  if (config.integrationMode === 'mcp') {
    if (!config.artifactDir || !path.isAbsolute(config.artifactDir)) throw new Error('MCP mode requires an absolute private artifactDir.');
    config.artifactDir = await realpath(config.artifactDir);
    if (!(await stat(config.artifactDir)).isDirectory() || config.registrations.some(reg => inside(reg.workspace,config.artifactDir)||inside(config.artifactDir,reg.workspace))) throw new Error('MCP artifacts must be outside registered workspaces.');
  }
  return config;
}
