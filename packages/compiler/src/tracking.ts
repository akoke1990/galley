import type { LibraryConfig } from '@galley/ast';

/** Adds campaign and link parameters. Existing query values win; personalization tags pass through untouched. */
export function trackedUrl(url: string, campaign: Record<string, string>, link: Record<string, string> | undefined, cfg: LibraryConfig['tracking'], disabled = false): string {
  if (!cfg.enabled || disabled || !/^https:\/\//i.test(url)) return url;
  const tags: string[] = [];
  const u = new URL(url.replace(/\{\{[^{}]+\}\}/g, (t) => `gtag${tags.push(t) - 1}x`));
  for (const def of cfg.params) {
    const v = (def.level === 'link' ? link?.[def.key] : campaign[def.key]) || def.default;
    if (v && !u.searchParams.has(def.key)) u.searchParams.set(def.key, v);
  }
  return u.toString().replace(/gtag(\d+)x/g, (_m, i: string) => tags[Number(i)]!);
}
