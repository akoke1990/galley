import { describe, expect, it } from 'vitest';
import {
  p,
  type Doc,
  type EventBadge,
} from '@galley/ast';
import {
  NOT_FOR_SIGNATURES,
  QA_RULES,
  RULE_SAYS,
  applyOps,
  checkEventBadges,
  checksThatRan,
  runQa,
  type PolicyContext,
  type QaReport,
} from '../src/index.js';
import { brand, ctx, library } from './fixtures.js';

const makeSignatureDoc = (): Doc => ({
  channel: 'signature',
  lang: 'en-US',
  settings: { title: 'Corporate signature', subject: '', preheader: '' },
  tracking: {},
  modules: [
    {
      id: 1,
      key: 'sig_main',
      version: 1,
      name: 'Contact card',
      role: 'content',
      style: { background: '#FFFFFF' },
      rows: [
        {
          columns: [
            {
              width: 100,
              elements: [
                {
                  id: 1,
                  type: 'text',
                  name: 'Identity',
                  content: [p('{{person.name}}')],
                  style: { color: '#0B2545' },
                  guardrails: {},
                  visible: true,
                },
              ],
            },
          ],
        },
      ],
    },
  ],
});

const rules = (r: ReturnType<typeof applyOps>) => r.declined.map((d) => `${d.code}/${d.rule}`);

describe('eventBadges governance in set_signature_meta and QA', () => {
  const validBadges: EventBadge[] = [
    {
      key: 'summit_2026',
      label: 'Annual Summit 2026',
      text: 'Meet me at the Annual Summit in Boston.',
      url: 'https://www.acme.example/events/summit',
      from: '2026-05-01',
      to: '2026-06-18',
    },
    {
      key: 'one_day_forum',
      label: 'Client Forum',
      text: 'Attending the Client Forum on October 12.',
      from: '2026-10-12',
      to: '2026-10-12',
    },
  ];

  it('applies valid eventBadges via set_signature_meta and clears them via null', () => {
    const r = applyOps(makeSignatureDoc(), [{ op: 'set_signature_meta', eventBadges: validBadges }], ctx);
    expect(r.declined).toEqual([]);
    expect(r.applied).toEqual(['signatureMeta.eventBadges']);
    expect(r.doc.signatureMeta?.eventBadges).toEqual(validBadges);

    const viaNested = applyOps(
      makeSignatureDoc(),
      [{ op: 'set_signature_meta', signatureMeta: { eventBadges: [validBadges[0]!] } }],
      ctx,
    );
    expect(viaNested.declined).toEqual([]);
    expect(viaNested.doc.signatureMeta?.eventBadges).toHaveLength(1);

    const cleared = applyOps(r.doc, [{ op: 'set_signature_meta', eventBadges: null }], ctx);
    expect(cleared.declined).toEqual([]);
    expect(cleared.doc.signatureMeta).toBeUndefined();
  });

  it('rejects insecure URLs, disallowed domains, host tokens, prohibited terms, reversed dates, and duplicate keys with GUARDRAIL_VIOLATION', () => {
    const sig = makeSignatureDoc();

    const httpBadge = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Conf', text: 'Join us', url: 'http://www.acme.example/ev' }] }],
      ctx,
    );
    expect(rules(httpBadge)).toEqual(['GUARDRAIL_VIOLATION/url-insecure']);
    expect(httpBadge.doc.signatureMeta).toBeUndefined();

    const jsBadge = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Conf', text: 'Join us', url: 'javascript:alert(1)' }] }],
      ctx,
    );
    expect(rules(jsBadge)).toEqual(['GUARDRAIL_VIOLATION/url-insecure']);

    const badUrlBadge = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Conf', text: 'Join us', url: 'not-a-url' }] }],
      ctx,
    );
    expect(rules(badUrlBadge)).toEqual(['GUARDRAIL_VIOLATION/url-invalid']);

    const badDomain = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Conf', text: 'Join us', url: 'https://evil.example/ev' }] }],
      ctx,
    );
    expect(rules(badDomain)).toEqual(['GUARDRAIL_VIOLATION/link-domain']);
    expect(badDomain.declined[0]?.allowed).toEqual(['acme.example']);

    // When brand.allowedDomains is empty, any valid https URL is permitted.
    const openCtx: PolicyContext = { ...ctx, brand: { ...brand, allowedDomains: [] } };
    const openRes = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Conf', text: 'Join us', url: 'https://partner.example/ev' }] }],
      openCtx,
    );
    expect(openRes.declined).toEqual([]);
    expect(openRes.doc.signatureMeta?.eventBadges?.[0]?.url).toBe('https://partner.example/ev');

    const hostToken = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Conf', text: 'Join us', url: 'https://{{x}}.acme.example/ev' }] }],
      ctx,
    );
    expect(rules(hostToken)).toEqual(['GUARDRAIL_VIOLATION/url-host-token']);

    const prohibitedLabel = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Guaranteed returns summit', text: 'Join us' }] }],
      ctx,
    );
    expect(rules(prohibitedLabel)).toEqual(['GUARDRAIL_VIOLATION/prohibited-term']);
    expect(prohibitedLabel.declined[0]?.path).toBe('signatureMeta.eventBadges.0.label');

    const prohibitedText = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Summit', text: 'Discover guaranteed returns in Boston' }] }],
      ctx,
    );
    expect(rules(prohibitedText)).toEqual(['GUARDRAIL_VIOLATION/prohibited-term']);
    expect(prohibitedText.declined[0]?.path).toBe('signatureMeta.eventBadges.0.text');

    const reversedDates = applyOps(
      sig,
      [{ op: 'set_signature_meta', eventBadges: [{ key: 'ev1', label: 'Summit', text: 'Join us', from: '2026-06-20', to: '2026-06-01' }] }],
      ctx,
    );
    expect(rules(reversedDates)).toEqual(['GUARDRAIL_VIOLATION/date-range']);

    const dupKeys = applyOps(
      sig,
      [
        {
          op: 'set_signature_meta',
          eventBadges: [
            { key: 'dup_key', label: 'First', text: 'First event' },
            { key: 'dup_key', label: 'Second', text: 'Second event' },
          ],
        },
      ],
      ctx,
    );
    expect(rules(dupKeys)).toEqual(['GUARDRAIL_VIOLATION/duplicate-badge-key']);
  });

  it('audits pre-existing invalid eventBadges in QA for signatures', () => {
    const docWithBadBadge: Doc = {
      ...makeSignatureDoc(),
      signatureMeta: {
        eventBadges: [
          {
            key: 'bad_ev',
            label: 'Summit',
            text: 'See guaranteed returns',
            url: 'http://evil.example/x',
            from: '2026-08-10',
            to: '2026-08-01',
          },
        ],
      },
    };
    const direct = checkEventBadges(docWithBadBadge.signatureMeta!.eventBadges!, ctx);
    expect(direct.map((d) => d.rule).sort()).toEqual(['date-range', 'prohibited-term', 'url-insecure']);

    const qa = runQa(
      [{ key: 'full', label: 'Full', html: '<html><body><p>Jane</p></body></html>', doc: docWithBadBadge }],
      ctx,
    );
    expect(qa.passed).toBe(false);
    expect(qa.issues.filter((i) => i.rule === 'guardrail').length).toBeGreaterThanOrEqual(3);
  });
});

describe('the checks an approval record may mention', () => {
  const report = (issues: QaReport['issues'] = []): QaReport => ({ passed: true, checkedAt: '2026-12-29T17:21:00.000Z', variantsChecked: ['Default'], bytes: { Default: 24_500 }, issues });
  const ran = (more: Partial<Parameters<typeof checksThatRan>[1]> = {}, issues: QaReport['issues'] = []) => checksThatRan(report(issues), { channel: 'email', brand, library, html: ['<p>Hello</p>'], ...more });
  const names = (x: ReturnType<typeof checksThatRan>) => x.map((c) => c.rule);

  it('knows when every rule runs, so a new one can’t slip in unsaid', () => {
    expect(Object.keys(RULE_SAYS).sort()).toEqual(Object.keys(QA_RULES).sort());
  });

  it('leaves out rules this library switched off', () => {
    expect(names(ran())).toContain('voice');
    expect(names(ran({ library: { ...library, qa: { voice: 'off' } } }))).not.toContain('voice');
  });

  it('leaves out rules that are not for this kind of work', () => {
    const signature = names(ran({ channel: 'signature' })), page = names(ran({ channel: 'landing_page' })), email = names(ran());
    for (const rule of NOT_FOR_SIGNATURES) expect(signature, rule).not.toContain(rule);
    expect(signature).toEqual(expect.arrayContaining(['signature-size', 'signature-person', 'contrast']));
    expect(page).not.toEqual(expect.arrayContaining(['unsubscribe-missing'])); expect(page).toContain('title-missing');
    expect(email).toContain('unsubscribe-missing'); expect(email).not.toContain('signature-size');
  });

  it('leaves out rules that had nothing to go by', () => {
    const tracked = (required: boolean) => ({ ...library, tracking: { enabled: true, params: [{ ...library.tracking.params[0]!, key: 'utm_source', required }] } });
    expect(names(ran({ library: tracked(true) }))).toContain('tracking-missing');
    expect(names(ran({ library: tracked(false) }))).not.toContain('tracking-missing');
    expect(names(ran({ library: { ...tracked(true), tracking: { ...tracked(true).tracking, enabled: false } } }))).not.toContain('tracking-missing');
    expect(names(ran({ brand: { ...brand, disclaimers: [] } }))).not.toContain('disclaimer-missing');
    expect(names(ran({ library: { ...library, settings: { ...library.settings, preheader: { ...library.settings.preheader, enabled: false } } } }))).not.toContain('preheader-missing');
    // Only pictures uploaded to Galley have a known weight. With any other in there, it can't say it looked.
    expect(names(ran({ html: ['<img src="a.png" alt="">'] }))).not.toContain('image-weight');
    expect(names(ran({ html: ['<img src="a.png" data-g-bytes="9000"><img src="b.png">'] }))).not.toContain('image-weight');
    expect(names(ran({ html: ['<img src="a.png" data-g-bytes="9000">'] }))).toContain('image-weight');
  });

  it('says what each one found, and whether it could have stopped the release', () => {
    const list = ran({ library: { ...library, qa: { contrast: 'warn' } } }, [
      { rule: 'heading-order', category: 'accessibility', severity: 'warn', wcag: '1.3.1', message: 'Heading level jumps from 1 to 3.', location: 'Hero (module 2)', variants: ['Default'] },
    ]);
    expect(list.find((c) => c.rule === 'heading-order')).toEqual({ rule: 'heading-order', looksFor: expect.any(String), wcag: '1.3.1', blocks: false, findings: [{ message: 'Heading level jumps from 1 to 3.', where: 'Hero (module 2)', versions: ['Default'] }] });
    expect(list.find((c) => c.rule === 'contrast')).toMatchObject({ blocks: false, findings: [] });
    expect(list.find((c) => c.rule === 'alt-missing')).toMatchObject({ blocks: true, findings: [] });
  });
});
