import { chromium, type Browser, type BrowserContext } from 'playwright';
import { applyProfile, type Removed } from './apply.js';
import { getProfile } from './profiles.js';

export type AssetResolver = (url: string) => Promise<{ body: Buffer | Uint8Array; contentType: string } | null> | { body: Buffer | Uint8Array; contentType: string } | null;
export interface Shot { profileId: string; label: string; png: Buffer; width: number; height: number; removed: Removed[]; durationMs: number }
const MAX_PAGES = 4;
/** Longer emails are cropped in captures. The stacked PDF always shows the full length. */
export const MAX_SHOT_HEIGHT = 8000;

let browser: Promise<Browser> | null = null;
function getBrowser(): Promise<Browser> {
  browser ??= chromium.launch().then((b) => { b.on('disconnected', () => { browser = null; }); return b; }, (e: unknown) => { browser = null; throw e; });
  return browser;
}
export async function closeRenderer(): Promise<void> {
  const b = browser;
  browser = null;
  if (b) await (await b).close();
}

let active = 0;
const waiting: (() => void)[] = [];
/** One limit for the whole process, so several jobs together can't open more than MAX_PAGES pages. */
export async function withContext<T>(opt: { width: number; height: number; dark?: boolean; scale?: number; assetResolver?: AssetResolver }, fn: (c: BrowserContext) => Promise<T>): Promise<T> {
  if (active >= MAX_PAGES) await new Promise<void>((r) => waiting.push(r)); else active++;
  try {
    const ctx = await (await getBrowser()).newContext({ viewport: { width: opt.width, height: opt.height }, deviceScaleFactor: opt.scale ?? 1, colorScheme: opt.dark ? 'dark' : 'light', javaScriptEnabled: false, serviceWorkers: 'block' });
    try {
      // Nothing leaves the machine: a request is answered by the caller's resolver or refused.
      await ctx.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.startsWith('data:')) return route.continue();
        const hit = await Promise.resolve(opt.assetResolver?.(url)).catch(() => null);
        return hit ? route.fulfill({ body: Buffer.from(hit.body), contentType: hit.contentType }) : route.abort('blockedbyclient');
      });
      return await fn(ctx);
    } finally { await ctx.close(); }
  } finally { const next = waiting.shift(); if (next) next(); else active--; }
}

async function capture(html: string, o: { width: number; height: number; dark?: boolean; assetResolver?: AssetResolver }): Promise<{ png: Buffer; width: number; height: number }> {
  return withContext(o, async (ctx) => {
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: 15_000 });
    const png = await page.screenshot({ fullPage: true, animations: 'disabled', timeout: 15_000 });
    const height = png.readUInt32BE(20);
    if (height <= MAX_SHOT_HEIGHT) return { png, width: png.readUInt32BE(16), height };
    const cut = await page.screenshot({ fullPage: true, animations: 'disabled', clip: { x: 0, y: 0, width: o.width, height: MAX_SHOT_HEIGHT } });
    return { png: cut, width: cut.readUInt32BE(16), height: cut.readUInt32BE(20) };
  });
}

export async function renderShots(html: string, opt: { profileIds: string[]; assetResolver?: AssetResolver }): Promise<Shot[]> {
  return Promise.all(opt.profileIds.map(async (id) => {
    const p = getProfile(id), start = Date.now(), { html: out, removed } = applyProfile(html, id);
    const shot = await capture(out, { ...p.viewport, dark: p.dark === 'author', ...(opt.assetResolver ? { assetResolver: opt.assetResolver } : {}) });
    return { profileId: id, label: p.label, ...shot, removed, durationMs: Date.now() - start };
  }));
}
/** A plain capture with no client rules, for lists and cards. */
export async function renderThumb(html: string, opt: { width: number; assetResolver?: AssetResolver }): Promise<Buffer> {
  return (await capture(html, { width: opt.width, height: 800, ...(opt.assetResolver ? { assetResolver: opt.assetResolver } : {}) })).png;
}
