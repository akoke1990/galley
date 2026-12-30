import type { lookup } from 'node:dns';
import type { Queue } from 'bullmq';
import type { JWTVerifyGetKey } from 'jose';
import type { Db } from './db/index.js';
import type { Env } from './env.js';
import type { Storage } from './storage.js';
export interface Deps { db: Db; env: Env; storage: Storage; queue: Pick<Queue, 'add'> & Partial<Pick<Queue, 'upsertJobScheduler'>>; /** Tests supply their own keys for Outlook sign-in. */ outlookKeys?: (directoryId: string) => JWTVerifyGetKey; /** How often an open live view asks again whether its reader may still look. */ liveCheckMs?: number; /** Tests bring their own network: origins on this computer the link check may open, and DNS answers. */ net?: { allow?: string[]; lookup?: typeof lookup; resolveTxt?: (host: string) => Promise<string[][]> } }

