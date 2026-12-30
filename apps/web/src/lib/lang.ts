const NAMES = typeof Intl === 'undefined' ? null : new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' });
/** What people call a language. `de-DE` is German (Germany). */
export const langName = (code: string): string => { try { return NAMES?.of(code) ?? code; } catch { return code; } };
