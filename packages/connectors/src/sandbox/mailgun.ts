import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** Mailgun's template addresses, from its published API description. Sending is left out on purpose: Galley never uses it. */
export const SANDBOX_MAILGUN = { key: 'sandbox-mailgun-key', domain: 'mail.acme.example' } as const;
type Obj = Record<string, any>;
export function mailgunRoutes(a: FastifyInstance, st: { items: Map<string, Obj> }): void {
  const no = (rep: FastifyReply, code: number, message: string) => rep.code(code).send({ message });
  a.addHook('preHandler', async (r, rep) => {
    if (r.headers.authorization !== `Basic ${Buffer.from(`api:${SANDBOX_MAILGUN.key}`).toString('base64')}`) return no(rep, 401, 'Invalid private key');
    if ((r.params as Obj).domain !== SANDBOX_MAILGUN.domain) return no(rep, 404, 'Domain not found');
  });
  const fields = async (r: FastifyRequest): Promise<Obj | null> => { if (!r.isMultipart()) return null; const out: Obj = {}; for await (const p of r.parts()) if (p.type === 'field') out[p.fieldname] = p.value; return out; };
  /** What the docs say headers may hold. */
  const headersOf = (b: Obj): Obj | null => { if (b.headers === undefined) return {}; try { const h = JSON.parse(b.headers) as Obj; return Object.keys(h).every((k) => ['From', 'Subject', 'Reply-To'].includes(k)) ? h : null; } catch { return null; } };
  const version = (b: Obj, active: boolean, headers: Obj) => ({ tag: String(b.tag ?? 'initial').toLowerCase(), template: b.template, engine: 'handlebars', mjml: '', comment: b.comment ?? '', active, id: randomUUID(), createdAt: new Date().toUTCString().replace('GMT', 'UTC'), headers });
  const about = ({ versions: _v, ...t }: Obj) => t, brief = ({ template: _t, headers: _h, ...v }: Obj) => v;
  const root = '/v3/:domain/templates';
  a.get(root, async () => ({ items: [...st.items.values()].map(about), paging: {} }));
  a.post(root, async (r, rep) => {
    const b = await fields(r), h = b && headersOf(b); if (!b?.name || !h) return no(rep, 400, b ? 'template name is required, and headers must be valid' : 'expected form data');
    const name = String(b.name).toLowerCase(); if (st.items.has(name)) return no(rep, 409, `template ${name} already exists`); if (st.items.size >= 100) return no(rep, 400, 'template limit reached');
    const v = b.template ? version(b, true, h) : null, t = { name, description: b.description ?? '', createdBy: b.createdBy ?? '', id: randomUUID(), createdAt: new Date().toUTCString().replace('GMT', 'UTC'), versions: v ? [v] : [] };
    st.items.set(name, t); return { message: 'template has been stored', template: { ...about(t), ...(v ? { version: brief(v) } : {}) } };
  });
  const find = (r: FastifyRequest) => st.items.get(String((r.params as Obj).name).toLowerCase());
  a.get(`${root}/:name`, async (r, rep) => { const t = find(r); return t ? { template: { ...about(t), ...((r.query as Obj).active === 'yes' ? { version: t.versions.find((v: Obj) => v.active) } : {}) } } : no(rep, 404, 'template not found'); });
  a.get(`${root}/:name/versions`, async (r, rep) => { const t = find(r); return t ? { template: { ...about(t), versions: t.versions.slice(0, Number((r.query as Obj).limit) || 10).map(brief) }, paging: {} } : no(rep, 404, 'template not found'); });
  a.get(`${root}/:name/versions/:tag`, async (r, rep) => { const t = find(r), v = t?.versions.find((x: Obj) => x.tag === (r.params as Obj).tag); return v ? { template: { ...about(t!), version: v } } : no(rep, 404, 'template version not found'); });
  a.post(`${root}/:name/versions`, async (r, rep) => {
    const b = await fields(r), t = find(r), h = b && headersOf(b); if (!t) return no(rep, 404, 'template not found'); if (!b?.template || !b.tag || !h) return no(rep, 400, 'template and tag are required, and headers must be valid');
    if (t.versions.some((v: Obj) => v.tag === String(b.tag).toLowerCase())) return no(rep, 409, 'version already exists'); if (t.versions.length >= 40) return no(rep, 400, 'version limit reached');
    const active = b.active === 'yes' || !t.versions.length, v = version(b, active, h); if (active) for (const x of t.versions) x.active = false; t.versions.push(v);
    return { message: 'new version of the template has been stored', template: { ...about(t), version: brief(v) } };
  });
}
