import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { GalleyError, authorize, type Actor } from '@galley/governance';
import { CompileError, compileFor, compileVariants, plainText, toEml, toZip, type DialectId, type FieldMap } from '@galley/compiler';
import { ConnectorError, emailConnector, type ConnectionConfig } from '@galley/connectors';
import { resolveVariant } from '@galley/ast';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import { decrypt } from '../crypto.js';
import { audit } from './audit.js';
import { loadEmail, renderOptions } from './documents.js';
import { loadLibrary } from './library.js';
import type { ReviewService } from './reviews.js';

export type ConnectionRow = typeof t.connections.$inferSelect;
const EMAIL_PROVIDERS = new Set(['sfmc', 'marketo', 'braze', 'ajo', 'eloqua', 'mailgun']);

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

  private async packageFor(tx: Db | Tx, actor: Actor, emailId: string, connectionId: string) {
    const row = await loadEmail(tx, actor, emailId), conn = await loadConnection(tx, actor.tenantId, connectionId), ctx = await loadLibrary(tx, actor, row.libraryId);
    if (!EMAIL_PROVIDERS.has(conn.provider)) throw new GalleyError('VALIDATION', `${conn.name} does not receive emails.`);
    if (conn.libraryIds.length && !conn.libraryIds.includes(row.libraryId)) throw new GalleyError('VALIDATION', `${conn.name} is not connected to this library.`);
    if (row.channel !== 'email') throw new GalleyError('VALIDATION', 'Landing pages are exported as HTML.');
    try { return { row, conn, ctx, pkg: compileFor(row.doc, conn.provider as DialectId, renderOptions(ctx, this.d.env.API_URL), fieldsFor(conn)) }; }
    catch (e) { if (e instanceof CompileError) throw new GalleyError('RELEASE_BLOCKED', e.message, { reasons: [e.message] }); throw e; }
  }
  /** What the platform is missing, without sending anything. */
  async preflight(actor: Actor, emailId: string, connectionId: string) {
    authorize(actor, 'email.deploy');
    const { conn, pkg } = await this.packageFor(this.d.db, actor, emailId, connectionId);
    try { return { target: conn.name, subject: pkg.subject, html: pkg.html, companions: pkg.companions, ...(await emailConnector(toConfig(conn, this.d.env.SECRET_KEY)).preflight(pkg)) }; } catch (e) { throw upstream(e); }
  }

  async deploy(actor: Actor, emailId: string, connectionId: string) {
    authorize(actor, 'email.deploy');
    const outcome = await this.d.db.transaction(async (tx) => {
      // Holding the row stops an edit or second deploy from landing between the check and the send.
      await loadEmail(tx, actor, emailId, true);
      const { row, conn, pkg } = await this.packageFor(tx, actor, emailId, connectionId);
      await this.reviews.assertReleasable(tx, actor, row);
      const [prev] = await tx.select().from(t.deployments).where(and(eq(t.deployments.emailId, emailId), eq(t.deployments.connectionId, connectionId), eq(t.deployments.status, 'done'))).orderBy(desc(t.deployments.createdAt)).limit(1);
      const base = { tenantId: actor.tenantId, emailId, connectionId, contentHash: row.contentHash, createdBy: actor.userId };
      try {
        const platform = emailConnector(toConfig(conn, this.d.env.SECRET_KEY)), send = { name: `${row.name} [${row.id.slice(0, 8)}]`, package: pkg };
        // Update the copy from the last deploy. If someone deleted it on the platform, create it again.
        const r = await (prev?.externalId ? platform.deploy({ ...send, externalId: prev.externalId }).catch((e: unknown) => { if (e instanceof ConnectorError && e.status === 404) return platform.deploy(send); throw e; }) : platform.deploy(send));
        const [dep] = await tx.insert(t.deployments).values({ ...base, externalId: r.externalId, status: 'done', detail: { status: r.status, requests: r.requests, ...(r.notes?.length ? { notes: r.notes } : {}) } }).returning();
        await tx.update(t.emails).set({ status: 'deployed' }).where(eq(t.emails.id, emailId));
        await audit(tx, actor, 'email.deployed', { type: 'email', id: emailId }, { connection: conn.name, provider: conn.provider, sandbox: conn.sandbox, externalId: r.externalId, contentHash: row.contentHash, result: r.status });
        return { dep: dep! };
      } catch (e) {
        if (!(e instanceof ConnectorError)) throw e;
        await tx.insert(t.deployments).values({ ...base, status: 'failed', detail: { message: e.message, code: e.vendorCode ?? null, missing: e.missing ?? [] } });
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
      await this.reviews.assertReleasable(tx, actor, row);
      const opt = renderOptions(ctx, this.d.env.API_URL), variants = compileVariants(row.doc, opt), v = variantKey ? variants.find((x) => x.key === variantKey) : variants.at(-1), name = row.name.replace(/[^\w.-]+/g, '-');
      if (!v) throw new GalleyError('NOT_FOUND', 'That audience version does not exist.');
      const text = plainText(format === 'zip' ? resolveVariant(row.doc, { selection: {} }) : v.doc, opt);
      await audit(tx, actor, 'email.exported', { type: 'email', id: emailId }, { format, contentHash: row.contentHash, versions: format === 'zip' ? variants.length : 1 });
      if (format === 'zip') return { name: `${name}.zip`, mime: 'application/zip', body: toZip(row.name, variants, text, { contentHash: row.contentHash, subject: row.doc.settings.subject }) };
      if (format === 'eml') return { name: `${name}.eml`, mime: 'message/rfc822', body: toEml({ subject: v.doc.settings.subject, html: v.html, text, from: 'draft@galley.invalid' }) };
      return { name: `${name}.html`, mime: 'text/html; charset=utf-8', body: v.html };
    });
    return out;
  }
  async history(actor: Actor, emailId: string) {
    authorize(actor, 'email.read', 'emails:read'); await loadEmail(this.d.db, actor, emailId);
    return this.d.db.select({ d: t.deployments, connection: t.connections.name, provider: t.connections.provider, sandbox: t.connections.sandbox }).from(t.deployments).innerJoin(t.connections, eq(t.connections.id, t.deployments.connectionId)).where(and(eq(t.deployments.emailId, emailId), inArray(t.connections.provider, [...EMAIL_PROVIDERS]))).orderBy(desc(t.deployments.createdAt)).then((r) => r.map(({ d, ...x }) => ({ ...d, ...x })));
  }
}
export function upstream(e: unknown): Error {
  if (!(e instanceof ConnectorError)) return e as Error;
  return new GalleyError(e.vendorCode === 'MISSING_DEPENDENCY' ? 'RELEASE_BLOCKED' : 'UPSTREAM', e.message, { provider: e.provider, vendorCode: e.vendorCode ?? null, ...(e.missing ? { missing: e.missing } : {}) });
}
