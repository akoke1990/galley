import { eq } from 'drizzle-orm';
import type { LlmConfig, LlmProvider } from '@galley/ai';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import { decrypt } from '../crypto.js';
export async function llmConfig(d: Deps, tenantId: string): Promise<LlmConfig> {
  const [c] = await d.db.select().from(t.llmConfigs).where(eq(t.llmConfigs.tenantId, tenantId));
  return c ? { provider: c.provider as LlmProvider, model: c.model, ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}), ...(c.apiKey ? { apiKey: decrypt(c.apiKey, d.env.SECRET_KEY) } : {}) } : { provider: 'mock', model: 'sample' };
}
