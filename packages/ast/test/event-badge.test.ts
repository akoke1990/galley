import { describe, expect, it } from 'vitest';
import { Doc, EventBadge, PERSON_FIELDS, contentHash, isPersonField, p, type SignaturePerson } from '../src/index.js';

describe('event badges', () => {
  it('validates EventBadge schema strictly and binds eventBadges into contentHash', () => {
    const badge = EventBadge.parse({
      key: 'summit_2026',
      label: 'Annual Summit 2026',
      text: 'Meet me at the Annual Governance Summit in Boston, June 18.',
      url: 'https://www.acme.example/events/summit',
      from: '2026-05-01',
      to: '2026-06-18',
    });
    expect(badge.key).toBe('summit_2026');

    expect(() => EventBadge.parse({ key: 'A', label: 'Bad key', text: 'Too short & uppercase' })).toThrow();
    expect(() => EventBadge.parse({ key: 'bad key!', label: 'Space', text: 'Invalid chars' })).toThrow();
    expect(() => EventBadge.parse({ key: 'ok_key', label: '', text: 'Empty label' })).toThrow();
    expect(() => EventBadge.parse({ key: 'ok_key', label: 'Ok', text: 'Extra', extra: true })).toThrow();

    const baseDoc = Doc.parse({
      channel: 'signature',
      lang: 'en-US',
      settings: { title: 'Corporate signature' },
      modules: [
        {
          id: 1,
          key: 'sig_main',
          version: 1,
          name: 'Main',
          role: 'content',
          rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', content: [p('{{person.name}}')] }] }] }],
        },
      ],
    });
    const withBadge = Doc.parse({ ...baseDoc, signatureMeta: { eventBadges: [badge] } });
    expect(contentHash(baseDoc)).not.toBe(contentHash(withBadge));
  });

  it('allows SignaturePerson.eventBadge while keeping it out of freeform PERSON_FIELDS', () => {
    expect(isPersonField('eventBadge')).toBe(false);
    expect(Object.keys(PERSON_FIELDS)).not.toContain('eventBadge');

    const person: SignaturePerson = {
      name: 'Amara Osei',
      country: 'US',
      eventBadge: 'summit_2026',
    };
    expect(person.eventBadge).toBe('summit_2026');
  });
});
