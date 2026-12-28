import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';
import { mockComplete } from './mock.js';

export const LLM_PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic', needsKey: true, needsUrl: false, defaultModel: 'claude-opus-5-6' },
  { id: 'openai', label: 'OpenAI', needsKey: true, needsUrl: false, defaultModel: '' },
  { id: 'google', label: 'Google Gemini', needsKey: true, needsUrl: false, defaultModel: '' },
  { id: 'compatible', label: 'OpenAI-compatible endpoint', needsKey: false, needsUrl: true, defaultModel: '' },
  { id: 'mock', label: 'Built-in sample writer', needsKey: false, needsUrl: false, defaultModel: 'sample' },
] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number]['id'];
export interface LlmConfig { provider: LlmProvider; model: string; baseUrl?: string; apiKey?: string }
export interface Completion { system: string; user: string; schema: Record<string, unknown>; /** Structured copy of the request, used only by the sample writer. */ meta: unknown; /** Ends the request, retries included. A provider timeout covers one attempt, and not a stream that has started. */ signal?: AbortSignal }
export class LlmError extends Error { constructor(message: string, readonly provider: string) { super(message); this.name = 'LlmError'; } }

const parse = (text: string | null | undefined, provider: string): unknown => {
  const body = (text ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(body); } catch { throw new LlmError('The model did not return valid JSON.', provider); }
};
const TIMEOUT = 120_000;

/**
 * Sends one structured request to the tenant's own provider and returns parsed JSON. Callers validate it.
 * Retention is set by the tenant's contract with the provider. Where an API has a storage switch, it is turned off here.
 */
export async function complete(cfg: LlmConfig, c: Completion): Promise<unknown> {
  try {
    switch (cfg.provider) {
      case 'mock': return mockComplete(c.meta);
      case 'anthropic': {
        const client = new Anthropic({ apiKey: cfg.apiKey ?? null, timeout: TIMEOUT });
        const r = await client.messages.stream({ model: cfg.model, max_tokens: 32000, system: c.system, output_config: { format: jsonSchemaOutputFormat(c.schema as never) }, messages: [{ role: 'user', content: c.user }] }, { signal: c.signal }).finalMessage();
        if (r.stop_reason !== 'end_turn') throw new LlmError(r.stop_reason === 'refusal' ? 'The model declined this request.' : `The model stopped early (${r.stop_reason}).`, 'anthropic');
        return parse(r.content.map((b) => (b.type === 'text' ? b.text : '')).join(''), 'anthropic');
      }
      case 'openai': case 'compatible': {
        const client = new OpenAI({ apiKey: cfg.apiKey || 'not-needed', timeout: TIMEOUT, ...(cfg.provider === 'compatible' ? { baseURL: cfg.baseUrl! } : {}) });
        const r = await client.chat.completions.create({ model: cfg.model, ...(cfg.provider === 'openai' ? { store: false } : {}), messages: [{ role: 'system', content: c.system }, { role: 'user', content: c.user }], response_format: { type: 'json_schema', json_schema: { name: 'copy', strict: true, schema: c.schema } } }, { signal: c.signal });
        const m = r.choices[0]?.message;
        if (m?.refusal) throw new LlmError('The model declined this request.', cfg.provider);
        return parse(m?.content, cfg.provider);
      }
      case 'google': {
        const r = await new GoogleGenAI({ apiKey: cfg.apiKey!, httpOptions: { timeout: TIMEOUT } }).models.generateContent({ model: cfg.model, contents: c.user, config: { systemInstruction: c.system, responseMimeType: 'application/json', responseJsonSchema: c.schema, ...(c.signal ? { abortSignal: c.signal } : {}) } });
        return parse(r.text, 'google');
      }
    }
  } catch (e) {
    if (e instanceof LlmError) throw e;
    if (c.signal?.aborted) throw new LlmError('The model took too long to answer. Try a smaller request.', cfg.provider);
    const status = (e as { status?: number }).status;
    // Provider errors can echo request details, so only a status and a plain reason are passed on.
    throw new LlmError(status === 401 || status === 403 ? 'The provider rejected the API key.' : status === 429 ? 'The provider is rate limiting requests. Try again shortly.' : status === 404 ? `The provider does not recognize the model "${cfg.model}".` : status ? `The provider returned an error (${status}).` : 'The provider could not be reached.', cfg.provider);
  }
}
