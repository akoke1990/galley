import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Env } from './env.js';
export interface Storage { put(key: string, body: Uint8Array, mime: string): Promise<void>; get(key: string): Promise<{ body: Buffer; mime: string }>; init(): Promise<void> }
export function s3Storage(e: Env): Storage {
  const c = new S3Client({ endpoint: e.S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: e.S3_ACCESS_KEY, secretAccessKey: e.S3_SECRET_KEY } }), Bucket = e.S3_BUCKET;
  return {
    async init() { try { await c.send(new HeadBucketCommand({ Bucket })); } catch { await c.send(new CreateBucketCommand({ Bucket })).catch((x: Error) => { if (!/BucketAlready/.test(x.name)) throw x; }); } },
    async put(Key, Body, ContentType) { await c.send(new PutObjectCommand({ Bucket, Key, Body, ContentType })); },
    async get(Key) { const r = await c.send(new GetObjectCommand({ Bucket, Key })); return { body: Buffer.from(await r.Body!.transformToByteArray()), mime: r.ContentType ?? 'application/octet-stream' }; },
  };
}
