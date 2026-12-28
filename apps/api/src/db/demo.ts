import { BrandBook, LibraryConfig, ModuleDef, h, p, type Condition, type RichBlock } from '@galley/ast';
import type { Role } from '@galley/governance';
import type { z } from 'zod';

/** The demo tenant. Everything here is invented. */
export const PASSWORD = 'galley-demo';
export const USERS: { key: string; email: string; name: string; role: Role; library?: string }[] = [
  { key: 'admin', email: 'admin@acme.example', name: 'Robin Okafor', role: 'super_admin' },
  { key: 'brand', email: 'brand@acme.example', name: 'Ines Valverde', role: 'brand_admin' },
  { key: 'marketer', email: 'marketer@acme.example', name: 'Sam Whitlock', role: 'marketer' },
  { key: 'retail', email: 'retail@acme.example', name: 'Dana Kowalczyk', role: 'marketer', library: 'retail_banking' },
  { key: 'lead', email: 'lead@acme.example', name: 'Theo Marchetti', role: 'marketing_lead' },
  { key: 'reviewer', email: 'reviewer@acme.example', name: 'Mina Farouk', role: 'brand_reviewer' },
  { key: 'legal', email: 'legal@acme.example', name: 'Jordan Pryce', role: 'legal_reviewer' },
  { key: 'viewer', email: 'viewer@acme.example', name: 'Alex Lindqvist', role: 'viewer' },
];
/** The sandbox directory's groups and what each one means here. The order matters: the first match wins. */
export const SSO_GROUPS: { group: string; role: Exclude<Role, 'super_admin'>; library?: string }[] = [
  { group: 'Brand team', role: 'brand_admin' }, { group: 'Marketing leads', role: 'marketing_lead' }, { group: 'Legal', role: 'legal_reviewer' }, { group: 'Brand reviewers', role: 'brand_reviewer' }, { group: 'Retail marketing', role: 'marketer', library: 'retail_banking' }, { group: 'Marketing', role: 'marketer' },
];
export const ART = [
  { key: 'logo-dark', name: 'Acme logo, dark', alt: 'Acme Global Financial' }, { key: 'logo-light', name: 'Acme logo, light', alt: 'Acme Global Financial' },
  { key: 'horizon', name: 'Path to the horizon', alt: 'A path crossing blue hills toward a flag at sunrise' }, { key: 'meeting', name: 'Advisor meeting', alt: 'An advisor and a client reviewing a plan at a table' },
  { key: 'mobile-deposit', name: 'Mobile check deposit', alt: 'A phone showing the Acme app beside a paper check' }, { key: 'home', name: 'House with trees', alt: 'A white house between two trees' },
  { key: 'advisor', name: 'Advisor portrait', alt: 'Portrait of an Acme advisor' },
];
export const INK = '#1B1F3B', COBALT = '#2B4ACB', SKY = '#DCE6FF', WHITE = '#FFFFFF', FOG = '#F3F5FA', CORAL = '#FF7A59', SLATE = '#4A5170';
const SITE = 'https://www.acme.example';
export const RISK = 'Investing involves risk, including possible loss of principal. Past performance does not guarantee future results.';
export const LENDER = 'Acme Bank, N.A. Member FDIC. Equal Housing Lender.';

const voice = { description: 'Calm, specific and plain. Say what the client can do next. Never predict results.', maxExclamations: 0, maxSentenceWords: 26, avoidAllCaps: true, preferred: [{ avoid: 'utilize', use: 'use' }, { avoid: 'leverage', use: 'use' }, { avoid: 'customers', use: 'clients' }] };
const prohibited = [
  { term: 'guaranteed returns', reason: 'Implies a promise of investment results.', suggestion: 'long-term planning' }, { term: 'risk-free', reason: 'No investment is free of risk.', suggestion: 'lower-risk' },
  { term: 'beat the market', reason: 'Promises performance.', suggestion: 'stay on plan' }, { term: 'no risk', reason: 'No investment is free of risk.' }, { term: 'act now', reason: 'Creates false urgency.', suggestion: 'when you are ready' },
];
export const brandBook = (logo: (k: string) => string, wealth: boolean): BrandBook => BrandBook.parse({
  name: wealth ? 'Acme Wealth Management' : 'Acme Retail Banking',
  palette: [{ name: 'Ink', hex: INK }, { name: 'Cobalt', hex: COBALT }, { name: 'Sky', hex: SKY }, { name: 'White', hex: WHITE }, { name: 'Fog', hex: FOG }, { name: 'Coral', hex: CORAL }, { name: 'Slate', hex: SLATE }],
  fonts: { heading: 'Georgia, "Times New Roman", serif', body: 'Arial, Helvetica, sans-serif' }, spacing: [8, 16, 20, 24, 28, 32, 48],
  logos: [{ name: 'Dark', src: logo('logo-dark'), width: 220, height: 44 }, { name: 'Light', src: logo('logo-light'), width: 220, height: 44 }],
  disclaimers: [wealth ? { key: 'investment risk', text: RISK, required: true } : { key: 'bank membership', text: LENDER, required: true }],
  prohibited, allowedDomains: ['acme.example'], voice,
  variations: [{ key: 'night', name: 'Night', background: INK, text: WHITE, accent: CORAL, accentText: INK }, { key: 'sky', name: 'Sky', background: SKY, text: INK, accent: COBALT, accentText: WHITE }],
});
const tracking = { enabled: true, params: [
  { key: 'utm_source', required: true, level: 'campaign' as const, default: 'galley' }, { key: 'utm_medium', required: true, level: 'campaign' as const, default: 'email', allowed: ['email', 'web'] },
  { key: 'utm_campaign', required: true, level: 'campaign' as const, pattern: '[a-z0-9-]{3,60}' }, { key: 'utm_content', required: false, level: 'link' as const, pattern: '[a-z0-9-]{2,60}' },
] };
const settings = { subject: { enabled: true, maxChars: 60 }, preheader: { enabled: true, maxChars: 100 }, title: { enabled: true, maxChars: 80 } };
export const LIBRARIES = [
  { key: 'wealth_management', name: 'Wealth Management', region: 'United States', config: LibraryConfig.parse({
    settings, languages: ['en-US', 'es-US', 'de-DE', 'fr-FR'], tags: ['planning', 'market-commentary', 'events', 'onboarding'], variationsMode: 'individual', tracking, segmentSetsEnabled: true, fixedHeader: 'header_brand', fixedFooter: 'footer_wealth', qa: {},
    approvalChain: [{ key: 'lead', name: 'Marketing lead', role: 'marketing_lead', dueDays: 1 }, { key: 'brand', name: 'Brand', role: 'brand_reviewer', dueDays: 2 }, { key: 'legal', name: 'Legal and compliance', role: 'legal_reviewer', dueDays: 3 }] }) },
  { key: 'retail_banking', name: 'Retail Banking', region: 'United States', config: LibraryConfig.parse({
    settings, languages: ['en-US', 'es-US'], tags: ['product', 'onboarding', 'service'], variationsMode: 'all', tracking, segmentSetsEnabled: true, fixedHeader: 'header_simple', fixedFooter: 'footer_retail', qa: { 'image-weight': 'block' },
    approvalChain: [{ key: 'brand', name: 'Brand', role: 'brand_reviewer', dueDays: 2 }, { key: 'legal', name: 'Legal and compliance', role: 'legal_reviewer', dueDays: 3 }] }) },
];
const need = (attribute: string, op: 'gte' | 'lt' | 'eq', value: string | number): Condition => ({ match: 'all', predicates: [{ attribute, op, value }] });
export const SEGMENTS: { key: string; name: string; condition: Condition }[] = [
  { key: 'hnw', name: 'High Net Worth', condition: need('investable_assets', 'gte', 1_000_000) },
  { key: 'affluent', name: 'Mass Affluent', condition: { match: 'all', predicates: [{ attribute: 'investable_assets', op: 'gte', value: 100_000 }, { attribute: 'investable_assets', op: 'lt', value: 1_000_000 }] } },
  { key: 'mortgage', name: 'Mortgage holders', condition: need('has_mortgage', 'eq', 'true') }, { key: 'checking', name: 'Checking only', condition: need('product_tier', 'eq', 'checking') },
];
export const SETS = [
  { name: 'Wealth Tiers', segments: ['hnw', 'affluent'], fallback: 'Standard', libraries: ['wealth_management'] },
  { name: 'Product Holdings', segments: ['mortgage', 'checking'], fallback: 'All other clients', libraries: ['retail_banking'] },
];

// ---------- Modules ----------
type In = z.input<typeof ModuleDef>;
type El = In['rows'][number]['columns'][number]['elements'][number];
const head = { colors: [INK, COBALT, WHITE], fontSizes: [24, 28, 32, 36] }, body = { colors: [INK, SLATE, WHITE], fontSizes: [16, 18] };
const text = (id: number, name: string, content: RichBlock[], maxChars: number, x: { size?: number; color?: string; align?: 'left' | 'center'; g?: object } = {}): El => ({ id, type: 'text', name, content, style: { color: x.color ?? INK, fontSize: x.size ?? 16, lineHeight: (x.size ?? 16) > 22 ? 1.25 : 1.55, align: x.align ?? 'left' }, guardrails: { maxChars, ...(x.g ?? ((x.size ?? 16) > 22 ? head : body)) } });
const button = (id: number, label: string, path: string, x: { align?: 'left' | 'center'; bg?: string; fg?: string; g?: object } = {}): El => ({ id, type: 'button', name: 'Button', label, url: `${SITE}${path}`, style: { background: x.bg ?? COBALT, color: x.fg ?? WHITE, fontSize: 16, radius: 6, align: x.align ?? 'left' }, guardrails: { maxChars: 32, backgrounds: [COBALT, INK, CORAL], colors: [WHITE, INK], ...x.g } });
const one = (...elements: El[]) => ({ columns: [{ width: 100, elements }] });
const LIGHT = [WHITE, FOG, SKY], both = ['email', 'landing_page'] as const;
export function modules(img: (k: string) => { src: string; bytes: number }): ModuleDef[] {
  const image = (id: number, key: string, width: number, height: number, x: { name?: string; g?: object; radius?: number } = {}): El => ({ id, type: 'image', name: x.name ?? 'Image', ...img(key), alt: ART.find((a) => a.key === key)!.alt, width, height, style: { align: 'left', ...(x.radius ? { radius: x.radius } : {}) }, guardrails: { requireAlt: true, ...x.g } });
  const link = (t: string, url: string): RichBlock => ({ type: 'paragraph', runs: [{ text: t, link: { url } }] });
  const legal = (id: number, t: string): El => text(id, 'Disclosure', [p(t)], 600, { size: 13, color: SLATE, g: { locked: true } });
  const footer = (key: string, name: string, t: string): In => ({ key, name, category: 'Legal', rationale: 'Mandatory legal text, postal address and unsubscribe link. Always last.', role: 'footer', channels: ['email'], version: 1, updatePolicy: 'mandatory', style: { background: FOG, paddingY: 28, paddingX: 32 }, rows: [one(legal(1, t),
    text(2, 'Address and links', [p('Acme Global Financial, 100 Example Plaza, Springfield, IL 62701'), { type: 'paragraph', runs: [{ text: 'Unsubscribe', link: { url: '{{system.unsubscribe}}' } }, { text: '  |  ' }, { text: 'Privacy notice', link: { url: `${SITE}/privacy` } }] }], 400, { size: 13, color: SLATE, g: { locked: true } }))] });
  const list: In[] = [
    { key: 'header_brand', name: 'Brand header', category: 'Header', rationale: 'Logo and browser link. Always first.', role: 'header', channels: ['email'], version: 1, updatePolicy: 'mandatory', style: { background: WHITE, paddingY: 20, paddingX: 32 }, rows: [{ columns: [
      { width: 62, elements: [{ ...image(1, 'logo-dark', 220, 44, { name: 'Logo' }), guardrails: { locked: true, requireAlt: true } } as El] },
      { width: 38, elements: [{ ...text(2, 'Browser link', [link('View in browser', '{{system.view_in_browser}}')], 40, { size: 13, color: SLATE }), style: { color: SLATE, fontSize: 13, align: 'right', lineHeight: 1.55 }, guardrails: { locked: true } } as El] }] }] },
    { key: 'header_simple', name: 'Logo header', category: 'Header', rationale: 'Logo only, for platforms without a browser link. Always first.', role: 'header', channels: ['email'], version: 1, updatePolicy: 'mandatory', style: { background: WHITE, paddingY: 20, paddingX: 32 }, rows: [one({ ...image(1, 'logo-dark', 220, 44, { name: 'Logo' }), guardrails: { locked: true, requireAlt: true } } as El)] },
    { key: 'hero_image', name: 'Hero with image', category: 'Opening', rationale: 'Opens a campaign that has one clear action and a supporting picture.', role: 'content', channels: [...both], version: 1, backgrounds: LIGHT, variations: ['night', 'sky'], style: { background: WHITE, paddingY: 32, paddingX: 32 }, rows: [one(
      image(1, 'horizon', 536, 268, { radius: 8 }), text(2, 'Headline', [h(1, 'A plan for what comes next')], 60, { size: 32 }), text(3, 'Introduction', [p('Meet with your advisor to review your goals and decide what to adjust.')], 260, { color: SLATE, size: 18 }), button(4, 'Book a planning review', '/planning-review'))] },
    { key: 'hero_statement', name: 'Statement hero', category: 'Opening', rationale: 'Opens with a strong text statement when no picture is needed.', role: 'content', channels: [...both], version: 1, backgrounds: [INK, COBALT], variations: ['night', 'sky'], style: { background: INK, paddingY: 48, paddingX: 32 }, rows: [one(
      text(1, 'Headline', [h(1, 'Three things to know this quarter')], 70, { size: 36, color: WHITE }), text(2, 'Introduction', [p('A short read from our investment strategy team.')], 220, { size: 18, color: WHITE }), button(3, 'Read the commentary', '/insights/quarterly', { bg: CORAL, fg: INK }))] },
    { key: 'letter', name: 'Personal letter', category: 'Copy', rationale: 'A greeting and two or three paragraphs from a named person.', role: 'content', channels: ['email'], version: 1, backgrounds: LIGHT, style: { background: WHITE, paddingY: 24, paddingX: 32 }, rows: [one(
      text(1, 'Letter', [p('Hello {{first_name|there}},'), p('The end of the year is a good time to check that your plan still fits your life.')], 900, { size: 16 }), text(2, 'Signature', [p('Your Acme advisory team')], 80, { color: SLATE }))] },
    { key: 'two_features', name: 'Two features', category: 'Content', rationale: 'Compares or pairs two topics of equal weight.', role: 'content', channels: [...both], version: 1, backgrounds: LIGHT, variations: ['sky'], style: { background: FOG, paddingY: 32, paddingX: 32 }, rows: [{ columns: [
      { width: 50, elements: [text(1, 'Left heading', [h(2, 'Meet by video')], 40, { size: 24 }), text(2, 'Left text', [p('Choose a time that suits you and join from any device.')], 200, { color: SLATE }), button(3, 'See video times', '/planning-review/video')] },
      { width: 50, elements: [text(4, 'Right heading', [h(2, 'Meet in a branch')], 40, { size: 24 }), text(5, 'Right text', [p('Sit down with your advisor at a location near you.')], 200, { color: SLATE }), button(6, 'Find a branch', '/branches')] }] }] },
    { key: 'image_article', name: 'Article with image', category: 'Content', rationale: 'A picture beside a short article summary.', role: 'content', channels: [...both], version: 1, backgrounds: LIGHT, variations: ['sky'], style: { background: WHITE, paddingY: 32, paddingX: 32 }, rows: [{ columns: [
      { width: 45, elements: [image(1, 'meeting', 240, 120, { radius: 6 })] }, { width: 55, elements: [text(2, 'Heading', [h(2, 'What a review covers')], 50, { size: 24 }), text(3, 'Summary', [p('We look at cash needs, giving and beneficiaries together.')], 240, { color: SLATE }), button(4, 'See the review agenda', '/planning-review/agenda')] }] }] },
    { key: 'steps', name: 'Numbered steps', category: 'Content', rationale: 'Explains a process with a clear order.', role: 'content', channels: [...both], version: 1, backgrounds: LIGHT, style: { background: WHITE, paddingY: 24, paddingX: 32 }, rows: [one(
      text(1, 'Heading', [h(2, 'How it works')], 60, { size: 24 }), text(2, 'Steps', [{ type: 'list', ordered: true, items: [[{ text: 'Choose a time online.' }], [{ text: 'Tell us what has changed this year.' }], [{ text: 'Leave with a written list of next steps.' }]] }], 500))] },
    { key: 'checklist', name: 'Checklist', category: 'Content', rationale: 'Lists benefits, documents or reminders with no order.', role: 'content', channels: [...both], version: 1, backgrounds: LIGHT, style: { background: FOG, paddingY: 24, paddingX: 32 }, rows: [one(
      text(1, 'Heading', [h(2, 'What to bring')], 60, { size: 24 }), text(2, 'List', [{ type: 'list', ordered: false, items: [[{ text: 'Recent statements' }], [{ text: 'Your list of beneficiaries' }], [{ text: 'Questions about the year ahead' }]] }], 500))] },
    { key: 'advisor_card', name: 'Advisor card', category: 'People', rationale: 'Introduces a person the reader can contact.', role: 'content', channels: [...both], version: 1, backgrounds: LIGHT, variations: ['sky'], style: { background: SKY, paddingY: 28, paddingX: 32 }, rows: [{ columns: [
      { width: 28, elements: [image(1, 'advisor', 128, 128, { name: 'Portrait', radius: 8 })] }, { width: 72, elements: [text(2, 'Name and role', [h(2, 'Your advisory team')], 60, { size: 24 }), text(3, 'Text', [p('Questions before you book? Your team can help you choose a time and a format.')], 240), button(4, 'Message your team', '/contact', { bg: INK })] }] }] },
    { key: 'rate_table', name: 'Rate table', category: 'Data', rationale: 'Shows rates, fees or limits as a real data table.', role: 'content', channels: [...both], version: 1, backgrounds: [WHITE, FOG], style: { background: WHITE, paddingY: 24, paddingX: 32 }, rows: [one(
      text(1, 'Heading', [h(2, 'Daily limits by account')], 60, { size: 24 }), { id: 2, type: 'table', name: 'Table', caption: 'Mobile deposit limits by account type', headers: ['Account', 'Per day', 'Per month'], rows: [['Everyday Checking', '$5,000', '$20,000'], ['Premier Checking', '$25,000', '$100,000']], style: { color: INK, fontSize: 16 }, guardrails: { maxChars: 600 } }, text(3, 'Note', [p('Limits apply to accounts open for more than 90 days.')], 200, { color: SLATE }))] },
    { key: 'cta_band', name: 'Action band', category: 'Action', rationale: 'Repeats the main action near the end.', role: 'content', channels: [...both], version: 1, backgrounds: [INK, COBALT], variations: ['night', 'sky'], style: { background: COBALT, paddingY: 32, paddingX: 32 }, rows: [one(
      text(1, 'Heading', [h(2, 'Ready to choose a time?')], 60, { size: 24, color: WHITE, align: 'center' }), button(2, 'Book a planning review', '/planning-review', { align: 'center', bg: CORAL, fg: INK }))] },
    { key: 'notice', name: 'Notice box', category: 'Data', rationale: 'A short service notice. The tone is chosen from fixed options.', role: 'content', channels: [...both], version: 1, style: { background: WHITE, paddingY: 16, paddingX: 32 }, rows: [one({ id: 1, type: 'custom', name: 'Notice', html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-left:4px solid ${COBALT};background-color:${FOG};padding:14px 18px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:${INK}"><strong>{{label}}:</strong> {{message}}</td></tr></table>`, variables: [{ key: 'label', label: 'Label', type: 'select', value: 'Please note', options: ['Please note', 'Service update', 'Reminder'] }, { key: 'message', label: 'Message', type: 'text', value: 'Branches close at 1 p.m. on December 31.', maxChars: 180 }] })] },
    { key: 'divider', name: 'Divider', category: 'Layout', rationale: 'Separates two unrelated topics.', role: 'content', channels: [...both], version: 1, style: { background: WHITE, paddingY: 8, paddingX: 32 }, rows: [one({ id: 1, type: 'divider', name: 'Line', style: { color: SKY, thickness: 2 } })] },
    { key: 'faq', name: 'Questions and answers', category: 'Content', rationale: 'Answers common questions on a landing page.', role: 'content', channels: ['landing_page'], version: 1, backgrounds: LIGHT, style: { background: WHITE, paddingY: 32, paddingX: 32 }, rows: [one(text(1, 'Heading', [h(2, 'Common questions')], 60, { size: 24 }), { id: 2, type: 'accordion', name: 'Questions', items: [{ title: 'How long is a review?', body: 'About 45 minutes.' }, { title: 'Is there a fee?', body: 'Reviews are included in your advisory agreement.' }], style: { color: INK, fontSize: 16 }, guardrails: { maxChars: 1500 } })] },
    { key: 'signup_form', name: 'Request form', category: 'Action', rationale: 'Collects contact details on a landing page. Fields are fixed by Legal.', role: 'content', channels: ['landing_page'], version: 1, style: { background: FOG, paddingY: 32, paddingX: 32 }, rows: [one(text(1, 'Heading', [h(2, 'Request a time')], 60, { size: 24 }), { id: 2, type: 'form', name: 'Form', action: `${SITE}/forms/planning-review`, submitLabel: 'Request a review', fields: [{ name: 'full_name', label: 'Full name', type: 'text', required: true }, { name: 'email', label: 'Email address', type: 'email', required: true }, { name: 'format', label: 'How would you like to meet?', type: 'select', required: true, options: ['By video', 'In a branch'] }], consent: 'I agree that Acme may contact me about this request.', style: { color: INK, background: COBALT }, guardrails: { maxChars: 400 } })] },
    footer('footer_wealth', 'Wealth legal footer', RISK), footer('footer_retail', 'Retail legal footer', LENDER),
    { key: 'page_disclosure', name: 'Page disclosure', category: 'Legal', rationale: 'Mandatory legal text at the end of a landing page.', role: 'footer', channels: ['landing_page'], version: 1, updatePolicy: 'mandatory', style: { background: FOG, paddingY: 24, paddingX: 32 }, rows: [one(legal(1, RISK))] },
  ];
  return list.map((m) => ModuleDef.parse(m));
}
export const WEALTH_MODULES = ['header_brand', 'hero_image', 'hero_statement', 'letter', 'two_features', 'image_article', 'steps', 'checklist', 'advisor_card', 'cta_band', 'notice', 'divider', 'faq', 'signup_form', 'page_disclosure', 'footer_wealth'];
export const RETAIL_MODULES = ['header_simple', 'hero_image', 'hero_statement', 'letter', 'two_features', 'image_article', 'steps', 'checklist', 'rate_table', 'cta_band', 'notice', 'divider', 'footer_retail'];
export const TEMPLATES = [
  { library: 'wealth_management', name: 'Client invitation', description: 'Invite clients to book, register or attend.', channel: 'email' as const, modules: ['hero_image', 'letter', 'checklist', 'advisor_card', 'cta_band'] },
  { library: 'wealth_management', name: 'Request page', description: 'A landing page with a request form.', channel: 'landing_page' as const, modules: ['hero_image', 'steps', 'signup_form', 'faq', 'page_disclosure'] },
  { library: 'retail_banking', name: 'Service update', description: 'Explain a product or service change.', channel: 'email' as const, modules: ['hero_image', 'notice', 'rate_table', 'steps'] },
];
