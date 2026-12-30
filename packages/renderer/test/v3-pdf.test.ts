import { afterAll, describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument } from 'pdf-lib';
import { sha256 } from '@galley/ast';
import { renderApprovalRecordHtml } from '../../compiler/src/index.js';
import { closeRenderer, renderEvidencePdf } from '../src/index.js';

afterAll(closeRenderer);

describe('renderEvidencePdf', () => {
  const html = renderApprovalRecordHtml({
    schemaVersion: 'galley.evidence.v2', issuedAt: '2026-12-29T17:35:00.000Z', workspace: { id: 'ws', name: 'Acme Global Financial' },
    document: { id: 'email_v3_01', name: 'Spring Wealth Briefing', channel: 'email', lang: 'en-US', version: 5, contentHash: sha256('content'), outputHash: sha256('output') },
    approval: { reviewId: 'rev', requestedBy: 'Sam Whitlock', requestedAt: '2026-12-29T17:00:00.000Z', stages: [{ stage: 'Brand', name: 'Mina Farouk', invitedBy: null, at: '2026-12-29T17:22:00.000Z', note: 'Approved.' }, { stage: 'Legal', name: 'Jordan Pryce', invitedBy: null, at: '2026-12-29T17:25:00.000Z', note: null }] },
    checks: { checkedAt: '2026-12-29T17:35:00.000Z', versions: ['Standard'], rules: [{ rule: 'contrast', looksFor: 'Text stands out', wcag: '1.4.3', blocks: true, findings: [] }] },
    auditLog: { entries: 77, head: sha256('head') }, deployments: [],
  });

  it('prints the approval record as a PDF with text that can be selected', async () => {
    const pdf = await renderEvidencePdf(html, { title: 'Approval record: Spring Wealth Briefing' });
    expect(Buffer.from(pdf.subarray(0, 5)).toString('ascii')).toBe('%PDF-'); expect((await PDFDocument.load(pdf)).getTitle()).toBe('Approval record: Spring Wealth Briefing');
    const doc = await getDocument({ data: pdf.slice(), useSystemFonts: true }).promise, text = (await (await doc.getPage(1)).getTextContent()).items.map((x) => ('str' in x ? x.str : '')).join('');
    for (const x of ['Spring Wealth Briefing', sha256('content'), 'Mina Farouk', 'Jordan Pryce', sha256('head')]) expect(text).toContain(x);

    // A4 is about 595 points wide.
    expect(Math.abs((await PDFDocument.load(await renderEvidencePdf(html, { format: 'A4' }))).getPage(0).getWidth() - 595.28)).toBeLessThan(2);
  }, 60_000);
});
