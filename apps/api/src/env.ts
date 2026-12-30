import { z } from 'zod';
/** An empty line in a settings file means "not set". */
const blank = <T extends z.ZodType>(x: T) => z.literal('').transform(() => undefined).or(x).optional();
const Env = z.object({
  DATABASE_URL: z.string(), REDIS_URL: z.string(),
  S3_ENDPOINT: z.string(), S3_BUCKET: z.string().default('galley'), S3_ACCESS_KEY: z.string(), S3_SECRET_KEY: z.string(),
  SECRET_KEY: z.string().regex(/^[0-9a-f]{64}$/, '32 random bytes in hex'),
  WEB_URL: z.string().default('http://localhost:4700'), API_URL: z.string().default('http://localhost:4710'), MCP_URL: z.string().default('http://localhost:4720'), SANDBOX_URL: z.string().default('http://127.0.0.1:4790'),
  API_PORT: z.coerce.number().default(4710), API_HOST: z.string().default('127.0.0.1'),
  /** The mail relay's own key, and the company it serves when the server has more than one. */
  RELAY_API_TOKEN: blank(z.string().min(32, 'at least 32 characters')), RELAY_TENANT: blank(z.string()),
  NODE_ENV: z.string().default('development'), JOB_PREFIX: z.string().default('galley'), LOG_LEVEL: z.string().default('info'),
});
export type Env = z.infer<typeof Env>;
let cached: Env | undefined;
export const env = (): Env => (cached ??= Env.parse({ ...process.env, API_HOST: process.env.API_HOST || process.env.HOST || '127.0.0.1' }));
