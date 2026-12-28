import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { t } from '../src/db/index.js';
import { world, type Call, type World } from './helpers.js';
/** Work details a directory sends, which signatures need and Galley used to throw away. */
let w: World, admin: Call, scim: Call;
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User', ENT = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
beforeAll(async () => { w = await world(); admin = await w.as('admin'); const { token } = (await admin('POST', '/v1/settings/scim/tokens', { name: 'Directory' })).body.data, call = w.token(token); scim = (m, u, b) => call(m, `/scim/v2${u}`, b, b === undefined ? {} : { 'content-type': 'application/scim+json' }); }, 60_000);
afterAll(() => w?.close());
const make = async (n: string, x: object = {}) => { const r = await scim('POST', '/Users', { schemas: [USER, ENT], userName: `${n}@acme.example`, active: true, name: { givenName: n, familyName: 'Person' }, ...x }); expect(r.status).toBe(201); return r.body.id as string; };
const patch = async (id: string, ...Operations: object[]) => { const r = await scim('PATCH', `/Users/${id}`, { schemas: [PATCH], Operations }); expect(r.status).toBeLessThan(300); };
const read = async (id: string) => (await scim('GET', `/Users/${id}`)).body;
const signer = async (n: string) => (await w.d.db.select().from(t.employees).where(and(eq(t.employees.email, `${n}@acme.example`))))[0];
const place = { type: 'work', streetAddress: '100 Harbor Street', locality: 'Boston', region: 'MA', postalCode: '02110', country: 'US' };

it('keeps the work details a person arrives with, and gives them back', async () => {
  const id = await make('ines', { title: 'Lawyer', [ENT]: { department: 'Legal' }, phoneNumbers: [{ type: 'work', value: '+1 617 555 0100' }, { type: 'mobile', value: '+1 617 555 0101' }], addresses: [place] });
  expect(await read(id)).toMatchObject({ schemas: [USER, ENT], title: 'Lawyer', [ENT]: { department: 'Legal' }, phoneNumbers: [{ type: 'work', value: '+1 617 555 0100' }, { type: 'mobile', value: '+1 617 555 0101' }], addresses: [{ type: 'work', locality: 'Boston', country: 'US' }] });
  expect((await signer('ines'))!.sources.scim).toMatchObject({ active: true, facts: { title: 'Lawyer', department: 'Legal', phone: '+1 617 555 0100', mobile: '+1 617 555 0101', country: 'US' } });
  expect((await signer('ines'))!.sources.scim!.facts.address).toContain('100 Harbor Street');
});
it('does not keep a home address, a home number, a fax or anything a signature has no use for', async () => {
  const id = await make('hana', { title: 'Editor', phoneNumbers: [{ type: 'home', value: '+1 999 111' }, { type: 'fax', value: '+1 999 222' }], addresses: [{ type: 'home', streetAddress: '1 Private Lane', locality: 'Hometown' }], [ENT]: { department: 'News', employeeNumber: 'E-778', costCenter: 'CC-9' }, birthday: '1990-01-01' });
  const kept = JSON.stringify([await read(id), await signer('hana'), await w.d.db.select().from(t.scimUsers).where(eq(t.scimUsers.userId, id))]);
  for (const x of ['999 111', '999 222', 'Private Lane', 'Hometown', 'E-778', 'CC-9', '1990-01-01']) expect([x, kept.includes(x)]).toEqual([x, false]);
});
it('follows the ways Entra changes work details', async () => {
  const id = await make('sven', { title: 'Analyst' });
  await patch(id, { op: 'Add', path: 'title', value: 'Lead analyst' }, { op: 'Add', path: `${ENT}:department`, value: 'Risk' }, { op: 'Add', path: 'phoneNumbers[type eq "work"].value', value: '+46 8 555 010' }, { op: 'Add', path: 'phoneNumbers[type eq "mobile"].value', value: '+46 70 555 010' }, { op: 'Add', path: 'addresses[type eq "work"].locality', value: 'Stockholm' }, { op: 'Add', path: 'addresses[type eq "work"].country', value: 'Sweden' });
  expect((await signer('sven'))!.sources.scim!.facts).toMatchObject({ title: 'Lead analyst', department: 'Risk', phone: '+46 8 555 010', mobile: '+46 70 555 010', country: 'SE' });
  // One part changes and the others stay.
  await patch(id, { op: 'Replace', path: 'phoneNumbers[type eq "work"].value', value: '+46 8 555 999' }, { op: 'Remove', path: 'phoneNumbers[type eq "mobile"].value' });
  const f = (await signer('sven'))!.sources.scim!.facts; expect(f).toMatchObject({ phone: '+46 8 555 999', department: 'Risk' }); expect(f.mobile ?? '').toBe('');
});
it('follows the ways Okta changes work details', async () => {
  const id = await make('olga', { title: 'Nurse' });
  await patch(id, { op: 'replace', value: { title: 'Head nurse', [ENT]: { department: 'Care' } } });
  expect((await signer('olga'))!.sources.scim!.facts).toMatchObject({ title: 'Head nurse', department: 'Care' });
  expect((await scim('PUT', `/Users/${id}`, { schemas: [USER, ENT], userName: 'olga@acme.example', active: true, name: { givenName: 'olga', familyName: 'Person' }, title: 'Matron', phoneNumbers: [{ type: 'work', primary: true, value: '+7 495 555 01' }] })).status).toBe(200);
  expect((await signer('olga'))!.sources.scim!.facts).toMatchObject({ title: 'Matron', phone: '+7 495 555 01' });
});
it('marks people as left when the directory switches them off or deletes them', async () => {
  const off = await make('petra'), gone = await make('quinn');
  await patch(off, { op: 'Replace', path: 'active', value: 'False' }); expect((await signer('petra'))!.leftAt).toBeTruthy();
  await patch(off, { op: 'Replace', path: 'active', value: 'True' }); expect((await signer('petra'))!.leftAt).toBeNull();
  expect((await scim('DELETE', `/Users/${gone}`)).status).toBe(204); expect((await signer('quinn'))!.leftAt).toBeTruthy();
});
