import type { Doc } from '@galley/ast';
import { VAGUE, evaluateVoice, type Declined, type PolicyContext } from '@galley/governance';
import { z } from 'zod';
import { flagsFor, type Flag } from './facts.js';
import { isSample, type LlmConfig } from './gateway.js';
import { docText, placesOf, writeOp, type Place, type Target } from './places.js';
import { guardOf, refuse, report, strays } from './propose.js';
import { shorten } from './sample.js';
import {
  SOURCE_RULE,
  Workspace,
  ask,
  brandRules,
  fence,
  softly,
  tryWith,
  writerOf,
  type AiOp,
  type Refusal,
  type TryOp,
  type Writer,
} from './workspace.js';

export const AB_FOCUSES = ['subject', 'preheader', 'headline', 'cta', 'all'] as const;
export type AbFocus = (typeof AB_FOCUSES)[number];

export interface AbVariantInput {
  focus: AbFocus;
  count?: number;
  goal?: string;
  brief?: string;
  tryOp?: TryOp;
  signal?: AbortSignal;
}

export interface AbVariant {
  id: string;
  label: string;
  angle: string;
  hypothesis: string;
  /** Target identifier: 'subject', 'preheader', or '${moduleId}:${elementId}'. */
  target: string;
  targetInfo: Target;
  before: string;
  after: string;
  op: AiOp;
  flags: Flag[];
  voiceNotes: string[];
}

export interface AbVariantProposal {
  focus: AbFocus;
  goal: string;
  variants: AbVariant[];
  refused: Refusal[];
  cannot: string[];
  writer: Writer;
}

interface TargetSlot {
  targetId: string;
  role: 'subject' | 'preheader' | 'headline' | 'cta';
  place: Place;
}

const S = { type: 'string' };
export const AB_VARIANT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['variants', 'cannot'],
  properties: {
    variants: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['target', 'label', 'angle', 'hypothesis', 'value'],
        properties: {
          target: S,
          label: S,
          angle: S,
          hypothesis: S,
          value: S,
        },
      },
    },
    cannot: { type: 'array', items: S },
  },
};

const AbModelOutput = z.object({
  variants: z.array(z.object({
    target: z.string(),
    label: z.string(),
    angle: z.string(),
    hypothesis: z.string(),
    value: z.string(),
  })),
  cannot: z.array(z.string()),
});

const stripHeading = (s: string) => s.replace(/^#{1,3}\s+/, '').trim();
const capFirst = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const lowerFirst = (s: string) => (s && !/^[A-Z]{2,}/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

function targetIdOf(p: Place): string {
  if (p.field === 'setting') return p.target.setting!;
  return `${p.target.moduleId}:${p.target.elementId}`;
}

function selectTargetSlots(doc: Doc, ctx: PolicyContext, focus: AbFocus): TargetSlot[] {
  const places = placesOf(doc, ctx, { settings: true, own: false });
  const subject = places.find((p) => p.ref === 'subject');
  const preheader = places.find((p) => p.ref === 'preheader');
  const headline = places.find((p) => p.view.kind === 'heading') ?? places.find((p) => p.view.kind === 'text');
  const cta = places.find((p) => p.view.kind === 'button');

  const slots: TargetSlot[] = [];
  const add = (role: TargetSlot['role'], p?: Place) => {
    if (p) slots.push({ targetId: targetIdOf(p), role, place: p });
  };

  switch (focus) {
    case 'subject': add('subject', subject); break;
    case 'preheader': add('preheader', preheader); break;
    case 'headline': add('headline', headline); break;
    case 'cta': add('cta', cta); break;
    case 'all':
      add('subject', subject);
      add('preheader', preheader);
      add('headline', headline);
      add('cta', cta);
      break;
  }
  return slots;
}

function fitToLimit(text: string, maxChars?: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!maxChars || clean.length <= maxChars) return clean;
  const shortened = shorten(clean, maxChars);
  return shortened.length <= maxChars ? shortened : clean.slice(0, maxChars).trim();
}

/** Set phrases for trying the feature without a model. What each one would do for clicks is a question, because nobody has measured it. */
function buildSampleCandidates(slot: TargetSlot, count: number): { label: string; angle: string; hypothesis: string; value: string }[] {
  const current = stripHeading(slot.place.view.current).replace(/[.!?]+$/, '').trim() || 'your next step', it = lowerFirst(current);
  const prefix = slot.place.view.kind === 'heading' ? (/^(#{1,3}\s+)/.exec(slot.place.view.current)?.[1] ?? '# ') : '', noun = current.replace(/^(?:book|schedule|get|start|view|explore|see|open|try)\s+(?:a|an|your|the)?\s*/i, '').trim() || 'review';
  const [direct, question, timely, personal] = slot.role === 'cta' ? [`Schedule your ${noun}`, `See your ${noun} options`, `Reserve your ${noun} now`, `Start your ${noun}`]
    : slot.role === 'preheader' ? [`What to expect: ${it}.`, `See how ${it} fits your goals.`, `Take a moment now for ${it}.`, `Clear steps to get more from ${it}.`]
      : [`Your next step: ${it}`, `Ready to ${it}?`, `Time to ${it}`, `${capFirst(current)}, on your terms`];
  return ([['Direct', 'Does saying exactly what comes next get more clicks?', direct], ['Question', 'Do more people click when it starts with them?', question], ['Timely', 'Does a gentle nudge to act now help?', timely], ['Personal', 'Do more people click when it sounds like their choice?', personal]] as const)
    .slice(0, count).map(([label, hypothesis, text]) => ({ label, angle: label.toLowerCase(), hypothesis, value: `${prefix}${fitToLimit(text!, slot.place.view.maxChars)}` }));
}

/**
 * Suggests 2 to 4 versions of a subject line, preheader, headline or button to test against the current one.
 * Each is checked on its own, the way a save would be, and marked when it states something the email and brief do not.
 */
export async function proposeAbVariants(
  cfg: LlmConfig,
  doc: Doc,
  ctx: PolicyContext,
  input: AbVariantInput,
): Promise<AbVariantProposal> {
  const count = Math.min(4, Math.max(2, Math.round(input.count ?? 3)));
  const goal = input.goal?.trim() || 'Get more people to click through';
  const ws = new Workspace(doc, input.tryOp ?? tryWith(ctx));
  const slots = selectTargetSlots(doc, ctx, input.focus);
  const cannot: string[] = [];
  let refused: Refusal[] = [];

  if (slots.length === 0) {
    cannot.push(`No editable ${input.focus} target is available in this document.`);
    return { focus: input.focus, goal, variants: [], refused, cannot, writer: writerOf(cfg) };
  }

  const slotByTarget = new Map(slots.map((s) => [s.targetId, s]));
  const guard = guardOf(doc, input.brief ? [input.brief] : []);

  const accepted: AbVariant[] = [];
  // Versions that pass every rule but state something new. They are used, marked, only if the second try leaves a gap.
  const reserve: { variant: Omit<AbVariant, 'id'>; refusals: Refusal[] }[] = [];
  const seenPerTarget = new Map<string, Set<string>>();

  const validateAndAccept = async (cand: { target: string; label: string; angle: string; hypothesis: string; value: string }, asks = false): Promise<Declined[]> => {
    const slot = slotByTarget.get(cand.target);
    if (!slot) {
      const d = refuse('not-offered', `"${cand.target.slice(0, 60)}" is not one of the requested A/B test targets.`, cand.target);
      refused.push(...report([d], null, cand.value));
      return [d];
    }

    const w = writeOp(slot.place, cand.value);
    const localDeclines: Declined[] = [];

    if (!cand.value.trim()) localDeclines.push(refuse('empty', 'Variant copy cannot be empty.', cand.target));
    if (w.after.trim().toLowerCase() === w.before.trim().toLowerCase()) {
      localDeclines.push(refuse('unchanged', 'Variant copy must differ from the control copy.', cand.target));
    }
    const existing = seenPerTarget.get(slot.targetId) ?? new Set<string>();
    if (existing.has(w.after.trim().toLowerCase())) {
      localDeclines.push(refuse('duplicate-variant', 'A variant with this exact wording was already proposed.', cand.target));
    }
    if (slot.role === 'cta' && VAGUE.test(w.after)) {
      localDeclines.push(refuse('link-vague', `"${w.after}" does not clearly describe the CTA action and destination.`, cand.target));
    }
    localDeclines.push(...strays(guard, cand.value, w.links.after, cand.target));

    const flags = flagsFor(w.before, w.after, guard.sources, doc.lang);
    const doubts = asks ? flags.filter((f) => f.type === 'added').map((f) => refuse('new-fact', `"${f.text}" is not in the email or the brief. Remove it.`, cand.target)) : [];
    const variant = {
      label: cand.label.trim().slice(0, 80) || `Variant ${accepted.length + 1}`,
      angle: cand.angle.trim().slice(0, 40) || 'alternative',
      hypothesis: cand.hypothesis.trim().slice(0, 280) || 'Do more people click this version?',
      target: slot.targetId,
      targetInfo: slot.place.target,
      before: w.before,
      after: w.after,
      op: w.op,
      flags,
      voiceNotes: evaluateVoice(w.after, ctx.brand).map((v) => v.message),
    };
    const broken = [...await ws.test(w.op), ...localDeclines];
    if (broken.length || doubts.length) {
      const refusals = report([...broken, ...doubts], slot.place.target, cand.value);
      refused.push(...refusals);
      if (!broken.length) reserve.push({ variant, refusals });
      return [...broken, ...doubts];
    }

    existing.add(w.after.trim().toLowerCase());
    seenPerTarget.set(slot.targetId, existing);
    accepted.push({ id: `v${accepted.length + 1}`, ...variant });
    return [];
  };

  if (isSample(cfg)) {
    for (const slot of slots) {
      const candidates = buildSampleCandidates(slot, count);
      for (const c of candidates) {
        await validateAndAccept({ target: slot.targetId, ...c });
      }
    }
  } else {
    const system = `You design governed A/B test variants for an approved ${doc.channel === 'email' ? 'email' : 'landing page'} for ${ctx.brand.name}.
${brandRules(ctx, doc.lang)}
Test goal: ${goal}
How to answer:
- For each target in targets, propose ${count} genuinely distinct variants using different messaging angles (for example: clarity, curiosity, urgency, benefit).
- Use ONLY target ids from targets (such as "subject", "preheader", or "1:1").
- Give each variant a label of one to three words, an angle keyword, the proposed copy in value, and in hypothesis one short question the test would answer. Nobody has measured these yet, so never say that a version works better.
- Strictly obey every character limit and prohibited-term rule. Never invent discounts, percentages, prices, or dates not in the email or brief.
${SOURCE_RULE}`;

    let pendingSlots = slots.map((s) => ({
      target: s.targetId,
      role: s.role,
      label: s.place.target.label,
      kind: s.place.view.kind,
      current: s.place.view.current,
      ...(s.place.view.maxChars ? { maxChars: s.place.view.maxChars } : {}),
      needed: count,
      problem: '',
    }));

    for (let round = 0; round < 2 && pendingSlots.length > 0; round++) {
      const first = round === 0;
      const res = await softly(first, () => ask(cfg, {
        system,
        before: input.brief ? fence('brief', input.brief) : '',
        request: {
          task: 'ab_variants',
          round,
          lang: doc.lang,
          goal,
          targets: pendingSlots,
          emailContext: docText(doc).slice(0, 4000),
        },
        schema: AB_VARIANT_SCHEMA,
        shape: AbModelOutput,
        signal: input.signal,
        meta: { brand: ctx.brand },
      }));

      if (typeof res === 'string') {
        cannot.push(`Some A/B variants could not be generated. ${res}`);
        break;
      }
      if (first) cannot.push(...res.cannot.slice(0, 10).map((x) => x.slice(0, 500)).filter(Boolean));

      const problemsByTarget = new Map<string, string[]>();
      for (const cand of res.variants.slice(0, slots.length * 6)) {
        const currentCount = accepted.filter((v) => v.target === cand.target).length;
        if (currentCount >= count) continue;
        const declines = await validateAndAccept(cand, first);
        if (declines.length > 0 && slotByTarget.has(cand.target)) {
          const list = problemsByTarget.get(cand.target) ?? [];
          list.push(declines.map((d) => d.message).join(' '));
          problemsByTarget.set(cand.target, list);
        }
      }

      pendingSlots = pendingSlots
        .map((s) => {
          const have = accepted.filter((v) => v.target === s.target).length;
          return {
            ...s,
            needed: Math.max(0, count - have),
            problem: (problemsByTarget.get(s.target) ?? []).slice(0, 3).join(' ') || 'Fewer versions came back than needed.',
          };
        })
        .filter((s) => s.needed > 0);
    }
    for (const { variant, refusals } of reserve) {
      const have = accepted.filter((v) => v.target === variant.target);
      if (have.length >= count || have.some((v) => v.after.trim().toLowerCase() === variant.after.trim().toLowerCase())) continue;
      accepted.push({ id: `v${accepted.length + 1}`, ...variant });
      refused = refused.filter((r) => !refusals.includes(r));
    }
  }

  return {
    focus: input.focus,
    goal,
    variants: accepted,
    refused,
    cannot,
    writer: writerOf(cfg),
  };
}
