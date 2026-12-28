import { describe, expect, it } from 'vitest';
import { contentHash, enumerateVariants, resolveVariant, findElement, elementText } from '@galley/ast';
import { applyOps, authorize, contrast, evaluateVoice, GalleyError, type Actor, type Op } from '../src/index.js';
import { brand, ctx, makeDoc, set } from './fixtures.js';

const run = (...ops: Op[]) => applyOps(makeDoc(), ops, ctx);
const upd = (elementId: number, patch: object, moduleId = 1): Op => ({ op: 'update_element', moduleId, elementId, patch });
const rules = (r: ReturnType<typeof run>) => r.declined.map((d) => `${d.code}/${d.rule}`);

describe('guardrails', () => {
  it('declines the off-palette color but applies the rest of the same write', () => {
    const r = run(upd(2, { label: 'Talk to us today', style: { background: '#FF00AA' } }));
    expect(rules(r)).toEqual(['GUARDRAIL_VIOLATION/off-palette']);
    expect(findElement(r.doc.modules[0]!, 2)).toMatchObject({ label: 'Talk to us today', style: { background: '#0B2545' } });
  });
  it.each([
    ['max-chars', upd(1, { content: [{ type: 'paragraph', runs: [{ text: 'x'.repeat(41) }] }] })],
    ['prohibited-term', upd(2, { label: 'Guaranteed  returns' })],
    ['link-domain', upd(2, { url: 'https://evil.example/x' })],
    ['link-domain', upd(2, { url: 'https://notacme.example/x' })],
    ['url-insecure', upd(2, { url: 'http://www.acme.example' })],
    ['url-host-token', upd(2, { url: 'https://{{x}}.acme.example/' })],
    ['font-size', upd(1, { style: { fontSize: 29 } })],
    ['alt-required', upd(3, { alt: ' ' })],
    ['alt-required', upd(3, { decorative: true })],
    ['not-hideable', upd(2, { visible: false })],
    ['tracking-unknown', upd(2, { tracking: { utm_source: 'x' } })],
    ['variable-option', upd(4, { variables: { rate: 'medium' } })],
    ['field-not-editable', upd(1, { label: 'x' })],
    ['tracking-value', { op: 'set_tracking', values: { utm_campaign: 'Not Valid' } }],
    ['tracking-required', { op: 'set_tracking', values: { utm_campaign: '' } }],
    ['max-chars', { op: 'update_settings', subject: 'x'.repeat(51) }],
    ['off-palette', { op: 'update_module_style', moduleId: 1, background: '#123456' }],
  ] as [string, Op][])('%s', (rule, op) => {
    const r = run(op);
    expect(rules(r)).toEqual([`GUARDRAIL_VIOLATION/${rule}`]);
    expect(contentHash(r.doc)).toBe(contentHash(makeDoc()));
  });
  it('separates locked content from guardrails', () => {
    expect(rules(run(upd(1, { content: [] }, 2)))).toEqual(['LOCKED_CONTENT/locked']);
    expect(rules(run(upd(4, { variables: { fine: 'y' } })))).toEqual(['LOCKED_CONTENT/locked']);
    expect(rules(run({ op: 'delete_module', moduleId: 2 }))).toEqual(['LOCKED_CONTENT/locked']);
    expect(rules(run({ op: 'reorder', order: [2, 1] }))).toEqual(['LOCKED_CONTENT/locked']);
  });
  it('adds new modules above a fixed footer and refuses to add the footer itself', () => {
    expect(run({ op: 'add_module', key: 'hero' }).doc.modules.map((m) => m.key)).toEqual(['hero', 'hero', 'footer']);
    expect(() => run({ op: 'add_module', key: 'footer' })).toThrow(/fixed header or footer/);
  });
  it('rejects a disabled settings field as a whole call', () => expect(() => run({ op: 'update_settings', title: 'x', subject: 'ok' })).toThrow(expect.objectContaining({ code: 'FIELD_NOT_ENABLED', status: 422 })));
});

describe('segments', () => {
  const apply: Op = { op: 'apply_segment_set', moduleId: 1, set, segments: [{ segment: 'High Net Worth', elements: [{ id: 1, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Private advice' }] }] } }, { id: 2, patch: { style: { background: '#FF00AA' } } }] }] };
  it('applies guardrails to every segment and resolves each version', () => {
    const r = run(apply);
    expect(r.declined[0]).toMatchObject({ rule: 'off-palette', path: 'modules.1.segments.hnw.elements.2.style.background' });
    const text = enumerateVariants(r.doc).map((v) => [v.label, elementText(findElement(resolveVariant(r.doc, v).modules[0]!, 1)!)]);
    expect(text).toEqual([['High Net Worth', 'Private advice'], ['Standard', 'Plan ahead']]);
  });
  it('gives a duplicated module its own dynamic id', () => {
    const r = run(apply, { op: 'duplicate_module', moduleId: 1 });
    expect(new Set(r.doc.modules.flatMap((m) => m.dynamic?.id ?? [])).size).toBe(2);
  });
});

describe('access', () => {
  const actor = (o: Partial<Actor>): Actor => ({ tenantId: 't', userId: 'u', name: 'U', role: 'marketer', libraryIds: [], via: 'session', scopes: [], ...o });
  const code = (f: () => void) => { try { f(); return 'ok'; } catch (e) { return (e as GalleyError).code; } };
  it('checks scope before permission, and needs both', () => {
    expect(code(() => authorize(actor({ via: 'agent', role: 'viewer' }), 'email.edit', 'emails:write'))).toBe('INSUFFICIENT_SCOPE');
    expect(code(() => authorize(actor({ via: 'agent', role: 'viewer', scopes: ['emails:write'] }), 'email.edit', 'emails:write'))).toBe('PERMISSION_DENIED');
    expect(code(() => authorize(actor({ via: 'agent', scopes: ['emails:write'] }), 'email.edit', 'emails:write'))).toBe('ok');
  });
  it('never lets an agent approve or deploy, even as a super admin', () => {
    for (const p of ['review.decide', 'review.request', 'email.deploy'] as const) expect(code(() => authorize(actor({ via: 'agent', role: 'super_admin', scopes: ['emails:write'] }), p, 'emails:write'))).toBe('INSUFFICIENT_SCOPE');
  });
});
describe('naming and moving modules', () => {
  const ids = (r: ReturnType<typeof run>) => r.doc.modules.map((m) => m.id);
  it('a new module can take a chosen unused id', () => {
    expect(ids(run({ op: 'add_module', key: 'hero', moduleId: 9, beforeModuleId: 1 }))).toEqual([9, 1, 2]);
    for (const moduleId of [1, 5000]) expect(() => run({ op: 'add_module', key: 'hero', moduleId })).toThrow(GalleyError);
  });
  it('moves one module, and never past a header or footer', () => {
    const two: Op = { op: 'add_module', key: 'hero' };
    expect(ids(run(two))).toEqual([1, 3, 2]); expect(ids(run(two, { op: 'move_module', moduleId: 3, beforeModuleId: 1 }))).toEqual([3, 1, 2]); expect(ids(run(two, { op: 'move_module', moduleId: 1 }))).toEqual([3, 1, 2]);
    expect(rules(run({ op: 'move_module', moduleId: 2, beforeModuleId: 1 }))).toEqual(['LOCKED_CONTENT/locked']); expect(() => run({ op: 'move_module', moduleId: 1, beforeModuleId: 8 })).toThrow(GalleyError);
  });
});
it('contrast matches WCAG reference values', () => { expect(contrast('#000', '#fff')).toBeCloseTo(21, 5); expect(contrast('#767676', '#ffffff')).toBeGreaterThan(4.5); expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5); });
it('voice notes', () => expect(evaluateVoice('WOWEE!! We utilize it!', brand).map((n) => n.rule).sort()).toEqual(['voice-caps', 'voice-exclamation', 'voice-preferred-term']));
