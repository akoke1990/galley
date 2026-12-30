'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Channel, ModuleDef } from '@galley/ast';
import { post } from '@/lib/api';
import { elementsOf, summary } from '@/lib/doc';
import { Icon, type IconName } from '@/ui/icons';
import { Button, Check, Field, FilePick, Modal, Note, Select, Tag, Text, useAction, useToast } from '@/ui/kit';

interface ImportResult {
  def: ModuleDef;
  warnings: string[];
  saved: boolean;
}

/** Turns pasted HTML or MJML into a draft module. It shows what was found, and names what was left out, before anything is saved. */
export function ImportModuleModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [customKey, setCustomKey] = useState('');
  const [category, setCategory] = useState('imported');
  const [role, setRole] = useState<ModuleDef['role']>('content');
  const [channels, setChannels] = useState<Channel[]>(['email']);
  const [html, setHtml] = useState('');
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const { busy, run } = useAction();
  const toast = useToast();

  const slug = (customKey || name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

  const payload = (save: boolean) => ({
    html,
    key: slug || 'imported_module',
    name: name.trim() || 'Imported module',
    category: category.trim() || 'imported',
    role,
    channels,
    save,
  });

  const runPreview = () => run('preview', async () => {
    const res = await post<ImportResult>('/v1/modules/import', payload(false));
    setPreview(res);
  });

  const saveDraft = () => run('save', async () => {
    const res = await post<ImportResult>('/v1/modules/import', payload(true));
    toast(`Saved “${res.def.name}” as draft v${res.def.version}.`, 'go');
    await onSaved();
    onClose();
    router.push(`/admin/modules/${res.def.key}`);
  });

  const close = () => { setPreview(null); onClose(); };
  const els = preview ? elementsOf(preview.def) : [];

  return <Modal open={open} onClose={close} title="Import HTML or MJML module" wide>
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void runPreview(); }}>
      <p className="text-sm text-soft">Paste the HTML or MJML of one section. Galley turns it into parts you can edit, and tells you what it leaves out.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Text label="Module name" value={name} onChange={(e) => { setName(e.target.value); setPreview(null); }} placeholder="Hero announcement" required maxLength={120} />
        <Text label="Module key (optional)" value={customKey} onChange={(e) => { setCustomKey(e.target.value); setPreview(null); }} placeholder={slug || 'hero_announcement'} hint={slug ? `Will be saved as ${slug}` : undefined} className="font-mono" maxLength={80} />
        <Text label="Category" value={category} onChange={(e) => setCategory(e.target.value)} maxLength={60} />
        <Select label="Role" value={role} onChange={(v) => setRole(v as ModuleDef['role'])} options={[{ value: 'header', label: 'Header' }, { value: 'content', label: 'Content' }, { value: 'footer', label: 'Footer' }]} />
      </div>

      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-1 text-sm font-semibold">Channels</legend>
        {([['email', 'Email'], ['landing_page', 'Landing pages'], ['signature', 'Signatures']] as const).map(([c, lbl]) => (
          <Check key={c} label={lbl} checked={channels.includes(c)} onChange={(on) => { const next = on ? [...channels, c] : channels.filter((x) => x !== c); if (next.length) setChannels(next); }} />
        ))}
      </fieldset>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold">HTML or MJML source</span>
          <FilePick label="Load HTML or MJML file" text="Load file" icon="file" accept=".html,.htm,.mjml,.txt" onPick={(f) => { if (f) void f.text().then((txt) => { setHtml(txt); setPreview(null); if (!name) setName(f.name.replace(/\.[^.]+$/, '')); }); }} />
        </div>
        <Field label="Markup" hint="Supports standard email tables and <mj-section> / <mj-text> / <mj-button> / <mj-image> tags">{(a) => <textarea {...a} rows={8} required className="field font-mono text-xs" placeholder="<mj-section><mj-column><mj-text>Hello</mj-text></mj-column></mj-section>" value={html} onChange={(e) => { setHtml(e.target.value); setPreview(null); }} />}</Field>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!html.trim() || !name.trim()} busy={busy === 'preview'}>Preview</Button>
        {preview && <Button look="main" icon="check" busy={busy === 'save'} onClick={() => void saveDraft()}>Save as draft</Button>}
        <Button look="quiet" onClick={close}>Cancel</Button>
      </div>

      {preview && <div className="space-y-3 border-t border-line pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">What Galley found</h3>
          <Tag tone="go">{preview.def.rows.length} {preview.def.rows.length === 1 ? 'row' : 'rows'}</Tag>
          <Tag>{els.length} {els.length === 1 ? 'part' : 'parts'}</Tag>
          <span className="font-mono text-xs text-soft">{preview.def.key}</span>
        </div>

        {preview.warnings.length > 0 && <Note tone="wait">
          <p className="font-semibold">Check before you save</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 break-words">{preview.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </Note>}

        <ul className="divide-y divide-line overflow-hidden rounded-xl shadow-[0_0_0_1px_var(--color-line)]">
          {els.map((el) => (
            <li key={el.id} className="flex items-center gap-3 px-3.5 py-2 text-sm">
              <Icon n={el.type as IconName} className="text-soft" />
              <div className="min-w-0 flex-1">
                <span className="font-semibold">{el.name ?? el.type}</span>
                {summary(el) && <span className="block truncate text-xs text-soft">{summary(el)}</span>}
              </div>
              <Tag>{el.type}</Tag>
            </li>
          ))}
        </ul>
      </div>}
    </form>
  </Modal>;
}
