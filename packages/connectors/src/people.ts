import { Client, ConnectorErrorOf, bearer, seg } from './http.js';
import type { ConnectionConfig, HrConnector, HrPerson } from './types.js';

/**
 * The only details Galley ever asks an HR system for. The list is fixed in code rather than set by an admin, so nobody can
 * widen it to pay, birthdays, home addresses or ID numbers. BambooHR's country, state and city describe the home address,
 * so they are left out as well: an office's address comes from the office list in Galley.
 */
export const BAMBOO_FIELDS = ['workEmail', 'departmentName', 'divisionName', 'locationName', 'workPhone', 'workPhoneExtension'] as const;
/** Often a private number, so it is asked for only when an admin chooses to. */
export const BAMBOO_MOBILE = 'mobilePhone';
const PAGE = 500, MAX_PEOPLE = 50_000, MAX_ENTERPRISE_PEOPLE = 200_000;
const on = (v: unknown) => v === true || v === 'yes';
type Obj = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 500) : '');
const optStr = (v: unknown): string | undefined => (v === undefined ? undefined : v === null ? '' : str(v));
const descriptor = (v: unknown): string | undefined => {
  if (v === undefined) return undefined;
  if (v === null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v).slice(0, 500);
  if (typeof v === 'object') {
    const o = v as Obj;
    if (typeof o.descriptor === 'string') return o.descriptor.slice(0, 500);
    if (typeof o.name === 'string') return o.name.slice(0, 500);
    if (typeof o.nickname === 'string') return o.nickname.slice(0, 500);
  }
  return undefined; // a shape nobody told us about is unknown, which is not the same as empty
};

/**
 * For lists that don't say where they end. Only an empty page proves it, because a server may hand out smaller pages than it
 * was asked for, and half a company would look like the other half had left.
 */
function untilEmpty(c: Client, who: string, asked: number) {
  const known = new Set<string>(); let pages = 0;
  return (ids: string[]): boolean => {
    if (!ids.length) return true;
    if (ids.some((x) => !known.has(x))) { ids.forEach((x) => known.add(x)); pages++; if (known.size > MAX_ENTERPRISE_PEOPLE) throw c.error(200, 'PAGING', `${who} did not end as expected. Nothing was changed.`); return false; }
    // The same people again, so this server doesn't turn pages. That is fine as long as its one page wasn't full.
    if (pages === 1 && ids.length < asked) return true;
    throw c.error(200, 'PAGING', `${who} did not end as expected. Nothing was changed.`);
  };
}

/** BambooHR, through List Employees (GET /api/v1/employees). Read only: this file makes no other request. */
export function bamboohr(cfg: ConnectionConfig): HrConnector {
  const mobile = on(cfg.settings.mobile), fields = [...BAMBOO_FIELDS, ...(mobile ? [BAMBOO_MOBILE] : [])];
  return {
    provider: 'bamboohr',
    source: 'hr',
    fields,
    async people() {
      const c = new Client(cfg), out: HrPerson[] = [], seen = new Set<string>(), headers = { Authorization: `Basic ${Buffer.from(`${cfg.credentials.apiKey}:x`).toString('base64')}`, Accept: 'application/json' };
      const known = (r: Record<string, unknown>, k: string): string | undefined => {
        // A field this key may not read is unknown, which is not the same as empty.
        if (Array.isArray(r._restrictedFields) && r._restrictedFields.includes(k)) return undefined;
        const v = r[k]; return v === undefined ? undefined : typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 500) : '';
      };
      for (let after = ''; ;) {
        const r = await c.request({ method: 'GET', url: c.base(`/api/v1/employees?fields=${fields.join(',')}&page%5Blimit%5D=${PAGE}${after ? `&page%5Bafter%5D=${seg(after)}` : ''}`), headers });
        if (r.status === 401 || r.status === 403) throw c.error(r.status, 'AUTH', 'BambooHR refused the API key, or its owner may not list employees.');
        if (r.status !== 200 || !Array.isArray(r.json?.data)) throw c.error(r.status, undefined, `BambooHR did not return a list of employees (HTTP ${r.status}). Nothing was changed.`);
        for (const e of r.json.data as Record<string, unknown>[]) {
          const id = known(e, 'employeeId'); if (!id) continue;
          const first = known(e, 'preferredName') || known(e, 'firstName') || '', ext = known(e, 'workPhoneExtension'), phone = known(e, 'workPhone'), status = known(e, 'status')?.toLowerCase();
          const facts: HrPerson['facts'] = {}, put = (k: keyof HrPerson['facts'], v: string | undefined) => { if (v !== undefined) facts[k] = v; };
          put('name', `${first} ${known(e, 'lastName') ?? ''}`.trim()); put('title', known(e, 'jobTitleName')); put('department', known(e, 'departmentName')); put('office', known(e, 'locationName')); put('phone', phone && ext ? `${phone} ext. ${ext}` : phone);
          if (mobile) put('mobile', known(e, BAMBOO_MOBILE));
          const division = known(e, 'divisionName');
          out.push({ key: id, email: known(e, 'workEmail') ?? '', active: status === undefined ? null : status !== 'inactive', facts, groups: division === undefined ? undefined : division ? [division] : [] });
        }
        const next: unknown = r.json.meta?.page?.nextCursor;
        if (next === null || next === undefined || next === '') return out;
        // A cursor that repeats, or a list without end, would otherwise look like a complete company.
        if (typeof next !== 'string' || seen.has(next) || out.length > MAX_PEOPLE) throw c.error(200, 'PAGING', 'BambooHR’s list of employees did not end as expected. Nothing was changed.');
        seen.add(next); after = next;
      }
    },
  };
}

/**
 * Work-only allowlisted fields read from Workday RaaS / Workers REST responses.
 * Pay, SSN, national IDs, birthdays, and home addresses are never read or retained.
 */
export const WORKDAY_FIELDS = ['id', 'descriptor', 'primaryWorkEmail', 'businessTitle', 'supervisoryOrganization', 'location', 'primaryWorkPhone'] as const;
const WORKDAY_PAGE = 100;
const WORKDAY_INACTIVE = new Set(['inactive', 'terminated', 'withdrawn', 'retired']);

/** Workday Workers REST API (GET /ccx/api/v1/{tenant}/workers). Read only, Bearer auth, strict work-only allowlist. */
export function workday(cfg: ConnectionConfig): HrConnector {
  const tenant = String(cfg.settings.tenant ?? '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(tenant)) {
    throw ConnectorErrorOf('workday', 'CONFIG', 'Workday requires a valid tenant name.');
  }
  const mobile = on(cfg.settings.mobile);
  const fields = [...WORKDAY_FIELDS, ...(mobile ? ['mobilePhone'] : [])];
  const token = cfg.credentials.accessToken ?? cfg.credentials.apiToken ?? '';
  return {
    provider: 'workday',
    source: 'hr',
    fields,
    async people() {
      const c = new Client(cfg), out: HrPerson[] = [], seen = new Set<string>(['0']);
      const headers = { ...bearer(token), Accept: 'application/json' };
      const basePath = `/ccx/api/v1/${seg(tenant)}/workers`, ended = untilEmpty(c, 'Workday’s list of workers', WORKDAY_PAGE);
      for (let offset = 0; ;) {
        const r = await c.request({ method: 'GET', url: c.base(`${basePath}?limit=${WORKDAY_PAGE}&offset=${offset}`), headers });
        if (r.status === 401 || r.status === 403) throw c.error(r.status, 'AUTH', 'Workday refused the access token, or it may not list workers.');
        if (r.status !== 200 || !Array.isArray(r.json?.data)) {
          throw c.error(r.status, undefined, `Workday did not return a list of workers (HTTP ${r.status}). Nothing was changed.`);
        }
        const rows = (r.json.data as unknown[]).filter((x): x is Obj => !!x && typeof x === 'object');
        const total = typeof r.json.total === 'number' && Number.isFinite(r.json.total) ? r.json.total : undefined;
        const nextOffset: unknown = r.json.nextOffset ?? r.json.next;
        const silent = total === undefined && !('nextOffset' in r.json) && !('next' in r.json);
        if (silent && ended(rows.map((w) => descriptor(w.id) || descriptor(w.workerId) || ''))) return out;
        for (const w of rows) {
          const id = descriptor(w.id) || descriptor(w.workerId);
          if (!id) continue;
          const first = optStr(w.preferredName) || optStr(w.firstName) || '';
          const last = optStr(w.lastName) ?? '';
          const fullName = descriptor(w.descriptor) || `${first} ${last}`.trim();
          const title = descriptor(w.businessTitle) ?? descriptor(w.jobTitle);
          const department = descriptor(w.department) ?? descriptor(w.supervisoryOrganization);
          const office = descriptor(w.location) ?? descriptor(w.primaryWorkLocation);
          const phone = descriptor(w.primaryWorkPhone) ?? descriptor(w.workPhone);
          const facts: HrPerson['facts'] = {};
          const put = (k: keyof HrPerson['facts'], v: string | undefined) => { if (v !== undefined) facts[k] = v; };
          put('name', fullName);
          put('title', title);
          put('department', department);
          put('office', office);
          put('phone', phone);
          if (mobile) put('mobile', descriptor(w.mobilePhone) ?? descriptor(w.workMobilePhone));
          const statusStr = descriptor(w.workerStatus) ?? descriptor(w.status);
          const active: boolean | null = typeof w.isActive === 'boolean'
            ? w.isActive
            : typeof w.active === 'boolean'
              ? w.active
              : statusStr
                ? !WORKDAY_INACTIVE.has(statusStr.toLowerCase())
                : null;
          const division = descriptor(w.division);
          out.push({
            key: id,
            email: descriptor(w.primaryWorkEmail) ?? descriptor(w.workEmail) ?? '',
            active,
            facts,
            ...(division !== undefined ? { groups: division ? [division] : [] } : {}),
          });
        }

        if (silent) offset += rows.length;
        else if (total !== undefined) {
          offset += rows.length;
          if (offset >= total) return out;
          if (rows.length === 0 || seen.has(String(offset)) || out.length > MAX_ENTERPRISE_PEOPLE) {
            throw c.error(200, 'PAGING', 'Workday’s list of workers did not end as expected. Nothing was changed.');
          }
          seen.add(String(offset));
        } else if (nextOffset !== undefined && nextOffset !== null && nextOffset !== '') {
          const nextNum = Number(nextOffset);
          const key = String(nextOffset);
          if (!Number.isFinite(nextNum) || nextNum < 0 || seen.has(key) || out.length > MAX_ENTERPRISE_PEOPLE) {
            throw c.error(200, 'PAGING', 'Workday’s list of workers did not end as expected. Nothing was changed.');
          }
          seen.add(key);
          offset = nextNum;
        } else {
          return out;
        }
      }
    },
  };
}

/**
 * Work-only allowlisted fields read from Rippling Platform API responses.
 * Pay, SSN, birthdays, home addresses, and personal emails/phones are never read or retained.
 */
export const RIPPLING_FIELDS = ['id', 'displayName', 'firstName', 'lastName', 'workEmail', 'title', 'department', 'workLocation', 'workPhone', 'employmentState', 'roleState'] as const;
const RIPPLING_PAGE = 100;

/** Rippling Platform API (GET /platform/api/employees). Read only, Bearer auth, strict work-only allowlist. */
export function rippling(cfg: ConnectionConfig): HrConnector {
  const mobile = on(cfg.settings.mobile);
  const fields = [...RIPPLING_FIELDS, ...(mobile ? ['mobilePhone'] : [])];
  const token = cfg.credentials.apiToken ?? cfg.credentials.accessToken ?? '';
  return {
    provider: 'rippling',
    source: 'hr',
    fields,
    async people() {
      const c = new Client(cfg), out: HrPerson[] = [], seen = new Set<string>();
      const headers = { ...bearer(token), Accept: 'application/json' };
      const firstUrl = c.base(`/platform/api/employees?limit=${RIPPLING_PAGE}`);
      const firstOrigin = new URL(firstUrl), ended = untilEmpty(c, 'Rippling’s list of employees', RIPPLING_PAGE); let read = 0;

      for (let url = firstUrl; ;) {
        const r = await c.request({ method: 'GET', url, headers });
        if (r.status === 401 || r.status === 403) throw c.error(r.status, 'AUTH', 'Rippling refused the API token, or it may not list employees.');
        const rawRows: unknown = Array.isArray(r.json) ? r.json : r.json?.results ?? r.json?.data;
        if (r.status !== 200 || !Array.isArray(rawRows)) {
          throw c.error(r.status, undefined, `Rippling did not return a list of employees (HTTP ${r.status}). Nothing was changed.`);
        }
        const rows = rawRows.filter((x): x is Obj => !!x && typeof x === 'object');
        // The list comes as it is, 100 people at most, with nothing to say whether there are more.
        const silent = Array.isArray(r.json) || !['next', 'next_link', 'nextCursor'].some((k) => k in r.json);
        if (silent && ended(rows.map((e) => optStr(e.id) ?? ''))) return out;
        for (const e of rows) {
          const id = optStr(e.id);
          if (!id) continue;
          const first = optStr(e.preferredName) || optStr(e.firstName) || '';
          const last = optStr(e.lastName) ?? '';
          const fullName = optStr(e.displayName) || `${first} ${last}`.trim();
          const facts: HrPerson['facts'] = {};
          const put = (k: keyof HrPerson['facts'], v: string | undefined) => { if (v !== undefined) facts[k] = v; };
          put('name', fullName);
          put('title', optStr(e.title));
          put('department', descriptor(e.department));
          put('office', descriptor(e.workLocation));
          put('phone', optStr(e.workPhone));
          if (mobile) put('mobile', optStr(e.mobilePhone));
          // Someone on leave, or hired and not here yet, is neither at work nor gone.
          const empState = (optStr(e.employmentState) || optStr(e.roleState))?.trim().toUpperCase();
          const active: boolean | null = empState
            ? empState === 'ACTIVE' ? true : /^(?:TERMINATED|INACTIVE)$/.test(empState) ? false : null
            : typeof e.isActive === 'boolean'
              ? e.isActive
              : null;
          const division = descriptor(e.division);
          out.push({
            key: id,
            email: optStr(e.workEmail) ?? '',
            active,
            facts,
            ...(division !== undefined ? { groups: division ? [division] : [] } : {}),
          });
        }

        if (silent) { read += rows.length; url = `${firstUrl}&offset=${read}`; continue; }
        const nextLink: unknown = r.json.next ?? r.json.next_link;
        const nextCursor: unknown = r.json.nextCursor;
        if (nextLink !== undefined && nextLink !== null && nextLink !== '') {
          if (typeof nextLink !== 'string') {
            throw c.error(200, 'PAGING', 'Rippling’s list of employees did not continue as expected. Nothing was changed.');
          }
          const u = new URL(nextLink, firstUrl);
          if (u.origin !== firstOrigin.origin || u.pathname !== firstOrigin.pathname) {
            throw c.error(200, 'PAGING', 'Rippling’s list of employees did not continue as expected. Nothing was changed.');
          }
          if (seen.has(u.href) || out.length > MAX_ENTERPRISE_PEOPLE) {
            throw c.error(200, 'PAGING', 'Rippling’s list of employees did not end as expected. Nothing was changed.');
          }
          seen.add(u.href);
          url = u.href;
        } else if (nextCursor !== undefined && nextCursor !== null && nextCursor !== '') {
          if (typeof nextCursor !== 'string' || seen.has(nextCursor) || out.length > MAX_ENTERPRISE_PEOPLE) {
            throw c.error(200, 'PAGING', 'Rippling’s list of employees did not end as expected. Nothing was changed.');
          }
          seen.add(nextCursor);
          url = c.base(`/platform/api/employees?limit=${RIPPLING_PAGE}&cursor=${seg(nextCursor)}`);
        } else {
          return out;
        }
      }
    },
  };
}
