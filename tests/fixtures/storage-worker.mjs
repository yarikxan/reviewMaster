import { Storage } from '../../server/storage.mjs';
import { ReviewBridge } from '../../bridge/bridge.mjs';
import { FakeExecutor } from '../../bridge/fake-executor.mjs';
import path from 'node:path';
const [mode, dir, id] = process.argv.slice(2);
try {
  const storage = await new Storage(dir).init();
  if (mode === 'claim') console.log(JSON.stringify(Boolean(await storage.workflow.claim(id, { id: 'test-agent', enabled: true }))));
  else {
    const bridge = await new ReviewBridge({ storage, config: { controlDir: path.join(dir, 'controller'), registrations: [] }, executor: new FakeExecutor() }).open();
    console.log('LOCKED'); await new Promise(resolve => setTimeout(resolve, 600)); await bridge.close();
  }
} catch (e) { console.log(e.code); process.exitCode = 2; }
