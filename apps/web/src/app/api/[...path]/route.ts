/** Same-origin path to the API, so the session cookie never crosses origins. Read at run time, not build time. */
const API = () => process.env.API_URL ?? 'http://localhost:4710';
const PASS = ['content-type', 'cookie', 'origin', 'accept'];
async function forward(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params, url = `${API()}/${path.map(encodeURIComponent).join('/')}${new URL(req.url).search}`, headers = new Headers();
  for (const h of PASS) { const v = req.headers.get(h); if (v) headers.set(h, v); }
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  let r: Response;
  try { r = await fetch(url, { method: req.method, headers, redirect: 'manual', ...(hasBody ? { body: await req.arrayBuffer() } : {}) }); }
  catch { return Response.json({ error: { code: 'UPSTREAM', message: 'The server is not answering. Check that it is running, then try again.' } }, { status: 502 }); }
  const out = new Headers();
  for (const h of ['content-type', 'content-disposition', 'content-security-policy', 'x-content-type-options', 'cache-control', 'location']) { const v = r.headers.get(h); if (v) out.set(h, v); }
  for (const c of r.headers.getSetCookie()) out.append('set-cookie', c);
  return new Response(r.body, { status: r.status, headers: out });
}
export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
export const dynamic = 'force-dynamic';
