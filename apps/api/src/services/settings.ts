import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { LlmError, type LlmConfig, type LlmProvider } from '@galley/ai';
import { GalleyError } from '@galley/governance';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import { decrypt } from '../crypto.js';
export async function llmConfig(d: Deps, tenantId: string): Promise<LlmConfig> {
  const [c] = await d.db.select().from(t.llmConfigs).where(eq(t.llmConfigs.tenantId, tenantId));
  return c ? { provider: c.provider as LlmProvider, model: c.model, ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}), ...(c.apiKey ? { apiKey: decrypt(c.apiKey, d.env.SECRET_KEY) } : {}) } : { provider: 'mock', model: 'sample' };
}
/** Says what went wrong with a model without passing on anything the provider said. */
export const modelErrors = async <T>(f: () => Promise<T>) => f().catch((e: unknown) => { if (e instanceof LlmError) throw new GalleyError('UPSTREAM', e.message, { provider: e.provider, problem: e.problem }); if (e instanceof z.ZodError) throw new GalleyError('UPSTREAM', 'The model returned an unexpected shape. Try again.'); throw e; });
