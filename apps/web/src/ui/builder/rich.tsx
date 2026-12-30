'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Channel, RichBlock } from '@galley/ast';
import { banned, plain } from '@/lib/doc';
import { fill, read } from '@/lib/rich';
import { EMAIL_LINKS, MERGE_TAGS } from '@/lib/tags';
import { Icon } from '../icons';
import { Button, Check, Tip } from '../kit';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const normalizeUrl = (raw: string) => { const s = raw.trim(); if (!s) return ''; return /^(https?:|mailto:|tel:|#|{{)/i.test(s) ? s : `https://${s}`; };
const findAnchor = (node: Node | null, stop: HTMLElement): HTMLAnchorElement | null => {
  let n: Node | null = node;
  while (n && n !== stop) {
    if (n.nodeType === 1 && (n as HTMLElement).tagName === 'A') return n as HTMLAnchorElement;
    n = n.parentNode;
  }
  return null;
};

/** One formatting button. Pressing it with a pointer must not take focus from the text, and Enter, Space or a screen reader must work it too. */
function Tool({ name, on, menu, disabled, children, run }: { name: string; on?: boolean; /** The id of the menu it opens. */ menu?: string; disabled?: boolean; children: ReactNode; run: (byKey: boolean) => void }) {
  return <Tip label={name}><button type="button" data-tool aria-label={name} disabled={disabled} {...(menu ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': !!on, 'aria-controls': on ? menu : undefined } : on === undefined ? {} : { 'aria-expanded': on })} onMouseDown={(e) => e.preventDefault()} onClick={(e) => run(e.detail === 0)} className={`grid h-7 min-w-7 flex-1 place-items-center rounded-md text-xs font-bold transition-colors disabled:text-edge ${on ? 'bg-act-wash text-act-dark' : 'text-ink-2 hover:bg-act-wash hover:text-act-dark'}`}>{children}</button></Tip>;
}
/** Moves focus along a row or list of controls with the arrow keys, Home and End. */
const along = (e: React.KeyboardEvent<HTMLElement>, what: string, back: string, next: string) => {
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(what)].filter((x) => !x.hasAttribute('disabled')), i = all.indexOf(document.activeElement as HTMLElement), to = e.key === next ? i + 1 : e.key === back ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
  if (to === null || i < 0) return; e.preventDefault(); all[(to + all.length) % all.length]!.focus();
};

/** Text editing in a side panel. `onDraft` hears every change. `onChange` hears the result once focus leaves the editor and its popovers. */
export function RichEditor({
  value,
  onChange,
  onDraft,
  disabled,
  invalid,
  label,
  channel = 'email',
  extra,
  allowedDomains,
  prohibited,
  maxChars,
  trackingEnabled,
}: {
  /** Shown under the text. `put` writes markup where the cursor is, or at the end. */
  extra?: (put: (html: string) => void) => ReactNode;
  value: RichBlock[];
  onChange: (b: RichBlock[]) => void;
  onDraft?: (b: RichBlock[]) => void;
  disabled?: boolean;
  /** These words were turned down, and the reason is shown above. */
  invalid?: boolean;
  label: string;
  /** Unsubscribe and view-in-browser links exist only in email. */
  channel?: Channel;
  allowedDomains?: string[];
  prohibited?: { term: string; reason: string; suggestion?: string }[];
  maxChars?: number;
  trackingEnabled?: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null), ref = useRef<HTMLDivElement>(null), linkInput = useRef<HTMLInputElement>(null), menu = useRef<HTMLDivElement>(null), opener = useRef<HTMLElement | null>(null);
  const savedRange = useRef<Range | null>(null), editingAnchor = useRef<HTMLAnchorElement | null>(null), typed = useRef(false), shown = useRef('');
  const key = JSON.stringify(value), menuId = useId();
  const [liveText, setLiveText] = useState(() => plain(value));
  const [popover, setPopover] = useState<'link' | 'merge' | null>(null);
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkUtm, setLinkUtm] = useState(true);
  const [hasExistingLink, setHasExistingLink] = useState(false);

  const show = (k: string) => {
    if (!ref.current || shown.current === k) return;
    const blocks = JSON.parse(k) as RichBlock[];
    shown.current = k; fill(ref.current, blocks); setLiveText(plain(blocks));
  };
  // Text someone is working in is never replaced under the cursor. It catches up when they leave.
  useEffect(() => { if (!wrapRef.current?.contains(document.activeElement)) show(key); }, [key]);

  useEffect(() => {
    if (popover === 'link') requestAnimationFrame(() => { linkInput.current?.focus(); linkInput.current?.select(); });
    if (popover === 'merge') requestAnimationFrame(() => menu.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus());
  }, [popover]);

  const emitDraft = () => {
    if (!ref.current) return;
    const blocks = read(ref.current);
    typed.current = true; shown.current = JSON.stringify(blocks); setLiveText(plain(blocks));
    onDraft?.(blocks);
  };

  const captureRange = () => {
    const el = ref.current, sel = window.getSelection();
    if (el && sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) savedRange.current = sel.getRangeAt(0).cloneRange();
    return savedRange.current;
  };

  const restoreRange = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return;
    if (savedRange.current && el.contains(savedRange.current.commonAncestorContainer)) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    } else {
      const to = el.lastElementChild ?? el;
      sel.selectAllChildren(to);
      sel.collapseToEnd();
    }
  };

  // From the keyboard the button has the focus, so the text gets it back, with the same words selected, before anything is done to them.
  const run = (c: string, v?: string) => {
    if (ref.current !== document.activeElement) restoreRange();
    document.execCommand('defaultParagraphSeparator', false, 'p');
    document.execCommand(c, false, v);
    emitDraft();
  };

  const put = (html: string) => { if (ref.current && !disabled) run('insertHTML', html); };

  const close = () => { setPopover(null); if (opener.current) opener.current.focus(); else restoreRange(); };

  const openLink = () => {
    if (disabled) return;
    if (popover === 'link') { close(); return; }
    const range = captureRange(), el = ref.current;
    const anchor = el && range ? findAnchor(range.commonAncestorContainer, el) : null;
    editingAnchor.current = anchor;
    setHasExistingLink(!!anchor);
    if (anchor) {
      setLinkUrl(anchor.getAttribute('href') ?? 'https://');
      const meta = anchor.dataset.link ? (JSON.parse(anchor.dataset.link) as { trackingDisabled?: boolean }) : undefined;
      setLinkUtm(!meta?.trackingDisabled);
    } else {
      setLinkUrl(allowedDomains?.[0] ? `https://${allowedDomains[0]}/` : 'https://');
      setLinkUtm(true);
    }
    setPopover('link');
  };

  const applyLink = () => {
    const url = normalizeUrl(linkUrl), el = ref.current;
    if (!url || !el) return;
    const meta = JSON.stringify(linkUtm ? { url } : { url, trackingDisabled: true });
    setPopover(null);
    const existing = editingAnchor.current;
    if (existing && el.contains(existing) && (!savedRange.current || savedRange.current.collapsed)) {
      existing.setAttribute('href', url);
      existing.dataset.link = meta;
      restoreRange();
      emitDraft();
      return;
    }
    restoreRange();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && sel.getRangeAt(0).collapsed) {
      run('insertHTML', `<a href="${esc(url)}" data-link="${esc(meta)}">${esc(url)}</a>`);
    } else {
      document.execCommand('createLink', false, url);
      for (const a of el.querySelectorAll<HTMLAnchorElement>('a')) {
        if (a.getAttribute('href') === url) a.dataset.link = meta;
      }
      emitDraft();
    }
    editingAnchor.current = null;
  };

  const removeLink = () => {
    const el = ref.current, existing = editingAnchor.current;
    setPopover(null);
    if (existing && el && el.contains(existing)) {
      const parent = existing.parentNode;
      if (parent) {
        while (existing.firstChild) parent.insertBefore(existing.firstChild, existing);
        parent.removeChild(existing);
      }
      el.focus();
      emitDraft();
    } else {
      restoreRange();
      run('unlink');
    }
    editingAnchor.current = null;
    setHasExistingLink(false);
  };

  const insertMerge = (html: string) => { setPopover(null); restoreRange(); run('insertHTML', html); };
  const open = (what: 'link' | 'merge', byKey: boolean) => {
    opener.current = byKey ? (document.activeElement as HTMLElement) : null;
    if (what === 'link') openLink(); else if (popover === 'merge') close(); else { captureRange(); setPopover('merge'); }
  };

  const prohibitedHit = prohibited?.length && !invalid ? banned(liveText, prohibited) : undefined;
  const overMax = !!maxChars && liveText.length > maxChars;
  const nearMax = !!maxChars && !overMax && liveText.length >= maxChars * 0.85;
  return (
    <div
      ref={wrapRef}
      className={`rounded-ctl border bg-sheet focus-within:ring-3 ${prohibitedHit || overMax || invalid ? 'border-stop focus-within:border-stop focus-within:ring-stop-line' : 'border-edge focus-within:border-act focus-within:ring-act-line'}`}
      onBlur={(e) => {
        if (wrapRef.current?.contains(e.relatedTarget as Node | null)) return;
        // Going to another window, perhaps to copy an address, leaves an open popover alone.
        if (document.hasFocus()) setPopover(null);
        if (typed.current && ref.current) { typed.current = false; onChange(read(ref.current)); } else show(key);
      }}
    >
      <div role="toolbar" aria-label={`${label} formatting`} onKeyDown={(e) => along(e, '[data-tool]', 'ArrowLeft', 'ArrowRight')} className="flex flex-wrap rounded-t-ctl border-b border-line p-1 max-md:grid max-md:grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))]">
        <Tool name="Bold" disabled={disabled} run={() => run('bold')}><Icon n="bold" size={15} /></Tool>
        <Tool name="Italic" disabled={disabled} run={() => run('italic')}><Icon n="italic" size={15} /></Tool>
        {!extra && <><Tool name="Heading 1" disabled={disabled} run={() => run('formatBlock', 'h1')}>H1</Tool><Tool name="Heading 2" disabled={disabled} run={() => run('formatBlock', 'h2')}>H2</Tool></>}
        <Tool name="Paragraph" disabled={disabled} run={() => run('formatBlock', 'p')}><Icon n="para" size={15} /></Tool>
        <Tool name="Bulleted list" disabled={disabled} run={() => run('insertUnorderedList')}><Icon n="list" size={15} /></Tool>
        <Tool name="Numbered list" disabled={disabled} run={() => run('insertOrderedList')}><Icon n="numbers" size={15} /></Tool>
        <Tool name="Add link" on={popover === 'link'} disabled={disabled} run={(k) => open('link', k)}><Icon n="link" size={15} /></Tool>
        {!extra && <Tool name="Insert merge tag" menu={menuId} on={popover === 'merge'} disabled={disabled} run={(k) => open('merge', k)}><span className="font-mono text-[11px]">{'{{'}</span></Tool>}
      </div>

      {popover === 'link' && !disabled && (
        <div
          role="region"
          aria-label="Link settings"
          data-layer
          className="space-y-2.5 border-b border-line bg-well p-2.5 text-sm motion-safe:animate-pop"
          onKeyDown={(e) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
          }}
        >
          <div className="space-y-1">
            <label className="block text-xs font-semibold text-ink-2">
              Link URL
              <input
                ref={linkInput}
                type="url"
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } }}
                placeholder="https://…"
                className="field mt-1 !py-1 text-sm"
              />
            </label>
            {!!allowedDomains?.length && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                <span className="text-xs text-soft">Allowed:</span>
                {allowedDomains.slice(0, 6).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => { setLinkUrl(`https://${d}/`); linkInput.current?.focus(); }}
                    className="rounded-md bg-sheet px-1.5 py-0.5 font-mono text-xs text-act-dark shadow-ctl hover:bg-act-wash"
                  >
                    {d}
                  </button>
                ))}
              </div>
            )}
          </div>
          {trackingEnabled !== false && <Check label="Add this campaign’s tracking" checked={linkUtm} onChange={setLinkUtm} />}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button small onClick={applyLink} disabled={!linkUrl.trim() || linkUrl.trim() === 'https://'}>Apply</Button>
            {hasExistingLink && <Button small look="stop" onClick={removeLink}>Remove link</Button>}
            <Button small look="quiet" className="ml-auto" onClick={close}>Cancel</Button>
          </div>
        </div>
      )}

      {popover === 'merge' && !disabled && (
        <div data-layer className="border-b border-line bg-well p-1.5 motion-safe:animate-pop">
          <div
            ref={menu}
            id={menuId}
            role="menu"
            aria-label="Insert merge tag"
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else if (e.key === 'Tab') setPopover(null); else along(e, '[role=menuitem]', 'ArrowUp', 'ArrowDown');
            }}
          >
            {[...MERGE_TAGS.map((t) => ({ ...t, html: esc(t.tag) })), ...(channel === 'email' ? EMAIL_LINKS.map((t) => ({ ...t, html: `<a href="${t.tag}">${t.label}</a>` })) : [])].map((t) => (
              <button
                key={t.tag}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertMerge(t.html)}
                className="flex min-h-8 w-full items-center justify-between gap-3 rounded-md px-2 py-1 text-left text-sm hover:bg-act-wash focus-visible:bg-act-wash focus-visible:outline-offset-[-2px]"
              >
                <span className="font-medium whitespace-nowrap">{t.label}</span>
                <span aria-hidden className="min-w-0 truncate font-mono text-xs text-soft">{t.html.startsWith('<a') ? 'Link' : t.tag}</span>
              </button>
            ))}
          </div>
          <p className="px-2 pt-1.5 pb-1 text-xs text-soft">The words after the bar are used when a detail is missing.</p>
        </div>
      )}

      <div
        ref={ref}
        role="textbox"
        aria-multiline
        aria-label={label}
        aria-invalid={prohibitedHit || overMax || invalid ? true : undefined}
        contentEditable={!disabled}
        suppressContentEditableWarning
        className="rich min-h-20 px-3 py-2"
        onInput={() => emitDraft()}
        onBlur={() => captureRange()}
        onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }}
      />

      {!disabled && (prohibited !== undefined || maxChars !== undefined || !extra) && (
        <div className={`flex flex-wrap items-center justify-between gap-2 border-t border-line px-2.5 py-1.5 text-xs ${extra ? '' : 'rounded-b-ctl'} ${prohibitedHit ? 'bg-stop-wash text-stop' : 'bg-well text-soft'}`}>
          <span className="min-w-0 flex-1">
            {prohibitedHit ? (
              <span className="flex items-start gap-1 font-medium"><Icon n="alert" size={13} className="mt-0.5" /><span>{prohibitedHit}</span></span>
            ) : overMax ? (
              <span className="font-medium text-stop">Over the {maxChars}-character limit</span>
            ) : (
              <span>{liveText.trim() ? `${liveText.trim().split(/\s+/).length} words` : 'No words yet'}</span>
            )}
          </span>
          <span className={`shrink-0 font-mono tabular-nums ${overMax ? 'font-semibold text-stop' : nearMax ? 'font-semibold text-wait' : ''}`}>
            {liveText.length}{maxChars ? `/${maxChars}` : ' chars'}
          </span>
        </div>
      )}

      {!disabled && extra?.(put)}
    </div>
  );
}
