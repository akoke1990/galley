import { describe, expect, it } from 'vitest';
import { elementsOf, findElement, h, p, type Element, type ModuleDef, type ModuleInstance } from '@galley/ast';
import { migrateModuleInstance } from '../src/index.js';
import { ctx, set } from './fixtures.js';

describe('migrateModuleInstance', () => {
  it('takes the new layout and style, moves copy with its named slot, and remaps audience copy', () => {
    const v1Instance: ModuleInstance = {
      id: 2,
      key: 'hero',
      version: 1,
      name: 'Hero v1',
      role: 'content',
      backgrounds: ['#FFFFFF'],
      variation: 'dark',
      style: { background: '#FFFFFF', paddingY: 16 },
      rows: [{
        columns: [{
          width: 100,
          elements: [
            { id: 1, type: 'text', name: 'Headline', content: [h(1, 'Custom Spring Headline')], style: { color: '#0B2545', fontSize: 28 }, visible: true, guardrails: {} },
            { id: 2, type: 'text', name: 'Body', content: [p('Marketer edited body copy.')], style: { color: '#0B2545' }, visible: true, guardrails: {} },
            { id: 3, type: 'button', name: 'Old CTA Name', label: 'Reserve your seat', url: 'https://www.acme.example/reserve', style: { background: '#0B2545', color: '#FFFFFF' }, visible: true, guardrails: {} },
            { id: 4, type: 'divider', name: 'Legacy Divider', style: { color: '#CBD5E1', thickness: 1 }, visible: true, guardrails: {} },
            { id: 5, type: 'text', name: 'Legal Note', content: [p('Old marketer text')], style: {}, visible: true, guardrails: {} },
          ],
        }],
      }],
      dynamic: {
        id: 'dyn_2_wealth',
        set,
        versions: [
          {
            segmentId: 'hnw',
            hidden: false,
            overrides: {
              '1': { content: [h(1, 'Private Wealth Spring')] },
              '3': { label: 'Speak with private banker' },
              '4': { visible: false },
              '5': { content: [p('Segment legal override')] },
            },
          },
          { segmentId: 'std', hidden: false, overrides: {} },
        ],
      },
    };

    const v2Def: ModuleDef = {
      key: 'hero',
      name: 'Hero v2',
      category: 'opening',
      rationale: 'Updated hero with eyebrow and spacer',
      role: 'content',
      channels: ['email'],
      version: 2,
      updatePolicy: 'optional',
      style: { background: '#F8FAFC', paddingY: 32, borderRadius: 12 },
      backgrounds: ['#FFFFFF', '#F8FAFC', '#0B2545'],
      variations: ['dark'],
      rows: [{
        columns: [{
          width: 100,
          elements: [
            // Newly inserted text BEFORE Headline — must NOT steal Headline's copy!
            { id: 10, type: 'text', name: 'Eyebrow', content: [p('Default eyebrow')], style: { fontSize: 12 }, visible: true, guardrails: {} },
            // Renumbered Headline (matched by name+type -> old id 1)
            { id: 11, type: 'text', name: 'Headline', content: [h(1, 'Template headline')], style: { fontSize: 32 }, visible: true, guardrails: {} },
            // New spacer
            { id: 12, type: 'spacer', name: 'Gap', height: 16, visible: true, guardrails: {} },
            // Renumbered Body (matched by name+type -> old id 2)
            { id: 13, type: 'text', name: 'Body', content: [p('Template body')], style: { fontSize: 16 }, visible: true, guardrails: {} },
            // A button under another name: it may do something else, so the old label and link stay behind
            { id: 14, type: 'button', name: 'Primary CTA', label: 'Default CTA', url: 'https://www.acme.example/', style: { background: '#0B2545', color: '#FFFFFF', radius: 8 }, visible: true, guardrails: {} },
            // Legal Note is now LOCKED in v2 (matched by name+type -> old id 5, template default must win!)
            { id: 15, type: 'text', name: 'Legal Note', content: [p('New mandatory legal text v2')], style: {}, visible: true, guardrails: { locked: true } },
          ],
        }],
      }],
    };

    const { upgraded, diff, declined } = migrateModuleInstance(v1Instance, v2Def, ctx);

    // Module-level metadata upgraded
    expect(upgraded.id).toBe(2);
    expect(upgraded.version).toBe(2);
    expect(upgraded.name).toBe('Hero v2');
    expect(upgraded.style).toEqual({ background: '#F8FAFC', paddingY: 32, borderRadius: 12 });
    expect(upgraded.backgrounds).toEqual(['#FFFFFF', '#F8FAFC', '#0B2545']);
    expect(upgraded.variation).toBe('dark');

    // Eyebrow & Gap are added with defaults
    expect(findElement(upgraded, 10)).toMatchObject({ content: [p('Default eyebrow')] });
    expect(findElement(upgraded, 12)).toMatchObject({ type: 'spacer', height: 16 });

    // Headline & Body preserved by (name, type), taking v2 style
    expect(findElement(upgraded, 11)).toMatchObject({ content: [h(1, 'Custom Spring Headline')], style: { fontSize: 32 } });
    expect(findElement(upgraded, 13)).toMatchObject({ content: [p('Marketer edited body copy.')], style: { fontSize: 16 } });

    // Never matched by position
    expect(findElement(upgraded, 14)).toMatchObject({ label: 'Default CTA', url: 'https://www.acme.example/', style: { radius: 8 } });

    // Locked element keeps v2 default
    expect(findElement(upgraded, 15)).toMatchObject({ content: [p('New mandatory legal text v2')] });

    // Audience copy follows its slot (1 -> 11). A slot that is gone (3, 4) or locked (5) takes its copy with it, and says so.
    expect(upgraded.dynamic?.versions.find((v) => v.segmentId === 'hnw')?.overrides).toEqual({ 11: { content: [h(1, 'Private Wealth Spring')] } });

    // Diff summary
    expect(diff.fromVersion).toBe(1);
    expect(diff.toVersion).toBe(2);
    expect(diff.preserved).toEqual(['Headline', 'Body']);
    expect(diff.added).toEqual(['Eyebrow', 'Gap', 'Primary CTA']);
    expect(diff.removed).toEqual(['Old CTA Name', 'Legacy Divider']);
    expect(diff.warnings).toEqual(['Old CTA Name is gone, and so is its copy for High Net Worth.', 'Legacy Divider is gone, and so is its copy for High Net Worth.', 'Colors, sizes and spacing now follow v2.']);
    expect(declined.map((d) => [d.rule, d.message, d.attempted])).toEqual([
      ['locked', 'Legal Note is locked in v2, so it has the approved wording now.', 'Old marketer text'],
      ['locked', 'Legal Note for High Net Worth is locked in v2, so it has the approved wording now.', 'Segment legal override'],
    ]);
  });

  it('refuses copy over the new limit, variables that are gone and styles the module lost, and keeps the rest', () => {
    const v1: ModuleInstance = {
      id: 5,
      key: 'rich',
      version: 1,
      name: 'Rich v1',
      role: 'content',
      variation: 'sunset',
      style: {},
      rows: [{
        columns: [{
          width: 100,
          elements: [
            { id: 1, type: 'callout', name: 'Metric', eyebrow: 'Q1', metric: '42%', body: 'Faster onboarding', style: {}, visible: true, guardrails: {} },
            { id: 2, type: 'custom', name: 'Widget', html: '<div>{{a}}{{b}}</div>', variables: [{ key: 'a', label: 'A', type: 'text', value: 'kept', editable: true }, { key: 'b', label: 'B', type: 'text', value: 'gone', editable: true }], visible: true, guardrails: {} },
          ],
        }],
      }],
    };
    const v2: ModuleDef = {
      key: 'rich',
      name: 'Rich v2',
      category: 'content',
      rationale: 'Updated rich block',
      role: 'content',
      channels: ['email'],
      version: 3,
      updatePolicy: 'mandatory',
      style: {},
      variations: ['dark'],
      rows: [{
        columns: [{
          width: 100,
          elements: [
            { id: 21, type: 'callout', name: 'Metric', eyebrow: 'Default', metric: '0%', body: 'Default', style: { accentColor: '#C9A227' }, visible: true, guardrails: { maxChars: 10 } },
            { id: 22, type: 'custom', name: 'Widget', html: '<section>{{a}}</section>', variables: [{ key: 'a', label: 'A', type: 'text', value: 'default', editable: true }], visible: true, guardrails: {} },
          ],
        }],
      }],
    };

    const { upgraded, declined } = migrateModuleInstance(v1, v2, ctx);
    expect(upgraded.variation).toBeUndefined();
    // The metric and the sentence that explains it stay together: one is too long, so both follow the new version.
    expect(findElement(upgraded, 21)).toMatchObject({ eyebrow: 'Default', metric: '0%', body: 'Default', style: { accentColor: '#C9A227' } });
    expect(findElement(upgraded, 22)).toMatchObject({ html: '<section>{{a}}</section>', variables: [{ key: 'a', value: 'kept' }] });
    expect(declined.map((d) => d.rule).sort()).toEqual(['max-chars', 'variable-unknown', 'variation']);
  });

  const slot = (id: number, more: object, name?: string) => ({ id, visible: true, style: {}, guardrails: {}, ...(name ? { name } : {}), ...more }) as Element;
  const was = (...elements: Element[]): ModuleInstance => ({ id: 3, key: 'k', version: 1, name: 'K', role: 'content', style: {}, rows: [{ columns: [{ width: 100, elements }] }] });
  const now = (...elements: Element[]): ModuleDef => ({ key: 'k', version: 2, name: 'K', category: 'c', rationale: 'r', role: 'content', channels: ['email'], updatePolicy: 'optional', style: {}, variations: [], rows: [{ columns: [{ width: 100, elements }] }] });
  const run = (a: Element[], b: Element[]) => { const r = migrateModuleInstance(was(...a), now(...b), ctx); return { ...r, slots: elementsOf(r.upgraded) as unknown as Record<string, unknown>[] }; };
  const text = (copy: string) => ({ type: 'text', content: [p(copy)] });

  it('pairs slots by number and name, or by a name only one slot has', () => {
    // Two slots share a name, so only the number can tell them apart.
    expect(run([slot(1, text('one'), 'Text'), slot(2, text('two'), 'Text')], [slot(2, text('b'), 'Text'), slot(1, text('a'), 'Text')]).slots.map((e) => (e.content as { runs: { text: string }[] }[])[0]!.runs[0]!.text)).toEqual(['two', 'one']);
    // Renumbered, and still not telling: neither is guessed.
    expect(run([slot(1, text('one'), 'Text'), slot(2, text('two'), 'Text')], [slot(8, text('a'), 'Text'), slot(9, text('b'), 'Text')]).diff).toMatchObject({ preserved: [], added: ['Text', 'Text'], removed: ['Text', 'Text'] });
    // Without names, only the number counts.
    expect(run([slot(1, text('mine'))], [slot(1, text('a')), slot(2, text('b'))]).diff).toMatchObject({ preserved: ['Text'], added: ['Text'], removed: [] });
    // The same number and name on another kind of slot is another slot.
    expect(run([slot(1, text('mine'), 'Main')], [slot(1, { type: 'spacer', height: 16 }, 'Main')]).diff).toMatchObject({ preserved: [], added: ['Main'], removed: ['Main'] });
  });

  it('never leaves half of what belongs together', () => {
    const link = (label: string, url: string, more: object = {}) => ({ type: 'button', label, url, ...more }), site = 'https://www.acme.example';
    const button = run([slot(1, link('Read my report', 'https://old.example/report'), 'Action')], [slot(1, link('Book a call', `${site}/call`), 'Action')]);
    expect(button.slots[0]).toMatchObject({ label: 'Book a call', url: `${site}/call` });
    expect(button.declined).toEqual([expect.objectContaining({ rule: 'link-domain', attempted: 'Read my report' })]);
    const photo = (src: string, alt: string, width: number, height: number) => ({ type: 'image', src, alt, width, height });
    expect(run([slot(1, photo('https://old.example/a.png', 'My picture', 10, 20), 'Photo')], [slot(1, photo(`${site}/b.png`, 'New picture', 600, 300), 'Photo')]).slots[0]).toMatchObject(photo(`${site}/b.png`, 'New picture', 600, 300));
    // The same picture with my own description keeps the new version's size.
    expect(run([slot(1, photo(`${site}/b.png`, 'My words', 10, 20), 'Photo')], [slot(1, photo(`${site}/b.png`, 'New picture', 600, 300), 'Photo')]).slots[0]).toMatchObject(photo(`${site}/b.png`, 'My words', 600, 300));
    // Tracking and visibility stand on their own.
    const kept = run([slot(1, link('Read my report', `${site}/report`, { tracking: { nonsense: 'x' }, visible: false }), 'Action')], [slot(1, link('Book a call', `${site}/call`), 'Action')]);
    expect(kept.slots[0]).toMatchObject({ label: 'Read my report', url: `${site}/report`, visible: true });
    expect(kept.declined.map((d) => d.rule).sort()).toEqual(['not-hideable', 'tracking-unknown']);
  });

  it('does not report wording that was locked all along', () => {
    const locked = { guardrails: { locked: true } };
    const r = run([slot(1, { ...text('Old terms'), ...locked }, 'Terms')], [slot(1, { ...text('New terms'), ...locked }, 'Terms')]);
    expect(r.declined).toEqual([]);
    expect(r.slots[0]).toMatchObject({ content: [p('New terms')] });
  });
});
