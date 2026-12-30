import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { Env } from './env.js';
import type { RenderService } from './services/renders.js';
import type { RolloutService } from './services/rollouts.js';
import type { SchedulerService } from './services/scheduler.js';
export const QUEUE = 'renders';
export function openQueue(e: Env) { const connection = new Redis(e.REDIS_URL, { maxRetriesPerRequest: null }); return { queue: new Queue(QUEUE, { connection, prefix: e.JOB_PREFIX }), close: async () => { connection.disconnect(); } }; }
export function startWorker(
  e: Env,
  run: {
    renders: Pick<RenderService, 'process'>;
    rollouts: Pick<RolloutService, 'process'>;
    scheduler?: Pick<SchedulerService, 'runSlaCheck' | 'runScheduledSignatureSyncs'>;
  },
  log: (m: string) => void,
) {
  const connection = new Redis(e.REDIS_URL, { maxRetriesPerRequest: null });
  const w = new Worker<{ id?: string }>(
    QUEUE,
    async (job) => {
      if (job.name === 'scheduler:sla') {
        await run.scheduler?.runSlaCheck();
        return;
      }
      if (job.name === 'scheduler:signature-sync') {
        await run.scheduler?.runScheduledSignatureSyncs();
        return;
      }
      if (job.name === 'signatures') {
        if (job.data.id) await run.rollouts.process(job.data.id);
        return;
      }
      if (job.data.id) await run.renders.process(job.data.id);
    },
    { connection, prefix: e.JOB_PREFIX, concurrency: 2 },
  );
  w.on('failed', (job, err) => log(`${job?.name ?? 'job'} ${job?.data?.id ?? ''} failed: ${err.message}`));
  return async () => { await w.close(); connection.disconnect(); };
}
