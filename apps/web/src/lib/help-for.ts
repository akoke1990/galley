/** The guide page that covers each screen, most exact first. */
const PAGES: [RegExp, string][] = [
  [/^\/new|^\/images|^\/emails\/[^/]+(\/history)?$/, 'build-a-campaign'], [/^\/emails\/[^/]+\/(audiences|translations)/, 'audiences-and-translations'], [/^\/emails\/[^/]+\/review|^\/reviews/, 'review'], [/^\/emails\/[^/]+\/(checks|release)|^\/renders/, 'checks-and-release'],
  [/^\/signatures/, 'signatures'], [/^\/admin\/(people|sign-in|settings)|^\/connections/, 'admin'], [/^\/admin|^\/audit/, 'brand-rules'], [/^\/$/, 'getting-started'],
];
export const helpFor = (path: string) => { const p = PAGES.find(([r]) => r.test(path))?.[1]; return p ? `/help/${p}` : '/help'; };
