import { createHash, randomBytes } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startHttp } from '../src/server.js';
import { freePort, world, type World } from '../../api/test/helpers.js';

export interface Reply { error: boolean; data: any; text: string; images: { data: string; mimeType: string }[] }
export type Tool = (name: string, args?: object) => Promise<Reply>;
export interface Stack { w: World; api: string; mcp: string; signIn(user: string, scope?: string, resource?: string): Promise<{ access: string; clientId: string }>; connect(token: string): Promise<{ client: Client; tool: Tool }>; close(): Promise<void> }
export const call = (client: Client): Tool => async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args as Record<string, unknown> }) as { isError?: boolean; structuredContent?: any; content: { type: string; text?: string; data?: string; mimeType?: string }[] };
  return { error: r.isError ?? false, data: r.structuredContent, text: r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), images: r.content.filter((c) => c.type === 'image') as Reply['images'] };
};
/** The real API and MCP server on their own ports, over a private database. */
export async function stack(opt: { campaigns?: boolean } = {}): Promise<Stack> {
  const port = await freePort(), mcp = `http://localhost:${port}`, w = await world({ ...opt, mcpUrl: mcp, listen: true }), api = w.d.env.API_URL, open: Client[] = [];
  const server = await startHttp({ apiUrl: api, mcpUrl: mcp, secretKey: w.d.env.SECRET_KEY, port }).catch(async (e: unknown) => { await w.close(); throw e; });
  const post = async (path: string, body: object) => { const r = await fetch(api + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return (await r.json()) as Record<string, any>; };
  return {
    w, api, mcp: `${mcp}/mcp`,
    /** Register, authorize as a signed-in person, and trade the code: the flow a host runs. */
    async signIn(user, scope, resource = `${mcp}/mcp`) {
      const redirect_uri = 'http://127.0.0.1:33418/callback', c = await post('/oauth/register', { client_name: 'Test assistant', redirect_uris: [redirect_uri] }), verifier = randomBytes(32).toString('base64url');
      const person = await w.as(user), r = await person('POST', '/oauth/authorize', { response_type: 'code', client_id: c.client_id, redirect_uri, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource, approve: true, ...(scope ? { scope } : {}) });
      const t = await post('/oauth/token', { grant_type: 'authorization_code', client_id: c.client_id, code: new URL(r.body.redirect).searchParams.get('code'), redirect_uri, code_verifier: verifier });
      if (!t.access_token) throw new Error(JSON.stringify(t));
      return { access: t.access_token, clientId: c.client_id };
    },
    async connect(token) {
      const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${mcp}/mcp`), { authProvider: { token: async () => token } }));
      open.push(client);
      return { client, tool: call(client) };
    },
    async close() { for (const c of open) await c.close().catch(() => undefined); await server.close(); await w.close(); },
  };
}
