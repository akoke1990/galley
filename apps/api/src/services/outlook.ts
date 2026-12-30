import { createHash } from 'node:crypto';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { GalleyError, authorize, type Actor } from '@galley/governance';
import { SANDBOX_ENTRA } from '@galley/connectors';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import { audit } from './audit.js';
import { signatureToSend, type SentSignature } from './banners.js';
import { settingsOf } from './employees.js';
import { clientName, outlookScript, signInLibrary } from './outlook-script.js';
import { OUTLOOK_MAX_CHARS, isSandboxOutlook, outlookService } from './rollouts.js';
import { localImages, localRefusal, type SignatureService } from './signatures.js';

const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const x = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const refused = () => new GalleyError('UNAUTHENTICATED', 'Outlook could not prove who is asking.');

export interface OutlookAsk { client?: string | undefined; /** A reply or a forward. */ reply?: boolean | undefined; from?: string | undefined }

export class OutlookService {
  private keys = new Map<string, JWTVerifyGetKey>();
  constructor(private d: Deps, private signatures: SignatureService, /** Tests supply their own keys. The app always asks Microsoft, or the sandbox for its one invented directory. */ private keysFor: (directoryId: string) => JWTVerifyGetKey = (id) => createRemoteJWKSet(new URL(id === SANDBOX_ENTRA.directoryId ? `${new URL(d.env.SANDBOX_URL).origin}${SANDBOX_ENTRA.path}/${id}/discovery/v2.0/keys` : `https://login.microsoftonline.com/${id}/discovery/v2.0/keys`))) {}

  /**
   * The signature for whoever Microsoft says is signed in to Outlook, or null when there is none for them. An address the
   * add-in merely claims is never enough: the directory, audience, scope and signature of the token are all checked.
   * The company comes from the address its own admin deployed, not from the token's IDs, which are public and which another
   * company here could type into its settings.
   */
  async signatureFor(key: string, token: string, ask: OutlookAsk = {}): Promise<SentSignature | null> {
    let claims: Record<string, unknown>; try { claims = decodeJwt(token); } catch { throw refused(); }
    const aud = String(claims.aud ?? '').toLowerCase(), tid = String(claims.tid ?? '').toLowerCase(); if (!GUID.test(aud) || !GUID.test(tid)) throw refused();
    const conf = (await this.companies()).find((c) => c.key === key); if (!conf || conf.outlook.clientId !== aud || conf.outlook.directoryId !== tid) throw refused();
    // Anyone can make a token in the sandbox, so its directory counts only while everything runs on this computer.
    if (tid === SANDBOX_ENTRA.directoryId && !isSandboxOutlook(this.d.env, conf.outlook)) throw refused();
    if (!this.keys.has(tid)) this.keys.set(tid, this.keysFor(tid));
    try { claims = (await jwtVerify(token, this.keys.get(tid)!, { issuer: `https://login.microsoftonline.com/${tid}/v2.0`, audience: aud, algorithms: ['RS256'], requiredClaims: ['exp', 'oid', 'tid', 'scp'] })).payload; } catch { throw refused(); }
    if (String(claims.tid).toLowerCase() !== tid || !String(claims.scp).split(' ').includes('access_as_user')) throw refused();
    const id = await this.whoIs(conf.tenantId, !!conf.syncedAt.entra, String(claims.oid).toLowerCase(), String(claims.preferred_username ?? '').trim().toLowerCase()); if (!id) return null;
    const { db } = this.d, [p] = await this.signatures.place(db, conf.tenantId, [id]); if (!p || p.person.left) return null;
    // Only what a rollout offered this person. A newer approved design waits for the next rollout, as it does in Gmail.
    const mine = and(eq(t.signatureMailboxes.employeeId, id), eq(t.signatureMailboxes.service, outlookService(conf.outlook))), [row] = await db.select({ r: t.signatureReleases }).from(t.signatureMailboxes).innerJoin(t.signatureReleases, eq(t.signatureReleases.id, t.signatureMailboxes.releaseId)).where(mine); if (!row) return null;
    // Someone can write from a shared mailbox. Only an address at their own company's domain replaces theirs.
    const from = (ask.from ?? '').trim().toLowerCase(), shared = /^[^\s@<>"]+@[^\s@<>"]+$/.test(from) && from.split('@')[1] === p.row.email.split('@')[1];
    const s = await signatureToSend(this.d, db, row.r, p.person, { reply: !!ask.reply, ...(shared ? { email: from } : {}) }); if (!s.html || s.html.length > OUTLOOK_MAX_CHARS) return null;
    // Kept on the row and not in the audit log, which would otherwise grow with every message anyone writes.
    await db.update(t.signatureMailboxes).set({ fetchedAt: new Date(), fetchedReleaseId: row.r.id, fetchedWith: clientName(ask.client ?? '') }).where(mine);
    return s;
  }
  /**
   * The person behind Microsoft's permanent account ID. Once the company has read Microsoft Entra ID, that ID is the only
   * thing that counts. Before that, the user name finds the person once and the ID is kept, because a name can pass to
   * someone else and the ID cannot.
   */
  private async whoIs(tenantId: string, known: boolean, oid: string, name: string): Promise<string | null> {
    const { db } = this.d, here = eq(t.employees.tenantId, tenantId), entraKey = sql`${t.employees.sources}->'entra'->>'key'`;
    const [listed] = await db.select().from(t.employees).where(and(here, sql`${entraKey} = ${oid}`)); if (listed) return listed.leftAt ? null : listed.id;
    const free = sql`${entraKey} is null`, [kept] = await db.select().from(t.employees).where(and(here, eq(t.employees.outlookId, oid), free)); if (kept) return kept.leftAt ? null : kept.id;
    if (known || !name) return null;
    return db.transaction(async (tx) => {
      const [row] = await tx.update(t.employees).set({ outlookId: oid }).where(and(here, eq(t.employees.email, name), isNull(t.employees.outlookId), isNull(t.employees.leftAt), free)).returning(); if (!row) return null;
      await audit(tx, { tenantId, userId: row.id, name: 'The person themselves', via: 'service', clientName: 'Outlook add-in' }, 'person.outlook_linked', { type: 'person', id: row.id });
      return row.id;
    });
  }

  /** The file a Microsoft 365 admin uploads. It names this Galley's address, so it is made here and not shipped. */
  async manifest(actor: Actor): Promise<string> {
    authorize(actor, 'settings.manage');
    const { outlook } = await settingsOf(this.d.db, actor.tenantId); if (!outlook) throw new GalleyError('INVALID_STATE', 'Save the directory and application IDs first.');
    if (localImages('', this.d.env.API_URL)) throw localRefusal();
    const id = this.keyOf(actor.tenantId), run = x(this.address(id)), base = x(this.d.env.API_URL), host = x(new URL(this.d.env.API_URL).host), icon = (n: number) => `${base}/outlook/icon-${n}.png`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<OfficeApp xmlns="http://schemas.microsoft.com/office/appforoffice/1.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:bt="http://schemas.microsoft.com/office/officeappbasictypes/1.0" xmlns:mailappor="http://schemas.microsoft.com/office/mailappversionoverrides" xsi:type="MailApp">
  <Id>${id}</Id>
  <Version>1.1.0.0</Version>
  <ProviderName>Galley</ProviderName>
  <DefaultLocale>en-US</DefaultLocale>
  <DisplayName DefaultValue="Company signature"/>
  <Description DefaultValue="Adds your approved company signature to messages you write."/>
  <IconUrl DefaultValue="${icon(64)}"/>
  <HighResolutionIconUrl DefaultValue="${icon(128)}"/>
  <SupportUrl DefaultValue="${x(this.d.env.WEB_URL)}"/>
  <Hosts><Host Name="Mailbox"/></Hosts>
  <Requirements><Sets DefaultMinVersion="1.1"><Set Name="Mailbox"/></Sets></Requirements>
  <FormSettings><Form xsi:type="ItemRead"><DesktopSettings><SourceLocation DefaultValue="${run}/run.html"/><RequestedHeight>250</RequestedHeight></DesktopSettings></Form></FormSettings>
  <Permissions>ReadWriteItem</Permissions>
  <Rule xsi:type="RuleCollection" Mode="Or"><Rule xsi:type="ItemIs" ItemType="Message" FormType="Read"/></Rule>
  <DisableEntityHighlighting>true</DisableEntityHighlighting>
  <VersionOverrides xmlns="http://schemas.microsoft.com/office/mailappversionoverrides" xsi:type="VersionOverridesV1_0">
    <VersionOverrides xmlns="http://schemas.microsoft.com/office/mailappversionoverrides/1.1" xsi:type="VersionOverridesV1_1">
      <Requirements><bt:Sets DefaultMinVersion="1.5"><bt:Set Name="Mailbox"/></bt:Sets></Requirements>
      <Hosts>
        <Host xsi:type="MailHost">
          <Runtimes><Runtime resid="Run.Page"><Override type="javascript" resid="Run.Script"/></Runtime></Runtimes>
          <DesktopFormFactor>
            <ExtensionPoint xsi:type="LaunchEvent">
              <LaunchEvents>
                <LaunchEvent Type="OnNewMessageCompose" FunctionName="onNewMessage"/>
                <LaunchEvent Type="OnMessageRecipientsChanged" FunctionName="onRecipientsChanged"/>
                <LaunchEvent Type="OnMessageFromChanged" FunctionName="onFromChanged"/>
              </LaunchEvents>
              <SourceLocation resid="Run.Page"/>
            </ExtensionPoint>
          </DesktopFormFactor>
          <MobileFormFactor>
            <ExtensionPoint xsi:type="LaunchEvent">
              <LaunchEvents><LaunchEvent Type="OnNewMessageCompose" FunctionName="onNewMessage"/></LaunchEvents>
              <SourceLocation resid="Run.Page"/>
            </ExtensionPoint>
          </MobileFormFactor>
        </Host>
      </Hosts>
      <Resources>
        <bt:Images><bt:Image id="Icon.16" DefaultValue="${icon(16)}"/><bt:Image id="Icon.32" DefaultValue="${icon(32)}"/><bt:Image id="Icon.80" DefaultValue="${icon(80)}"/></bt:Images>
        <bt:Urls><bt:Url id="Run.Page" DefaultValue="${run}/run.html"/><bt:Url id="Run.Script" DefaultValue="${run}/run.js"/></bt:Urls>
      </Resources>
      <WebApplicationInfo><Id>${outlook.clientId}</Id><Resource>api://${host}/${outlook.clientId}</Resource><Scopes><Scope>openid</Scope><Scope>profile</Scope></Scopes></WebApplicationInfo>
    </VersionOverrides>
  </VersionOverrides>
</OfficeApp>
`;
  }
  /** The script one company's add-in runs. Its IDs are inside, because classic Outlook has nowhere else to read them from. Anyone can open it, so it holds nothing else about the company. */
  async script(key: string): Promise<string> { const c = await this.companyByKey(key); return outlookScript({ address: this.address(key), host: new URL(this.d.env.API_URL).host, ...c.outlook }, await signInLibrary().catch(() => '')); }
  async page(key: string): Promise<string> { await this.companyByKey(key); return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Company signature</title><script src="https://appsforoffice.microsoft.com/lib/1/hosted/office.js"></script><script src="${x(this.address(key))}/run.js"></script></head><body><p>This page adds your company signature to messages. There is nothing to do here.</p></body></html>`; }
  /** Classic Outlook on Windows lets only the scripts listed here sign people in. */
  async allowed(): Promise<string[]> { return (await this.companies()).map((c) => `${this.address(c.key)}/run.js`); }
  address = (key: string) => `${this.d.env.API_URL}/outlook/${key}`;
  /** The add-in's permanent ID for one company, also its address. Never changes, because a changed file needs an admin's consent again. */
  keyOf(tenantId: string): string { const h = createHash('sha256').update(`galley-outlook:${tenantId}:${this.d.env.API_URL}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; }
  private async companies() { return (await this.d.db.select().from(t.signatureSettings).where(isNotNull(t.signatureSettings.outlook))).map((s) => ({ ...s, key: this.keyOf(s.tenantId), outlook: s.outlook! })); }
  private async companyByKey(key: string) { const c = (await this.companies()).find((x) => x.key === key); if (!c) throw new GalleyError('NOT_FOUND', 'There is no add-in at this address.'); return c; }
}
