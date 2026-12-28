import { h, p, type BrandBook, type Doc, type LibraryConfig, type ModuleDef, type SegmentSet } from '@galley/ast';
import type { PolicyContext } from '../src/index.js';

export const brand: BrandBook = {
  name: 'Test', palette: [{ name: 'Navy', hex: '#0B2545' }, { name: 'White', hex: '#FFFFFF' }, { name: 'Gold', hex: '#C9A227' }], fonts: { heading: 'Georgia, serif', body: 'Arial, sans-serif' }, spacing: [8, 16], logos: [],
  disclaimers: [{ key: 'risk', text: 'Investing involves risk.', required: true }], prohibited: [{ term: 'guaranteed returns', reason: 'Not permitted by FINRA 2210.', suggestion: 'potential returns' }], allowedDomains: ['acme.example'],
  voice: { description: 'Calm', maxExclamations: 1, maxSentenceWords: 25, avoidAllCaps: true, preferred: [{ avoid: 'utilize', use: 'use' }] },
  variations: [{ key: 'dark', name: 'Dark', background: '#0B2545', text: '#FFFFFF', accent: '#C9A227', accentText: '#0B2545' }],
};
export const library: LibraryConfig = {
  settings: { subject: { enabled: true, maxChars: 50 }, preheader: { enabled: true, maxChars: 90 }, title: { enabled: false, maxChars: 60 } }, languages: ['en-US', 'de-DE'], tags: [], variationsMode: 'individual',
  tracking: { enabled: true, params: [{ key: 'utm_campaign', required: true, level: 'campaign', pattern: '[a-z0-9-]+' }, { key: 'utm_content', required: false, level: 'link' }] },
  segmentSetsEnabled: true, fixedFooter: 'footer', qa: {}, approvalChain: [{ key: 'legal', name: 'Legal', role: 'legal_reviewer', dueDays: 2 }],
};
const el = { visible: true };
export const modules: ModuleDef[] = [
  { key: 'hero', name: 'Hero', category: 'opening', rationale: 'Opens the email', role: 'content', channels: ['email'], version: 1, updatePolicy: 'optional', style: { background: '#FFFFFF' }, backgrounds: ['#FFFFFF', '#0B2545'], variations: ['dark'], rows: [{ columns: [{ width: 100, elements: [
    { ...el, id: 1, type: 'text', name: 'Headline', content: [h(1, 'Plan ahead')], style: { color: '#0B2545', fontSize: 28 }, guardrails: { maxChars: 40, colors: ['#0B2545'], fontSizes: [28, 32] } },
    { ...el, id: 2, type: 'button', name: 'Main button', label: 'Book a review', url: 'https://www.acme.example/review', style: { background: '#0B2545', color: '#FFFFFF' }, guardrails: { maxChars: 24, backgrounds: ['#0B2545'] } },
    { ...el, id: 3, type: 'image', name: 'Photo', src: 'https://cdn.acme.example/a.png', alt: 'Advisor meeting a client', width: 600, height: 300, style: {}, guardrails: { requireAlt: true, hideable: true } },
    { ...el, id: 4, type: 'custom', name: 'Rate', html: '<p>{{rate}}</p>', variables: [{ key: 'rate', label: 'Rate', type: 'select', value: 'low', options: ['low', 'high'], editable: true }, { key: 'fine', label: 'Fine print', type: 'text', value: 'x', editable: false }], guardrails: {} },
  ] }] }] },
  { key: 'footer', name: 'Footer', category: 'legal', rationale: 'Legal', role: 'footer', channels: ['email'], version: 1, updatePolicy: 'mandatory', style: {}, variations: [], rows: [{ columns: [{ width: 100, elements: [
    { ...el, id: 1, type: 'text', name: 'Disclaimer', content: [p('Investing involves risk.')], style: { color: '#0B2545' }, guardrails: { locked: true } },
  ] }] }] },
];
export const ctx: PolicyContext = { brand, library, modules };
export const makeDoc = (): Doc => ({ channel: 'email', lang: 'en-US', settings: { title: 'T', subject: 'Plan ahead', preheader: 'A short review' }, tracking: { utm_campaign: 'spring' }, modules: modules.map((m, i) => { const { category: _c, rationale: _r, channels: _ch, updatePolicy: _u, variations: _v, ...x } = structuredClone(m); return { ...x, id: i + 1 }; }) });
export const set: SegmentSet = { id: 'wealth', name: 'Wealth', locked: true, segments: [
  { id: 'hnw', name: 'High Net Worth', condition: { match: 'all', predicates: [{ attribute: 'assets', op: 'gte', value: 1000000 }] } },
  { id: 'std', name: 'Standard', condition: null },
] };
