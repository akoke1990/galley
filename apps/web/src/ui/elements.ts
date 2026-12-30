import type { Element } from '@galley/ast';
export const ELEMENT_TYPES: [Element['type'], string][] = [['text', 'Text'], ['button', 'Button'], ['image', 'Image'], ['divider', 'Divider'], ['spacer', 'Spacer'], ['social', 'Social links'], ['callout', 'Callout card'], ['video', 'Video'], ['table', 'Table'], ['custom', 'Custom HTML'], ['accordion', 'Expandable questions'], ['carousel', 'Slides'], ['form', 'Form']];
export function newElement(type: Element['type'], id: number): Element {
  const b = { id, name: ELEMENT_TYPES.find(([t]) => t === type)![1], visible: true, guardrails: {} };
  switch (type) {
    case 'text': return { ...b, type, content: [{ type: 'paragraph', runs: [{ text: 'Write your copy here' }] }], style: { fontSize: 16 } };
    case 'button': return { ...b, type, label: 'Call to action', url: 'https://', style: {} };
    case 'image': return { ...b, type, src: '', alt: '', width: 600, height: 300, style: {} } as Element;
    case 'divider': return { ...b, type, style: { thickness: 1 } } as Element;
    case 'spacer': return { ...b, type, height: 24 } as Element;
    case 'social': return { ...b, type, links: [{ network: 'linkedin', url: 'https://www.linkedin.com', label: 'LinkedIn' }], style: { align: 'left', iconSize: 20 } } as Element;
    case 'callout': return { ...b, type, eyebrow: 'Highlight', metric: '99.9%', body: 'Key figure and context.', style: {} } as Element;
    case 'video': return { ...b, type, thumbnailSrc: '', videoUrl: 'https://', alt: 'Video preview', playLabel: 'Watch video', width: 536, height: 302, style: {} } as Element;
    case 'table': return { ...b, type, caption: 'Caption', headers: ['Column 1', 'Column 2'], rows: [['', '']], style: {} } as Element;
    case 'custom': return { ...b, type, html: '<div>{{text}}</div>', variables: [{ key: 'text', label: 'Text', type: 'text', value: 'Text', editable: true }] } as unknown as Element;
    case 'accordion': return { ...b, type, items: [{ title: 'Question', body: 'Answer' }], style: {} } as Element;
    case 'carousel': return { ...b, type, slides: [], style: {} } as unknown as Element;
    case 'form': return { ...b, type, action: 'https://', submitLabel: 'Submit', fields: [{ name: 'email', label: 'Email', type: 'email', required: true }], style: {} } as Element;
  }
}
