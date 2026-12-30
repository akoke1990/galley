import type { Element } from '@galley/ast';
import { build, loadFonts, seal } from './build.js';
import { precheck } from './check.js';
import { componentToModule, EMAIL_WIDTH, planElement, planModule, readModules } from './serialize.js';
import type { Fonts, Notice, PendingImage, SelectedImage, Session, ToMain, ToUi } from './types.js';

figma.showUI(__html__, { width: 360, height: 560, themeColors: true });
const send = (m: ToUi) => figma.ui.postMessage(m);
const kindOf = (n: BaseNode) => n.getPluginData('galley');

/** Climbs from any selected layer to the module that holds it. */
function up(n: BaseNode | null, kind: string): BaseNode | null { for (; n && n.type !== 'PAGE' && n.type !== 'DOCUMENT'; n = n.parent) if (kindOf(n) === kind) return n; return null; }
function modulesToExport(): FrameNode[] {
  const inside = (n: BaseNode) => ('children' in n ? (n.children as readonly SceneNode[]).filter((c) => kindOf(c) === 'module') : []) as FrameNode[];
  const chosen = figma.currentPage.selection.map((n) => up(n, 'email') ?? up(n, 'module')).filter((n): n is BaseNode => n !== null);
  const emails = [...new Set(chosen.filter((n) => kindOf(n) === 'email'))];
  if (emails.length > 1) throw new Error('Select one email at a time.');
  if (emails[0]) return inside(emails[0]);
  if (chosen.length) return ([...new Set(chosen)] as FrameNode[]).sort((a, b) => a.y - b.y || a.x - b.x);
  const all = figma.currentPage.children.filter((n) => kindOf(n) === 'email');
  if (all.length > 1) throw new Error('This page has more than one Galley email. Select the one to export.');
  if (all[0]) return inside(all[0]);
  throw new Error('There are no Galley modules on this page yet. Insert some first.');
}
/** Pictures leave Figma at double size so they stay sharp on phones. The email keeps the size drawn here. */
async function withBytes(images: PendingImage[]): Promise<PendingImage[]> {
  return Promise.all(images.map(async (i) => {
    const n = await figma.getNodeByIdAsync(i.node);
    return n && 'exportAsync' in n ? { ...i, bytes: await n.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 2 } }) } : i;
  }));
}
function selectedImage(): SelectedImage | null {
  const [n, more] = figma.currentPage.selection;
  return n && !more && n.getPluginData('role') === 'image' && !up(n, 'element')?.getPluginData('el').includes('"locked":true') ? { node: n.id, name: n.parent?.name ?? n.name, alt: n.getPluginData('alt') } : null;
}

async function insert(m: Extract<ToMain, { type: 'insert' }>): Promise<void> {
  const kit = await loadFonts(m.fonts), notices: Notice[] = [...kit.notices], hashes: Record<string, string> = {};
  for (const src of Object.keys(m.images)) {
    try { hashes[src] = figma.createImage(m.images[src]!).hash; } catch { notices.push({ level: 'info', message: 'One picture could not be shown in Figma (it may be larger than 4096 pixels). The email still uses it.' }); }
  }
  let email = figma.currentPage.selection.map((n) => up(n, 'email')).find(Boolean) as FrameNode | undefined;
  email ??= figma.currentPage.children.find((n) => kindOf(n) === 'email' && n.getPluginData('library') === m.libraryId) as FrameNode | undefined;
  if (email && email.getPluginData('library') !== m.libraryId) throw new Error('The selected email uses a different library. Deselect it to start a new one.');
  if (!email) {
    email = figma.createFrame();
    email.name = 'Galley email'; email.layoutMode = 'VERTICAL'; email.itemSpacing = 0; email.resize(EMAIL_WIDTH, 100);
    email.primaryAxisSizingMode = 'AUTO'; email.counterAxisSizingMode = 'FIXED';
    email.setPluginData('galley', 'email'); email.setPluginData('library', m.libraryId);
    email.x = Math.round(figma.viewport.center.x - EMAIL_WIDTH / 2); email.y = Math.round(figma.viewport.center.y - 200);
    figma.currentPage.appendChild(email);
  }
  email.setPluginData('fonts', JSON.stringify(m.fonts)); email.setPluginData('palette', JSON.stringify(m.palette)); email.setPluginData('spacing', JSON.stringify(m.spacing ?? []));
  const added: SceneNode[] = [];
  for (const def of m.modules) { const n = build(planModule(def, m.libraryId), kit, hashes) as FrameNode; email.appendChild(n); seal(n); added.push(n); }
  figma.currentPage.selection = added;
  figma.viewport.scrollAndZoomIntoView([email]);
  figma.commitUndo();
  send({ type: 'inserted', count: added.length, notices });
}

/** Rebuilds a locked element from its stored original. */
async function restore(id: string, fonts: Fonts): Promise<string | null> {
  const old = await figma.getNodeByIdAsync(id);
  if (!old || old.type !== 'FRAME' || !old.parent || !('insertChild' in old.parent)) return null;
  const parent = old.parent, at = parent.children.indexOf(old), el = JSON.parse(old.getPluginData('el')) as Element, images: Record<string, string> = {};
  if (el.type === 'image') { const hash = (JSON.parse(old.getPluginData('snap')) as { image?: string }).image; if (hash) images[el.src] = hash; }
  if (el.type === 'video') { const hash = (JSON.parse(old.getPluginData('snap')) as { image?: string }).image; if (hash) images[el.thumbnailSrc] = hash; }
  const fresh = build(planElement(el, old.getPluginData('bg'), Number(old.getPluginData('width'))), await loadFonts(fonts), images) as FrameNode;
  parent.insertChild(at, fresh);
  fresh.layoutSizingHorizontal = 'FILL';
  old.remove();
  seal(fresh);
  return fresh.id;
}

async function read(): Promise<void> {
  const modules = modulesToExport();
  if (new Set(modules.map((n) => n.getPluginData('library'))).size > 1) throw new Error('These modules come from different libraries. Export one library at a time.');
  const { tampered, ...reading } = readModules(modules), email = up(modules[0] ?? null, 'email');
  const fonts = JSON.parse(email?.getPluginData('fonts') || '{"heading":"Inter","body":"Inter"}') as Fonts, palette = JSON.parse(email?.getPluginData('palette') || '[]') as string[], spacing = JSON.parse(email?.getPluginData('spacing') || '[]') as number[];
  const elements = new Map<string, Element>();
  for (const key of Object.keys(reading.nodes)) if (key.includes(':')) { const n = await figma.getNodeByIdAsync(reading.nodes[key]!); if (n) elements.set(key, JSON.parse(n.getPluginData('el')) as Element); }
  for (const id of tampered) {
    const next = await restore(id, fonts);
    if (!next) continue;
    for (const key of Object.keys(reading.nodes)) if (reading.nodes[key] === id) reading.nodes[key] = next;
    for (const x of reading.notices) if (x.node === id) x.node = next;
  }
  if (tampered.length) figma.commitUndo();
  reading.images = await withBytes(reading.images);
  send({ type: 'reading', reading, checks: precheck(reading.modules, (o, id) => elements.get(`${o}:${id}`), palette, spacing) });
}

async function handle(m: ToMain): Promise<void> {
  switch (m.type) {
    case 'ready': {
      const [session, libraryId] = await Promise.all([figma.clientStorage.getAsync('session'), figma.clientStorage.getAsync('library')]);
      send({ type: 'init', session: (session as Session | undefined) ?? null, libraryId: (libraryId as string | undefined) ?? null });
      return send({ type: 'selection', image: selectedImage() });
    }
    case 'save-session': return m.session ? figma.clientStorage.setAsync('session', m.session) : figma.clientStorage.deleteAsync('session');
    case 'save-library': return figma.clientStorage.setAsync('library', m.libraryId);
    case 'insert': return insert(m);
    case 'read': return read();
    case 'read-component': {
      const [n, more] = figma.currentPage.selection;
      if (!n || more) throw new Error('Select one component or instance.');
      const r = componentToModule(n);
      if ('error' in r) throw new Error(r.error);
      return send({ type: 'component', module: r.module, notices: r.notices, images: await withBytes(r.images) });
    }
    case 'set-alt': { const n = await figma.getNodeByIdAsync(m.node); if (n?.getPluginData('role') === 'image') { n.setPluginData('alt', m.alt); (n as SceneNode).name = m.alt || 'Image'; figma.commitUndo(); } return; }
    case 'focus': { const n = await figma.getNodeByIdAsync(m.node); if (!n || n.type === 'PAGE' || n.type === 'DOCUMENT') throw new Error('That layer no longer exists.'); figma.currentPage.selection = [n as SceneNode]; figma.viewport.scrollAndZoomIntoView([n as SceneNode]); return; }
  }
}
figma.ui.onmessage = (m: ToMain) => { handle(m).catch((e: unknown) => send({ type: 'error', message: e instanceof Error ? e.message : String(e) })); };
figma.on('selectionchange', () => send({ type: 'selection', image: selectedImage() }));
