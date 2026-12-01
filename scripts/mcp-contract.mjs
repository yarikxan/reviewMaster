import { machineContract } from '../mcp/schemas.mjs';
process.stdout.write(JSON.stringify(machineContract(),null,2)+'\n');
