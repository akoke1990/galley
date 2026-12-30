'use client';
import { useState, type ReactNode } from 'react';
import type { BrandBook, ModuleDef } from '@galley/ast';
import { post } from '@/lib/api';
import { elementsOf } from '@/lib/doc';
import { Button, Field, Modal, Note, Panel, Tag, Text, Working, useAction, useToast } from '@/ui/kit';

/** Where a proposed value came from. The API's `origins` has the Brand Book's shape, with one of these in place of each value. */
interface Origin { kind: 'read' | 'typed' | 'worked_out' | 'model' | 'default'; where?: string }
interface BootstrapPreview {
  brand: BrandBook;
  origins: {
    name: Origin; palette: Origin[]; fonts: { heading: Origin; body: Origin }; logos: Origin[]; disclaimers: Origin[]; prohibited: Origin[]; allowedDomains: Origin[];
    voice: { description: Origin; maxExclamations: Origin; maxSentenceWords: Origin; avoidAllCaps: Origin; preferred: Origin[] };
    darkMode: Origin; legalLine: Origin;
  };
  sources: { name: string; state: 'read' | 'nothing_found' | 'not_read'; found: string[]; note?: string }[];
  modules: ModuleDef[];
  /** The key each starter module will be saved under, in the same order. */
  module_keys: string[];
  summary: { notes: string[] };
  writer: { label: string; sample: boolean };
}
interface Created { brand: BrandBook; applied: { brand_book_id: string; module_keys: string[] } }

interface PastEmailInput { name: string; html: string }

const STATE = { read: ['Read', 'go'], nothing_found: ['Nothing found', 'wait'], not_read: ['Not read', 'stop'] } as const;
const ORIGIN = { read: '', typed: 'You typed this', worked_out: 'Worked out', model: 'Suggested by AI', default: 'Starting value' } as const;

/** Says where a value came from. Only values Galley chose itself are tagged, so they are the ones that stand out. */
function From({ o }: { o: Origin }) {
  if (o.kind === 'read') return <span className="text-xs text-soft">{o.where}</span>;
  if (o.kind === 'typed') return <span className="text-xs text-soft">{ORIGIN.typed}</span>;
  return <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-soft"><Tag tone={o.kind === 'default' ? 'wait' : 'plain'}>{ORIGIN[o.kind]}</Tag>{o.where}</span>;
}
const Row = ({ label, o, children }: { label: string; o: Origin; children: ReactNode }) => <div className="min-w-0"><dt className="text-xs text-soft">{label}</dt><dd className="font-medium break-words">{children}</dd><dd><From o={o} /></dd></div>;

/** Proposes a Brand Book and five starter modules from a website, past emails or guidelines, and shows where each value came from. */
export function BootstrapModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (brandBookId: string) => Promise<void> }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [websiteHtml, setWebsiteHtml] = useState('');
  const [pastEmails, setPastEmails] = useState<PastEmailInput[]>([]);
  const [guidelineText, setGuidelineText] = useState('');
  const [prefix, setPrefix] = useState('');
  const [preview, setPreview] = useState<BootstrapPreview | null>(null);
  const { busy, run } = useAction();
  const toast = useToast();

  const resetAndClose = () => { setPreview(null); onClose(); };

  const cleanPrefix = prefix.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const canAnalyze = Boolean(url.trim() || websiteHtml.trim() || pastEmails.some((e) => e.html.trim()) || guidelineText.trim());

  const analyze = () => run('analyze', async () => {
    const cleanEmails = pastEmails.filter((e) => e.html.trim()).map((e, i) => ({ name: e.name.trim() || `Past email ${i + 1}`, html: e.html }));
    setPreview(await post<BootstrapPreview>('/v1/brand-books/bootstrap', {
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(url.trim() ? { website_url: url.trim() } : {}),
      ...(websiteHtml.trim() ? { website_html: websiteHtml } : {}),
      ...(cleanEmails.length ? { past_emails: cleanEmails } : {}),
      ...(guidelineText.trim() ? { guideline_text: guidelineText } : {}),
      ...(cleanPrefix ? { module_prefix: cleanPrefix } : {}),
      apply: false,
    }));
  });

  /** Saves the preview itself. Reading the sources again could give something nobody has checked. */
  const create = (p: BootstrapPreview) => run('apply', async () => {
    const res = await post<Created>('/v1/brand-books/bootstrap', {
      apply: true,
      reviewed: { brand: p.brand, rationales: Object.fromEntries(p.modules.map((m) => [m.key, m.rationale])) },
      ...(cleanPrefix ? { module_prefix: cleanPrefix } : {}),
    });
    toast(`Created “${res.brand.name}” and ${res.applied.module_keys.length} starter modules.`, 'go');
    setPreview(null);
    await onCreated(res.applied.brand_book_id);
  });

  return <Modal open={open} onClose={resetAndClose} title={preview ? `Preview · ${preview.brand.name}` : 'Start from your website or emails'} wide>
    {!preview ? (
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void analyze(); }}>
        <p className="text-sm text-soft">Give Galley a web page, past emails or your guidelines. It reads the colors, fonts, links and legal lines it can find there, and fills the rest with starting values. The preview marks which is which, and nothing is saved until you create it.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Text label="Brand name (optional)" value={name} onChange={(e) => setName(e.target.value)} placeholder="Leave empty and Galley finds it" maxLength={80} />
          <Text label="Website URL (optional)" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://acme.example" />
        </div>
        <Field label="Or paste website HTML (optional)" hint="Helpful if your site sits behind a login or firewall">{(a) => <textarea {...a} rows={4} className="field font-mono text-xs" placeholder="<html>..." value={websiteHtml} onChange={(e) => setWebsiteHtml(e.target.value)} />}</Field>

        <div className="space-y-2.5 border-t border-line pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h3 className="text-sm font-semibold">Emails you have sent (optional)</h3><p className="text-xs text-soft">Up to 5. Emails carry their colors, fonts and legal lines inside them, so they often give more than a web page does.</p></div>
            {pastEmails.length < 5 && <Button small icon="plus" onClick={() => setPastEmails([...pastEmails, { name: `Email ${pastEmails.length + 1}`, html: '' }])}>Add past email</Button>}
          </div>
          {pastEmails.map((em, i) => (
            <div key={i} className="space-y-2 rounded-xl border border-line bg-well p-3">
              <div className="flex items-center gap-2">
                <input aria-label={`Past email ${i + 1} name`} className="field !py-1 text-sm" value={em.name} onChange={(e) => setPastEmails(pastEmails.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} />
                <Button small look="quiet" onClick={() => setPastEmails(pastEmails.filter((_, n) => n !== i))}>Remove</Button>
              </div>
              <textarea aria-label={`Past email ${i + 1} HTML`} rows={3} className="field font-mono text-xs" placeholder="Paste email HTML…" value={em.html} onChange={(e) => setPastEmails(pastEmails.map((x, n) => (n === i ? { ...x, html: e.target.value } : x)))} />
            </div>
          ))}
        </div>

        <div className="grid gap-4 border-t border-line pt-3 sm:grid-cols-2">
          <Field label="Guideline notes (optional)">{(a) => <textarea {...a} rows={2} className="field text-sm" placeholder="Never say guaranteed returns…" value={guidelineText} onChange={(e) => setGuidelineText(e.target.value)} />}</Field>
          <Text label="Module key prefix (optional)" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="acme" hint={cleanPrefix ? `Starter modules will be saved as ${cleanPrefix}_header, ${cleanPrefix}_hero…` : 'Lowercase letters, numbers, and underscores. If a key is taken, Galley adds the brand’s name.'} maxLength={20} />
        </div>

        {busy === 'analyze' && <Working what="Reading your brand" />}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="main" icon="spark" disabled={!canAnalyze} busy={busy === 'analyze'}>Suggest a Brand Book</Button>
          <Button onClick={resetAndClose}>Cancel</Button>
        </div>
      </form>
    ) : (
      <div className="space-y-5">
        <Proposal p={preview} />
        <div className="flex flex-wrap gap-2">
          <Button look="main" icon="check" busy={busy === 'apply'} onClick={() => void create(preview)}>Create the Brand Book and modules</Button>
          <Button onClick={() => setPreview(null)}>Back</Button>
        </div>
      </div>
    )}
  </Modal>;
}

function Proposal({ p }: { p: BootstrapPreview }) {
  const { brand, origins } = p, dm = brand.darkMode, unread = p.sources.some((x) => x.state === 'not_read');
  const words = [...brand.prohibited.map((x, i) => ({ text: `Never “${x.term}”${x.suggestion ? `, use “${x.suggestion}”` : ''}`, o: origins.prohibited[i]! })), ...brand.voice.preferred.map((x, i) => ({ text: `“${x.use}” instead of “${x.avoid}”`, o: origins.voice.preferred[i]! }))];
  return <>
    <Panel title="What Galley read">
      <ul className="space-y-3 text-sm">{p.sources.map((x) => (
        <li key={x.name} className="space-y-0.5">
          <p className="flex flex-wrap items-center gap-2"><span className="font-semibold">{x.name}</span><Tag tone={STATE[x.state][1]}>{STATE[x.state][0]}</Tag><span className="text-soft">{x.found.join(', ')}</span></p>
          {x.note && <p className="text-soft">{x.note}</p>}
        </li>
      ))}</ul>
      {unread && <p className="mt-3 text-sm">To use the page anyway, open it in your browser, view its source, and paste that in on the previous screen.</p>}
    </Panel>

    {p.summary.notes.length > 0 && <Note tone="wait"><ul className="space-y-1">{p.summary.notes.map((n) => <li key={n}>{n}</li>)}</ul></Note>}

    <Panel title="Palette">
      <ul className="grid gap-2.5 text-sm sm:grid-cols-2">{brand.palette.map((c, i) => (
        <li key={c.hex} className="flex items-start gap-2.5 rounded-xl bg-well p-2.5">
          <span aria-hidden className="size-8 shrink-0 rounded-full border border-edge/40" style={{ background: c.hex }} />
          <div className="min-w-0"><p><span className="font-medium">{c.name}</span> <span className="font-mono text-xs text-soft">{c.hex}</span></p><From o={origins.palette[i]!} /></div>
        </li>
      ))}</ul>
    </Panel>

    {dm && <Panel title="Dark mode colors" action={<From o={origins.darkMode} />}>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_15rem]">
        <ul className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
          {([['pageBackground', 'Page'], ['surface', 'Surface'], ['text', 'Text'], ['mutedText', 'Muted text'], ['accent', 'Accent'], ['accentText', 'Button text']] as const).map(([k, lbl]) => dm[k] ? (
            <li key={k} className="flex items-center gap-2 rounded-lg bg-well p-2">
              <span aria-hidden className="size-5 shrink-0 rounded border border-edge/40" style={{ background: dm[k] }} />
              <div className="min-w-0"><p className="text-xs text-soft">{lbl}</p><p className="font-mono text-xs">{dm[k]}</p></div>
            </li>
          ) : null)}
        </ul>
        <div className="rounded-xl p-4" style={{ background: dm.pageBackground ?? '#0F172A' }}>
          <div className="space-y-2 rounded-lg p-3" style={{ background: dm.surface ?? '#1E293B', color: dm.text ?? '#F8FAFC' }}>
            <p className="text-sm font-semibold">{brand.name}</p>
            <p className="text-xs" style={{ color: dm.mutedText ?? dm.text ?? '#CBD5E1' }}>How an email looks in dark mode.</p>
            <span className="inline-block rounded px-2.5 py-1 text-xs font-semibold" style={{ background: dm.accent ?? '#38BDF8', color: dm.accentText ?? '#0F172A' }}>Primary button</span>
          </div>
        </div>
      </div>
    </Panel>}

    <Panel title="Name, fonts, logo and links">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <Row label="Brand name" o={origins.name}>{brand.name}</Row>
        {brand.logos.map((l, i) => <Row key={l.src} label="Logo" o={origins.logos[i]!}>{l.src} <span className="font-normal text-soft">({l.width} × {l.height})</span></Row>)}
        <Row label="Heading font" o={origins.fonts.heading}>{brand.fonts.heading}</Row>
        <Row label="Body font" o={origins.fonts.body}>{brand.fonts.body}</Row>
        {brand.allowedDomains.map((x, i) => <Row key={x} label="Links may go to" o={origins.allowedDomains[i]!}>{x}</Row>)}
      </dl>
    </Panel>

    <Panel title="Voice and wording rules">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <Row label="Voice" o={origins.voice.description}>{brand.voice.description}</Row>
        <Row label="Longest sentence" o={origins.voice.maxSentenceWords}>{brand.voice.maxSentenceWords} words</Row>
        <Row label="Exclamation marks allowed" o={origins.voice.maxExclamations}>{brand.voice.maxExclamations}</Row>
        <Row label="Words in all capitals" o={origins.voice.avoidAllCaps}>{brand.voice.avoidAllCaps ? 'Not allowed' : 'Allowed'}</Row>
      </dl>
      {words.length > 0 && <ul className="mt-4 space-y-2 border-t border-line pt-4 text-sm">{words.map((x) => <li key={x.text}><p className="font-medium">{x.text}</p><From o={x.o} /></li>)}</ul>}
    </Panel>

    <Panel title="Legal text">
      {brand.disclaimers.length > 0 ? (
        <ul className="space-y-3 text-sm">{brand.disclaimers.map((x, i) => <li key={i}><p>{x.text}</p><From o={origins.disclaimers[i]!} /></li>)}</ul>
      ) : (
        <p className="text-sm"><From o={origins.legalLine} /> The locked footer holds sample text until you add yours.</p>
      )}
    </Panel>

    <Panel title={`Starter modules (${p.modules.length})`}>
      <p className="mb-2 text-sm text-soft">Galley’s own layouts, filled in with the brand above. They are saved as drafts.</p>
      <ul className="divide-y divide-line">
        {p.modules.map((m, n) => (
          <li key={m.key} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
            <div className="min-w-0">
              <p className="font-semibold">{m.name} <span className="font-mono text-xs font-normal text-soft">{p.module_keys[n]}</span></p>
              <p className="text-xs text-soft">{m.rationale}</p>
            </div>
            <span className="flex items-center gap-1.5"><Tag>{m.role}</Tag><Tag>{elementsOf(m).length} parts</Tag></span>
          </li>
        ))}
      </ul>
    </Panel>

    {p.writer.sample && <Note>The built-in sample writer reads your sources with fixed rules. For suggested voice rules and words to avoid, add a model under Connections &gt; Draft writer.</Note>}
  </>;
}
