import { elementsOf, type Doc } from '@galley/ast';
import type { Declined, PolicyContext } from '@galley/governance';
import { figureFlags } from './facts.js';
import { isSample, type LlmConfig } from './gateway.js';
import { placesOf, writeOp, type Place, type PlaceView, type Target } from './places.js';
import { guardOf, lost, notOffered, refuse, report, strays, toRound, viewsOf, type OpenPlace, type Proposal } from './propose.js';
import { shorten } from './sample.js';
import {
  EDITS_SCHEMA,
  Edits,
  MAX_CHANGES,
  MAX_ROUNDS,
  SOURCE_RULE,
  Workspace,
  ask,
  brandRules,
  softly,
  tryWith,
  writerOf,
  type Refusal,
  type Round,
  type TryOp,
} from './workspace.js';

export interface GlossaryTerm {
  source: string;
  target: string;
}

export interface LocalizeInput {
  targetLang: string;
  glossary?: GlossaryTerm[];
  tryOp?: TryOp;
  signal?: AbortSignal;
}

export interface ExpansionFlag {
  ref: string;
  target: Target;
  kind: PlaceView['kind'];
  sourceChars: number;
  translatedChars: number;
  ratio: number;
  maxChars?: number;
  severity: 'high' | 'medium';
  reason: 'expansion_ratio' | 'near_max_chars' | 'button_mobile_wrap';
  message: string;
}

export interface GlossaryCheck {
  source: string;
  expected: string;
  ref: string;
  target: Target;
  matched: boolean;
  message: string;
}

export interface DisclaimerReviewNote {
  key: string;
  required: boolean;
  message: string;
}

export interface LocalizationProposal extends Proposal {
  sourceLang: string;
  targetLang: string;
  expansionFlags: ExpansionFlag[];
  glossaryChecks: GlossaryCheck[];
  disclaimerReview: {
    required: boolean;
    notes: DisclaimerReviewNote[];
  };
}

const BUTTON_WRAP_THRESHOLD = 28;
const EXPANSION_RATIO_THRESHOLD = 1.25;
const NEAR_MAX_RATIO = 0.9;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = (term: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(term).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');
const termReGlobal = (term: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(term).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'giu');
const stripHeadingPrefix = (s: string) => s.replace(/^#{1,3}\s+/, '').trim();

// ---------- Deterministic sample locale translator ----------

interface LocaleSpec {
  phrases: [string, string][];
  words: [string, string][];
  suffix: string;
  shortPrefix: string;
  /** Target expansion factor used when copy isn't fully covered by phrase table. */
  expansionFactor: number;
  concise: boolean;
}

const LOCALE_SPECS: Record<string, LocaleSpec> = {
  de: {
    phrases: [
      ['plan ahead', 'vorausschauend für die Zukunft planen'],
      ['book a review', 'Beratungsgespräch jetzt vereinbaren'],
      ['book your review', 'Ihr Beratungsgespräch vereinbaren'],
      ['schedule a review', 'Beratungstermin jetzt vereinbaren'],
      ['a short review', 'Eine kurze, strukturierte Jahresüberprüfung'],
      ['advisor meeting a client', 'Kundenberater im persönlichen Beratungsgespräch'],
      ['get started', 'Jetzt unverbindlich starten'],
      ['view your options', 'Ihre persönlichen Optionen ansehen'],
      ['review your plan', 'Ihren persönlichen Plan überprüfen'],
      ['explore your options', 'Entdecken Sie Ihre Möglichkeiten'],
      ['spring review', 'Frühjahrsüberprüfung Ihrer Planung'],
    ],
    words: [
      ['your', 'Ihre'],
      ['review', 'Überprüfung'],
      ['plan', 'Planung'],
      ['account', 'Kundenkonto'],
      ['update', 'Aktualisierung'],
      ['advisor', 'Kundenberater'],
      ['options', 'Möglichkeiten'],
      ['details', 'Einzelheiten'],
      ['today', 'heute'],
      ['now', 'jetzt'],
      ['spring', 'Frühjahr'],
      ['hello', 'Guten Tag'],
    ],
    suffix: ' (aktualisierte Übersicht)',
    shortPrefix: 'Aktuell: ',
    expansionFactor: 1.35,
    concise: false,
  },
  fr: {
    phrases: [
      ['plan ahead', "Planifiez votre avenir dès aujourd'hui"],
      ['book a review', 'Réserver votre entretien conseil'],
      ['book your review', 'Réserver votre rendez-vous conseil'],
      ['a short review', 'Un court bilan personnalisé de votre situation'],
      ['advisor meeting a client', 'Conseiller en entretien avec un client'],
      ['get started', 'Commencer dès maintenant'],
      ['review your plan', 'Examiner votre plan personnalisé'],
    ],
    words: [
      ['your', 'votre'],
      ['review', 'entretien'],
      ['plan', 'projet'],
      ['account', 'compte'],
      ['update', 'mise à jour'],
      ['advisor', 'conseiller'],
      ['options', 'solutions'],
      ['details', 'détails'],
      ['today', "aujourd'hui"],
      ['hello', 'Bonjour'],
    ],
    suffix: ' — édition française',
    shortPrefix: 'Nouveau : ',
    expansionFactor: 1.28,
    concise: false,
  },
  es: {
    phrases: [
      ['plan ahead', 'Planifique su futuro con anticipación'],
      ['book a review', 'Programar una revisión personalizada'],
      ['book your review', 'Programar su revisión personalizada'],
      ['a short review', 'Una breve revisión de sus prioridades'],
      ['advisor meeting a client', 'Asesor reunido con un cliente'],
      ['get started', 'Comenzar ahora mismo'],
    ],
    words: [
      ['your', 'su'],
      ['review', 'revisión'],
      ['plan', 'planificación'],
      ['account', 'cuenta'],
      ['update', 'actualización'],
      ['advisor', 'asesor'],
      ['options', 'opciones'],
      ['details', 'detalles'],
      ['today', 'hoy'],
      ['hello', 'Hola'],
    ],
    suffix: ' — edición en español',
    shortPrefix: 'Nuevo: ',
    expansionFactor: 1.24,
    concise: false,
  },
  ja: {
    phrases: [
      ['plan ahead', '将来の計画を立てる'],
      ['book a review', '相談を予約する'],
      ['book your review', '個別相談を予約する'],
      ['a short review', '簡単な見直しのご案内'],
      ['advisor meeting a client', '担当者とお客様との面談風景'],
      ['get started', '今すぐ始める'],
    ],
    words: [
      ['review', '見直し'],
      ['plan', '計画'],
      ['account', '口座'],
      ['advisor', '担当者'],
      ['options', '選択肢'],
      ['hello', 'こんにちは'],
    ],
    suffix: 'のご案内',
    shortPrefix: '',
    expansionFactor: 0.85,
    concise: true,
  },
};

function specForLocale(lang: string): LocaleSpec {
  const base = lang.toLowerCase().split(/[-_]/)[0] ?? 'en';
  return LOCALE_SPECS[base] ?? {
    phrases: [],
    words: [],
    suffix: ` (${lang})`,
    shortPrefix: `[${lang}] `,
    expansionFactor: 1.2,
    concise: false,
  };
}

/** Protects {{tags}} and Markdown links [label](url) while transforming visible prose. */
function transformPreservingSyntax(text: string, fn: (segment: string) => string): string {
  const tokens: string[] = [];
  let protectedText = text.replace(/\{\{[^}]+\}\}/g, (m) => {
    tokens.push(m);
    return `\uE000T${tokens.length - 1}\uE001`;
  });
  protectedText = protectedText.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_all, label: string, url: string) => {
    const idx = tokens.push(url) - 1;
    return `[${fn(label)}](\uE000U${idx}\uE001)`;
  });
  // Only transform segments outside markdown links that were already transformed
  const rebuilt = protectedText
    .split(/(\[[^\]]*\]\(\uE000U\d+\uE001\))/g)
    .map((part) => (/^\[[^\]]*\]\(\uE000U\d+\uE001\)$/.test(part) ? part : fn(part)))
    .join('');
  return rebuilt.replace(/\uE000[TU](\d+)\uE001/g, (_m, i: string) => tokens[Number(i)] ?? '');
}

function sampleTranslatePlace(place: Place, targetLang: string, glossary: GlossaryTerm[], round: number): string {
  const raw = place.view.current;
  if (!raw.trim()) return raw;

  const headingMatch = /^(#{1,3}\s+)/.exec(raw);
  const headingPrefix = headingMatch?.[1] ?? '';
  const body = headingPrefix ? raw.slice(headingPrefix.length) : raw;
  const spec = specForLocale(targetLang);

  // Protect glossary target replacements so word-level swaps don't overwrite them
  const protectedGlossary: string[] = [];
  const applyGlossary = (s: string) => {
    let out = s;
    for (const g of glossary) {
      if (!g.source.trim() || !g.target.trim()) continue;
      out = out.replace(termReGlobal(g.source.trim()), () => {
        const idx = protectedGlossary.push(g.target.trim()) - 1;
        return `\uE002G${idx}\uE003`;
      });
    }
    return out;
  };

  let translated = transformPreservingSyntax(body, (seg) => {
    let out = applyGlossary(seg);
    for (const [src, dst] of spec.phrases) {
      out = out.replace(termReGlobal(src), dst);
    }
    for (const [src, dst] of spec.words) {
      out = out.replace(termReGlobal(src), dst);
    }
    return out;
  }).replace(/\uE002G(\d+)\uE003/g, (_m, i: string) => protectedGlossary[Number(i)] ?? '');

  // If no phrase/glossary changed the text (or expansion hasn't reached realistic locale factor), apply deterministic locale framing
  const unchanged = translated.trim().toLowerCase() === body.trim().toLowerCase();
  const desiredMin = spec.concise ? 0 : Math.ceil(body.length * spec.expansionFactor);
  if (unchanged) {
    translated = spec.concise
      ? `${body}${spec.suffix}`
      : `${spec.shortPrefix}${translated}${spec.suffix}`;
  } else if (!spec.concise && translated.length < desiredMin && round === 0 && place.view.kind !== 'image_alt') {
    const candidate = `${translated}${spec.suffix}`;
    if (!place.view.maxChars || candidate.length <= place.view.maxChars) {
      translated = candidate;
    }
  }

  // On repair rounds (round > 0), fit strictly within maxChars while preserving glossary terms if possible
  if (round > 0 && place.view.maxChars && translated.length > place.view.maxChars) {
    const trimmed = shorten(translated, place.view.maxChars);
    translated = trimmed.length <= place.view.maxChars ? trimmed : translated.slice(0, place.view.maxChars).trim();
  }

  return `${headingPrefix}${translated}`;
}

function computeExpansionFlags(place: Place, translatedText: string): ExpansionFlag[] {
  const out: ExpansionFlag[] = [];
  const sourceLen = stripHeadingPrefix(place.view.current).length;
  const translatedLen = stripHeadingPrefix(translatedText).length;
  const ratio = sourceLen > 0 ? Number((translatedLen / sourceLen).toFixed(2)) : 1;
  const maxChars = place.view.maxChars;

  if (sourceLen >= 4 && ratio > EXPANSION_RATIO_THRESHOLD && ['button', 'heading', 'setting', 'text', 'plain'].includes(place.view.kind)) {
    const pct = Math.round((ratio - 1) * 100);
    out.push({
      ref: place.ref,
      target: place.target,
      kind: place.view.kind,
      sourceChars: sourceLen,
      translatedChars: translatedLen,
      ratio,
      ...(maxChars ? { maxChars } : {}),
      severity: ratio >= 1.5 || place.view.kind === 'button' ? 'high' : 'medium',
      reason: 'expansion_ratio',
      message: `${place.target.label} expanded by ${pct}% (${sourceLen} → ${translatedLen} chars), exceeding the 125% expansion threshold.`,
    });
  }

  if (maxChars && translatedLen / maxChars >= NEAR_MAX_RATIO) {
    const pct = Math.round((translatedLen / maxChars) * 100);
    out.push({
      ref: place.ref,
      target: place.target,
      kind: place.view.kind,
      sourceChars: sourceLen,
      translatedChars: translatedLen,
      ratio,
      maxChars,
      severity: translatedLen >= maxChars * 0.95 ? 'high' : 'medium',
      reason: 'near_max_chars',
      message: `${place.target.label} uses ${translatedLen}/${maxChars} characters (${pct}% of limit).`,
    });
  }

  if (place.view.kind === 'button' && translatedLen > BUTTON_WRAP_THRESHOLD) {
    out.push({
      ref: place.ref,
      target: place.target,
      kind: place.view.kind,
      sourceChars: sourceLen,
      translatedChars: translatedLen,
      ratio,
      ...(maxChars ? { maxChars } : {}),
      severity: 'high',
      reason: 'button_mobile_wrap',
      message: `Button "${stripHeadingPrefix(translatedText)}" is ${translatedLen} characters (> ${BUTTON_WRAP_THRESHOLD}) and is likely to wrap onto two lines on mobile.`,
    });
  }

  return out;
}

function checkGlossaryAdherence(places: Place[], translatedByRef: Map<string, string>, glossary: GlossaryTerm[]): GlossaryCheck[] {
  const checks: GlossaryCheck[] = [];
  for (const term of glossary) {
    const src = term.source.trim(), expected = term.target.trim();
    if (!src || !expected) continue;
    const srcRe = termRe(src);
    const expRe = termRe(expected);
    for (const p of places) {
      if (!srcRe.test(p.view.current)) continue;
      const after = translatedByRef.get(p.ref) ?? p.view.current;
      const matched = expRe.test(after);
      checks.push({
        source: src,
        expected,
        ref: p.ref,
        target: p.target,
        matched,
        message: matched
          ? `${p.target.label} applied glossary term "${src}" → "${expected}".`
          : `${p.target.label} contains "${src}" in source copy, but translation did not use required glossary term "${expected}".`,
      });
    }
  }
  return checks;
}

function buildDisclaimerReview(doc: Doc, ctx: PolicyContext, targetLang: string): LocalizationProposal['disclaimerReview'] {
  const notes: DisclaimerReviewNote[] = [];
  const localeChanged = doc.lang.toLowerCase() !== targetLang.toLowerCase();
  if (!localeChanged) return { required: false, notes };

  for (const d of ctx.brand.disclaimers) {
    notes.push({
      key: d.key,
      required: d.required,
      message: `Verify whether the "${d.key}" disclaimer requires a regional legal version approved for ${targetLang}.`,
    });
  }

  const lockedFooters = doc.modules.filter((m) => m.role === 'footer' && elementsOf(m).some((el) => el.guardrails.locked));
  for (const f of lockedFooters) {
    notes.push({
      key: `locked_module_${f.key}`,
      required: true,
      message: `Locked footer "${f.name}" was intentionally left untranslated. Swap in an approved ${targetLang} legal module before release.`,
    });
  }

  return { required: notes.length > 0, notes };
}

/**
 * Suggests a translation of every piece of copy that isn't locked, each checked the way a save would be.
 * Also reports copy that grew too long, glossary terms that were not used, and legal text that needs a regional version.
 */
export async function localizeDoc(
  cfg: LlmConfig,
  start: Doc,
  ctx: PolicyContext,
  input: LocalizeInput,
): Promise<LocalizationProposal> {
  const glossary = (input.glossary ?? []).filter((g) => g.source.trim() && g.target.trim());
  const tryOp = input.tryOp ?? tryWith(ctx);
  const ws = new Workspace(start, tryOp);
  const places = placesOf(start, ctx, { settings: true, own: true });
  const guard = guardOf(start, []);

  let open: OpenPlace[] = places.map((place) => ({ place }));
  const offered = new Set(places.map((p) => p.ref)), answered = new Set<string>();
  const rounds: Round[] = [];
  const cannot: string[] = [];
  let waiting: Refusal[] = [];

  const glossaryBlock = glossary.length
    ? `Required glossary (always use these exact translations):\n${glossary.map((g) => `- "${g.source}" -> "${g.target}"`).join('\n')}`
    : 'Glossary: none.';

  const system = `You localize an approved ${start.channel === 'email' ? 'email' : 'landing page'} for ${ctx.brand.name} from ${start.lang} into ${input.targetLang}. A person reviews and accepts each translation.
${brandRules(ctx, input.targetLang)}
${glossaryBlock}
How to answer:
- Return one rewrite edit for every item in copy, with its ref, property "", value set to the natural translation in ${input.targetLang}, and a short reason.
- Preserve every number, price, percentage, date, URL, and {{tag}} exactly.
- Keep button labels concise (ideally <= 28 characters) so they do not wrap on mobile.
- Never invent new claims or alter locked legal copy.
${SOURCE_RULE}`;

  for (let round = 0; round < MAX_ROUNDS && open.length > 0; round++) {
    const first = round === 0;
    let out: Edits;

    if (isSample(cfg)) {
      out = {
        edits: open.map((o) => ({
          action: 'rewrite' as const,
          ref: o.place.ref,
          property: '' as const,
          value: sampleTranslatePlace(o.place, input.targetLang, glossary, round),
          reason: round === 0
            ? `Localized to ${input.targetLang} (sample engine).`
            : `Trimmed ${input.targetLang} copy to fit character limit.`,
        })),
        cannot: first ? [`Sample localization simulates ${input.targetLang} expansion and glossary substitution. For a real translation, add a model under Connections > Draft writer.`] : [],
      };
    } else {
      const request = {
        task: 'localize',
        round,
        sourceLang: start.lang,
        targetLang: input.targetLang,
        glossary,
        ...(first ? {} : { note: 'Only these items are left. Fix each refusal and return only these items.' }),
        copy: viewsOf(open),
      };
      const res = await softly(first, () => ask(cfg, {
        system,
        request,
        schema: EDITS_SCHEMA,
        shape: Edits,
        signal: input.signal,
        meta: { brand: ctx.brand },
      }));
      if (typeof res === 'string') {
        cannot.push(`Some translations could not be finished. ${res}`);
        break;
      }
      out = res;
    }

    if (first) cannot.push(...out.cannot.slice(0, 10).map((x) => x.slice(0, 500)).filter(Boolean));
    const byRef = new Map(open.map((p) => [p.place.ref, p]));
    const retry: OpenPlace[] = [];
    const declined: Refusal[] = [];
    const seen = new Set<string>();
    let ok = 0;
    waiting = first ? [] : waiting.filter((w) => !out.edits.some((e) => e.ref === w.path));

    for (const e of out.edits.slice(0, Math.max(MAX_CHANGES, places.length))) {
      if (e.action !== 'rewrite') {
        const r = notOffered(start, e.ref);
        declined.push(r);
        ws.refused.push(r);
        continue;
      }
      const at = byRef.get(e.ref);
      if (!at && offered.has(e.ref)) continue;
      if (!at) {
        const r = { ...notOffered(start, e.ref), text: e.value.slice(0, 500) };
        declined.push(r);
        ws.refused.push(r);
        continue;
      }
      if (seen.has(e.ref)) continue;
      seen.add(e.ref);
      answered.add(e.ref);

      const w = writeOp(at.place, e.value);
      const localDeclines: Declined[] = [];
      if (!e.value.trim()) localDeclines.push(refuse('empty', 'No translation was returned.', e.ref));
      localDeclines.push(...strays(guard, e.value, w.links.after, e.ref));
      localDeclines.push(...lost({ text: at.place.view.current, links: w.links.before }, { text: e.value, links: w.links.after }, e.ref));

      // The sample writer can't repair these, so only a model is asked to.
      const flags = figureFlags(w.before, w.after), asks = first && !isSample(cfg);
      const doubts = asks ? [
        ...flags.map((f) => (f.type === 'added' ? refuse('new-fact', `"${f.text}" is not in the source. Remove it.`, e.ref) : refuse('dropped-fact', `Keep the figure "${f.text}", written the way ${input.targetLang} writes it.`, e.ref))),
        ...checkGlossaryAdherence([at.place], new Map([[e.ref, w.after]]), glossary).filter((g) => !g.matched).map((g) => refuse('glossary', `Use "${g.expected}" for "${g.source}".`, e.ref)),
      ] : [];
      const d = await ws.offer({
        key: at.place.ref,
        kind: at.place.field === 'setting' ? 'setting' : at.place.dynamicId ? 'audience' : 'copy',
        target: at.place.target,
        before: w.before,
        after: w.after,
        reason: e.reason,
        op: w.op,
        flags,
        notes: w.notes,
      }, localDeclines, doubts);

      if (d.length) {
        const rep = report(d, at.place.target, e.value);
        declined.push(...rep);
        waiting.push(...rep.map((x) => ({ ...x, path: e.ref })));
        retry.push({ ...at, problem: d.map((x) => x.message).join(' ') });
      } else if (w.before !== w.after) {
        ok++;
      }
    }

    // A line that never arrived gets one more request.
    if (first) retry.push(...open.filter((p) => !seen.has(p.place.ref)).map((p) => ({ ...p, problem: 'No translation was returned for this item.' })));
    rounds.push(toRound(open.length, ok, declined));
    open = retry;
  }

  await ws.replay();
  const skipped = places.filter((p) => !answered.has(p.ref)).map((p) => p.target.label);
  if (skipped.length) cannot.push(`No translation came back for ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ` and ${skipped.length - 5} more` : ''}. That copy stays as it is.`);
  const changes = ws.changes();
  const translatedByRef = new Map<string, string>();
  const placeByRef = new Map(places.map((p) => [p.ref, p]));
  for (const item of ws.items) {
    translatedByRef.set(item.key, item.after);
  }

  const expansionFlags: ExpansionFlag[] = [];
  for (const [ref, translated] of translatedByRef.entries()) {
    const place = placeByRef.get(ref);
    if (place) expansionFlags.push(...computeExpansionFlags(place, translated));
  }

  const glossaryChecks = checkGlossaryAdherence(places, translatedByRef, glossary);
  const disclaimerReview = buildDisclaimerReview(start, ctx, input.targetLang);

  return {
    sourceLang: start.lang,
    targetLang: input.targetLang,
    changes,
    doc: { ...ws.doc, lang: input.targetLang },
    refused: [...ws.refused, ...waiting.filter((w) => !ws.has(w.path))],
    cannot,
    rounds,
    expansionFlags,
    glossaryChecks,
    disclaimerReview,
    writer: writerOf(cfg),
  };
}
