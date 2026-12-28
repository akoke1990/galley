import { startHttp } from './server.js';
const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`${k} is not set. Run \`pnpm dev\` from the project root.`); process.exit(1); } return v; };
const mcpUrl = process.env.MCP_URL ?? 'http://localhost:4720';
const s = await startHttp({ apiUrl: process.env.API_URL ?? 'http://localhost:4710', mcpUrl, secretKey: need('SECRET_KEY'), port: Number(process.env.MCP_PORT ?? new URL(mcpUrl).port) });
console.log(`MCP server listening on ${mcpUrl}/mcp`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void s.close().then(() => process.exit(0)));
