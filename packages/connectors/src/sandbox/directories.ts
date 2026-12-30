import { createPrivateKey, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { SANDBOX_STAFF, googleToken } from './signatures.js';

/**
 * Stand-ins for Google's directory, Microsoft Graph, Microsoft's token service and Outlook itself, built from the public
 * docs. Half the invented company is on Google and half on Microsoft 365, and Felix has moved: his Google account is
 * suspended, his Microsoft one is in use.
 */
type Obj = Record<string, any>;
interface State { items: Map<string, Obj>; extra: Record<string, Obj[]> }
const ON_GOOGLE = ['101', '104', '105', '106', '108'], ON_MICROSOFT = ['102', '103', '107', '109'], MOVED = '102', ADMIN = 'it.admin@acme.example';
const staff = (ids: string[]) => SANDBOX_STAFF.filter((p) => ids.includes(p.employeeId)), oidOf = (employeeId: string) => `5a4db0c5-0000-4000-9000-000000000${employeeId}`;

// ---------- Google Workspace directory ----------
const SCOPE = 'https://www.googleapis.com/auth/admin.directory.user.readonly';
export const GOOGLE_ADMIN = ADMIN;
export function googleDirectoryRoutes(a: FastifyInstance, st: State): void {
  for (const p of staff([...ON_GOOGLE, MOVED])) st.items.set(p.employeeId, {
    id: `1000000000000000${p.employeeId}`, primaryEmail: p.workEmail, name: { givenName: p.firstName, familyName: p.lastName, fullName: `${p.firstName} ${p.lastName}` }, suspended: p.employeeId === MOVED, archived: false, isMailboxSetup: true,
    organizations: [{ title: p.jobTitleName, department: p.departmentName, location: p.locationName, primary: true, type: 'work', costCenter: 'CC-91' }], phones: [{ value: p.homePhone, type: 'home' }, ...(p.workPhone ? [{ value: p.workPhone, type: 'work', primary: true }] : []), ...(p.mobilePhone ? [{ value: p.mobilePhone, type: 'mobile' }] : [])], locations: [{ type: 'desk', area: 'desk', buildingId: p.locationName }],
    // Never to be asked for.
    addresses: [{ type: 'home', formatted: p.addressLine1 }], externalIds: [{ value: p.nationalId, type: 'custom' }], emails: [{ address: p.homeEmail, type: 'home' }], recoveryPhone: p.homePhone, relations: [{ value: 'Someone', type: 'spouse' }],
  });
  const tokens = googleToken(a, SCOPE);
  a.get<{ Querystring: Obj }>('/admin/directory/v1/users', async (r, rep) => {
    const who = tokens.get((r.headers.authorization ?? '').replace(/^Bearer /, '')), q = r.query, fields = String(q.fields ?? ''); if (!who) return rep.code(401).send({ error: { code: 401, status: 'UNAUTHENTICATED' } });
    if (who !== ADMIN) return rep.code(403).send({ error: { code: 403, message: 'Not Authorized to access this resource/api' } });
    if (q.customer !== 'my_customer') return rep.code(400).send({ error: { code: 400, message: 'Bad Request' } });
    (st.extra.requests ??= []).push({ fields });
    const wanted = /users\(([^)]*)\)/.exec(fields)?.[1]?.split(','), all = [...st.items.values()], at = Number(q.pageToken ?? 0), size = 3;
    const cut = (p: Obj) => (wanted ? Object.fromEntries(wanted.map((f) => f.split('/')).filter(([k]) => p[k!] !== undefined).map(([k, sub]) => [k!, sub ? { [sub]: p[k!][sub] } : p[k!]])) : p);
    return { ...(!fields || /(?:^|,)kind(?:,|$)/.test(fields) ? { kind: 'admin#directory#users' } : {}), ...(at + size < all.length ? { nextPageToken: String(at + size) } : {}), users: all.slice(at, at + size).map(cut) };
  });
  a.post<{ Body: Obj }>('/_person', async (r) => { const p = r.body, k = String(p.employeeId); delete p.employeeId; st.items.set(k, { ...(st.items.get(k) ?? { id: `1000000000000000${k}`, suspended: false, archived: false, isMailboxSetup: true }), ...p }); return { ok: true }; });
  a.post<{ Body: Obj }>('/_remove', async (r) => { st.items.delete(String(r.body.employeeId)); return { ok: true }; });
}

// ---------- Microsoft Graph and Entra ID ----------
/** The only directory whose tokens come from this stand-in. The API trusts it only while everything runs on one computer. */
export const SANDBOX_ENTRA = { path: '/entra', directoryId: '5a4db0c5-0000-4000-8000-000000000001', clientId: '5a4db0c5-0000-4000-8000-000000000002' } as const;
const APP = { clientId: '5a4db0c5-0000-4000-8000-000000000003', clientSecret: 'sandbox-entra-secret' };
export const ENTRA_CREDENTIALS = APP;
const DEFAULTS = ['businessPhones', 'displayName', 'givenName', 'id', 'jobTitle', 'mail', 'mobilePhone', 'officeLocation', 'preferredLanguage', 'surname', 'userPrincipalName'];
const esc = (x: string) => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`), local = (v: unknown) => { try { const u = new URL(String(v)); return u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname) ? u : null; } catch { return null; } };

export function entraRoutes(a: FastifyInstance, st: State): void {
  for (const p of staff(ON_MICROSOFT)) st.items.set(p.employeeId, {
    id: oidOf(p.employeeId), displayName: `${p.firstName} ${p.lastName}`, givenName: p.firstName, surname: p.lastName, mail: p.workEmail, userPrincipalName: p.workEmail, jobTitle: p.jobTitleName, department: p.departmentName, officeLocation: p.locationName, businessPhones: p.workPhone ? [p.workPhone] : [], mobilePhone: p.mobilePhone, accountEnabled: true, userType: 'Member', preferredLanguage: 'en-US',
    assignedPlans: [{ service: 'exchange', capabilityStatus: 'Enabled' }, { service: 'SharePoint', capabilityStatus: 'Enabled' }],
    // Never to be asked for.
    streetAddress: p.addressLine1, city: p.city, country: p.country, birthday: p.birthDate, employeeId: p.employeeId, otherMails: [p.homeEmail], onPremisesExtensionAttributes: { extensionAttribute1: p.ssn },
  });
  st.items.set('guest', { ...st.items.get('103')!, id: oidOf('901'), displayName: 'Visiting Guest', mail: 'guest@partner.example', userType: 'Guest' }); st.items.set('printer', { ...st.items.get('103')!, id: oidOf('902'), displayName: 'Printer account', mail: null, assignedPlans: [] });
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 }), other = generateKeyPairSync('rsa', { modulusLength: 2048 }), kid = randomUUID(), tokens = new Set<string>(); let secret = APP.clientSecret;
  a.post<{ Params: { tid: string }; Body: Obj }>('/:tid/oauth2/v2.0/token', async (r, rep) => {
    const b = r.body ?? {}, no = (code: number, error: string) => rep.code(code).send({ error, error_description: `Sandbox: ${error}` });
    if (r.params.tid !== SANDBOX_ENTRA.directoryId) return no(400, 'invalid_request');
    if (b.client_id !== APP.clientId || b.client_secret !== secret) return no(401, 'invalid_client');
    if (b.grant_type !== 'client_credentials' || b.scope !== 'https://graph.microsoft.com/.default') return no(400, 'invalid_scope');
    const token = `sbx_${randomUUID()}`; tokens.add(token); return { token_type: 'Bearer', expires_in: 3599, access_token: token };
  });
  a.get<{ Querystring: Obj }>('/v1.0/users', async (r, rep) => {
    if (!tokens.has((r.headers.authorization ?? '').replace(/^Bearer /, ''))) return rep.code(401).send({ error: { code: 'InvalidAuthenticationToken' } });
    const fields = String(r.query.$select ?? DEFAULTS.join(',')).split(','), all = [...st.items.values()], at = Number(r.query.$skiptoken ?? 0), size = 3; (st.extra.requests ??= []).push({ fields });
    const next = new URLSearchParams({ $select: fields.join(','), $skiptoken: String(at + size) });
    return { '@odata.context': `https://graph.microsoft.com/v1.0/$metadata#users(${fields.join(',')})`, ...(at + size < all.length ? { '@odata.nextLink': `http://${r.headers.host}${SANDBOX_ENTRA.path}/v1.0/users?${next}` } : {}), value: all.slice(at, at + size).map((p) => Object.fromEntries(fields.filter((f) => f in p).map((f) => [f, p[f]]))) };
  });
  a.get<{ Params: { tid: string } }>('/:tid/discovery/v2.0/keys', async (r, rep) => (r.params.tid === SANDBOX_ENTRA.directoryId ? { keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] } : rep.code(404).send({ error: 'unknown directory' })));
  /** What Outlook would hand to the add-in for the person signed in to it. */
  const userToken = (oid: string, twist: Obj = {}) => {
    const p = [...st.items.values()].find((x) => x.id === oid), now = Math.floor(Date.now() / 1000), part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url'), { badSignature, ...claims } = twist;
    const text = `${part({ alg: 'RS256', typ: 'JWT', kid })}.${part({ aud: SANDBOX_ENTRA.clientId, iss: `https://login.microsoftonline.com/${SANDBOX_ENTRA.directoryId}/v2.0`, tid: SANDBOX_ENTRA.directoryId, oid, scp: 'access_as_user', name: p?.displayName, preferred_username: p?.userPrincipalName, ver: '2.0', iat: now, nbf: now, exp: now + 3600, ...claims })}`;
    return `${text}.${createSign('RSA-SHA256').update(text).sign(createPrivateKey((badSignature ? other : keys).privateKey.export({ type: 'pkcs8', format: 'pem' }))).toString('base64url')}`;
  };
  a.post<{ Body: Obj }>('/_user-token', async (r) => ({ token: userToken(String(r.body?.oid), (r.body?.claims as Obj | undefined) ?? {}) }));
  a.post<{ Body: Obj }>('/_person', async (r) => { const p = r.body, k = String(p.employeeId); delete p.employeeId; st.items.set(k, { ...(st.items.get(k) ?? { id: oidOf(k), accountEnabled: true, userType: 'Member', assignedPlans: [{ service: 'exchange', capabilityStatus: 'Enabled' }] }), ...p }); return { ok: true }; });
  a.post<{ Body: Obj }>('/_remove', async (r) => { st.items.delete(String(r.body.employeeId)); return { ok: true }; });
  a.post<{ Body: Obj }>('/_secret', async (r) => { secret = String(r.body.value); return { ok: true }; });

  /**
   * A message window that runs the add-in's real script against a stand-in for Office.js, so what the script does can be
   * seen without Outlook. It proves the script's logic and Galley's checks. It does not prove that Outlook runs it.
   */
  a.get<{ Querystring: Obj }>('/outlook', async (r, rep) => {
    rep.type('text/html').header('cache-control', 'no-store'); const script = local(r.query.script); if (!script) return rep.code(400).send('Open this page from Galley.');
    const people = [...st.items.values()].filter((p) => p.mail && p.userType !== 'Guest');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sandbox message window</title><style>body{font:16px/1.5 system-ui;max-width:46rem;margin:0 auto;padding:1.5rem 1rem 4rem;color:#16202c;overflow-wrap:anywhere}h1{font-size:1.4rem}.note{border:2px solid #9a5b00;background:#fff6e5;padding:.75rem 1rem;border-radius:6px}.row{display:flex;flex-wrap:wrap;gap:.75rem 1rem;align-items:end;margin:1.25rem 0}label{font-weight:600}select,button{font:inherit;min-height:2.75rem;padding:.4rem .8rem;border:1px solid #66707e;border-radius:6px;background:#fff;max-width:100%}button{background:#0e4c49;color:#fff;border-color:#0e4c49;font-weight:600;cursor:pointer}.message{border:1px solid #8a94a3;border-radius:6px;padding:1rem;min-height:12rem;overflow-x:auto}.message pre{white-space:pre-wrap;font:inherit;margin:0}.own{color:#4b5663}</style></head><body><main>
<h1>Sandbox message window</h1><p class="note"><strong>This is not Outlook.</strong> It runs the real add-in script against a stand-in on this computer, for people who are invented.</p>
<div class="row"><div><label for="who">Signed in as</label><br><select id="who">${people.map((p) => `<option value="${esc(p.id)}">${esc(p.displayName)}</option>`).join('')}</select></div><div><label for="kind">Message format</label><br><select id="kind"><option value="html">HTML</option><option value="text">Plain text</option></select></div><div><label for="net">Connection</label><br><select id="net"><option value="on">Galley can be reached</option><option value="off">Galley cannot be reached</option></select></div><button id="new" type="button">New message</button></div>
<p id="status" role="status">No message yet.</p><section class="message" id="body" aria-label="Message" tabindex="0"></section></main><script>
(function(){var handlers={},el=function(i){return document.getElementById(i)},own='<p class="own">Signature saved in Outlook itself</p>',realFetch=window.fetch.bind(window);
window.fetch=function(u,o){return el('net').value==='off'?Promise.reject(new TypeError('offline')):realFetch(u,o)};
var body={getTypeAsync:function(f){f({status:'succeeded',value:el('kind').value})},setSignatureAsync:function(v,o,f){if(o.coercionType==='html')el('body').innerHTML='<p>Hello,</p>'+v;else{el('body').innerHTML='<p>Hello,</p><pre></pre>';el('body').querySelector('pre').textContent=v}f({status:'succeeded'})}};
window.Office={CoercionType:{Html:'html',Text:'text'},AsyncResultStatus:{Succeeded:'succeeded',Failed:'failed'},actions:{associate:function(n,f){handlers[n]=f}},context:{diagnostics:{platform:'OfficeOnline'},requirements:{isSetSupported:function(){return false}},mailbox:{item:{body:body,disableClientSignatureAsync:function(f){own='';el('body').innerHTML='<p>Hello,</p>';f({status:'succeeded'})}}}}};
window.OfficeRuntime={auth:{getAccessToken:function(){return realFetch('${SANDBOX_ENTRA.path}/_user-token',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({oid:el('who').value})}).then(function(r){return r.json()}).then(function(x){return x.token})}}};
el('new').onclick=function(){own='<p class="own">Signature saved in Outlook itself</p>';el('body').innerHTML='<p>Hello,</p>'+own;el('status').textContent='Asking Galley\\u2026';handlers.onNewMessage({completed:function(){el('status').textContent=own?'Finished. The message keeps the signature saved in Outlook.':'Finished. The company signature is in the message.'}})}})();
</script><script src="${esc(script.href)}"></script></body></html>`;
  });
}

// ---------- Workday Workers REST API ----------
export const SANDBOX_WORKDAY = { tenant: 'acme', accessToken: 'sandbox-workday-token' } as const;

export function workdayRoutes(a: FastifyInstance, st: State): void {
  for (const p of SANDBOX_STAFF) {
    st.items.set(p.employeeId, {
      id: p.employeeId,
      descriptor: `${p.preferredName || p.firstName} ${p.lastName}`,
      firstName: p.firstName,
      lastName: p.lastName,
      preferredName: p.preferredName,
      primaryWorkEmail: p.workEmail,
      businessTitle: p.jobTitleName,
      supervisoryOrganization: { descriptor: p.departmentName },
      division: { descriptor: p.divisionName },
      location: { descriptor: p.locationName },
      primaryWorkPhone: p.workPhone,
      mobilePhone: p.mobilePhone,
      isActive: p.status !== 'Inactive',
      workerStatus: { descriptor: p.status },
      // Sensitive fields that Galley must NEVER read into HrPerson.
      salary: '145000 USD',
      payRate: p.payRate,
      ssn: p.ssn,
      nationalId: p.nationalId,
      dateOfBirth: p.birthDate,
      birthDate: p.birthDate,
      homeAddress: p.addressLine1,
      homePhone: p.homePhone,
      personalEmail: p.homeEmail,
      costCenter: 'CC-91',
    });
  }
  a.addHook('preHandler', async (r, rep) => {
    if (r.url.includes('/_')) return;
    if (r.headers.authorization !== `Bearer ${SANDBOX_WORKDAY.accessToken}`) {
      return rep.code(401).send({ error: 'Invalid Workday Bearer token.' });
    }
  });
  a.get<{ Params: { tenant: string }; Querystring: Obj }>('/ccx/api/v1/:tenant/workers', async (r, rep) => {
    if (r.params.tenant !== SANDBOX_WORKDAY.tenant) {
      return rep.code(404).send({ error: `Unknown Workday tenant: ${r.params.tenant}` });
    }
    const q = r.query;
    const rawLimit = Number(q.limit ?? 100);
    const limit = Math.max(1, Math.min(Number.isFinite(rawLimit) ? rawLimit : 100, 4));
    const offset = Math.max(0, Number(q.offset ?? 0));
    const all = [...st.items.values()];
    (st.extra.requests ??= []).push({ tenant: r.params.tenant, limit, offset });
    return { total: all.length, data: all.slice(offset, offset + limit) };
  });
  a.post<{ Body: Obj }>('/_person', async (r) => {
    const p = r.body, k = String(p.id ?? p.employeeId);
    st.items.set(k, { ...(st.items.get(k) ?? { id: k, isActive: true, workerStatus: { descriptor: 'Active' } }), ...p, id: k });
    return { ok: true };
  });
  a.post<{ Body: Obj }>('/_remove', async (r) => { st.items.delete(String(r.body.id ?? r.body.employeeId)); return { ok: true }; });
}

// ---------- Rippling Platform API ----------
export const SANDBOX_RIPPLING = { apiToken: 'sandbox-rippling-token' } as const;

export function ripplingRoutes(a: FastifyInstance, st: State): void {
  for (const p of SANDBOX_STAFF) {
    const id = `rip_${p.employeeId}`;
    st.items.set(id, {
      id,
      displayName: `${p.preferredName || p.firstName} ${p.lastName}`,
      firstName: p.firstName,
      lastName: p.lastName,
      preferredName: p.preferredName,
      workEmail: p.workEmail,
      title: p.jobTitleName,
      department: { id: `dept_${p.departmentName.toLowerCase().replace(/\s+/g, '_')}`, name: p.departmentName },
      division: { name: p.divisionName },
      workLocation: { name: p.locationName },
      workPhone: p.workPhone,
      mobilePhone: p.mobilePhone,
      employmentState: p.status === 'Inactive' ? 'TERMINATED' : 'ACTIVE',
      // Sensitive fields that Galley must NEVER read into HrPerson.
      salary: '145000 USD',
      compensation: { base: 145000, currency: 'USD' },
      ssn: p.ssn,
      dateOfBirth: p.birthDate,
      homeAddress: { streetLine1: p.addressLine1, city: p.city, country: p.country },
      personalEmail: p.homeEmail,
      personalPhone: p.homePhone,
    });
  }
  a.addHook('preHandler', async (r, rep) => {
    if (r.url.includes('/_')) return;
    if (r.headers.authorization !== `Bearer ${SANDBOX_RIPPLING.apiToken}`) {
      return rep.code(401).send({ detail: 'Invalid Rippling API token.' });
    }
  });
  a.get<{ Querystring: Obj }>('/platform/api/employees', async (r) => {
    const q = r.query;
    const rawLimit = Number(q.limit ?? 100);
    const limit = Math.max(1, Math.min(Number.isFinite(rawLimit) ? rawLimit : 100, 4));
    const at = Math.max(0, Number(q.offset ?? 0));
    (st.extra.requests ??= []).push({ limit, offset: at });
    return [...st.items.values()].slice(at, at + limit);
  });
  a.post<{ Body: Obj }>('/_person', async (r) => {
    const p = r.body, k = String(p.id);
    st.items.set(k, { ...(st.items.get(k) ?? { id: k, employmentState: 'ACTIVE' }), ...p, id: k });
    return { ok: true };
  });
  a.post<{ Body: Obj }>('/_remove', async (r) => { st.items.delete(String(r.body.id)); return { ok: true }; });
}

// ---------- Okta Directory Users API ----------
export const SANDBOX_OKTA = { apiToken: 'sandbox-okta-ssws-token' } as const;

export function oktaRoutes(a: FastifyInstance, st: State): void {
  for (const p of SANDBOX_STAFF) {
    const id = `00u${p.employeeId.padStart(12, '0')}`;
    const useFallbackName = p.employeeId === '104';
    const useOrgFallback = p.employeeId === '111';
    st.items.set(id, {
      id,
      status: p.status === 'Inactive' ? 'DEPROVISIONED' : 'ACTIVE',
      profile: {
        ...(useFallbackName ? {} : { displayName: `${p.preferredName || p.firstName} ${p.lastName}` }),
        firstName: p.firstName,
        lastName: p.lastName,
        email: p.workEmail,
        login: p.workEmail,
        title: p.jobTitleName,
        department: p.departmentName,
        city: useOrgFallback ? '' : p.locationName,
        organization: useOrgFallback ? 'Acme Remote' : 'Acme Global Financial',
        primaryPhone: p.workPhone,
        mobilePhone: p.mobilePhone,
        // Sensitive fields that Galley must NEVER read into HrPerson.
        secondEmail: p.homeEmail,
        streetAddress: p.addressLine1,
        salary: '145000 USD',
        ssn: p.ssn,
        dateOfBirth: p.birthDate,
        homeAddress: p.addressLine1,
        homePhone: p.homePhone,
        costCenter: 'CC-91',
      },
    });
  }
  // Add a suspended user to verify SUSPENDED -> active: false alongside DEPROVISIONED.
  st.items.set('00u000000000113', {
    id: '00u000000000113',
    status: 'SUSPENDED',
    profile: {
      displayName: 'Soren Lindqvist',
      firstName: 'Soren',
      lastName: 'Lindqvist',
      email: 'soren.lindqvist@acme.example',
      login: 'soren.lindqvist@acme.example',
      title: 'Risk Officer',
      department: 'Legal and Compliance',
      city: 'Stockholm',
      organization: 'Acme Global Financial',
      primaryPhone: '+46 8 555 0113',
      mobilePhone: '+46 70 555 0113',
      salary: '160000 USD',
      ssn: '000-00-0000',
      dateOfBirth: '1984-05-17',
      homeAddress: '14 Private Lane',
    },
  });

  a.addHook('preHandler', async (r, rep) => {
    if (r.url.includes('/_')) return;
    if (r.headers.authorization !== `SSWS ${SANDBOX_OKTA.apiToken}`) {
      return rep.code(401).send({ errorCode: 'E0000011', errorSummary: 'Invalid token provided' });
    }
  });
  a.get<{ Querystring: Obj }>('/api/v1/users', async (r, rep) => {
    const q = r.query;
    const rawLimit = Number(q.limit ?? 200);
    const limit = Math.max(1, Math.min(Number.isFinite(rawLimit) ? rawLimit : 200, 4));
    const at = Math.max(0, Number(q.after ?? 0));
    // Like Okta, it lists deactivated accounts only when the filter asks for them.
    const filter = String(q.filter ?? ''), gone = /status eq "DEPROVISIONED"/.test(filter), all = [...st.items.values()].filter((u) => (u.status === 'DEPROVISIONED') === gone);
    (st.extra.requests ??= []).push({ limit, after: at, ...(filter ? { filter } : {}) });
    const slice = all.slice(at, at + limit), same = filter ? `&filter=${encodeURIComponent(filter)}` : '';
    const selfLink = `<http://${r.headers.host}/okta/api/v1/users?limit=${limit}${same}>; rel="self"`;
    const nextLink = at + limit < all.length
      ? `, <http://${r.headers.host}/okta/api/v1/users?after=${at + limit}&limit=${limit}${same}>; rel="next"`
      : '';
    rep.header('link', `${selfLink}${nextLink}`);
    return slice;
  });
  a.post<{ Body: Obj }>('/_person', async (r) => {
    const p = r.body, k = String(p.id);
    const have = st.items.get(k);
    st.items.set(k, { ...(have ?? { id: k, status: 'ACTIVE', profile: {} }), ...p, id: k, profile: { ...(have?.profile ?? {}), ...(p.profile ?? {}) } });
    return { ok: true };
  });
  a.post<{ Body: Obj }>('/_remove', async (r) => { st.items.delete(String(r.body.id)); return { ok: true }; });
}
