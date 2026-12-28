import { z } from 'zod';

/** Canonical JSON AST. Every writer (web, REST, MCP, AI, Figma) edits this shape and nothing else. */

export const Hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a 6-digit hex color');

// ---------- Rich text ----------
export const TrackingValues = z.record(z.string(), z.string());
export const Run = z.object({
  text: z.string(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  color: Hex.optional(),
  link: z.object({ url: z.string(), tracking: TrackingValues.optional(), trackingDisabled: z.boolean().optional() }).optional(),
});
export const RichBlock = z.discriminatedUnion('type', [
  z.object({ type: z.literal('paragraph'), runs: z.array(Run) }),
  z.object({ type: z.literal('heading'), level: z.union([z.literal(1), z.literal(2), z.literal(3)]), runs: z.array(Run) }),
  z.object({ type: z.literal('list'), ordered: z.boolean(), items: z.array(z.array(Run)) }),
]);

// ---------- Guardrails ----------
/** Field-level rules an admin attaches to an element. Absent rule = unrestricted within the Brand Book. */
export const Guardrails = z.object({
  locked: z.boolean().optional(),
  hideable: z.boolean().optional(),
  minChars: z.number().int().nonnegative().optional(),
  maxChars: z.number().int().positive().optional(),
  colors: z.array(Hex).optional(),
  backgrounds: z.array(Hex).optional(),
  fontSizes: z.array(z.number()).optional(),
  requireAlt: z.boolean().optional(),
  allowedDomains: z.array(z.string()).optional(),
  requiredTracking: z.array(z.string()).optional(),
  allowLinks: z.boolean().optional(),
});

// ---------- Elements ----------
export const TextStyle = z.object({
  color: Hex.optional(),
  fontSize: z.number().min(8).max(96).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  lineHeight: z.number().min(1).max(3).optional(),
});
const base = { id: z.number().int(), name: z.string().optional(), visible: z.boolean().default(true), guardrails: Guardrails.default({}) };

export const TextElement = z.object({ ...base, type: z.literal('text'), content: z.array(RichBlock), style: TextStyle.default({}) });
export const ButtonElement = z.object({
  ...base,
  type: z.literal('button'),
  label: z.string(),
  url: z.string(),
  tracking: TrackingValues.optional(),
  trackingDisabled: z.boolean().optional(),
  style: TextStyle.extend({ background: Hex.optional(), radius: z.number().min(0).max(40).optional(), width: z.number().optional() }).default({}),
});
export const ImageElement = z.object({
  ...base,
  type: z.literal('image'),
  src: z.string(),
  alt: z.string(),
  decorative: z.boolean().optional(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().optional(),
  url: z.string().optional(),
  tracking: TrackingValues.optional(),
  trackingDisabled: z.boolean().optional(),
  style: z.object({ align: z.enum(['left', 'center', 'right']).optional(), radius: z.number().min(0).max(40).optional() }).default({}),
});
export const DividerElement = z.object({ ...base, type: z.literal('divider'), style: z.object({ color: Hex.optional(), thickness: z.number().min(1).max(12).optional() }).default({}) });
export const TableElement = z.object({
  ...base,
  type: z.literal('table'),
  caption: z.string(),
  headers: z.array(z.string()),
  rows: z.array(z.array(z.string())),
  style: TextStyle.default({}),
});
/** Admin-authored markup. Writers may set variable values only; markup is never writable downstream. */
export const CustomElement = z.object({
  ...base,
  type: z.literal('custom'),
  html: z.string(),
  variables: z.array(z.object({ key: z.string(), label: z.string(), type: z.enum(['text', 'select', 'color', 'url']), value: z.string(), options: z.array(z.string()).optional(), maxChars: z.number().optional(), editable: z.boolean().default(true) })),
});
// Web-only
export const AccordionElement = z.object({ ...base, type: z.literal('accordion'), items: z.array(z.object({ title: z.string(), body: z.string() })), style: TextStyle.default({}) });
export const CarouselElement = z.object({ ...base, type: z.literal('carousel'), slides: z.array(z.object({ src: z.string(), alt: z.string(), caption: z.string().optional() })), style: TextStyle.default({}) });
export const FormElement = z.object({
  ...base,
  type: z.literal('form'),
  action: z.string(),
  submitLabel: z.string(),
  fields: z.array(z.object({ name: z.string(), label: z.string(), type: z.enum(['text', 'email', 'tel', 'select', 'checkbox']), required: z.boolean(), options: z.array(z.string()).optional() })),
  consent: z.string().optional(),
  style: TextStyle.extend({ background: Hex.optional() }).default({}),
});

export const Element = z.discriminatedUnion('type', [TextElement, ButtonElement, ImageElement, DividerElement, TableElement, CustomElement, AccordionElement, CarouselElement, FormElement]);
export const WEB_ONLY_ELEMENTS = ['accordion', 'carousel', 'form'] as const;

/** The writable surface of an element. Unknown keys are rejected, so markup and rules can't be smuggled in. */
export const ElementPatch = z
  .object({
    content: z.array(RichBlock).optional(),
    label: z.string().optional(),
    url: z.string().optional(),
    src: z.string().optional(),
    alt: z.string().optional(),
    decorative: z.boolean().optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    bytes: z.number().int().optional(),
    caption: z.string().optional(),
    headers: z.array(z.string()).optional(),
    rows: z.array(z.array(z.string())).optional(),
    items: z.array(z.object({ title: z.string(), body: z.string() })).optional(),
    slides: z.array(z.object({ src: z.string(), alt: z.string(), caption: z.string().optional() })).optional(),
    submitLabel: z.string().optional(),
    variables: z.record(z.string(), z.string()).optional(),
    tracking: TrackingValues.optional(),
    trackingDisabled: z.boolean().optional(),
    visible: z.boolean().optional(),
    style: z.object({ color: Hex.optional(), background: Hex.optional(), fontSize: z.number().optional(), align: z.enum(['left', 'center', 'right']).optional(), radius: z.number().optional(), thickness: z.number().optional(), lineHeight: z.number().optional() }).strict().optional(),
  })
  .strict();

// ---------- Segments ----------
export const Predicate = z.object({ attribute: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists']), value: z.union([z.string(), z.number(), z.boolean()]).optional() });
export const Condition = z.object({ match: z.enum(['all', 'any']), predicates: z.array(Predicate).min(1) });
export const Segment = z.object({ id: z.string(), name: z.string(), condition: Condition.nullable().describe('null marks the fallback segment') });
export const SegmentSet = z
  .object({ id: z.string(), name: z.string(), locked: z.boolean().default(true), segments: z.array(Segment).min(2) })
  .refine((s) => s.segments.filter((x) => x.condition === null).length === 1 && s.segments.at(-1)?.condition === null, 'A Segment Set needs exactly one fallback, in last position');

export const DynamicVersion = z.object({ segmentId: z.string(), hidden: z.boolean().default(false), overrides: z.record(z.string(), ElementPatch).default({}) });
/** The set is embedded by value, so later admin edits never silently change an approved document. */
export const DynamicModule = z.object({ id: z.string(), set: SegmentSet, versions: z.array(DynamicVersion) });

// ---------- Modules ----------
export const Column = z.object({ width: z.number().min(5).max(100), elements: z.array(Element) });
export const Row = z.object({ columns: z.array(Column).min(1).max(4) });
export const ModuleStyle = z.object({ background: Hex.optional(), paddingY: z.number().min(0).max(96).optional(), paddingX: z.number().min(0).max(96).optional() });
export const Variation = z.object({ key: z.string(), name: z.string(), background: Hex, text: Hex, accent: Hex, accentText: Hex });

/** Signatures only: which people and which days a part is for. Part of the document, so an approval covers it. */
export const Day = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use a date such as 2026-03-31');
export const When = z.object({
  countries: z.array(z.string().regex(/^[A-Z]{2}$/, 'Use two-letter country codes')).min(1).max(100).optional(),
  others: z.literal(true).optional().describe('Everyone whose country no other copy of this part names'),
  from: Day.optional(),
  to: Day.optional(),
}).strict();

export const ModuleRole = z.enum(['header', 'content', 'footer']);
export const ModuleDef = z.object({
  key: z.string().regex(/^[a-z0-9_]+$/),
  name: z.string(),
  category: z.string(),
  rationale: z.string().describe('What the module is for; assistants match briefs against this'),
  role: ModuleRole,
  channels: z.array(z.enum(['email', 'landing_page', 'signature'])).min(1),
  version: z.number().int().positive(),
  updatePolicy: z.enum(['mandatory', 'optional']).default('optional'),
  style: ModuleStyle.default({}),
  backgrounds: z.array(Hex).optional(),
  variations: z.array(z.string()).default([]),
  rows: z.array(Row).min(1),
});
export const ModuleInstance = z.object({
  id: z.number().int(),
  key: z.string(),
  version: z.number().int(),
  name: z.string(),
  role: ModuleRole,
  backgrounds: z.array(Hex).optional(),
  variation: z.string().optional(),
  style: ModuleStyle.default({}),
  rows: z.array(Row).min(1),
  dynamic: DynamicModule.optional(),
  when: When.optional(),
});

export const Channel = z.enum(['email', 'landing_page', 'signature']);
/** What people call a document of each kind. */
export const CHANNEL_NOUN = { email: 'email', landing_page: 'landing page', signature: 'signature' } as const;
export const DocSettings = z.object({ title: z.string().default(''), subject: z.string().default(''), preheader: z.string().default('') });
export const Doc = z.object({
  channel: Channel,
  lang: z.string(),
  settings: DocSettings,
  tracking: TrackingValues.default({}),
  variation: z.string().optional(),
  modules: z.array(ModuleInstance),
});

// ---------- Governance configuration ----------
export const BrandBook = z.object({
  name: z.string(),
  palette: z.array(z.object({ name: z.string(), hex: Hex })).min(1),
  fonts: z.object({ heading: z.string(), body: z.string() }),
  spacing: z.array(z.number()),
  logos: z.array(z.object({ name: z.string(), src: z.string(), width: z.number(), height: z.number() })),
  disclaimers: z.array(z.object({ key: z.string(), text: z.string(), required: z.boolean() })),
  prohibited: z.array(z.object({ term: z.string(), reason: z.string(), suggestion: z.string().optional() })),
  allowedDomains: z.array(z.string()),
  voice: z.object({ description: z.string(), maxExclamations: z.number().int(), maxSentenceWords: z.number().int(), avoidAllCaps: z.boolean(), preferred: z.array(z.object({ avoid: z.string(), use: z.string() })) }),
  variations: z.array(Variation),
});
export const TrackingParam = z.object({ key: z.string(), required: z.boolean(), level: z.enum(['campaign', 'link']), pattern: z.string().optional(), allowed: z.array(z.string()).optional(), default: z.string().optional() });
export const LibraryConfig = z.object({
  settings: z.object({
    subject: z.object({ enabled: z.boolean(), maxChars: z.number() }),
    preheader: z.object({ enabled: z.boolean(), maxChars: z.number() }),
    title: z.object({ enabled: z.boolean(), maxChars: z.number() }),
  }),
  languages: z.array(z.string()).min(1),
  tags: z.array(z.string()),
  variationsMode: z.enum(['all', 'individual']),
  tracking: z.object({ enabled: z.boolean(), params: z.array(TrackingParam) }),
  segmentSetsEnabled: z.boolean(),
  fixedHeader: z.string().optional(),
  fixedFooter: z.string().optional(),
  /** Severity per QA rule. "block" stops approval and deployment. */
  qa: z.record(z.string(), z.enum(['block', 'warn', 'off'])).default({}),
  approvalChain: z.array(z.object({ key: z.string(), name: z.string(), role: z.string(), dueDays: z.number().int().positive() })).min(1),
});

export type Run = z.infer<typeof Run>;
export type RichBlock = z.infer<typeof RichBlock>;
export type Guardrails = z.infer<typeof Guardrails>;
export type Element = z.infer<typeof Element>;
export type ElementType = Element['type'];
export type ElementPatch = z.infer<typeof ElementPatch>;
export type Predicate = z.infer<typeof Predicate>;
export type Condition = z.infer<typeof Condition>;
export type Segment = z.infer<typeof Segment>;
export type SegmentSet = z.infer<typeof SegmentSet>;
export type DynamicModule = z.infer<typeof DynamicModule>;
export type ModuleDef = z.infer<typeof ModuleDef>;
export type ModuleInstance = z.infer<typeof ModuleInstance>;
export type Variation = z.infer<typeof Variation>;
export type Channel = z.infer<typeof Channel>;
export type When = z.infer<typeof When>;
export type Doc = z.infer<typeof Doc>;
export type BrandBook = z.infer<typeof BrandBook>;
export type LibraryConfig = z.infer<typeof LibraryConfig>;
export type TrackingParam = z.infer<typeof TrackingParam>;
