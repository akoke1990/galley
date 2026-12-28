import { Client, seg } from './http.js';
import type { ConnectionConfig, HrConnector, HrPerson } from './types.js';

/**
 * The only details Galley ever asks an HR system for. The list is fixed in code rather than set by an admin, so nobody can
 * widen it to pay, birthdays, home addresses or ID numbers. BambooHR's country, state and city describe the home address,
 * so they are left out as well: an office's address comes from the office list in Galley.
 */
export const BAMBOO_FIELDS = ['workEmail', 'departmentName', 'divisionName', 'locationName', 'workPhone', 'workPhoneExtension'] as const;
/** Often a private number, so it is asked for only when an admin chooses to. */
export const BAMBOO_MOBILE = 'mobilePhone';
const PAGE = 500, MAX_PEOPLE = 50_000;

/** BambooHR, through List Employees (GET /api/v1/employees). Read only: this file makes no other request. */
export function bamboohr(cfg: ConnectionConfig): HrConnector {
  const mobile = cfg.settings.mobile === true || cfg.settings.mobile === 'yes', fields = [...BAMBOO_FIELDS, ...(mobile ? [BAMBOO_MOBILE] : [])];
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
