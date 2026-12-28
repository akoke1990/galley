import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { Env } from './env.js';
import type { RenderService } from './services/renders.js';
export const QUEUE = 'renders';
export function openQueue(e: Env) { const connection = new Redis(e.REDIS_URL, { maxRetriesPerRequest: null }); return { queue: new Queue(QUEUE, { connection, prefix: e.JOB_PREFIX }), close: async () => { connection.disconnect(); } }; }
export function startWorker(e: Env, renders: RenderService, log: (m: string) => void) {
  const connection = new Redis(e.REDIS_URL, { maxRetriesPerRequest: null });
  const w = new Worker<{ id: string }>(QUEUE, async (job) => renders.process(job.data.id), { connection, prefix: e.JOB_PREFIX, concurrency: 2 });
  w.on('failed', (job, err) => log(`render ${job?.data.id} failed: ${err.message}`));
  return async () => { await w.close(); connection.disconnect(); };
}
