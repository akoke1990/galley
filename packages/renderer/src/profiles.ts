/**
 * Client profiles. Every capture is a simulation in Chromium: the profile removes what the client is
 * documented to strip, then Chromium draws the rest. It is not a capture from the client itself.
 */
export type Family = 'outlook-classic' | 'outlook-web' | 'gmail' | 'gmail-imap' | 'apple-mail' | 'yahoo';
export type DarkMode = 'none' | 'author' | 'partial' | 'full';
export interface ClientProfile {
  id: string;
  label: string;
  family: Family;
  viewport: { width: number; height: number };
  theme: 'light' | 'dark';
  /** What the client does to colors in dark mode. "author" honors prefers-color-scheme. */
  dark: DarkMode;
  engineNote: string;
  /** When the behavior table behind this profile was last checked. */
  testedDate?: string;
}
export const SIMULATION_NOTE = 'Simulation in Chromium based on published client support tables. Not a capture from the real client.';

const desk = { width: 800, height: 900 }, phone = { width: 390, height: 844 }, CHECKED = '2026-12-27';
const make = (id: string, label: string, family: Family, viewport: ClientProfile['viewport'], theme: 'light' | 'dark', dark: DarkMode, engineNote: string): ClientProfile => ({ id, label, family, viewport, theme, dark, engineNote, testedDate: CHECKED });
const WORD = 'Simulates the Word engine: no media queries, no background images, padding on table cells only, VML drawn as HTML.';
const GMAIL = 'Simulates Gmail\'s CSS allowlist, including dropping a whole style block on one error.';
export const PROFILES: ClientProfile[] = [
  make('outlook-classic', 'Outlook classic (Windows)', 'outlook-classic', desk, 'light', 'none', WORD),
  make('outlook-classic-dark', 'Outlook classic (Windows), dark', 'outlook-classic', desk, 'dark', 'full', `${WORD} Dark mode inverts all colors.`),
  make('outlook-web', 'Outlook.com', 'outlook-web', desk, 'light', 'none', 'Simulates Outlook.com removing fonts, gradients, transforms and nested media queries.'),
  make('gmail-web', 'Gmail web', 'gmail', desk, 'light', 'none', GMAIL),
  make('gmail-android-dark', 'Gmail Android, dark', 'gmail', phone, 'dark', 'partial', `${GMAIL} Dark mode changes light backgrounds and dark text.`),
  make('gmail-ios-dark', 'Gmail iOS, dark', 'gmail', phone, 'dark', 'full', `${GMAIL} Dark mode inverts all colors.`),
  make('gmail-imap', 'Gmail app, non-Google account', 'gmail-imap', phone, 'light', 'none', 'Simulates inline styles only. Every style block is removed.'),
  make('apple-mail-mac', 'Apple Mail (Mac)', 'apple-mail', desk, 'light', 'none', 'WebKit client with close to full CSS support.'),
  make('apple-mail-mac-dark', 'Apple Mail (Mac), dark', 'apple-mail', desk, 'dark', 'author', 'Uses the email\'s own dark styles when it declares support.'),
  make('apple-mail-ios', 'Apple Mail (iPhone)', 'apple-mail', phone, 'light', 'none', 'WebKit client with close to full CSS support.'),
  make('apple-mail-ios-dark', 'Apple Mail (iPhone), dark', 'apple-mail', phone, 'dark', 'author', 'Uses the email\'s own dark styles when it declares support.'),
  make('yahoo-web', 'Yahoo Mail web', 'yahoo', desk, 'light', 'none', 'Simulates Yahoo removing shadows, gradients and most pseudo-classes, and turning height into min-height.'),
];
export function getProfile(id: string): ClientProfile {
  const p = PROFILES.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown client profile "${id}".`);
  return p;
}
