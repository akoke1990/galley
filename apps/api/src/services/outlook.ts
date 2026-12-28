import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { GalleyError, authorize, type Actor } from '@galley/governance';
import { renderSignature, type Signature } from '@galley/compiler';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import { settingsOf } from './employees.js';
import { asSigner, localImages, localRefusal, releaseOptions, today, type SignatureService } from './signatures.js';

const GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const x = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** The longest signature setSignatureAsync accepts. */
const MAX_CHARS = 30_000;
const refused = () => new GalleyError('UNAUTHENTICATED', 'Outlook could not prove who is asking.');

export class OutlookService {
  private keys = new Map<string, JWTVerifyGetKey>();
  constructor(private d: Deps, private signatures: SignatureService, /** Tests supply their own keys. The app always asks Microsoft. */ private keysFor: (directoryId: string) => JWTVerifyGetKey = (id) => createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${id}/discovery/v2.0/keys`))) {}

  /**
   * The signature for whoever Microsoft says is signed in to Outlook, or null when there is none for them. An address the
   * add-in merely claims is never enough: the directory, audience, scope and signature of the token are all checked.
   */
  async signatureFor(token: string): Promise<Signature | null> {
    let claims: Record<string, unknown>; try { claims = decodeJwt(token); } catch { throw refused(); }
    const aud = String(claims.aud ?? '').toLowerCase(), tid = String(claims.tid ?? '').toLowerCase(); if (!GUID.test(aud) || !GUID.test(tid)) throw refused();
    // Unverified values only choose which company's settings to check against. Nothing is trusted until the signature is.
    const [conf] = await this.d.db.select().from(t.signatureSettings).where(sql`${t.signatureSettings.outlook}->>'clientId' = ${aud} and ${t.signatureSettings.outlook}->>'directoryId' = ${tid}`); if (!conf) throw refused();
    if (!this.keys.has(tid)) this.keys.set(tid, this.keysFor(tid));
    try { claims = (await jwtVerify(token, this.keys.get(tid)!, { issuer: `https://login.microsoftonline.com/${tid}/v2.0`, audience: aud, algorithms: ['RS256'], requiredClaims: ['exp', 'oid', 'tid', 'scp'] })).payload; } catch { throw refused(); }
    if (String(claims.tid).toLowerCase() !== tid || !String(claims.scp).split(' ').includes('access_as_user')) throw refused();
    const oid = String(claims.oid), name = String(claims.preferred_username ?? '').trim().toLowerCase(), { db } = this.d, mine = eq(t.employees.tenantId, conf.tenantId);
    let [row] = await db.select().from(t.employees).where(and(mine, eq(t.employees.outlookId, oid)));
    // A user name can pass to someone else, so it is used once, to find the person, and Microsoft's permanent ID from then on.
    if (!row && name) [row] = await db.update(t.employees).set({ outlookId: oid }).where(and(mine, eq(t.employees.email, name), isNull(t.employees.outlookId))).returning();
    if (!row || row.leftAt) return null;
    const [p] = await this.signatures.place(db, conf.tenantId, [row.id]); if (!p?.email) return null;
    const release = await this.signatures.latest(db, p.email.id, true); if (!release) return null;
    const s = renderSignature(release.doc, asSigner(p.person), today(), releaseOptions(release, this.d.env.API_URL));
    return s.html && s.html.length <= MAX_CHARS ? s : null;
  }

  /** The file a Microsoft 365 admin uploads. It names this Galley's address, so it is made here and not shipped. */
  async manifest(actor: Actor): Promise<string> {
    authorize(actor, 'settings.manage');
    const { outlook } = await settingsOf(this.d.db, actor.tenantId); if (!outlook) throw new GalleyError('INVALID_STATE', 'Save the directory and application IDs first.');
    if (localImages('', this.d.env.API_URL)) throw localRefusal();
    const h = createHash('sha256').update(`galley-outlook:${actor.tenantId}:${this.d.env.API_URL}`).digest('hex'), id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`, base = x(this.d.env.API_URL), host = x(new URL(this.d.env.API_URL).host), icon = (n: number) => `${base}/outlook/icon-${n}.png`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<OfficeApp xmlns="http://schemas.microsoft.com/office/appforoffice/1.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:bt="http://schemas.microsoft.com/office/officeappbasictypes/1.0" xmlns:mailappor="http://schemas.microsoft.com/office/mailappversionoverrides" xsi:type="MailApp">
  <Id>${id}</Id>
  <Version>1.0.0.0</Version>
  <ProviderName>Galley</ProviderName>
  <DefaultLocale>en-US</DefaultLocale>
  <DisplayName DefaultValue="Company signature"/>
  <Description DefaultValue="Adds your approved company signature to new messages."/>
  <IconUrl DefaultValue="${icon(64)}"/>
  <HighResolutionIconUrl DefaultValue="${icon(128)}"/>
  <SupportUrl DefaultValue="${x(this.d.env.WEB_URL)}"/>
  <Hosts><Host Name="Mailbox"/></Hosts>
  <Requirements><Sets DefaultMinVersion="1.1"><Set Name="Mailbox"/></Sets></Requirements>
  <FormSettings><Form xsi:type="ItemRead"><DesktopSettings><SourceLocation DefaultValue="${base}/outlook/run.html"/><RequestedHeight>250</RequestedHeight></DesktopSettings></Form></FormSettings>
  <Permissions>ReadWriteItem</Permissions>
  <Rule xsi:type="RuleCollection" Mode="Or"><Rule xsi:type="ItemIs" ItemType="Message" FormType="Read"/></Rule>
  <DisableEntityHighlighting>true</DisableEntityHighlighting>
  <VersionOverrides xmlns="http://schemas.microsoft.com/office/mailappversionoverrides" xsi:type="VersionOverridesV1_0">
    <VersionOverrides xmlns="http://schemas.microsoft.com/office/mailappversionoverrides/1.1" xsi:type="VersionOverridesV1_1">
      <Requirements><bt:Sets DefaultMinVersion="1.10"><bt:Set Name="Mailbox"/></bt:Sets></Requirements>
      <Hosts>
        <Host xsi:type="MailHost">
          <Runtimes><Runtime resid="Run.Page"><Override type="javascript" resid="Run.Script"/></Runtime></Runtimes>
          <DesktopFormFactor>
            <ExtensionPoint xsi:type="LaunchEvent">
              <LaunchEvents><LaunchEvent Type="OnNewMessageCompose" FunctionName="onNewMessage"/></LaunchEvents>
              <SourceLocation resid="Run.Page"/>
            </ExtensionPoint>
          </DesktopFormFactor>
        </Host>
      </Hosts>
      <Resources>
        <bt:Images><bt:Image id="Icon.16" DefaultValue="${icon(16)}"/><bt:Image id="Icon.32" DefaultValue="${icon(32)}"/><bt:Image id="Icon.80" DefaultValue="${icon(80)}"/></bt:Images>
        <bt:Urls><bt:Url id="Run.Page" DefaultValue="${base}/outlook/run.html"/><bt:Url id="Run.Script" DefaultValue="${base}/outlook/run.js"/></bt:Urls>
      </Resources>
      <WebApplicationInfo><Id>${outlook.clientId}</Id><Resource>api://${host}/${outlook.clientId}</Resource><Scopes><Scope>openid</Scope><Scope>profile</Scope></Scopes></WebApplicationInfo>
    </VersionOverrides>
  </VersionOverrides>
</OfficeApp>
`;
  }
  /**
   * Runs in Outlook each time someone starts a message. Classic Outlook on Windows runs it without a page, so it uses no
   * modules and nothing newer than that engine knows. Whatever goes wrong, the person can keep writing: event.completed()
   * is always called, once.
   */
  script = (): string => `/* Galley: adds the approved signature to a new message. */
function onNewMessage(event) {
  var over = false;
  function done() { if (!over) { over = true; event.completed(); } }
  try {
    var item = Office.context.mailbox.item;
    OfficeRuntime.auth.getAccessToken({ allowSignInPrompt: false, allowConsentPrompt: false }).then(function (token) {
      return fetch(${JSON.stringify(`${this.d.env.API_URL}/outlook/signature`)}, { headers: { Authorization: 'Bearer ' + token } });
    }).then(function (answer) { return answer.status === 200 ? answer.json() : null; }).then(function (signature) {
      if (!signature) { done(); return; }
      item.body.getTypeAsync(function (type) {
        // Outlook refuses HTML in a plain-text message.
        var html = type.status === 'succeeded' && type.value === Office.CoercionType.Html;
        function put() { item.body.setSignatureAsync(html ? signature.html : signature.text, { coercionType: html ? Office.CoercionType.Html : Office.CoercionType.Text }, done); }
        // Otherwise a signature saved in Outlook itself would appear as well.
        if (item.disableClientSignatureAsync) item.disableClientSignatureAsync(put); else put();
      });
    }).catch(done);
  } catch (e) { done(); }
}
if (typeof Office !== 'undefined' && Office.actions) Office.actions.associate('onNewMessage', onNewMessage);
`;
  page = (): string => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Company signature</title><script src="https://appsforoffice.microsoft.com/lib/1/hosted/office.js"></script><script src="${x(this.d.env.API_URL)}/outlook/run.js"></script></head><body><p>This page adds your company signature to new messages. There is nothing to do here.</p></body></html>`;
}
