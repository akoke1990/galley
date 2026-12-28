/** Puts a signature on the clipboard as formatted content, with plain text beside it for programs that want that. */
export async function copySignature(s: { html: string; text: string }): Promise<void> {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([s.html], { type: 'text/html' }), 'text/plain': new Blob([s.text], { type: 'text/plain' }) })]); return; }
  // Older browsers copy a selection only. The event lets both kinds through.
  const put = (e: ClipboardEvent) => { e.preventDefault(); e.clipboardData?.setData('text/html', s.html); e.clipboardData?.setData('text/plain', s.text); };
  document.addEventListener('copy', put); try { if (!document.execCommand('copy')) throw new Error('Your browser did not allow copying. Download the file instead.'); } finally { document.removeEventListener('copy', put); }
}
const file = (name: string) => name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'signature';
export function downloadSignature(s: { html: string }, name: string): void {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([`<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8"></head>\n<body>\n${s.html}\n</body>\n</html>\n`], { type: 'text/html' }));
  a.href = url; a.download = `signature-${file(name)}.html`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
