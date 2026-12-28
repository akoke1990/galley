import { z } from 'zod';
const Env = z.object({
  DATABASE_URL: z.string(), REDIS_URL: z.string(),
  S3_ENDPOINT: z.string(), S3_BUCKET: z.string().default('galley'), S3_ACCESS_KEY: z.string(), S3_SECRET_KEY: z.string(),
  SECRET_KEY: z.string().regex(/^[0-9a-f]{64}$/, '32 random bytes in hex'),
  WEB_URL: z.string().default('http://localhost:4700'), API_URL: z.string().default('http://localhost:4710'), MCP_URL: z.string().default('http://localhost:4720'), SANDBOX_URL: z.string().default('http://127.0.0.1:4790'),
  API_PORT: z.coerce.number().default(4710), NODE_ENV: z.string().default('development'), JOB_PREFIX: z.string().default('galley'), LOG_LEVEL: z.string().default('info'),
});
export type Env = z.infer<typeof Env>;
let cached: Env | undefined;
export const env = (): Env => (cached ??= Env.parse(process.env));
