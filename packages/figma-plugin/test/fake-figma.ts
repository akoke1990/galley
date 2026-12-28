/** A stand-in for the parts of Figma's plugin API this plugin uses. It enforces the ordering rules that throw in Figma. */
type Style = { fills: unknown; fontName: { family: string; style: string }; fontSize: number; textDecoration: string; hyperlink: unknown; listOptions: { type: string } };
export class FakeNode {
  name = ''; visible = true; locked = false; width = 100; height = 20; x = 0; y = 0; parent: FakeNode | null = null; removed = false;
  declare children?: FakeNode[]; fills: unknown = []; cornerRadius: unknown = 0; layoutMode?: string; [k: string]: unknown;
  private data: Record<string, string> = {}; private chars = ''; private styles: Style[] = []; private base: Style = { fills: [], fontName: { family: 'Inter', style: 'Regular' }, fontSize: 12, textDecoration: 'NONE', hyperlink: null, listOptions: { type: 'NONE' } };
  constructor(readonly fig: FakeFigma, readonly type: string) { if (type !== 'TEXT' && type !== 'RECTANGLE') { this.children = []; if (type !== 'PAGE') this.layoutMode = 'NONE'; } }
  id = '';
  getPluginData(k: string) { return this.data[k] ?? ''; }
  setPluginData(k: string, v: string) { if (v.length > 100_000) throw new Error('plugin data over 100 kB'); this.data[k] = v; }
  resize(w: number, h: number) { if (w < 0.01 || h < 0.01) throw new Error('size too small'); this.width = w; this.height = h; }
  appendChild(n: FakeNode) { this.insertChild(this.children!.length, n); }
  insertChild(i: number, n: FakeNode) { if (n.parent) n.parent.children = n.parent.children!.filter((c) => c !== n); n.parent = this; this.children!.splice(i, 0, n); }
  remove() { if (this.parent) this.parent.children = this.parent.children!.filter((c) => c !== this); this.parent = null; this.removed = true; }
  set layoutSizingHorizontal(_v: string) { if (!this.parent || (this.parent.layoutMode ?? 'NONE') === 'NONE') throw new Error('FILL needs an auto-layout parent'); }
  private needFont() { for (const f of [this.base.fontName, ...this.styles.map((s) => s.fontName)]) if (!this.fig.loaded.has(`${f.family}/${f.style}`)) throw new Error(`unloaded font ${f.family} ${f.style}`); }
  get characters() { return this.chars; }
  set characters(v: string) { this.needFont(); const first = this.styles[0] ?? this.base; this.chars = v; this.styles = Array.from({ length: v.length }, () => ({ ...first })); }
  private all(k: keyof Style, v: unknown) { (this.base as Record<string, unknown>)[k] = v; for (const s of this.styles) (s as Record<string, unknown>)[k] = v; }
  private range(a: number, b: number, k: keyof Style, v: unknown) { if (a < 0 || b > this.chars.length || a >= b) throw new Error('bad range'); for (let i = a; i < b; i++) (this.styles[i] as Record<string, unknown>)[k] = v; }
  set fontName(v: unknown) { if (!this.fig.loaded.has(`${(v as Style['fontName']).family}/${(v as Style['fontName']).style}`)) throw new Error('unloaded font'); this.all('fontName', v); }
  set fontSize(v: unknown) { this.needFont(); this.all('fontSize', v); }
  setRangeFontName(a: number, b: number, v: Style['fontName']) { if (!this.fig.loaded.has(`${v.family}/${v.style}`)) throw new Error('unloaded font'); this.range(a, b, 'fontName', v); }
  setRangeFills(a: number, b: number, v: unknown) { this.range(a, b, 'fills', v); }
  setRangeHyperlink(a: number, b: number, v: unknown) { this.range(a, b, 'hyperlink', v); }
  setRangeTextDecoration(a: number, b: number, v: unknown) { this.range(a, b, 'textDecoration', v); }
  setRangeListOptions(a: number, b: number, v: unknown) { this.range(a, b, 'listOptions', v); }
  getStyledTextSegments(fields: (keyof Style)[]) {
    const out: Record<string, unknown>[] = [];
    this.styles.forEach((s, i) => { const v = Object.fromEntries(fields.map((f) => [f, s[f]])), p = out.at(-1); if (p && JSON.stringify({ ...p, characters: 0 }) === JSON.stringify({ characters: 0, ...v })) p.characters = String(p.characters) + this.chars[i]; else out.push({ characters: this.chars[i], ...v }); });
    return out;
  }
  async exportAsync() { return new Uint8Array([1, 2, 3]); }
  /** Test helpers */
  find(f: (n: FakeNode) => boolean): FakeNode { const r = this.findAll(f)[0]; if (!r) throw new Error('not found'); return r; }
  findAll(f: (n: FakeNode) => boolean): FakeNode[] { return (this.children ?? []).flatMap((c) => [...(f(c) ? [c] : []), ...c.findAll(f)]); }
}
export class FakeFigma {
  loaded = new Set<string>(); sent: { type: string; [k: string]: unknown }[] = []; store: Record<string, unknown> = {}; private n = 0; private nodes = new Map<string, FakeNode>(); private images = 0;
  currentPage: FakeNode & { selection: FakeNode[] };
  ui = { onmessage: (_m: unknown) => {}, postMessage: (m: { type: string }) => { this.sent.push(structuredClone(m)); } };
  viewport = { center: { x: 0, y: 0 }, scrollAndZoomIntoView: () => {} };
  clientStorage = { getAsync: async (k: string) => this.store[k], setAsync: async (k: string, v: unknown) => { this.store[k] = v; }, deleteAsync: async (k: string) => { delete this.store[k]; } };
  constructor(readonly fonts = ['Inter', 'Georgia', 'Arial'].flatMap((family) => ['Regular', 'Bold', 'Italic', 'Bold Italic'].map((style) => ({ fontName: { family, style } })))) { this.currentPage = Object.assign(this.make('PAGE'), { selection: [] as FakeNode[] }); }
  make(type: string) { const n = new FakeNode(this, type); n.id = `1:${++this.n}`; this.nodes.set(n.id, n); return n; }
  createFrame() { return this.make('FRAME'); } createText() { return this.make('TEXT'); } createRectangle() { return this.make('RECTANGLE'); }
  createImage(b: Uint8Array) { if (!b.length) throw new Error('bad image'); return { hash: `img${++this.images}` }; }
  async listAvailableFontsAsync() { return this.fonts; }
  async loadFontAsync(f: { family: string; style: string }) { if (!this.fonts.some((x) => x.fontName.family === f.family && x.fontName.style === f.style)) throw new Error('no such font'); this.loaded.add(`${f.family}/${f.style}`); }
  async getNodeByIdAsync(id: string) { const n = this.nodes.get(id); return n && !n.removed ? n : null; }
  getNodeById() { throw new Error('getNodeById is not available with dynamic-page'); }
  showUI() {} on() {} commitUndo() {}
}
