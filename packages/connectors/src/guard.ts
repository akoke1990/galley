import http from 'node:http';
import https from 'node:https';
import { lookup as resolve } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';

/** Blocks loopback, private, link-local, multicast and reserved ranges, including IPv4 mapped into IPv6. */
export function isPublicIp(ip: string): boolean {
  if (isIP(ip) === 6) { const v = ip.toLowerCase(), m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v); return m ? isPublicIp(m[1]!) : /^[23]/.test(v) && !/^2001:(0?:|0{1,4}:|db8)/.test(v) && !v.startsWith('2002:'); }
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19)));
}
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
export const isLoopback = (u: URL) => LOOPBACK.has(u.hostname);
const blocked = () => Object.assign(new Error('That address is not public.'), { code: 'BLOCKED' });

/** Used while connecting, so the address that was checked is the one connected to and DNS cannot be swapped in between. Tests bring their own answers. */
export const publicOnly = (ask: typeof resolve): LookupFunction => (host, opt, cb) => {
  ask(host, { ...opt, all: true }, (e, found) => {
    if (e) return cb(e, '');
    if (!found.length || !found.every((f) => isPublicIp(f.address))) return cb(blocked(), '');
    return opt.all ? cb(null, found) : cb(null, found[0]!.address, found[0]!.family);
  });
};
export const publicLookup = publicOnly(resolve);
/** Options that keep a request off private networks. Node skips `lookup` for a literal address, so that is checked here. */
export function guardOptions(u: URL): { lookup?: LookupFunction } {
  if (isLoopback(u)) return {};
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicIp(host)) throw blocked();
  return { lookup: publicLookup };
}

export type OutboundCode = 'BLOCKED' | 'REDIRECT' | 'TIMEOUT' | 'TOO_LARGE' | 'NETWORK';
const SAYS: Record<OutboundCode, string> = {
  BLOCKED: 'It pointed to an address Galley may not call. Only public https addresses are allowed.', REDIRECT: 'It answered with a redirect, which Galley does not follow.',
  TIMEOUT: 'It did not answer in time.', TOO_LARGE: 'Its answer was too large.', NETWORK: 'It could not be reached.',
};
export class OutboundError extends Error { constructor(readonly code: OutboundCode) { super(SAYS[code]); this.name = 'OutboundError'; } }
type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * One operation against a server Galley does not control, such as a sign-in or a tool call. Every request in it shares one deadline
 * and one size limit. Redirects are refused, so credentials stay on the address that was checked.
 */
export class Outbound {
  private stop = new AbortController();
  private timer: NodeJS.Timeout;
  private failed: Promise<never>;
  bytes = 0;
  /** `local` is the one origin on this computer that may be called: the bundled sandbox. With it set, nothing else may be. */
  constructor(private o: { local?: string | undefined; timeoutMs?: number; maxBytes?: number } = {}) {
    this.timer = setTimeout(() => this.fail('TIMEOUT'), o.timeoutMs ?? 30_000);
    this.failed = new Promise((_, no) => this.stop.signal.addEventListener('abort', () => no(this.stop.signal.reason as Error), { once: true }));
    this.failed.catch(() => undefined);
  }
  private fail(code: OutboundCode): OutboundError { const e = new OutboundError(code); this.stop.abort(e); clearTimeout(this.timer); return e; }
  /** Ends as soon as the deadline or a limit is hit, whatever the code inside is still waiting for. */
  async run<T>(f: () => Promise<T>): Promise<T> {
    try { return await Promise.race([f(), this.failed]); }
    // A library may wrap or replace the error, so the first broken limit is what gets reported.
    catch (e) { throw this.stop.signal.aborted ? this.stop.signal.reason : e; }
    finally { clearTimeout(this.timer); this.stop.abort(new OutboundError('NETWORK')); }
  }
  /** Says no before anything is sent. Use it for addresses the browser will be sent to as well. */
  check(raw: string | URL): URL {
    let u: URL; try { u = new URL(raw); } catch { throw this.fail('BLOCKED'); }
    if (u.username || u.password) throw this.fail('BLOCKED');
    if (this.o.local) { if (u.origin !== this.o.local) throw this.fail('BLOCKED'); return u; }
    if (u.protocol !== 'https:' || isLoopback(u)) throw this.fail('BLOCKED');
    return u;
  }
  fetch: FetchLike = async (raw, init = {}) => {
    const u = this.check(raw), headers = Object.fromEntries(new Headers(init.headers)), body = init.body === undefined || init.body === null ? undefined : Buffer.from(String(init.body));
    this.stop.signal.throwIfAborted();
    const signal = init.signal ? AbortSignal.any([init.signal, this.stop.signal]) : this.stop.signal, max = this.o.maxBytes ?? 1024 * 1024;
    let guard: ReturnType<typeof guardOptions>; try { guard = guardOptions(u); } catch { throw this.fail('BLOCKED'); }
    return new Promise<Response>((ok, no) => {
      const req = (u.protocol === 'https:' ? https : http).request(u, { method: init.method ?? 'GET', headers: { ...headers, 'accept-encoding': 'identity', ...(body ? { 'content-length': String(body.length) } : {}) }, signal, ...guard }, (r) => {
        const status = r.statusCode ?? 502;
        if (status >= 300 && status < 400 && status !== 304) { r.destroy(); return no(this.fail('REDIRECT')); }
        const out = new Headers(); for (const [k, v] of Object.entries(r.headers)) for (const x of [v].flat()) if (x !== undefined) out.append(k, x);
        if (status === 204 || status === 205 || status === 304) { r.resume(); return ok(new Response(null, { status, headers: out })); }
        // Written by hand because Readable.toWeb throws outside any handler when the reader stops early, which would end the process.
        let open = true; const end = (f: () => void) => { if (open) { open = false; f(); } };
        return ok(new Response(new ReadableStream<Uint8Array>({
          start: (to) => {
            r.on('data', (c: Buffer) => { this.bytes += c.length; if (this.bytes > max) { const e = this.fail('TOO_LARGE'); end(() => to.error(e)); r.destroy(); } else if (open) { to.enqueue(new Uint8Array(c)); if ((to.desiredSize ?? 0) <= 0) r.pause(); } });
            r.on('end', () => end(() => to.close())); r.on('error', () => end(() => to.error(this.stop.signal.aborted ? this.stop.signal.reason : new OutboundError('NETWORK')))); r.on('close', () => end(() => to.error(new OutboundError('NETWORK'))));
          },
          pull: () => { r.resume(); }, cancel: () => { open = false; r.destroy(); },
        }), { status, headers: out }));
      });
      // Only a refused address ends the whole operation. Other failures go to the caller, which may have a fallback.
      req.on('error', (e: Error & { code?: string }) => no(this.stop.signal.aborted ? (this.stop.signal.reason as Error) : e.code === 'BLOCKED' ? this.fail('BLOCKED') : init.signal?.aborted ? (init.signal.reason as Error) : new OutboundError('NETWORK')));
      req.end(body);
    });
  };
}
