// Generates files only. Installation via launchctl remains an explicit user step.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [destination, envFile, bridgeConfig] = process.argv.slice(2);
if (!destination || !envFile || !bridgeConfig || ![destination, envFile, bridgeConfig].every(p => path.isAbsolute(p))) {
  console.error('Usage: node scripts/launchd-plist.mjs <absolute-output-dir> <absolute-env-file> <absolute-bridge-config>'); process.exitCode = 1;
} else {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  await mkdir(destination, { recursive: true });
  for (const [name, args] of [
    ['server', [path.join(root, 'server/index.mjs')]],
    ['bridge', [path.join(root, 'bridge/cli.mjs'), 'serve', '--config', bridgeConfig]]
  ]) {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>local.reviewmaster.${name}</string>
<key>ProgramArguments</key><array>${[process.execPath, `--env-file=${envFile}`, ...args].map(arg => `<string>${escape(arg)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${escape(root)}</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${escape(path.join(destination, `${name}.log`))}</string>
<key>StandardErrorPath</key><string>${escape(path.join(destination, `${name}.error.log`))}</string>
</dict></plist>
`;
    await writeFile(path.join(destination, `local.reviewmaster.${name}.plist`), plist, { mode: 0o600 });
  }
  console.log('Generated server and bridge plists. Review paths and install explicitly; no services were installed.');
}
