import type { Queue } from 'bullmq';
import type { JWTVerifyGetKey } from 'jose';
import type { Db } from './db/index.js';
import type { Env } from './env.js';
import type { Storage } from './storage.js';
export interface Deps { db: Db; env: Env; storage: Storage; queue: Pick<Queue, 'add'>; /** Tests supply their own keys for Outlook sign-in. */ outlookKeys?: (directoryId: string) => JWTVerifyGetKey }
