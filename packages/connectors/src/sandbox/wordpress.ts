import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** The pages part of the WordPress REST API, with an editor and an author. Only the editor's pages keep their styles and forms. `locked` claims the right through its role, but the site takes it away. */
export const SANDBOX_WP = { password: 'abcd EFGH 1234 ijkl MNOP 5678', editor: 'editor', limited: 'limited' } as const;
type Obj = Record<string, any>;
const RIGHTS: Record<string, Obj> = { editor: { edit_pages: true, unfiltered_html: true }, limited: { edit_pages: true }, locked: { edit_pages: true, unfiltered_html: true }, author: { edit_posts: true } };
export function wordpressRoutes(a: FastifyInstance, st: { items: Map<string, Obj>; next: number }): void {
  const no = (rep: FastifyReply, status: number, code: string, message: string) => rep.code(status).send({ code, message, data: { status } });
  const strip = (h: string) => h.replace(/<\/?(style|script|form|input|select|option|button)\b[^>]*>/gi, '');
  const view = (p: Obj, keeps: boolean) => ({ ...p, _links: { self: [], ...(keeps ? { 'wp:action-unfiltered-html': [] } : {}) }, title: { raw: p.title, rendered: p.title }, content: { raw: p.content, rendered: String(p.content).replace(/<!-- \/?wp:html -->\n?/g, '') } });
  const handle = async (r: FastifyRequest, rep: FastifyReply) => {
    const route = String((r.query as Obj).rest_route ?? ''), b = (r.body ?? {}) as Obj, [user = '', ...rest] = Buffer.from((r.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(':'), can = rest.join(':').replace(/ /g, '') === SANDBOX_WP.password.replace(/ /g, '') ? RIGHTS[user] : undefined;
    const keeps = !!can?.unfiltered_html && user !== 'locked';
    if (!route.startsWith('/wp/v2/')) return no(rep, 404, 'rest_no_route', 'No route was found matching the URL and request method.');
    if (!can) return no(rep, 401, 'incorrect_password', 'The provided password is an invalid application password.');
    if (route === '/wp/v2/users/me') return { id: 1, name: user, capabilities: can };
    const id = /^\/wp\/v2\/pages(?:\/(\d+))?$/.exec(route); if (!id) return no(rep, 404, 'rest_no_route', 'No route was found matching the URL and request method.');
    if (!can.edit_pages) return no(rep, 403, 'rest_cannot_create', 'Sorry, you are not allowed to create posts as this user.');
    const have = id[1] ? st.items.get(id[1]) : undefined; if (id[1] && !have) return no(rep, 404, 'rest_post_invalid_id', 'Invalid post ID.');
    if (r.method === 'GET') return have ? view(have, keeps) : [...st.items.values()].slice(0, Number((r.query as Obj).per_page) || 10).map((p) => view(p, keeps));
    const key = id[1] ?? String(st.next++), page = { id: Number(key), type: 'page', status: b.status ?? have?.status ?? 'draft', title: b.title ?? have?.title ?? '', content: b.content === undefined ? (have?.content ?? '') : keeps ? b.content : strip(b.content), template: b.template ?? '' };
    st.items.set(key, page); return rep.code(have ? 200 : 201).send(view(page, keeps));
  };
  a.get('/', handle); a.post('/', handle);
}
