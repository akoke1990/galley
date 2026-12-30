import { Client, ConnectorErrorOf, bearer, seg, withToken, type Res } from './http.js';
import { NO_KEY, delegated, serviceAccount } from './google.js';
import type { ConnectionConfig, HrConnector, HrPerson } from './types.js';

/**
 * People from the two mail directories, read only. What is asked for is fixed in code, as it is for HR. Neither request
 * includes an address, a birthday, a private email, a manager or an ID number.
 */
const MAX_PEOPLE = 200_000, on = (v: unknown) => v === true || v === 'yes';
type Obj = Record<string, unknown>;
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === 'object') : []), str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 500) : '');

/** The narrowest scope Google documents for listing users. */
export const GOOGLE_DIRECTORY_SCOPE = 'https://www.googleapis.com/auth/admin.directory.user.readonly';
/** Google's field mask. It can leave out whole details, but not one kind of phone number, so private ones are dropped here on arrival. */
export const GOOGLE_FIELDS = ['id', 'primaryEmail', 'name/fullName', 'suspended', 'archived', 'isMailboxSetup', 'organizations', 'phones', 'locations'] as const;

/** Google Workspace, through the Admin SDK Directory API (users.list), acting as an administrator the company names. */
export function googledirectory(cfg: ConnectionConfig): HrConnector {
  const account = serviceAccount(cfg.credentials.serviceAccountKey ?? ''), admin = String(cfg.settings.adminEmail ?? '').trim(), mobile = on(cfg.settings.mobile);
  if (!account) throw ConnectorErrorOf('googledirectory', 'CONFIG', NO_KEY);
  return {
    provider: 'googledirectory', source: 'google', fields: ['name', 'title', 'department', 'office', 'work phone', ...(mobile ? ['mobile phone'] : []), 'mailbox', 'suspended'],
    async people() {
      const c = new Client({ ...cfg, credentials: { ...cfg.credentials, privateKey: account.key, subject: admin } }), out: HrPerson[] = [], token = () => delegated(c, account, admin, GOOGLE_DIRECTORY_SCOPE, 'Google does not know this administrator, or the service account key is no longer valid.');
      const page = async (after: string): Promise<Res> => {
        const r = await withToken(c, token, (t) => c.request({ method: 'GET', url: c.base(`/admin/directory/v1/users?customer=my_customer&maxResults=500&fields=${seg(`nextPageToken,users(${GOOGLE_FIELDS.join(',')})`)}${after ? `&pageToken=${seg(after)}` : ''}`), headers: bearer(t) }));
        if (r.status === 403) throw c.error(403, 'AUTH', 'Google refused. The administrator named in this connection needs the right to read users.');
        // An empty company has no list at all, but a page without anything Galley knows is not an answer.
        if (r.status !== 200 || !r.json || typeof r.json !== 'object' || (r.json.users !== undefined && !Array.isArray(r.json.users))) throw c.error(r.status, undefined, `Google did not return a list of people (HTTP ${r.status}). Nothing was changed.`);
        return r;
      };
      for (const p of await everyPage(c, page, (r) => [r.json.users, r.json.nextPageToken], 'Google')) {
        const orgs = list(p.organizations), org = orgs.find((o) => o.primary === true) ?? orgs[0], phones = list(p.phones), of = (t: string) => str((phones.find((x) => x.type === t && x.primary === true) ?? phones.find((x) => x.type === t))?.value), desk = list(p.locations).find((l) => l.type === 'desk');
        if (!str(p.id)) continue;
        out.push({ key: str(p.id), email: str(p.primaryEmail), active: p.suspended !== true && p.archived !== true, facts: { name: str((p.name as Obj | undefined)?.fullName), title: str(org?.title), department: str(org?.department), office: str(org?.location) || str(desk?.buildingId), phone: of('work'), ...(mobile ? { mobile: of('work_mobile') || of('mobile') } : {}) }, mail: p.isMailboxSetup === true ? 'google' : '' });
      }
      return out;
    },
  };
}

/** Graph's `$select`. Without it Graph chooses the list itself, which includes details signatures do not use. */
export const ENTRA_FIELDS = ['id', 'displayName', 'mail', 'jobTitle', 'department', 'officeLocation', 'businessPhones', 'accountEnabled', 'userType', 'assignedPlans'] as const;
const ENTRA_WHY: Record<string, string> = { invalid_client: 'Microsoft does not accept this application ID and secret. The secret may have expired.', unauthorized_client: 'Microsoft does not know this application in this directory.', invalid_request: 'Microsoft did not accept the sign-in. Check the directory ID.' };

/** Microsoft Entra ID, through Microsoft Graph (GET /users), signing in as an application with User.Read.All. */
export function entra(cfg: ConnectionConfig): HrConnector {
  const mobile = on(cfg.settings.mobile), fields = [...ENTRA_FIELDS, ...(mobile ? ['mobilePhone'] : [])], directory = String(cfg.settings.directoryId ?? '').trim();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(directory)) throw ConnectorErrorOf('entra', 'CONFIG', 'The directory (tenant) ID is not complete.');
  return {
    provider: 'entra', source: 'entra', fields,
    async people() {
      const c = new Client(cfg), out: HrPerson[] = [], first = `/v1.0/users?$select=${fields.join(',')}&$top=999`;
      const token = async () => {
        const r = await c.request({ method: 'POST', url: c.auth(`/${seg(directory)}/oauth2/v2.0/token`), form: { grant_type: 'client_credentials', client_id: cfg.credentials.clientId ?? '', client_secret: cfg.credentials.clientSecret ?? '', scope: 'https://graph.microsoft.com/.default' } }), code = str(r.json?.error);
        if (r.status !== 200 || typeof r.json?.access_token !== 'string') throw c.error(r.status, code || 'AUTH', ENTRA_WHY[code] ?? `Microsoft sign-in failed (HTTP ${r.status}).`);
        return { value: r.json.access_token as string, seconds: Number(r.json.expires_in) || 3600 };
      };
      const page = async (next: string): Promise<Res> => {
        // Graph hands out the whole address of the next page. The token goes there only if it is still Graph, and still the list of users.
        let url = c.base(first); if (next) { const u = new URL(next, url), at = new URL(url); if (u.origin !== at.origin || u.pathname !== at.pathname) throw c.error(200, 'PAGING', 'Microsoft’s list of people did not continue as expected. Nothing was changed.'); url = u.href; }
        const r = await withToken(c, token, (t) => c.request({ method: 'GET', url, headers: bearer(t) }));
        if (r.status === 403) throw c.error(403, 'AUTH', 'Microsoft refused. The application needs the permission User.Read.All, with admin consent.');
        if (r.status !== 200 || !Array.isArray(r.json?.value)) throw c.error(r.status, undefined, `Microsoft did not return a list of people (HTTP ${r.status}). Nothing was changed.`);
        return r;
      };
      for (const p of await everyPage(c, page, (r) => [r.json.value, r.json['@odata.nextLink']], 'Microsoft')) {
        // Guests belong to another company, and an account without an address has no mail to sign.
        if (!str(p.id) || !str(p.mail) || p.userType === 'Guest') continue;
        const phones = Array.isArray(p.businessPhones) ? p.businessPhones : [], exchange = list(p.assignedPlans).some((x) => x.service === 'exchange' && (x.capabilityStatus === 'Enabled' || x.capabilityStatus === 'Warning'));
        out.push({ key: str(p.id).toLowerCase(), email: str(p.mail), active: p.accountEnabled !== false, facts: { name: str(p.displayName), title: str(p.jobTitle), department: str(p.department), office: str(p.officeLocation), phone: str(phones[0]), ...(mobile ? { mobile: str(p.mobilePhone) } : {}) }, mail: exchange ? 'microsoft' : '' });
      }
      return out;
    },
  };
}

/**
 * Work-only allowlisted profile fields read from Okta Users API (GET /api/v1/users?limit=200).
 * Sensitive attributes such as salary, SSN, birthdays, home addresses, and secondEmail are never read.
 */
export const OKTA_FIELDS = ['id', 'status', 'profile.displayName', 'profile.firstName', 'profile.lastName', 'profile.email', 'profile.title', 'profile.department', 'profile.city', 'profile.organization', 'profile.primaryPhone'] as const;

function parseNextLink(header: string | string[] | undefined): string | undefined {
  if (!header) return undefined;
  const raw = Array.isArray(header) ? header.join(', ') : header;
  for (const part of raw.split(',')) {
    const m = /<([^>]+)>\s*;([^]*)/.exec(part);
    if (m && /\brel\s*=\s*"?next"?/i.test(m[2] ?? '')) return m[1]!.trim();
  }
  return undefined;
}

/** Okta Directory Users API (GET /api/v1/users?limit=200), authenticated with SSWS API token and RFC 5988 Link pagination. */
export function okta(cfg: ConnectionConfig): HrConnector {
  const mobile = on(cfg.settings.mobile);
  const fields = [...OKTA_FIELDS, ...(mobile ? ['profile.mobilePhone'] : [])];
  const token = cfg.credentials.apiToken ?? cfg.credentials.accessToken ?? '';
  return {
    provider: 'okta',
    source: 'hr',
    fields,
    async people() {
      const c = new Client(cfg), out: HrPerson[] = [];
      const headers = { Authorization: `SSWS ${token}`, Accept: 'application/json' };
      const from = (first: string) => async (next: string): Promise<Res> => {
        let url = c.base(first);
        if (next) {
          const u = new URL(next, url), at = new URL(url);
          if (u.origin !== at.origin || u.pathname !== at.pathname) {
            throw c.error(200, 'PAGING', 'Okta’s list of people did not continue as expected. Nothing was changed.');
          }
          url = u.href;
        }
        const r = await c.request({ method: 'GET', url, headers });
        if (r.status === 401 || r.status === 403) throw c.error(r.status, 'AUTH', 'Okta refused the API token, or it may not list users.');
        if (r.status !== 200 || !Array.isArray(r.json)) {
          throw c.error(r.status, undefined, `Okta did not return a list of people (HTTP ${r.status}). Nothing was changed.`);
        }
        return r;
      };
      const all = (first: string) => everyPage(c, from(first), (r) => [r.json, parseNextLink(r.headers.link)], 'Okta'), users = await all('/api/v1/users?limit=200');
      // Okta leaves deactivated accounts out of its list. Asked for by name, the recent ones tell for certain who left. Without
      // that answer they are only missing from the list, and an admin is asked about each.
      const here = new Set(users.map((u) => str((u.profile as Obj | undefined)?.email).toLowerCase())), since = new Date(Date.now() - 90 * 86_400_000).toISOString();
      const gone = await all(`/api/v1/users?limit=200&filter=${seg(`status eq "DEPROVISIONED" and lastUpdated gt "${since}"`)}`).catch(() => []);
      for (const u of [...users, ...gone.filter((g) => !here.has(str((g.profile as Obj | undefined)?.email).toLowerCase()))]) {
        const id = str(u.id);
        if (!id) continue;
        const profile = (u.profile && typeof u.profile === 'object' ? u.profile : {}) as Obj;
        const status = str(u.status).toUpperCase();
        // A forgotten password locks someone out for an hour. It doesn't mean they left. Accounts nobody has opened yet say nothing either way.
        const active: boolean | null = /^(?:ACTIVE|LOCKED_OUT|PASSWORD_EXPIRED|RECOVERY)$/.test(status) ? true : /^(?:DEPROVISIONED|SUSPENDED)$/.test(status) ? false : null;
        const name = str(profile.displayName) || `${str(profile.firstName)} ${str(profile.lastName)}`.trim();
        out.push({
          key: id,
          email: str(profile.email),
          active,
          facts: {
            name,
            title: str(profile.title),
            department: str(profile.department),
            office: str(profile.city) || str(profile.organization),
            phone: str(profile.primaryPhone),
            ...(mobile ? { mobile: str(profile.mobilePhone) } : {}),
          },
        });
      }
      return out;
    },
  };
}

/** Reads to the end or fails. Half a company would look like the other half had left. */
async function everyPage(c: Client, page: (next: string) => Promise<Res>, take: (r: Res) => [unknown, unknown], who: string): Promise<Obj[]> {
  const out: Obj[] = [], seen = new Set<string>();
  for (let next = ''; ;) {
    const [rows, after] = take(await page(next)); out.push(...list(rows));
    if (after === undefined || after === null || after === '') return out;
    if (typeof after !== 'string' || seen.has(after) || out.length > MAX_PEOPLE) throw c.error(200, 'PAGING', `${who}’s list of people did not end as expected. Nothing was changed.`);
    seen.add(after); next = after;
  }
}
