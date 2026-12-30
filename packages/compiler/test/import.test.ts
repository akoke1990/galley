import { describe, expect, it } from 'vitest';
import { ModuleDef, elementText, instantiate, type Doc } from '@galley/ast';
import { brand, library } from '../../governance/test/fixtures.js';
import { CompileError, IMPORT_LIMITS, importHtmlModule, lastElementId, renderEmail, renumber } from '../src/index.js';

describe('importHtmlModule', () => {
  it('parses MJML sections, columns, text, buttons, images, dividers, spacers, and social into a Zod-valid ModuleDef', () => {
    const mjml = `
      <mjml>
        <mj-body>
          <mj-section background-color="#F4F6F9" padding="32px 24px">
            <mj-column width="50%">
              <mj-image src="https://cdn.acme.example/hero.png" alt="Quarterly chart" width="260px" height="160px" border-radius="8px" href="https://www.acme.example/report" />
            </mj-column>
            <mj-column width="50%">
              <mj-text color="#0B2545" font-size="16px" align="left">
                <h2>Market Update</h2>
                <p>Read our <strong>latest outlook</strong> and <a href="https://www.acme.example/notes">analyst notes</a>.</p>
                <ul><li>Equities</li><li>Fixed Income</li></ul>
              </mj-text>
              <mj-spacer height="16px" />
              <mj-button background-color="#0B2545" color="#FFFFFF" border-radius="6px" href="https://www.acme.example/read">Read the report</mj-button>
              <mj-divider border-color="#CBD5E1" border-width="2px" />
              <mj-social align="left" icon-size="24px" color="#0B2545">
                <mj-social-element name="linkedin" href="https://www.linkedin.com/company/acme">LinkedIn</mj-social-element>
                <mj-social-element name="twitter" href="https://x.com/acmebank">X</mj-social-element>
              </mj-social>
              <mj-raw>ignored</mj-raw>
            </mj-column>
          </mj-section>
        </mj-body>
      </mjml>
    `;
    const { def, warnings } = importHtmlModule({
      html: mjml,
      key: 'mjml_feature_card',
      name: 'MJML Feature Card',
      category: 'content',
      role: 'content',
      channels: ['email', 'landing_page'],
    });

    // Guaranteed Zod-valid
    expect(() => ModuleDef.parse(def)).not.toThrow();
    expect(def.key).toBe('mjml_feature_card');
    expect(def.style).toMatchObject({ background: '#F4F6F9', paddingY: 32, paddingX: 24 });
    expect(def.rows).toHaveLength(1);
    expect(def.rows[0]!.columns).toHaveLength(2);
    expect(def.rows[0]!.columns[0]!.width).toBe(50);

    const col0 = def.rows[0]!.columns[0]!.elements;
    expect(col0).toHaveLength(1);
    expect(col0[0]).toMatchObject({ type: 'image', src: 'https://cdn.acme.example/hero.png', alt: 'Quarterly chart', width: 260, height: 160, url: 'https://www.acme.example/report' });

    const col1 = def.rows[0]!.columns[1]!.elements;
    expect(col1.map((e) => e.type)).toEqual(['text', 'spacer', 'button', 'divider', 'social']);
    expect(col1[1]).toMatchObject({ type: 'spacer', height: 16 });
    expect(col1[2]).toMatchObject({ type: 'button', label: 'Read the report', url: 'https://www.acme.example/read', style: { background: '#0B2545', color: '#FFFFFF', radius: 6 } });
    expect(col1[3]).toMatchObject({ type: 'divider', style: { color: '#CBD5E1', thickness: 2 } });
    expect(col1[4]).toMatchObject({
      type: 'social',
      links: [
        { network: 'linkedin', url: 'https://www.linkedin.com/company/acme', label: 'LinkedIn' },
        { network: 'x', url: 'https://x.com/acmebank', label: 'X' },
      ],
    });
    expect(warnings.some((w) => w.includes('mj-raw'))).toBe(true);

    // Imported module compiles cleanly through renderEmail
    const doc: Doc = { channel: 'email', lang: 'en-US', settings: { title: 'T', subject: 'S', preheader: 'P' }, tracking: {}, modules: [instantiate(def, 1)] };
    const { html } = renderEmail(doc, { brand, library, resolveAsset: (s) => s });
    expect(html).toContain('Market Update');
    expect(html).toContain('Read the report');
  });

  it('parses raw HTML emails with multi-column tables, CTA buttons, images, spacers, dividers, social rows, and strips scripts', () => {
    const rawHtml = `
      <!DOCTYPE html>
      <html>
      <head><style>.x{color:red}</style><script>alert(1)</script></head>
      <body>
        <table width="600" bgcolor="#FFFFFF" style="background-color:#ffffff;padding:24px 16px">
          <tr>
            <td width="50%">
              <a href="https://www.acme.example/home"><img src="https://cdn.acme.example/a.png" alt="Logo" width="240" height="80"></a>
            </td>
            <td width="50%">
              <h1 style="color:#0b2545;font-size:24px">Welcome aboard</h1>
              <p style="color:#333">Start exploring <em>your</em> account.</p>
              <table><tr><td height="20" style="height:20px;font-size:1px">&nbsp;</td></tr></table>
              <p><a href="https://www.acme.example/start" style="background-color:#0b2545;color:#fff;padding:12px 24px;border-radius:6px">Get started</a></p>
              <hr style="border-top:2px solid #cbd5e1">
              <nav>
                <a href="https://www.linkedin.com/company/acme">LinkedIn</a>
                <a href="https://github.com/acme">GitHub</a>
              </nav>
            </td>
          </tr>
        </table>
      </body>
      </html>
    `;
    const result1 = importHtmlModule({ html: rawHtml, key: 'Raw Hero!!', name: 'Raw Hero' });
    const result2 = importHtmlModule({ html: rawHtml, key: 'Raw Hero!!', name: 'Raw Hero' });
    expect(result1).toEqual(result2); // 100% deterministic

    const { def, warnings } = result1;
    expect(() => ModuleDef.parse(def)).not.toThrow();
    expect(def.key).toBe('raw_hero');
    expect(warnings).toContain('The module key "Raw Hero!!" became "raw_hero".');
    expect(warnings.some((w) => w.includes('<script>'))).toBe(true);
    expect(def.rows[0]!.columns).toHaveLength(2);
    expect(def.rows[0]!.columns[0]!.elements[0]).toMatchObject({ type: 'image', src: 'https://cdn.acme.example/a.png', url: 'https://www.acme.example/home' });
    expect(def.rows[0]!.columns[1]!.elements.map((e) => e.type)).toEqual(['text', 'text', 'spacer', 'button', 'divider', 'social']);
    expect(def.rows[0]!.columns[1]!.elements[3]).toMatchObject({ type: 'button', label: 'Get started', url: 'https://www.acme.example/start', style: { background: '#0B2545', color: '#FFFFFF', radius: 6 } });
  });

  it('always produces a valid ModuleDef even for empty input', () => {
    const { def, warnings } = importHtmlModule({ html: '<div></div>', key: 'empty_mod', name: 'Empty' });
    expect(() => ModuleDef.parse(def)).not.toThrow();
    expect(def.rows[0]!.columns[0]!.elements).toHaveLength(1);
    expect(warnings).toEqual(['Nothing here could be imported, so the module holds a placeholder.']);
  });

  it('reads any markup in time that grows only with its length', () => {
    const max = IMPORT_LIMITS.chars, fill = (s: string) => s.repeat(Math.floor(max / s.length));
    const hostile: Record<string, string> = {
      'one endless tag': `<a${' '.repeat(max - 2)}`,
      'spaces before every attribute': `<a ${fill(`b${' '.repeat(50)}`).slice(3)}`,
      'endless tags': fill('<a '),
      'endless names': fill('<a:b:c'),
      'one endless name': `<${'a'.repeat(max - 1)}`,
      'endless comments': fill('<!--'),
      'endless doctypes': fill('<!DOCTYPE '),
      'endless scripts': fill('<script>'),
      'endless script tags': fill('<script '),
      'endless styles': fill('<style>'),
      'open quotes': fill(`<a b='`),
      'unmatched ends': fill('</i>'),
      'entities that never end': fill('&#x1'),
      'line breaks between words': `a${'<br>'.repeat(9_990)}b`,
      'spaces between words': `<p>a${' '.repeat(max - 10)}b</p>`,
      'a deep tree of links': `${'<div>'.repeat(90)}${'<a href="https://x.com/a">x</a>'.repeat(4_000)}${'w '.repeat(150_000)}`,
      'a deep tree of tables': `${'<table><tr><td>'.repeat(30)}${'<b>w</b> '.repeat(6_000)}`,
      'lists inside lists': `${'<ul><li>'.repeat(45)}${'<b> </b><i>x</i>'.repeat(4_000)}`,
      'columns': `<mj-section>${'<mj-column><mj-text>x</mj-text></mj-column>'.repeat(6_000)}</mj-section>`,
    };
    const slow: Record<string, number> = {};
    for (const [what, html] of Object.entries(hostile)) {
      expect(html.length, what).toBeLessThanOrEqual(max);
      const at = process.cpuUsage();
      try { importHtmlModule({ html, key: 'k', name: 'n' }); } catch (e) { expect(e, what).toBeInstanceOf(CompileError); }
      // Processor time, so a busy computer can't fail this. Each takes under a second; the fault it guards against took over 25.
      const { user, system } = process.cpuUsage(at), ms = (user + system) / 1_000;
      if (ms > 8_000) slow[what] = Math.round(ms);
    }
    expect(slow).toEqual({});
  });

  it('refuses markup past its limits with a reason', () => {
    const run = (html: string) => () => importHtmlModule({ html, key: 'k', name: 'n' });
    expect(run('x'.repeat(IMPORT_LIMITS.chars + 1))).toThrow('500,001 characters; the limit is 500,000');
    expect(run('<div>'.repeat(IMPORT_LIMITS.depth))).toThrow('nested more than 100 levels deep');
    expect(run('<p>x</p>'.repeat(IMPORT_LIMITS.nodes / 2 + 1))).toThrow('too much HTML');
    expect(run('<div>'.repeat(IMPORT_LIMITS.depth - 1))).not.toThrow();
  });

  it('reads what people really paste: open lists, stray brackets, quotes with angle brackets, sizes that make no sense', () => {
    const { def, warnings } = importHtmlModule({ key: 'k', name: 'n', html: `<ul>${'<li>Item'.repeat(150)}</ul><p>Rates < 5% & falling &#8212; <b>now</b></p><img src="https://a.example/1.png" alt="Rates > 5%" width="99999999999999999999" height=0><IMG SRC=https://a.example/2.png ALT=Two>` });
    const [list, copy, one, two] = def.rows[0]!.columns[0]!.elements;
    expect(list).toMatchObject({ type: 'text', content: [{ type: 'list' }] });
    expect(list!.type === 'text' && list!.content[0]!.type === 'list' && list!.content[0]!.items).toHaveLength(150);
    expect(elementText(copy!)).toBe('Rates < 5% & falling — now');
    expect(one).toMatchObject({ alt: 'Rates > 5%', width: 4000, height: 1 });
    expect(two).toMatchObject({ src: 'https://a.example/2.png', alt: 'Two' });
    expect(warnings).toEqual([]);
  });

  it('names each thing it leaves out, once', () => {
    const { warnings } = importHtmlModule({ key: 'k', name: 'n', html: `
      <!--[if mso]><v:rect>shape</v:rect><![endif]--><h1>Before</h1>
      <table background="https://a.example/bg.png"><tr><td><p>One <img src="https://a.example/in.png"></p></td><td><p>Two</p><video src="v.mp4"></video><video src="w.mp4"></video></td></tr></table>
      <a href="https://a.example/after">After</a><script>x()</script><p>cut <b class="x` });
    expect(warnings).toEqual([
      'Left out code meant only for Outlook. Galley writes its own.',
      'Left out a <script>. Modules can’t run code.',
      'The markup stops in the middle of a tag or a comment. Everything after that point was left out.',
      'Left out <video>. Modules don’t support it. (2 times)',
      'Left out this text: Before',
      'Left out this text: After',
      'Left out this text: cut',
      'Left out this picture: https://a.example/in.png',
      'Left out this link: https://a.example/after',
      'Left out this background picture: https://a.example/bg.png',
    ]);
  });

  it('numbers a new version’s parts after the ones already in use', () => {
    const { def } = importHtmlModule({ html: '<h1>A</h1><p>B</p>', key: 'k', name: 'n' }), next = renumber(def, lastElementId(def));
    expect(next.rows[0]!.columns[0]!.elements.map((e) => e.id)).toEqual([3, 4]);
    expect(lastElementId(def)).toBe(2);
  });
});
