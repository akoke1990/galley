import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LlmError, answeredBy, complete, type Completion } from '../src/index.js';
import { LIVE, claude, fail, provider, say, standIn, start, stop, text, type Live, type Reply } from './providers.js';

const schema = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
const ask = (over: Partial<Completion> = {}): Completion => ({ system: 'SYSTEM', user: 'USER', schema, ...over });
const good = '{"ok":true}';
const caught = async (p: Promise<unknown>) => { const e = await p.then(() => { throw new Error('it did not fail'); }, (x: unknown) => x); expect(e).toBeInstanceOf(LlmError); expect(String((e as Error).message)).not.toContain('SECRET'); return e as LlmError; };

// A server often has logins of its own. None of them may travel with a tenant's request.
const OURS = { ANTHROPIC_API_KEY: 'server-own', ANTHROPIC_AUTH_TOKEN: 'server-own', OPENAI_API_KEY: 'server-own', OPENAI_ADMIN_KEY: 'server-own', OPENAI_ORG_ID: 'server-own', OPENAI_PROJECT_ID: 'server-own', GEMINI_API_KEY: 'server-own', GOOGLE_API_KEY: 'server-own', GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_CLOUD_PROJECT: 'server-own' };
const before = Object.fromEntries(Object.keys(OURS).map((k) => [k, process.env[k]]));
beforeAll(() => { Object.assign(process.env, OURS); });
afterAll(() => { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

describe('what is sent', () => {
  const png = { label: 'Phone', mime: 'image/png' as const, base64: 'QUJD' };
  it('sends Anthropic exactly this, with the text or the pictures', async () => {
    const { cfg, seen } = await provider('anthropic', [say.anthropic(good)], 'claude-opus-5-6');
    expect(await complete(cfg, ask({ effort: 'high' }))).toEqual({ ok: true });
    await complete(cfg, ask({ effort: 'low', images: [png] }));
    const body = { model: 'claude-opus-5-6', max_tokens: 32000, stream: true, system: 'SYSTEM', output_config: { effort: 'high', format: { type: 'json_schema', schema } }, fallbacks: 'default', messages: [{ role: 'user', content: 'USER' }] };
    expect(seen[0]!.body).toEqual(body);
    expect(seen[1]!.body).toEqual({ ...body, output_config: { ...body.output_config, effort: 'low' }, messages: [{ role: 'user', content: [{ type: 'text', text: 'Screenshot: Phone' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }, { type: 'text', text: 'USER' }] }] });
    expect(seen[0]).toMatchObject({ url: '/v1/messages', headers: { authorization: 'Bearer tenant-key', 'anthropic-beta': 'server-side-fallback-2026-07-01' } });
  });
  it('sends OpenAI and compatible endpoints exactly this', async () => {
    for (const id of ['openai', 'compatible'] as const) {
      const { cfg, seen } = await provider(id, [say[id](good)]);
      expect(await complete(cfg, ask({ effort: 'high' }))).toEqual({ ok: true });
      await complete(cfg, ask({ images: [png] }));
      const body = { model: 'test-model', ...(id === 'openai' ? { store: false } : {}), messages: [{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: 'USER' }], response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } };
      expect(seen[0]!.body).toEqual(body);
      expect(seen[1]!.body).toEqual({ ...body, messages: [body.messages[0], { role: 'user', content: [{ type: 'text', text: 'USER' }, { type: 'text', text: 'Screenshot: Phone' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD', detail: 'high' } }] }] });
      expect(seen[0]!.headers.authorization).toBe('Bearer tenant-key');
    }
  });
  it('sends Google exactly this', async () => {
    const { cfg, seen } = await provider('google', [say.google(good)]);
    expect(await complete(cfg, ask({ effort: 'high' }))).toEqual({ ok: true });
    await complete(cfg, ask({ images: [png] }));
    const body = { contents: [{ role: 'user', parts: [{ text: 'USER' }] }], systemInstruction: { role: 'user', parts: [{ text: 'SYSTEM' }] }, generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema } };
    expect(seen[0]!.body).toEqual(body);
    expect(seen[1]!.body).toEqual({ ...body, contents: [{ role: 'user', parts: [{ text: 'USER' }, { text: 'Screenshot: Phone' }, { inlineData: { mimeType: 'image/png', data: 'QUJD' } }] }] });
    expect(seen[0]).toMatchObject({ url: '/v1beta/models/test-model:generateContent', headers: { 'x-goog-api-key': 'tenant-key' } });
  });
  it.each([
    ['claude-opus-5-6', true, true], ['claude-sonnet-5-5', true, true], ['claude-haiku-5-5', true, false], ['claude-sonnet-5', true, false], ['claude-opus-4-5-20251101', true, false],
    ['claude-haiku-4-5', false, false], ['claude-sonnet-4-5-20250929', false, false], ['some-future-model', false, false],
  ])('asks %s for effort: %s, and for a stand-in: %s', async (model, effort, fallback) => {
    const { cfg, seen } = await provider('anthropic', [say.anthropic(good)], model);
    await complete(cfg, ask({ effort: 'medium' }));
    expect((seen[0]!.body.output_config as { effort?: string }).effort).toBe(effort ? 'medium' : undefined);
    expect([seen[0]!.body.fallbacks, seen[0]!.headers['anthropic-beta']]).toEqual(fallback ? ['default', 'server-side-fallback-2026-07-01'] : [undefined, undefined]);
  });
  it('never sends a login from the server itself, and refuses to start without the tenant\'s key', async () => {
    for (const id of LIVE) {
      const { cfg, seen } = await provider(id, [say[id](good)]);
      await complete(cfg, ask());
      expect(JSON.stringify(seen)).not.toContain('server-own');
      if (id === 'compatible') continue;
      expect(await caught(complete({ ...cfg, apiKey: undefined }, ask()))).toMatchObject({ problem: 'no_key', message: 'This provider needs an API key, and none is saved.' });
      expect(seen).toHaveLength(1);
    }
  });
});

describe.each(LIVE)('when %s', (id) => {
  const shape = (a: unknown) => (typeof (a as { ok?: unknown }).ok === 'boolean' ? null : 'ok: Expected a yes or no');
  it('declines or runs out of room, it says which and does not ask again', async () => {
    for (const [how, message] of [['refused', 'The model declined this request. Change the wording and try again.'], ['cut_off', 'The model ran out of room before it finished. Try one section at a time.']] as const) {
      const { cfg, seen } = await provider(id, [say[id]('{"ok":', how)]);
      expect(await caught(complete(cfg, ask()))).toMatchObject({ problem: how, message, provider: id });
      expect(seen).toHaveLength(1);
    }
  });
  it('sends a broken answer, it asks once more and says what was wrong', async () => {
    for (const [bad, told, problem] of [['Sure! Here you go', 'was not valid JSON', 'not_json'], ['{"ok":"maybe"}', 'did not have the required form (ok: Expected a yes or no)', 'wrong_shape']] as const) {
      const fixed = await provider(id, [say[id](bad), say[id](`\`\`\`json\n${good}\n\`\`\``)]);
      expect(await complete(fixed.cfg, ask({ user: '<request>\n{}\n</request>', check: shape }))).toEqual({ ok: true });
      expect(fixed.seen).toHaveLength(2);
      expect(JSON.stringify(fixed.seen[0]!.body)).not.toContain('last answer');
      expect(JSON.stringify(fixed.seen[1]!.body)).toContain('<request>\\n{}\\n</request>\\n\\nYour last answer ');
      expect(JSON.stringify(fixed.seen[1]!.body)).toContain(told);
      const never = await provider(id, [say[id](bad)]);
      expect(await caught(complete(never.cfg, ask({ check: shape })))).toMatchObject({ problem });
      expect(never.seen).toHaveLength(2);
    }
  });
  it('is too slow, it says so and does not ask again', async () => {
    const { cfg, seen } = await provider(id, [{ events: [], then: 'hang' }]);
    expect(await caught(complete(cfg, ask({ signal: AbortSignal.timeout(80) })))).toMatchObject({ problem: 'too_slow', message: 'The model took too long to answer. Try a smaller request.' });
    expect(seen).toHaveLength(1);
  });
});

describe('errors from the provider', () => {
  const REFUSES: [Live, string, Reply, string, string, number][] = [
    ['anthropic', 'a bad key', fail.anthropic(401, 'authentication_error'), 'key', 'The provider rejected the API key.', 1],
    ['openai', 'a bad key', fail.openai(401, 'invalid_request_error', 'invalid_api_key'), 'key', 'The provider rejected the API key.', 1],
    // Google answers 400, the same status as a badly formed request, and gives the reason in the details.
    ['google', 'a bad key', fail.google(400, 'INVALID_ARGUMENT', 'API_KEY_INVALID'), 'key', 'The provider rejected the API key.', 1],
    ['anthropic', 'an unknown model', fail.anthropic(404, 'not_found_error'), 'unknown_model', 'The provider does not recognize the model "test-model".', 1],
    ['openai', 'an unknown model', fail.openai(404, 'invalid_request_error', 'model_not_found'), 'unknown_model', 'The provider does not recognize the model "test-model".', 1],
    ['google', 'an unknown model', fail.google(404, 'NOT_FOUND'), 'unknown_model', 'The provider does not recognize the model "test-model".', 1],
    ['anthropic', 'too many requests', fail.anthropic(429, 'rate_limit_error'), 'busy', 'The provider is rate limiting requests. Try again shortly.', 1],
    ['openai', 'too many requests', fail.openai(429, 'rate_limit_error', 'slow_down'), 'busy', 'The provider is rate limiting requests. Try again shortly.', 1],
    ['google', 'too many requests', fail.google(429, 'RESOURCE_EXHAUSTED'), 'busy', 'The provider is rate limiting requests. Try again shortly.', 2],
    ['anthropic', 'a spending limit', fail.anthropic(429, 'rate_limit_error', 'enforced_spend_limit_reached'), 'no_credit', 'credit or spending limit', 1],
    ['anthropic', 'a billing problem', fail.anthropic(402, 'billing_error'), 'no_credit', 'credit or spending limit', 1],
    ['openai', 'no credit', fail.openai(429, 'insufficient_quota', 'credit_balance_exhausted'), 'no_credit', 'credit or spending limit', 1],
    ['anthropic', 'too much load', fail.anthropic(529, 'overloaded_error'), 'overloaded', 'The provider is overloaded right now. Try again shortly.', 1],
    ['google', 'too much load', fail.google(503, 'UNAVAILABLE'), 'overloaded', 'The provider is overloaded right now. Try again shortly.', 2],
    ['openai', 'too long a request', fail.openai(400, 'invalid_request_error', 'context_length_exceeded'), 'too_big', 'This is more than the model accepts in one request.', 1],
    ['anthropic', 'a request it cannot read', fail.anthropic(400, 'invalid_request_error'), 'provider', 'The provider returned an error (400).', 1],
    ['google', 'a request it cannot read', fail.google(400, 'INVALID_ARGUMENT'), 'provider', 'The provider returned an error (400).', 1],
  ];
  it.concurrent.each(REFUSES)('%s: %s', async (id, _what, reply, problem, message, requests) => {
    const { cfg, seen } = await provider(id, [reply]);
    const e = await caught(complete(cfg, ask()));
    expect(e.problem).toBe(problem); expect(e.message).toContain(message);
    expect(seen).toHaveLength(requests);
  });
  it.concurrent.each(['anthropic', 'openai', 'google'] as const)('%s: nothing is listening', async (id) => {
    const { cfg } = await provider(id, [say[id](good)]);
    const e = await caught(complete({ ...cfg, baseUrl: 'http://127.0.0.1:9' }, ask()));
    expect(e).toMatchObject({ problem: 'unreachable', message: 'The provider could not be reached.' });
  });
  it.concurrent('Google: a short outage is hidden by one more try, because its SDK never resends', async () => {
    const { cfg, seen } = await provider('google', [fail.google(503, 'UNAVAILABLE'), say.google(good)]);
    expect(await complete(cfg, ask())).toEqual({ ok: true }); expect(seen).toHaveLength(2);
  });
});

describe('Anthropic streams', () => {
  const half = [start('test-model'), ...text(0, '{"ok":').slice(0, 2)];
  it.concurrent.each([
    ['its connection drops', { events: half, then: 'cut' } satisfies Reply, 'lost', 'The connection to the provider was lost before the answer was complete. Try again.'],
    ['the provider ends it early', { events: half } satisfies Reply, 'lost', 'The connection to the provider was lost before the answer was complete. Try again.'],
    ['the provider is overloaded part-way', { events: [...half, { type: 'error', error: { type: 'overloaded_error', message: 'SECRET-DETAIL' } }] } satisfies Reply, 'overloaded', 'The provider is overloaded right now. Try again shortly.'],
    ['the schema could not be enforced', claude('{"ok":', 'schema_enforcement_failed'), 'off_format', 'The model could not put its answer in the form Galley needs. Try again.'],
  ])('starts over once when %s', async (_what, broken, problem, message) => {
    const saved = await provider('anthropic', [broken, say.anthropic(good)]);
    expect(await complete(saved.cfg, ask())).toEqual({ ok: true }); expect(saved.seen).toHaveLength(2);
    expect(saved.seen[1]!.body).toEqual(saved.seen[0]!.body);
    const never = await provider('anthropic', [broken]);
    expect(await caught(complete(never.cfg, ask()))).toMatchObject({ problem, message }); expect(never.seen).toHaveLength(2);
  });
  it('takes the stand-in\'s answer, not the unfinished text before it, and names the model that wrote it', async () => {
    const { cfg } = await provider('anthropic', [standIn(good, 'claude-opus-5-6', 'claude-opus-4-8')], 'claude-opus-5-6');
    expect(await complete(cfg, ask())).toEqual({ ok: true });
    expect(answeredBy(cfg)).toBe('claude-opus-4-8');
  });
  it('names the stand-in when the request went straight to it, and nobody new when the reply gives a dated name', async () => {
    const usage = { iterations: [{ type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: 9, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null }] };
    const direct = await provider('anthropic', [{ events: [start('claude-opus-4-8'), ...text(0, good), ...stop('end_turn', {}, usage)] }, { events: [start('claude-opus-5-6-20261101'), ...text(0, good), ...stop('end_turn')] }], 'claude-opus-5-6');
    await complete(direct.cfg, ask()); expect(answeredBy(direct.cfg)).toBe('claude-opus-4-8');
    await complete(direct.cfg, ask()); expect(answeredBy(direct.cfg)).toBe('claude-opus-4-8, claude-opus-5-6');
    expect(answeredBy({ provider: 'anthropic', model: 'claude-opus-5-6' })).toBe('claude-opus-5-6');
  });
});
