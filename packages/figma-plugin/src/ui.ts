import type { ModuleDef } from '@galley/ast';
import type { Declined } from '@galley/governance';
import { API, ApiError, Client, pair, type Draft, type Library } from './api.js';
import type { FigmaModuleExport, Notice, PendingImage, Reading, SelectedImage, Session, ToMain, ToUi } from './types.js';

type Screen = 'loading' | 'signed-out' | 'pairing' | 'library' | 'work';
interface Result { title: string; summary: string; declined: Declined[]; notices: Notice[]; nodes: Record<string, string>; draft?: Draft }
const S = {
  screen: 'loading' as Screen, error: '', busy: '', code: '', link: '', libraries: [] as { id: string; name: string }[], library: null as Library | null, savedLibrary: null as string | null,
  picked: new Set<string>(), result: null as Result | null, image: null as SelectedImage | null, name: '', language: '',
};
let client: Client | null = null, pairing: AbortController | null = null, waiting: ((m: ToUi) => void) | null = null;
const post = (m: ToMain) => parent.postMessage({ pluginMessage: m }, '*');

// ---------- Small DOM helper. Text is always set as text, never as HTML. ----------
type Kid = Node | string | false | null | undefined;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k): k is Node | string => Boolean(k))); return n; }
const btn = (text: string, onclick: () => void, cls = '') => el('button', { type: 'button', textContent: text, className: cls, onclick, disabled: Boolean(S.busy) && cls !== 'always' });

/** Asks the canvas side for something and waits for the matching reply. */
function ask<T extends ToUi['type']>(m: ToMain, reply: T): Promise<Extract<ToUi, { type: T }>> {
  return new Promise((ok, no) => { waiting = (r) => { if (r.type === 'error') { waiting = null; no(new Error(r.message)); } else if (r.type === reply) { waiting = null; ok(r as Extract<ToUi, { type: T }>); } }; post(m); });
}
async function run(what: string, f: () => Promise<void>): Promise<void> {
  if (S.busy) return;
  S.busy = what; S.error = ''; render();
  try { await f(); } catch (e) { if (!(e instanceof DOMException && e.name === 'AbortError')) S.error = e instanceof Error ? e.message : String(e); }
  S.busy = ''; render();
}
function signIn(session: Session) {
  client = new Client(session, (s) => { post({ type: 'save-session', session: s }); if (!s) { client = null; S.screen = 'signed-out'; } });
}
async function openLibraries() { S.libraries = await client!.libraries(); S.screen = 'library'; const saved = S.libraries.find((l) => l.id === S.savedLibrary); if (saved) await openLibrary(saved.id); }
async function openLibrary(id: string) { S.library = await client!.library(id); S.savedLibrary = id; S.picked.clear(); S.language = S.library.config.languages[0] ?? ''; S.result = null; S.screen = 'work'; post({ type: 'save-library', libraryId: id }); }
const connect = () => run('Connecting', async () => {
  pairing = new AbortController();
  try {
    const session = await pair((p) => { S.screen = 'pairing'; S.code = p.user_code; S.link = p.verification_uri_complete ?? p.verification_uri; render(); }, pairing.signal);
    signIn(session); post({ type: 'save-session', session }); await openLibraries();
  } catch (e) { S.screen = 'signed-out'; throw e; } finally { pairing = null; }
});
const imagesIn = (defs: ModuleDef[]) => [...new Set(defs.flatMap((d) => d.rows.flatMap((r) => r.columns.flatMap((c) => c.elements.flatMap((e) => (e.type === 'image' && e.src ? [e.src] : e.type === 'video' && e.thumbnailSrc ? [e.thumbnailSrc] : []))))))];
const insert = () => run('Inserting', async () => {
  const lib = S.library!, modules = lib.modules.filter((m) => S.picked.has(m.key)), images: Record<string, Uint8Array> = {};
  await Promise.all(imagesIn(modules).map(async (src) => { const b = await client!.image(src); if (b) images[src] = b; }));
  const r = await ask({ type: 'insert', libraryId: lib.id, modules, fonts: lib.brand.fonts, images, palette: lib.brand.palette.map((c) => c.hex), spacing: lib.brand.spacing }, 'inserted');
  S.picked.clear(); S.result = { title: `${r.count} ${r.count === 1 ? 'module' : 'modules'} inserted`, summary: 'Edit the copy, colors and images, then check your changes.', declined: [], notices: r.notices, nodes: {} };
});
const merge = (server: Declined[], local: Declined[]) => { const field = (d: Declined) => `${d.rule}|${/elements\.(\d+)/.exec(d.path)?.[1]}`, have = new Set(server.map(field)); return [...server, ...local.filter((d) => !have.has(field(d)))]; };
const check = () => run('Checking', async () => {
  const { reading, checks } = await ask({ type: 'read' }, 'reading'), r = await client!.validate(reading.libraryId, reading.modules), declined = merge(r.declined, checks), n = r.applied.length + reading.images.length;
  S.result = { title: declined.length ? `${declined.length} ${declined.length === 1 ? 'change breaks' : 'changes break'} a rule` : n ? 'All changes are allowed' : 'No changes yet', summary: declined.length ? 'Fix these here, or send anyway: only allowed changes are included.' : `${n} ${n === 1 ? 'change' : 'changes'} ready to send.`, declined, notices: reading.notices, nodes: reading.nodes };
});
async function uploadInto(images: PendingImage[], put: (i: PendingImage, up: { src: string; bytes: number }) => void) {
  await Promise.all(images.map(async (i) => { if (!i.bytes) throw new Error(`Figma couldn't export the picture in ${i.name}.`); try { put(i, await client!.upload(i.name, i.bytes)); } catch (e) { throw new Error(`The picture in ${i.name} couldn't be uploaded. ${e instanceof Error ? e.message : ''}`.trim(), { cause: e }); } }));
}
const sendDraft = () => run('Creating the draft', async () => {
  if (!S.name.trim()) throw new Error('Give the draft a name first.');
  const { reading }: { reading: Reading } = await ask({ type: 'read' }, 'reading');
  await uploadInto(reading.images, (i, up) => { Object.assign(reading.modules.find((m: FigmaModuleExport) => m.order === i.order)!.elements.find((e) => e.id === i.elementId)!.patch, i.field === 'thumbnailSrc' ? { thumbnailSrc: up.src } : { src: up.src, bytes: up.bytes }); });
  const draft = await client!.draft(reading.libraryId, S.name.trim(), S.language || undefined, reading.modules);
  S.result = { title: 'Draft created', summary: draft.declined.length ? `${draft.declined.length} ${draft.declined.length === 1 ? 'change was' : 'changes were'} left out because of brand rules.` : 'Every change was included.', declined: draft.declined, notices: reading.notices, nodes: reading.nodes, draft };
});
const propose = () => run('Sending the module', async () => {
  const { module, notices, images } = await ask({ type: 'read-component' }, 'component');
  if (notices.some((n) => n.level === 'blocked')) { S.result = { title: 'This component needs a fix first', summary: '', declined: [], notices, nodes: {} }; return; }
  await uploadInto(images, (i, up) => { for (const r of module.rows) for (const c of r.columns) for (const e of c.elements) if (e.id === i.elementId && e.type === 'image') { e.src = up.src; e.bytes = up.bytes; } });
  await client!.propose(S.library!.id, module);
  S.result = { title: `"${module.name}" sent for review`, summary: 'An admin adds its rules and publishes it before anyone can use it.', declined: [], notices, nodes: {} };
});

// ---------- Screens ----------
const issue = (title: string, detail: string, node?: string) => el('li', { className: 'issue' }, el('span', { textContent: title }), detail && el('span', { className: 'muted', textContent: detail }), node && btn('Show layer', () => post({ type: 'focus', node }), 'link'));
function nodeFor(path: string, nodes: Record<string, string>) { const m = /modules\.(\d+)/.exec(path)?.[1], e = /elements\.(\d+)/.exec(path)?.[1]; return m ? (nodes[e ? `${m}:${e}` : m] ?? nodes[m]) : undefined; }
function allowed(d: Declined): string { return Array.isArray(d.allowed) && d.allowed.length ? `Allowed: ${d.allowed.join(', ')}` : ''; }
function resultView(r: Result): Node {
  return el('section', {}, el('h2', { textContent: r.title }), r.summary && el('p', { textContent: r.summary }),
    r.draft && el('a', { href: r.draft.email.editUrl, target: '_blank', rel: 'noreferrer', textContent: 'Open the draft in Galley' }),
    (r.declined.length || r.notices.length) > 0 && el('ul', {}, ...r.declined.map((d) => issue(d.code === 'LOCKED_CONTENT' ? `Locked: ${d.message}` : d.message, allowed(d), nodeFor(d.path, r.nodes))), ...r.notices.map((n) => issue(n.message, '', n.node))));
}
function work(): Kid[] {
  const lib = S.library!, defs = lib.modules.filter((m) => m.channels.includes('email')), name = el('input', { value: S.name, placeholder: 'Spring outlook email', oninput: () => { S.name = name.value; } });
  const lang = el('select', { onchange: () => { S.language = lang.value; } }, ...lib.config.languages.map((l) => el('option', { value: l, textContent: l, selected: l === S.language })));
  const add = btn(S.picked.size ? `Insert ${S.picked.size}` : 'Insert', insert); add.disabled ||= !S.picked.size;
  const alt = S.image && el('textarea', { value: S.image.alt, rows: 2 });
  return [
    el('div', { className: 'row between' }, el('h1', { textContent: lib.name }), btn('Change library', () => run('Loading', async () => { S.savedLibrary = null; await openLibraries(); }), 'link')),
    S.image && alt && el('section', {}, el('label', {}, `Description of the selected picture (${S.image.name})`, alt), btn('Save description', () => { S.image!.alt = alt.value; post({ type: 'set-alt', node: S.image!.node, alt: alt.value }); say('Description saved.'); })),
    el('section', {}, el('h2', { textContent: 'Add modules' }), defs.length ? el('ul', { className: 'list' }, ...defs.map((m) => { const box = el('input', { type: 'checkbox', checked: S.picked.has(m.key), onchange: () => { if (box.checked) S.picked.add(m.key); else S.picked.delete(m.key); add.textContent = S.picked.size ? `Insert ${S.picked.size}` : 'Insert'; add.disabled = !S.picked.size; } }); return el('li', {}, el('label', { className: 'module' }, box, el('span', {}, el('strong', { textContent: m.name }), el('br'), el('span', { className: 'muted', textContent: m.rationale })))); })) : el('p', { textContent: 'This library has no email modules yet.' }), add),
    el('section', {}, el('h2', { textContent: 'Send to Galley' }), el('label', {}, 'Draft name', name), lib.config.languages.length > 1 && el('label', {}, 'Language', lang), el('div', { className: 'row' }, btn('Create draft', sendDraft, 'primary'), btn('Check changes', check)), el('p', { className: 'muted', textContent: 'Each time, Galley makes a new draft. Earlier drafts are not changed.' })),
    S.result && resultView(S.result),
    el('section', {}, el('h2', { textContent: 'New module' }), el('p', { className: 'muted', textContent: 'Select one auto-layout component to propose it as a module.' }), btn('Send component for review', propose)),
    btn('Disconnect', () => { client = null; S.screen = 'signed-out'; S.result = null; post({ type: 'save-session', session: null }); render(); }, 'link'),
  ];
}
function screen(): Kid[] {
  switch (S.screen) {
    case 'loading': return [el('p', { textContent: 'Loading…' })];
    case 'signed-out': return [el('h1', { textContent: 'Connect to Galley' }), el('p', { textContent: `Design with approved modules and send drafts to ${new URL(API).host}.` }), btn('Connect', connect, 'primary')];
    case 'pairing': return [el('h1', { textContent: 'Confirm this code' }), el('p', { textContent: 'Open Galley in your browser, sign in and check that the code matches.' }), el('p', { className: 'code', textContent: S.code }), el('a', { href: S.link, target: '_blank', rel: 'noreferrer', textContent: 'Open Galley' }), btn('Cancel', () => pairing?.abort(), 'always')];
    case 'library': return [el('h1', { textContent: 'Choose a library' }), S.libraries.length ? el('ul', {}, ...S.libraries.map((l) => el('li', {}, btn(l.name, () => run('Loading', () => openLibrary(l.id)))))) : el('p', { textContent: 'You don\'t have access to any libraries. Ask your Galley admin.' })];
    case 'work': return work();
  }
}
const live = document.getElementById('live')!, app = document.getElementById('app')!;
function say(t: string) { live.textContent = t; }
function render() {
  if (S.error || S.busy) say(S.error || `${S.busy}…`); else if (S.result) say(S.result.title);
  app.replaceChildren(...[S.error && el('p', { className: 'error', textContent: S.error }), S.busy && S.screen !== 'pairing' && el('p', { className: 'muted', textContent: `${S.busy}…` }), ...screen()].filter((k): k is Node | string => Boolean(k)));
}

window.onmessage = (e: MessageEvent<{ pluginMessage?: ToUi }>) => {
  const m = e.data.pluginMessage;
  if (!m) return;
  if (m.type === 'init') {
    S.savedLibrary = m.libraryId;
    if (!m.session) { S.screen = 'signed-out'; return render(); }
    signIn(m.session);
    return void run('Loading', async () => { try { await openLibraries(); } catch (x) { if (S.screen === 'loading') S.screen = 'signed-out'; if (x instanceof ApiError && x.status === 0) S.screen = 'signed-out'; throw x; } });
  }
  if (m.type === 'selection') { if (m.image?.node !== S.image?.node) { S.image = m.image; if (S.screen === 'work' && !S.busy) render(); } return; }
  if (waiting) return waiting(m);
  if (m.type === 'error') { S.error = m.message; render(); }
};
render();
post({ type: 'ready' });
