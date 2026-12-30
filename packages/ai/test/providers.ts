import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll } from 'vitest';
import type { LlmConfig, LlmProvider } from '../src/index.js';

// Stand-ins for the four providers, on this computer. Each answers in the shape its provider documents.

/** One scripted answer: JSON, a list of stream events, or a stream that is cut or hangs. */
export interface Reply { status?: number; json?: unknown; events?: object[]; then?: 'cut' | 'hang' }
export type Live = Exclude<LlmProvider, 'mock'>;
export interface Sent { url: string; headers: IncomingHttpHeaders; body: Record<string, any> }
const open: Server[] = [];
// Some of these run at the same time, so the servers close together at the end.
afterAll(() => { for (const s of open) { s.closeAllConnections(); s.close(); } });
/** Starts one that answers from a script. The last answer repeats. */
export async function provider(id: Live, replies: (Reply | ((sent: Sent) => Reply))[], model = 'test-model') {
  const seen: Sent[] = [];
  const server = createServer((q, r) => { let raw = ''; q.on('data', (c) => (raw += c)); q.on('end', () => {
    seen.push({ url: q.url!, headers: q.headers, body: JSON.parse(raw) as Sent['body'] });
    const next = replies[Math.min(seen.length, replies.length) - 1]!, a = typeof next === 'function' ? next(seen.at(-1)!) : next;
    // The SDKs wait and resend on their own unless a reply says not to. That is their behavior, not ours, so it is switched off here.
    r.writeHead(a.status ?? 200, { 'content-type': a.events ? 'text/event-stream' : 'application/json', 'x-should-retry': 'false' });
    if (!a.events) return void r.end(JSON.stringify(a.json));
    for (const e of a.events) r.write(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`);
    if (a.then === 'cut') setTimeout(() => r.destroy(), 20); else if (!a.then) r.end();
  }); });
  open.push(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, cfg: { provider: id, model, apiKey: 'tenant-key', baseUrl: id === 'openai' || id === 'compatible' ? `${at}/v1` : at } satisfies LlmConfig };
}

type How = 'done' | 'refused' | 'cut_off';
export const start = (model: string) => ({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1 } } });
export const text = (index: number, t: string) => [{ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index, delta: { type: 'text_delta', text: t } }, { type: 'content_block_stop', index }];
export const stop = (reason: string, more: object = {}, usage: object = {}) => [{ type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null, ...more }, usage: { output_tokens: 5, ...usage } }, { type: 'message_stop' }];
export const claude = (t: string, reason = 'end_turn', more?: object): Reply => ({ events: [start('test-model'), ...text(0, t), ...stop(reason, more)] });
const openAi = (t: string, how: How): Reply => ({ json: { id: 'c1', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: how === 'refused' ? null : t, refusal: how === 'refused' ? 'SECRET-DETAIL' : null }, finish_reason: how === 'cut_off' ? 'length' : 'stop' }] } });
export const say: Record<Live, (t: string, how?: How) => Reply> = {
  anthropic: (t, how = 'done') => claude(t, { done: 'end_turn', refused: 'refusal', cut_off: 'max_tokens' }[how], how === 'refused' ? { stop_details: { type: 'refusal', category: 'cyber', explanation: 'SECRET-DETAIL' } } : {}),
  openai: (t, how = 'done') => openAi(t, how), compatible: (t, how = 'done') => openAi(t, how),
  google: (t, how = 'done') => (how === 'refused' ? { json: { promptFeedback: { blockReason: 'SAFETY', blockReasonMessage: 'SECRET-DETAIL' } } } : { json: { candidates: [{ content: { role: 'model', parts: [{ text: t }] }, finishReason: how === 'cut_off' ? 'MAX_TOKENS' : 'STOP' }] } }),
};
export const LIVE = Object.keys(say) as Live[];
export const fail = { // The words in `message` must never reach a person.
  anthropic: (status: number, type: string, code?: string): Reply => ({ status, json: { type: 'error', error: { type, message: 'SECRET-DETAIL', ...(code ? { details: { error_code: code } } : {}) } } }),
  openai: (status: number, type: string, code?: string): Reply => ({ status, json: { error: { message: 'SECRET-DETAIL', type, code: code ?? null, param: null } } }),
  google: (status: number, state: string, reason?: string): Reply => ({ status, json: { error: { code: status, message: 'SECRET-DETAIL', status: state, ...(reason ? { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } }] } : {}) } } }),
};
/** An answer that came from Anthropic's stand-in model, after the first model stopped part-way. */
export const standIn = (t: string, from: string, to: string): Reply => ({ events: [start(from), ...text(0, '{"ok":fal'), { type: 'content_block_start', index: 1, content_block: { type: 'fallback', from: { model: from }, to: { model: to }, trigger: { type: 'refusal', category: 'cyber' } } }, { type: 'content_block_stop', index: 1 }, ...text(2, t), ...stop('end_turn')] });
