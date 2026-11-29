import path from 'node:path';
import { homedir, networkInterfaces } from 'node:os';
import { isIP } from 'node:net';

export function isLoopback(host) { return host === '::1' || /^127\./.test(host); }
export function readConfig(env = process.env, cwd = process.cwd()) {
  const host = env.AGENT_REVIEW_HOST === 'localhost' ? '127.0.0.1' : (env.AGENT_REVIEW_HOST ?? '127.0.0.1');
  if (!isIP(host) || host.includes('%')) throw new Error('AGENT_REVIEW_HOST must be an IP address without a zone suffix (or localhost).');
  const portText = env.AGENT_REVIEW_PORT ?? '8765';
  if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) throw new Error('AGENT_REVIEW_PORT must be an integer from 1 to 65535.');
  const token = env.AGENT_REVIEW_TOKEN || undefined;
  if (token && /\s|[^\x21-\x7e]/.test(token)) throw new Error('AGENT_REVIEW_TOKEN must contain printable ASCII without whitespace.');
  if (!isLoopback(host) && (!token || token.length < 32)) throw new Error('LAN access requires AGENT_REVIEW_TOKEN with at least 32 characters. Set a random token before starting.');
  if (env.AGENT_REVIEW_DATA_DIR === '') throw new Error('AGENT_REVIEW_DATA_DIR cannot be empty.');
  return { host, port: Number(portText), token, dataDir: path.resolve(cwd, env.AGENT_REVIEW_DATA_DIR ?? path.join(homedir(), '.agent-review')) };
}
export const urlHost = host => host.includes(':') ? `[${host}]` : host;
export function localAddresses() {
  return [...new Set(Object.values(networkInterfaces()).flat().filter(Boolean).map(entry => entry.address).filter(address => !address.includes('%')))];
}
export function startupUrls(host, port) {
  const addresses = isLoopback(host) ? [host] : ['127.0.0.1', ...localAddresses().filter(ip => isIP(ip) === 4 && !isLoopback(ip))];
  if (host !== '0.0.0.0' && host !== '::' && !addresses.includes(host)) addresses.push(host);
  return addresses.map(ip => `http://${urlHost(ip)}:${port}`);
}
