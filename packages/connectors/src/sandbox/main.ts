import { startSandbox } from './server.js';

const s = await startSandbox({ port: Number(process.env.SANDBOX_PORT ?? 4790) });
console.log(`Sandbox platforms listening on ${s.url}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void s.close().then(() => process.exit(0)));
