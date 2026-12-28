import { defineConfig } from 'drizzle-kit';
export default defineConfig({ schema: ['./src/db/schema.ts', './src/db/signatures.ts'], out: './migrations', dialect: 'postgresql' });
