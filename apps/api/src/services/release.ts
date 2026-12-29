import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { GalleyError, authorize, type Actor } from '@galley/governance';
import { CompileError, compileFor, compilePage, exportVariants, exportText, toEml, toZip, type DialectId, type FieldMap } from '@galley/compiler';
import { ConnectorError, PROVIDERS, cmsConnector, emailConnector, type ConnectionConfig } from '@galley/connectors';
import { resolveVariant } from '@galley/ast';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import { decrypt } from '../crypto.js';
import { audit } from './audit.js';
import { loadEmail, renderOptions } from './documents.js';
import { loadLibrary } from './library.js';
import type { ReviewService } from './reviews.js';

export type ConnectionRow = typeof t.connections.$inferSelect;
const providers = (kind: 'email' | 'cms') => Object.values(PROVIDERS).filter((p) => p.kind === kind).map((p) => p.id as string);
const EMAIL_PROVIDERS = new Set(providers('email')), CMS_PROVIDERS = new Set(providers('cms'));

export async function loadConnection(db: Db | Tx, tenantId: string, id: string): Promise<ConnectionRow> {
  const [c] = await db.select().from(t.connections).where(and(eq(t.connections.id, id), eq(t.connections.tenantId, tenantId), isNull(t.connections.disconnectedAt)));
  if (!c) throw new GalleyError('NOT_FOUND', 'Connection not found.');
  return c;
}
export const toConfig = (c: ConnectionRow, key: string): ConnectionConfig => ({ provider: c.provider as ConnectionConfig['provider'], baseUrl: c.baseUrl, ...(c.authUrl ? { authUrl: c.authUrl } : {}), credentials: JSON.parse(decrypt(c.credentials, key)) as Record<string, string>, settings: c.settings });

/** Attribute names on the platform. Mailgun also needs to know where the sender passes them. */
const fieldsFor = (c: ConnectionRow): FieldMap => ({ ...((c.settings.fieldMap ?? {}) as FieldMap), ...(c.provider === 'mailgun' && c.settings.values === 'shared' ? { '*': '' } : {}) });

export class ReleaseService {
  constructor(private d: Deps, private reviews: ReviewService) {}

  /** One approved document, compiled for one connection. Emails go to email platforms and landing pages to websites, by the same rules. */
  private async packageFor(tx: Db | Tx, actor: Actor, emailId: string, connectionId: string) {
    const row = await loadEmail(tx, actor, emailId), conn = await loadConnection(tx, actor.tenantId, connectionId), ctx = await loadLibrary(tx, actor, row.libraryId), page = CMS_PROVIDERS.has(conn.provider);
    if (!page && !EMAIL_PROVIDERS.has(conn.provider)) throw new GalleyError('VALIDATION', `${conn.name} does not receive emails or pages.`);
    if (conn.libraryIds.length && !conn.libraryIds.includes(row.libraryId)) throw new GalleyError('VALIDATION', `${conn.name} is not connected to this library.`);
    if (row.channel === 'signature') throw new GalleyError('VALIDATION', 'Signatures are rolled out to people, not deployed.');
    if (page !== (row.channel === 'landing_page')) throw new GalleyError('VALIDATION', page ? `${conn.name} is a website. It takes landing pages, not emails.` : 'Landing pages go to a website, or are exported as HTML.');
    const opt = renderOptions(ctx, this.d.env.API_URL), cfg = () => toConfig(conn, this.d.env.SECRET_KEY), name = `${row.name} [${row.id.slice(0, 8)}]`, again = (externalId?: string | null) => (externalId ? { externalId } : {});
    try {
      if (page) { const p = compilePage(row.doc, opt); return { row, conn, subject: p.title, html: p.html, companions: [], preflight: () => cmsConnector(cfg()).preflight(p), send: (id?: string | null) => cmsConnector(cfg()).deploy({ name, page: p, ...again(id) }) }; }
      const pkg = compileFor(row.doc, conn.provider as DialectId, opt, fieldsFor(conn));
      return { row, conn, subject: pkg.subject, html: pkg.html, companions: pkg.companions, preflight: () => emailConnector(cfg()).preflight(pkg), send: (id?: string | null) => emailConnector(cfg()).deploy({ name, package: pkg, ...again(id) }) };
    } catch (e) { if (e instanceof CompileError) throw new GalleyError('RELEASE_BLOCKED', e.message, { reasons: [e.message] }); throw e; }
  }
  /** What the platform is missing, without sending anything. */
  async preflight(actor: Actor, emailId: string, connectionId: string) {
    authorize(actor, 'email.deploy');
    const p = await this.packageFor(this.d.db, actor, emailId, connectionId);
    try { return { target: p.conn.name, subject: p.subject, html: p.html, companions: p.companions, ...(await p.preflight()) }; } catch (e) { throw upstream(e); }
  }

  async deploy(actor: Actor, emailId: string, connectionId: string) {
    authorize(actor, 'email.deploy');
    const outcome = await this.d.db.transaction(async (tx) => {
      // Holding the row stops an edit or second deploy from landing between the check and the send.
      await loadEmail(tx, actor, emailId, true);
      const { row, conn, send } = await this.packageFor(tx, actor, emailId, connectionId);
      await this.reviews.assertReleasable(tx, actor, row);
      const [prev] = await tx.select().from(t.deployments).where(and(eq(t.deployments.emailId, emailId), eq(t.deployments.connectionId, connectionId), isNotNull(t.deployments.externalId))).orderBy(desc(t.deployments.createdAt)).limit(1);
      const base = { tenantId: actor.tenantId, emailId, connectionId, contentHash: row.contentHash, createdBy: actor.userId };
      try {
        // Update the copy from the last deploy. If someone deleted it on the platform, create it again.
        const r = await (prev ? send(prev.externalId).catch((e: unknown) => { if (e instanceof ConnectorError && e.status === 404) return send(); throw e; }) : send());
        const [dep] = await tx.insert(t.deployments).values({ ...base, externalId: r.externalId, status: 'done', detail: { status: r.status, requests: r.requests, ...(r.url ? { url: r.url } : {}), ...(r.notes?.length ? { notes: r.notes } : {}) } }).returning();
        await tx.update(t.emails).set({ status: 'deployed' }).where(eq(t.emails.id, emailId));
        await audit(tx, actor, 'email.deployed', { type: 'email', id: emailId }, { connection: conn.name, provider: conn.provider, sandbox: conn.sandbox, externalId: r.externalId, contentHash: row.contentHash, result: r.status });
        return { dep: dep! };
      } catch (e) {
        if (!(e instanceof ConnectorError)) throw e;
        await tx.insert(t.deployments).values({ ...base, externalId: e.externalId ?? null, status: 'failed', detail: { message: e.message, code: e.vendorCode ?? null, missing: e.missing ?? [] } });
        await audit(tx, actor, 'email.deploy_failed', { type: 'email', id: emailId }, { connection: conn.name, message: e.message });
        return { error: upstream(e) };
      }
    });
    if ('error' in outcome) throw outcome.error;
    return outcome.dep;
  }

  async exportAs(actor: Actor, emailId: string, format: 'html' | 'zip' | 'eml', variantKey?: string): Promise<{ name: string; mime: string; body: Uint8Array | string }> {
    authorize(actor, 'email.deploy');
    const out = await this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, emailId, true), ctx = await loadLibrary(tx, actor, row.libraryId);
      if (row.channel === 'signature') throw new GalleyError('VALIDATION', 'Signatures are copied or rolled out for one person at a time.');
      await this.reviews.assertReleasable(tx, actor, row);
      const opt = renderOptions(ctx, this.d.env.API_URL), variants = exportVariants(row.doc, opt), v = variantKey ? variants.find((x) => x.key === variantKey) : variants.at(-1), name = row.name.replace(/[^\w.-]+/g, '-');
      if (!v) throw new GalleyError('NOT_FOUND', 'That audience version does not exist.');
      const text = exportText(format === 'zip' ? resolveVariant(row.doc, { selection: {} }) : v.doc, opt);
      await audit(tx, actor, 'email.exported', { type: 'email', id: emailId }, { format, contentHash: row.contentHash, versions: format === 'zip' ? variants.length : 1 });
      if (format === 'zip') return { name: `${name}.zip`, mime: 'application/zip', body: toZip(row.name, variants, text, { contentHash: row.contentHash, subject: row.doc.settings.subject }) };
      if (format === 'eml') return { name: `${name}.eml`, mime: 'message/rfc822', body: toEml({ subject: v.doc.settings.subject, html: v.html, text, from: 'draft@galley.invalid' }) };
      return { name: `${name}.html`, mime: 'text/html; charset=utf-8', body: v.html };
    });
    return out;
  }
  async history(actor: Actor, emailId: string) {
    authorize(actor, 'email.read', 'emails:read'); await loadEmail(this.d.db, actor, emailId);
    return this.d.db.select({ d: t.deployments, connection: t.connections.name, provider: t.connections.provider, sandbox: t.connections.sandbox }).from(t.deployments).innerJoin(t.connections, eq(t.connections.id, t.deployments.connectionId)).where(and(eq(t.deployments.emailId, emailId), inArray(t.connections.provider, [...EMAIL_PROVIDERS, ...CMS_PROVIDERS]))).orderBy(desc(t.deployments.createdAt)).then((r) => r.map(({ d, ...x }) => ({ ...d, ...x })));
  }
}
export function upstream(e: unknown): Error {
  if (!(e instanceof ConnectorError)) return e as Error;
  return new GalleyError(e.vendorCode === 'MISSING_DEPENDENCY' ? 'RELEASE_BLOCKED' : 'UPSTREAM', e.message, { provider: e.provider, vendorCode: e.vendorCode ?? null, ...(e.missing ? { missing: e.missing } : {}) });
}
