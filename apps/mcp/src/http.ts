import { resolveAllowedHosts, startHttp } from './server.js';
const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`${k} is not set. Run \`pnpm dev\` from the project root.`); process.exit(1); } return v; };
const mcpUrl = process.env.MCP_URL ?? 'http://localhost:4720';
const apiUrl = process.env.API_URL ?? 'http://localhost:4710';
const apiInternalUrl = process.env.API_INTERNAL_URL?.trim() || undefined;
const host = process.env.MCP_HOST?.trim() || '127.0.0.1';
const rawPort = process.env.MCP_PORT ?? new URL(mcpUrl).port;
const port = rawPort ? Number(rawPort) : 4720;
const extraHosts = process.env.MCP_ALLOWED_HOSTS?.split(',').map((h) => h.trim()).filter(Boolean);
const s = await startHttp({
  apiUrl,
  ...(apiInternalUrl ? { apiInternalUrl } : {}),
  mcpUrl,
  secretKey: need('SECRET_KEY'),
  port,
  host,
  ...(extraHosts?.length ? { allowedHosts: resolveAllowedHosts(mcpUrl, host, extraHosts) } : {}),
});
console.log(`MCP server listening on ${mcpUrl}/mcp (bound to ${host}:${port})`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void s.close().then(() => process.exit(0)));
