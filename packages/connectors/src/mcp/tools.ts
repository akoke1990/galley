import { Client, StreamableHTTPClientTransport, type AuthProvider, type CallToolResult } from '@modelcontextprotocol/client';
import { canonicalJson, sha256 } from '@galley/ast';
import type { Outbound } from '../guard.js';

/** A tool as its server describes it. All of it is the server's own claim. */
export interface ToolDef { name: string; title?: string; description: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>; annotations?: Record<string, unknown> }
export const MAX_TOOLS = 300;
/** Changes when anything the server says about the tool changes, so an approval covers exactly what the admin read. */
export const fingerprint = (d: ToolDef) => sha256(canonicalJson({ ...d }));

export interface Session { url: string; auth: AuthProvider; out: Outbound }
/** Connects, runs `f`, and always closes. Galley offers the server nothing: no sampling, no questions to people, no files. */
async function connected<T>(s: Session, f: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'Galley', version: '1.0.0' }, {
    capabilities: {}, versionNegotiation: { mode: 'auto' }, inputRequired: { autoFulfill: false }, logger: {},
    // The default compiles the server's schema into code. Galley checks the one value it needs instead.
    jsonSchemaValidator: { getValidator: () => (v: unknown) => ({ valid: true, data: v, errorMessage: undefined }) as never },
  });
  // Galley never listens for messages between calls, so the listening request is answered here.
  const fetch: Outbound['fetch'] = async (u, init) => (init?.method === 'GET' && String(u) === s.url ? new Response(null, { status: 405 }) : s.out.fetch(u, init));
  return s.out.run(async () => {
    try { await client.connect(new StreamableHTTPClientTransport(new URL(s.url), { fetch, authProvider: s.auth, onInsufficientScope: 'throw', reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 } })); return await f(client); }
    finally { void client.close().catch(() => undefined); }
  });
}
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
async function list(c: Client): Promise<{ tools: ToolDef[]; skipped: number }> {
  const all = (await c.listTools()).tools, tools = new Map<string, ToolDef>(); let skipped = 0;
  for (const t of all) {
    const d: ToolDef = { name: t.name, description: t.description ?? '', inputSchema: t.inputSchema as Record<string, unknown>, ...(t.title ? { title: t.title } : {}), ...(t.outputSchema ? { outputSchema: t.outputSchema as Record<string, unknown> } : {}), ...(t.annotations ? { annotations: t.annotations as Record<string, unknown> } : {}) };
    const json = JSON.stringify(d);
    // The last test finds characters the database cannot hold.
    if (tools.size >= MAX_TOOLS || tools.has(d.name) || !/^[\w./-]{1,128}$/.test(d.name) || d.description.length > 20_000 || json.length > 100_000 || /\\u(0000|d[89a-f])/i.test(json)) skipped++; else tools.set(d.name, d);
  }
  return { tools: [...tools.values()], skipped };
}
export const listTools = (s: Session) => connected(s, list);

export type CallOutcome = { result: CallToolResult; bytes: number } | { changed: ToolDef[]; /** False when the server no longer offers it. */ offered: boolean };
/** Reads the tool again right before using it. If it is not exactly what was approved, it is not called. */
export const callTool = (s: Session, name: string, approved: string, args: Record<string, unknown>) => connected(s, async (c): Promise<CallOutcome> => {
  const { tools } = await list(c), now = tools.find((t) => t.name === name);
  if (!now || fingerprint(now) !== approved) return { changed: tools, offered: !!now };
  const result = await c.callTool({ name, arguments: args }); return { result, bytes: Buffer.byteLength(JSON.stringify(result)) };
});

// ---------- Reading a result ----------
/** Drops control characters and invisible ones, which can hide text from the person reading. */
// eslint-disable-next-line no-control-regex
export const cleanText = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/gu, '').trim();
export const resultText = (r: CallToolResult) => r.content.flatMap((c) => (c.type === 'text' ? [c.text] : c.type === 'resource' && 'text' in c.resource ? [String(c.resource.text)] : [])).join('\n\n');
/** The structured part, or the text when it is JSON. Many servers send only the second. */
export function resultData(r: CallToolResult): unknown { if (r.structuredContent !== undefined) return r.structuredContent; try { const v: unknown = JSON.parse(resultText(r)); return plain(v) || Array.isArray(v) ? v : undefined; } catch { return undefined; } }
const shown = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string') ? v.join('\n') : undefined);
export function at(data: unknown, path: string[]): string | undefined { let v = data; for (const k of path) { if (typeof v !== 'object' || v === null || !Object.hasOwn(v, k)) return undefined; v = (v as Record<string, unknown>)[k]; } return shown(v); }
/** Every place in the result that holds text, so an admin can point at one. */
export function places(data: unknown, max = 200): { path: string[]; sample: string }[] {
  const found: { path: string[]; sample: string }[] = [];
  const walk = (v: unknown, path: string[]) => { if (found.length >= max || path.length > 8) return; const s = shown(v); if (s !== undefined) { if (path.length && s.trim()) found.push({ path, sample: cleanText(s).slice(0, 160) }); return; } if (typeof v === 'object' && v !== null) for (const [k, x] of Object.entries(v).slice(0, 100)) walk(x, [...path, k]); };
  walk(data, []); return found;
}

// ---------- The "Get brief" job ----------
export interface BriefMapping { /** Argument that takes the task ID. */ id: string; /** Fixed values for everything else the tool requires. */ fixed: Record<string, string | number | boolean>; /** Where the text is. Null takes all of the result's text. */ text: string[] | null; title: string[] | null; link: string[] | null }
const props = (d: ToolDef) => (plain(d.inputSchema.properties) ? d.inputSchema.properties : {});
/** Arguments simple enough to fill from one box, with their type. */
export const simpleArguments = (d: ToolDef) => Object.entries(props(d)).flatMap(([name, p]) => { const t = plain(p) ? [p.type].flat().find((x) => x !== 'null') : undefined; return t === undefined || t === 'string' || t === 'number' || t === 'integer' || t === 'boolean' ? [{ name, type: (t ?? 'string') as 'string' | 'number' | 'integer' | 'boolean', description: plain(p) && typeof p.description === 'string' ? cleanText(p.description).slice(0, 300) : '', required: requires(d).includes(name) }] : []; });
export const requires = (d: ToolDef): string[] => (Array.isArray(d.inputSchema.required) ? d.inputSchema.required.filter((x): x is string => typeof x === 'string') : []);
/** What stops a mapping from working with this tool, or null. Checked when saved and again on every use. */
export function mappingProblem(d: ToolDef, m: Pick<BriefMapping, 'id' | 'fixed'>): string | null {
  const args = simpleArguments(d), of = (n: string) => args.find((a) => a.name === n), id = of(m.id);
  if (!id || id.type === 'boolean') return `This tool has no text or number argument called “${m.id}”.`;
  if (Object.hasOwn(m.fixed, m.id)) return 'The task ID cannot also have a fixed value.';
  for (const [k, v] of Object.entries(m.fixed)) { const a = of(k), ok = a && (a.type === 'string' ? typeof v === 'string' : a.type === 'boolean' ? typeof v === 'boolean' : typeof v === 'number' && (a.type === 'number' || Number.isInteger(v))); if (!ok) return `The fixed value for “${k}” does not fit this tool.`; }
  const left = requires(d).filter((r) => r !== m.id && !Object.hasOwn(m.fixed, r));
  return left.length ? `This tool also requires ${left.map((x) => `“${x}”`).join(', ')}. Give ${left.length === 1 ? 'it' : 'each'} a fixed value.` : null;
}
export function briefArguments(d: ToolDef, m: BriefMapping, task: string): Record<string, unknown> | null {
  const t = simpleArguments(d).find((a) => a.name === m.id)!.type, n = Number(task);
  if (t === 'string') return { ...m.fixed, [m.id]: task };
  return /^-?\d+(\.\d+)?$/.test(task) && Number.isSafeInteger(Math.trunc(n)) && (t === 'number' || Number.isInteger(n)) ? { ...m.fixed, [m.id]: n } : null;
}
/** Untrusted text for a person to read and edit. It is never acted on. */
export function readBriefResult(r: CallToolResult, m: BriefMapping): { title: string; text: string; url?: string } {
  const data = resultData(r), text = m.text ? at(data, m.text) : resultText(r), link = m.link ? at(data, m.link) : undefined;
  let url: string | undefined; try { if (link && new URL(link).protocol === 'https:') url = new URL(link).href; } catch { /* not a link */ }
  return { title: cleanText((m.title ? at(data, m.title) : '') ?? '').replace(/\s+/g, ' ').slice(0, 255), text: cleanText(text ?? ''), ...(url ? { url } : {}) };
}
