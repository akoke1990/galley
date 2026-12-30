import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { describeMail, stampMimeMessage, stampMimeSignature, type MimeSignature, type StampMimeResult } from './transport-relay.js';

/**
 * A small server that a company runs beside its own mail server. The mail server hands it a finished message and gets it
 * back with the sender's signature. Only the sender's address ever leaves for Galley, and no message is stored.
 *
 * Mail always goes on. If Galley can't be reached, takes too long or has no signature for the sender, the message comes
 * back exactly as it was. Nobody would notice that by itself, so `/health` counts every reason a message was left alone.
 */

const DEFAULT_TIMEOUT_MS = 1_500;
const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_CACHE_MAX_ENTRIES = 2_000;
const DEFAULT_BODY_LIMIT_BYTES = 25 * 1024 * 1024;
const MAX_BATCH_SIZE = 50;

export interface SignatureLookupContext {
  recipients?: string[];
  mode?: string;
  signal: AbortSignal;
}

/** `internal` is there only when the approved design leaves something out for colleagues. It names whose addresses count as theirs. */
export interface RelaySignature extends MimeSignature { internal?: { domains: string[]; html: string; text: string } }

export type SignatureResolver = (
  senderEmail: string,
  ctx: SignatureLookupContext,
) => Promise<RelaySignature | null>;

export interface RelayStats {
  stamped: number;
  skipped: number;
  errors: number;
  cacheSize: number;
  cacheHits: number;
  cacheMisses: number;
  /** Why messages went on without a signature, and how often. */
  reasons: Record<string, number>;
}

export interface RelayServerOptions {
  /** Shared secret validated via timing-safe `Authorization: Bearer <secret>` on stamp routes. */
  secret: string;
  /** Pluggable signature lookup callback. Defaults to fetching from `galleyApiUrl`. */
  resolveSignature?: SignatureResolver;
  /** Base URL of the Galley API used by the default resolver. */
  galleyApiUrl?: string;
  /** Optional Bearer token sent to `galleyApiUrl` by the default resolver. */
  galleyApiToken?: string;
  /** Fail-open timeout in milliseconds for signature lookup (default: 1500). */
  timeoutMs?: number;
  /** Short-TTL LRU cache lifetime in milliseconds (default: 60000; set 0 to disable). */
  cacheTtlMs?: number;
  /** Maximum LRU cache entries (default: 2000). */
  cacheMaxEntries?: number;
  /** Maximum HTTP request payload size in bytes (default: 25 MiB). */
  bodyLimitBytes?: number;
  /** Default idempotency HTML marker attribute (default: `'data-galley-sig'`). */
  marker?: string;
  /** Also sign messages that carry a DKIM signature already. Changing them breaks it, so set this only when the next mail server signs again. */
  dkimResigned?: boolean;
  /** Optional clock override (primarily for deterministic cache TTL tests). */
  now?: () => number;
}

export interface StampRequest {
  /** The message as text. That can only hold mail in UTF-8, so send anything else to `/stamp` as `message/rfc822`. */
  rawMime: string;
  /** Who really sent it, from the mail server. Without it the message's own From line counts, which anyone can write. */
  senderEmail?: string;
  /** Everyone the message goes to, hidden recipients included. Only with these can a message count as mail between colleagues. */
  recipients?: string[];
  /** `full` or `compact`. Without it, answers and forwards get the compact one. */
  mode?: string;
}
type Message = Omit<StampRequest, 'rawMime'> & { rawMime: string | Buffer };

export interface StampBatchRequest {
  messages: StampRequest[];
}

export interface StampBatchResponse {
  results: StampMimeResult[];
}

export interface RelayServer {
  app: FastifyInstance;
  stats(): RelayStats;
  clearCache(): void;
  listen(port?: number, host?: string): Promise<string>;
  close(): Promise<void>;
}

/** The address in a message's From line. */
export const extractSenderEmail = (rawMime: string | Buffer): string | undefined => describeMail(rawMime).from;

function timingSafeBearer(authHeader: string | undefined, secret: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7);
  const hashA = createHash('sha256').update(provided).digest();
  const hashB = createHash('sha256').update(secret).digest();
  return timingSafeEqual(hashA, hashB) && provided.length === secret.length;
}

function createDefaultResolver(apiUrl: string, apiToken?: string): SignatureResolver {
  const base = apiUrl.replace(/\/+$/, '');
  return async (senderEmail, ctx) => {
    const params = new URLSearchParams({ email: senderEmail });
    if (ctx.mode) params.set('mode', ctx.mode);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiToken) headers.Authorization = `Bearer ${apiToken}`;
    const res = await fetch(`${base}/v1/relay/signature?${params.toString()}`, {
      method: 'GET',
      headers,
      signal: ctx.signal,
      redirect: 'error',
    });
    if (res.status === 404 || res.status === 204) return null;
    if (!res.ok) throw new Error(`Galley signature API returned HTTP ${res.status}.`);
    const body = (await res.json()) as Record<string, unknown>;
    const payload = (body?.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>;
    const html = typeof payload?.html === 'string' ? payload.html : '';
    const text = typeof payload?.text === 'string' ? payload.text : '';
    if (!html && !text) return null;
    const inside = payload.internal as { domains?: unknown; html?: unknown; text?: unknown } | undefined;
    return {
      html,
      text,
      ...(typeof payload?.marker === 'string' && payload.marker.trim() ? { marker: payload.marker.trim() } : {}),
      ...(inside && Array.isArray(inside.domains) && typeof inside.html === 'string' && typeof inside.text === 'string' ? { internal: { domains: inside.domains.map(String), html: inside.html, text: inside.text } } : {}),
    };
  };
}

interface CacheEntry {
  sig: RelaySignature | null;
  expiresAt: number;
}

type LookupOutcome = { ok: true; sig: RelaySignature | null } | { ok: false };

/** One address outside the company, or one that can't be read, makes it mail to the outside. */
const amongColleagues = (recipients: string[] | undefined, domains: string[]) => !!recipients?.length && recipients.every((r) => domains.includes(/^[^\s@<>]+@([^\s@<>]+)$/.exec(/<([^<>]+)>[^<>]*$/.exec(r)?.[1] ?? r.trim())?.[1]?.toLowerCase() ?? ''));

export function createRelayServer(opts: RelayServerOptions): RelayServer {
  if (!opts.secret || !opts.secret.trim()) {
    throw new Error('createRelayServer requires a non-empty secret.');
  }
  const resolver: SignatureResolver = opts.resolveSignature
    ?? (opts.galleyApiUrl
      ? createDefaultResolver(opts.galleyApiUrl, opts.galleyApiToken)
      : (() => { throw new Error('createRelayServer requires either resolveSignature or galleyApiUrl.'); })());

  const timeoutMs = Math.max(1, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const cacheTtlMs = Math.max(0, opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
  const cacheMaxEntries = Math.max(0, opts.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES);
  const now = opts.now ?? Date.now;
  const defaultMarker = opts.marker;

  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<LookupOutcome>>();
  const counters = { stamped: 0, skipped: 0, errors: 0, cacheHits: 0, cacheMisses: 0 }, reasons = new Map<string, number>();

  const pruneExpired = (): void => {
    const t = now();
    for (const [k, entry] of cache) {
      if (entry.expiresAt <= t) cache.delete(k);
    }
  };

  const cacheGet = (key: string): { hit: true; sig: RelaySignature | null } | { hit: false } => {
    if (cacheTtlMs <= 0 || cacheMaxEntries <= 0) return { hit: false };
    const entry = cache.get(key);
    if (!entry) return { hit: false };
    if (entry.expiresAt <= now()) {
      cache.delete(key);
      return { hit: false };
    }
    // Refresh LRU order.
    cache.delete(key);
    cache.set(key, entry);
    return { hit: true, sig: entry.sig };
  };

  const cacheSet = (key: string, sig: RelaySignature | null): void => {
    if (cacheTtlMs <= 0 || cacheMaxEntries <= 0) return;
    if (cache.has(key)) cache.delete(key);
    while (cache.size >= cacheMaxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    cache.set(key, { sig, expiresAt: now() + cacheTtlMs });
  };

  const lookupSignature = async (senderEmail: string, recipients?: string[], mode?: string): Promise<LookupOutcome> => {
    const key = `${senderEmail}\0${mode ?? ''}`;
    const cached = cacheGet(key);
    if (cached.hit) {
      counters.cacheHits++;
      return { ok: true, sig: cached.sig };
    }
    const pending = inflight.get(key);
    if (pending) {
      counters.cacheHits++;
      return pending;
    }
    counters.cacheMisses++;

    const run = (async (): Promise<LookupOutcome> => {
      const ac = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          ac.abort(new Error('Signature lookup timed out.'));
          reject(new Error('Signature lookup timed out.'));
        }, timeoutMs);
      });
      try {
        const sig = await Promise.race([
          resolver(senderEmail, { ...(recipients ? { recipients } : {}), ...(mode ? { mode } : {}), signal: ac.signal }),
          timeoutPromise,
        ]);
        cacheSet(key, sig ?? null);
        return { ok: true, sig: sig ?? null };
      } catch {
        // Fail open: transient lookup failures are never cached.
        return { ok: false };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        inflight.delete(key);
      }
    })();

    inflight.set(key, run);
    return run;
  };

  const leftAlone = (input: Message, reason: string, what: 'skipped' | 'errors' = 'skipped'): StampMimeResult<string | Buffer> => {
    counters[what]++; reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    return { stamped: false, reason, mime: input.rawMime };
  };
  const stampOne = async (input: Message): Promise<StampMimeResult<string | Buffer>> => {
    const about = describeMail(input.rawMime), sender = (input.senderEmail?.trim() || about.from || '').toLowerCase();
    if (!sender) return leftAlone(input, 'missing_sender');
    const looked = await lookupSignature(sender, input.recipients, input.mode ?? (about.reply ? 'compact' : 'full'));
    if (!looked.ok) return leftAlone(input, 'lookup_unavailable', 'errors');
    if (!looked.sig) return leftAlone(input, 'no_signature');
    try {
      const { internal, ...whole } = looked.sig, marker = whole.marker ?? defaultMarker, sig: MimeSignature = { ...(internal && amongColleagues(input.recipients, internal.domains) ? { html: internal.html, text: internal.text } : whole), ...(marker ? { marker } : {}) };
      const how = { resigned: !!opts.dkimResigned }, res = typeof input.rawMime === 'string' ? stampMimeSignature(input.rawMime, sig, how) : stampMimeMessage(input.rawMime, sig, how);
      if (!res.stamped) return leftAlone(input, res.reason ?? 'unknown');
      counters.stamped++; return res;
    } catch { return leftAlone(input, 'relay_error', 'errors'); }
  };

  const app = Fastify({ bodyLimit: opts.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES });
  // As bytes: read as text, a message in any other encoding than UTF-8 would be damaged before we look at it.
  app.removeContentTypeParser('text/plain');
  app.addContentTypeParser(['message/rfc822', 'text/plain'], { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  const requireAuth = (req: FastifyRequest, rep: FastifyReply): boolean => {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
    if (!timingSafeBearer(auth, opts.secret)) {
      void rep.code(401).send({ error: 'Unauthorized' });
      return false;
    }
    return true;
  };

  const stats = (): RelayStats => {
    pruneExpired();
    return {
      stamped: counters.stamped,
      skipped: counters.skipped,
      errors: counters.errors,
      cacheSize: cache.size,
      cacheHits: counters.cacheHits,
      cacheMisses: counters.cacheMisses,
      reasons: Object.fromEntries(reasons),
    };
  };

  app.get('/health', async () => ({ ok: true, ...stats() }));

  app.post('/stamp', async (req, rep) => {
    if (!requireAuth(req, rep)) return rep;

    const query = (req.query ?? {}) as Record<string, unknown>;
    let input: Message;

    if (Buffer.isBuffer(req.body)) {
      const rawMime = req.body;
      if (!rawMime.length) return rep.code(400).send({ error: 'Request body must contain a non-empty RFC 2822 MIME message.' });
      const headerSender = typeof req.headers['x-galley-sender'] === 'string' ? req.headers['x-galley-sender'] : undefined;
      const querySender = typeof query.sender === 'string' ? query.sender : typeof query.senderEmail === 'string' ? query.senderEmail : undefined;
      const headerMode = typeof req.headers['x-galley-mode'] === 'string' ? req.headers['x-galley-mode'] : undefined;
      const queryMode = typeof query.mode === 'string' ? query.mode : undefined;
      const headerRecip = typeof req.headers['x-galley-recipients'] === 'string' ? req.headers['x-galley-recipients'] : undefined;
      const recipients = headerRecip ? headerRecip.split(',').map((x) => x.trim()).filter(Boolean) : undefined;
      const senderEmail = headerSender ?? querySender;
      const mode = headerMode ?? queryMode;
      input = {
        rawMime,
        ...(senderEmail ? { senderEmail } : {}),
        ...(recipients?.length ? { recipients } : {}),
        ...(mode ? { mode } : {}),
      };
    } else {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.rawMime !== 'string' || !body.rawMime) {
        return rep.code(400).send({ error: 'Request body must include a non-empty rawMime string.' });
      }
      const recipients = Array.isArray(body.recipients) ? body.recipients.map(String).map((x) => x.trim()).filter(Boolean) : undefined;
      const senderEmail = typeof body.senderEmail === 'string' ? body.senderEmail : undefined;
      const mode = typeof body.mode === 'string' ? body.mode : undefined;
      input = {
        rawMime: body.rawMime,
        ...(senderEmail ? { senderEmail } : {}),
        ...(recipients?.length ? { recipients } : {}),
        ...(mode ? { mode } : {}),
      };
    }

    const result = await stampOne(input);
    // What came as bytes goes back as bytes. Not every message fits into JSON.
    if (Buffer.isBuffer(req.body) || String(req.headers.accept ?? '').toLowerCase().includes('message/rfc822')) {
      rep.type('message/rfc822').header('x-galley-stamped', String(result.stamped));
      if (result.reason) rep.header('x-galley-reason', result.reason);
      return rep.code(200).send(Buffer.from(result.mime as Buffer));
    }
    return rep.code(200).send({
      stamped: result.stamped,
      ...(result.reason ? { reason: result.reason } : {}),
      mime: result.mime,
    });
  });

  app.post('/stamp/batch', async (req, rep) => {
    if (!requireAuth(req, rep)) return rep;

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!Array.isArray(body.messages)) {
      return rep.code(400).send({ error: 'Request body must include a messages array.' });
    }
    if (body.messages.length > MAX_BATCH_SIZE) {
      return rep.code(400).send({ error: `Batch size exceeds maximum of ${MAX_BATCH_SIZE} messages.` });
    }
    const items: StampRequest[] = [];
    for (const raw of body.messages) {
      if (!raw || typeof raw !== 'object' || typeof (raw as Record<string, unknown>).rawMime !== 'string' || !(raw as Record<string, unknown>).rawMime) {
        return rep.code(400).send({ error: 'Each batch message must include a non-empty rawMime string.' });
      }
      const m = raw as Record<string, unknown>;
      const recipients = Array.isArray(m.recipients) ? m.recipients.map(String).map((x) => x.trim()).filter(Boolean) : undefined;
      items.push({
        rawMime: m.rawMime as string,
        ...(typeof m.senderEmail === 'string' ? { senderEmail: m.senderEmail } : {}),
        ...(recipients?.length ? { recipients } : {}),
        ...(typeof m.mode === 'string' ? { mode: m.mode } : {}),
      });
    }

    const results = await Promise.all(items.map((item) => stampOne(item))) as StampMimeResult[];
    return rep.code(200).send({ results } satisfies StampBatchResponse);
  });

  return {
    app,
    stats,
    clearCache: () => cache.clear(),
    listen: (port = 0, host = '127.0.0.1') => app.listen({ port, host }),
    close: async () => {
      app.server.closeAllConnections();
      await app.close();
    },
  };
}
