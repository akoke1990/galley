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
export const isSample = (cfg: LlmConfig): boolean => cfg.provider === 'mock';

/** How hard the model should work. Only sent to models that take it. */
export type Effort = 'low' | 'medium' | 'high';
export interface VisionImage { label: string; mime: 'image/png' | 'image/jpeg'; base64: string }
export interface Completion {
  system: string; user: string; images?: VisionImage[]; schema: Record<string, unknown>;
  effort?: Effort;
  /** Structured copy of the request, used only by the sample writer. */
  meta?: unknown;
  /** Says what is wrong with an answer, or null. A wrong one is asked for once more, with this reason. */
  check?: (answer: unknown) => string | null;
  /** Ends the request, resends included. A provider timeout covers one attempt, and not a stream that has started. */
  signal?: AbortSignal;
}

// ---------- What can go wrong ----------
/** People see only these words. What a provider says can echo the request, so it is never passed on. */
const SAYS = {
  refused: 'The model declined this request. Change the wording and try again.',
  cut_off: 'The model ran out of room before it finished. Try one section at a time.',
  off_format: 'The model could not put its answer in the form Galley needs. Try again.',
  not_json: 'The model did not return valid JSON. Try again.',
  wrong_shape: 'The model returned an unexpected shape. Try again.',
  too_slow: 'The model took too long to answer. Try a smaller request.',
  too_big: 'This is more than the model accepts in one request. Try one section at a time.',
  lost: 'The connection to the provider was lost before the answer was complete. Try again.',
  unreachable: 'The provider could not be reached.',
  key: 'The provider rejected the API key.',
  no_key: 'This provider needs an API key, and none is saved.',
  no_credit: 'The provider account has reached its credit or spending limit. Someone who manages that account must raise it.',
  busy: 'The provider is rate limiting requests. Try again shortly.',
  overloaded: 'The provider is overloaded right now. Try again shortly.',
  unknown_model: 'The provider does not recognize the model.',
  provider: 'The provider returned an error.',
} as const;
export type LlmProblem = keyof typeof SAYS;
export class LlmError extends Error { constructor(message: string, readonly provider: string, readonly problem: LlmProblem = 'provider') { super(message); this.name = 'LlmError'; } }
/** What to say, and whether sending the same request again could go better. */
interface Trouble { problem: LlmProblem; again?: boolean; status?: number; /** Said to the model with the second request. */ tell?: string }

const SPENT = /spend_limit|credit_balance|usage_limit_exceeded/;
/** Reads a failed request. The Anthropic and OpenAI SDKs have already resent what they could, but not a stream that broke, and Google's SDK resends nothing. */
function troubleWith(e: unknown, cfg: LlmConfig, signal?: AbortSignal): Trouble {
  if (signal?.aborted || e instanceof Anthropic.APIConnectionTimeoutError || e instanceof OpenAI.APIConnectionTimeoutError || (e as Error).name === 'AbortError') return { problem: 'too_slow' };
  const google = cfg.provider === 'google', { status, type, code, errorCode } = e as { status?: number; type?: string | null; code?: string | null; errorCode?: string | null };
  if (status === undefined) {
    // Node says "fetch failed" when it never got through. Anything else broke part-way, and an error the provider sent inside a stream has only a type.
    const cause = e instanceof Anthropic.APIConnectionError || e instanceof OpenAI.APIConnectionError ? e.cause : e;
    if ((cause as Error | undefined)?.message === 'fetch failed') return { problem: 'unreachable', again: google };
    return type === 'rate_limit_error' ? { problem: 'busy' } : { problem: type === 'overloaded_error' ? 'overloaded' : type === 'timeout_error' ? 'too_slow' : 'lost', again: true };
  }
  if (status === 401 || status === 403 || (google && /"reason":\s*"API_KEY_INVALID"/.test((e as Error).message))) return { problem: 'key' };
  if (status === 402 || type === 'insufficient_quota' || SPENT.test(`${code} ${errorCode}`)) return { problem: 'no_credit' };
  if (status === 404) return { problem: 'unknown_model' };
  if (status === 413 || code === 'context_length_exceeded') return { problem: 'too_big' };
  const again = google && [408, 429, 500, 502, 503, 504].includes(status);
  if (status === 429) return { problem: 'busy', again };
  if (status === 408 || status === 504 || type === 'timeout_error') return { problem: 'too_slow', again };
  return status === 503 || status === 529 ? { problem: 'overloaded', again } : { problem: 'provider', status, again };
}

// ---------- One request per provider ----------
const TIMEOUT = 120_000, MAX_TOKENS = 32_000;
interface Reply { text?: string | null; end: 'done' | Trouble; /** The model that answered, when it is not the one that was asked. */ by?: string }
/** The request is built before it is sent, so a mistake of ours never reads as a provider that is down. */
interface Request { send: () => Promise<unknown>; read: (raw: never) => Reply }

// Anthropic's lists, from its effort and refusal fallback pages (December 2026). A model that is not listed gets neither, because a parameter it does not take fails the whole request.
const TAKES_EFFORT = new Set(['fable-5-2', 'mythos-5-2', 'fable-5-1', 'mythos-5-1', 'fable-5', 'mythos-5', 'mythos-preview', 'opus-5-6', 'opus-5-5', 'opus-5', 'sonnet-5-6', 'sonnet-5-5', 'sonnet-5', 'haiku-5-5', 'opus-4-8', 'opus-4-7', 'opus-4-6', 'sonnet-4-6', 'opus-4-5']);
const TAKES_FALLBACK = new Set(['fable-5-2', 'mythos-5-2', 'fable-5-1', 'mythos-5-1', 'fable-5', 'opus-5-6', 'opus-5-5', 'opus-5', 'sonnet-5-6', 'sonnet-5-5']);

function toAnthropic(cfg: LlmConfig, c: Completion): Request {
  const client = new Anthropic({ apiKey: cfg.apiKey, timeout: TIMEOUT, ...(cfg.baseUrl ? { baseURL: cfg.baseUrl } : {}) });
  // Without the helper's own parser, a cut-off answer comes back with its stop reason instead of as a parsing error.
  const { type, schema } = jsonSchemaOutputFormat(c.schema as never), family = /^claude-(.+?)(?:-\d{8})?$/.exec(cfg.model)?.[1] ?? '';
  const body = {
    model: cfg.model, max_tokens: MAX_TOKENS, system: c.system,
    output_config: { ...(c.effort && TAKES_EFFORT.has(family) ? { effort: c.effort } : {}), format: { type, schema } },
    // If the model declines, Anthropic offers the same request to another of its models before giving up.
    ...(TAKES_FALLBACK.has(family) ? { fallbacks: 'default' as const, betas: ['server-side-fallback-2026-07-01'] } : {}),
    messages: [{ role: 'user' as const, content: c.images?.length ? buildAnthropicVisionContent(c.user, c.images) : c.user }],
  };
  return {
    send: () => client.beta.messages.stream(body, { signal: c.signal }).finalMessage(),
    read: (m: Anthropic.Beta.BetaMessage) => {
      const hop = m.usage.iterations?.filter((i) => i.type === 'fallback_message').at(-1)?.model ?? m.content.flatMap((b) => (b.type === 'fallback' ? [b.to.model] : [])).at(-1);
      return {
        // A model that declined part-way leaves its unfinished text ahead of the fallback's, so only the last piece is the answer.
        text: m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).at(-1), ...(hop ? { by: hop } : {}),
        end: m.stop_reason === 'end_turn' ? 'done' : m.stop_reason === 'refusal' ? { problem: 'refused' } : m.stop_reason === 'max_tokens' || m.stop_reason === 'model_context_window_exceeded' ? { problem: 'cut_off' } : m.stop_reason === 'schema_enforcement_failed' ? { problem: 'off_format', again: true } : { problem: 'lost', again: true },
      };
    },
  };
}

function toOpenAi(cfg: LlmConfig, c: Completion): Request {
  const client = new OpenAI({ apiKey: cfg.apiKey || 'not-needed', organization: null, project: null, timeout: TIMEOUT, ...(cfg.baseUrl ? { baseURL: cfg.baseUrl } : {}) });
  const body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
    model: cfg.model, ...(cfg.provider === 'openai' ? { store: false } : {}),
    messages: [{ role: 'system', content: c.system }, { role: 'user', content: c.images?.length ? buildOpenAiVisionContent(c.user, c.images) : c.user }],
    response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: c.schema } },
  };
  return {
    send: () => client.chat.completions.create(body, { signal: c.signal }),
    read: (r: OpenAI.Chat.Completions.ChatCompletion) => {
      // Endpoints that copy this API do not always send every field.
      const first = r.choices?.[0], why = first?.finish_reason;
      return { text: first?.message?.content, end: first?.message?.refusal || why === 'content_filter' ? { problem: 'refused' } : why === 'length' ? { problem: 'cut_off' } : 'done' };
    },
  };
}

const GOOGLE_REFUSED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']);
function toGoogle(cfg: LlmConfig, c: Completion): Request {
  // The SDK's own retries stay off: they replace the status with plain text, so a rejected key would look like a provider that is down.
  const client = new GoogleGenAI({ apiKey: cfg.apiKey!, vertexai: false, httpOptions: { timeout: TIMEOUT, ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}) } });
  const body = {
    model: cfg.model, contents: c.images?.length ? [{ role: 'user', parts: buildGeminiVisionParts(c.user, c.images) }] : c.user,
    config: { systemInstruction: c.system, responseMimeType: 'application/json', responseJsonSchema: c.schema, ...(c.signal ? { abortSignal: c.signal } : {}) },
  };
  return {
    send: () => client.models.generateContent(body),
    read: (r: Awaited<ReturnType<typeof client.models.generateContent>>) => {
      const why = r.candidates?.[0]?.finishReason;
      return { text: r.text, end: r.promptFeedback?.blockReason || GOOGLE_REFUSED.has(why ?? '') ? { problem: 'refused' } : why === 'MAX_TOKENS' ? { problem: 'cut_off' } : 'done' };
    },
  };
}
const ROUTES = { anthropic: toAnthropic, openai: toOpenAi, compatible: toOpenAi, google: toGoogle };

// ---------- Asking ----------
const wrote = new WeakMap<LlmConfig, Set<string>>();
/** The model that really answered with this configuration. It differs from the one chosen when that one declined and another took over. */
export const answeredBy = (cfg: LlmConfig): string => [...(wrote.get(cfg) ?? [cfg.model])].join(', ');

async function once(cfg: LlmConfig, c: Completion): Promise<{ answer: unknown } | Trouble> {
  // With no key, an SDK would quietly use one from the server's own environment, and bill the wrong account.
  if (!cfg.apiKey && LLM_PROVIDERS.find((p) => p.id === cfg.provider)?.needsKey) return { problem: 'no_key' };
  const { send, read } = ROUTES[cfg.provider as keyof typeof ROUTES](cfg, c);
  let raw: unknown;
  try { raw = await send(); } catch (e) { return troubleWith(e, cfg, c.signal); }
  const r = read(raw as never);
  if (r.end !== 'done') return r.end;
  let answer: unknown;
  try { answer = JSON.parse((r.text ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return { problem: 'not_json', again: true, tell: 'Your last answer was not valid JSON. Answer again, in full, with only the JSON.' }; }
  const wrong = c.check?.(answer);
  if (wrong) return { problem: 'wrong_shape', again: true, tell: `Your last answer did not have the required form (${wrong}). Answer again, in full, in the required form.` };
  wrote.set(cfg, (wrote.get(cfg) ?? new Set()).add(r.by ?? cfg.model));
  return { answer };
}

/**
 * Sends one structured request, with or without pictures, to the tenant's own provider and returns parsed JSON.
 * It is sent a second time only when that could help: never after a refusal, a rejected key, an unknown model or an answer that was too long.
 * Retention is set by the tenant's contract with the provider. Where an API has a storage switch, it is turned off here.
 */
export async function complete(cfg: LlmConfig, c: Completion): Promise<unknown> {
  if (isSample(cfg)) return mockComplete(c.meta);
  let r = await once(cfg, c);
  if ('problem' in r && r.again && !c.signal?.aborted) {
    if (!r.tell) await new Promise((ok) => setTimeout(ok, 500));
    r = await once(cfg, r.tell ? { ...c, user: `${c.user}\n\n${r.tell}` } : c);
  }
  if ('answer' in r) return r.answer;
  const { problem, status } = r;
  throw new LlmError(problem === 'unknown_model' ? `The provider does not recognize the model "${cfg.model}".` : problem === 'provider' && status ? `The provider returned an error (${status}).` : SAYS[problem], cfg.provider, problem);
}

// ---------- Pictures ----------
export function buildAnthropicVisionContent(prompt: string, images: VisionImage[]): Anthropic.Messages.ContentBlockParam[] {
  return [
    ...images.flatMap((img): Anthropic.Messages.ContentBlockParam[] => [
      { type: 'text', text: `Screenshot: ${img.label}` },
      { type: 'image', source: { type: 'base64', media_type: img.mime, data: img.base64 } },
    ]),
    { type: 'text', text: prompt },
  ];
}

export function buildOpenAiVisionContent(prompt: string, images: VisionImage[]): OpenAI.Chat.Completions.ChatCompletionContentPart[] {
  return [
    { type: 'text', text: prompt },
    ...images.flatMap((img): OpenAI.Chat.Completions.ChatCompletionContentPart[] => [
      { type: 'text', text: `Screenshot: ${img.label}` },
      { type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.base64}`, detail: 'high' } },
    ]),
  ];
}

export function buildGeminiVisionParts(prompt: string, images: VisionImage[]): ({ text: string } | { inlineData: { mimeType: string; data: string } })[] {
  return [
    { text: prompt },
    ...images.flatMap((img) => [
      { text: `Screenshot: ${img.label}` },
      { inlineData: { mimeType: img.mime, data: img.base64 } },
    ]),
  ];
}
