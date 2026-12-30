import { createRelayServer } from './relay-server.js';

const port = Number(process.env.RELAY_PORT ?? 4795);
const host = process.env.RELAY_HOST ?? '0.0.0.0';
const secret = process.env.RELAY_SECRET ?? '';
const galleyApiUrl = process.env.GALLEY_API_URL ?? '';
const galleyApiToken = process.env.GALLEY_API_TOKEN;
const timeoutMs = process.env.RELAY_TIMEOUT_MS ? Number(process.env.RELAY_TIMEOUT_MS) : undefined;
const cacheTtlMs = process.env.RELAY_CACHE_TTL_MS ? Number(process.env.RELAY_CACHE_TTL_MS) : undefined;

if (!secret.trim()) {
  console.error('RELAY_SECRET is required to start the Galley transport relay.');
  process.exit(1);
}
if (!galleyApiUrl.trim()) {
  console.error('GALLEY_API_URL is required to start the Galley transport relay.');
  process.exit(1);
}

if (!galleyApiToken?.trim()) {
  // Without it every lookup is refused, and because the relay lets mail through on failure, nobody would notice the missing signatures.
  console.error('GALLEY_API_TOKEN is required to start the Galley transport relay. Use the same value as RELAY_API_TOKEN on the API.');
  process.exit(1);
}

const server = createRelayServer({
  secret,
  galleyApiUrl,
  galleyApiToken,
  dkimResigned: /^(?:1|true|yes)$/i.test(process.env.RELAY_DKIM_RESIGNED ?? ''),
  ...(timeoutMs !== undefined && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
  ...(cacheTtlMs !== undefined && Number.isFinite(cacheTtlMs) ? { cacheTtlMs } : {}),
});

const url = await server.listen(port, host);
console.log(`Galley mail relay listening on ${url}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => void server.close().then(() => process.exit(0)));
}
