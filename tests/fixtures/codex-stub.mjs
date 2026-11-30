import { writeFile } from 'node:fs/promises';
const [record, mode, ...args] = process.argv.slice(2);
let input = ''; for await (const chunk of process.stdin) input += chunk;
await writeFile(record, JSON.stringify({ args, context: JSON.parse(input), tokenInEnvironment: Boolean(process.env.AGENT_REVIEW_TOKEN) }));
if (mode === 'hang') setInterval(() => {}, 1000);
else process.exitCode = mode === 'fail' ? 1 : 0;
