import { describe, expect, it } from 'vitest';
import { getNavigationLabels, resolveLocale } from './locale.js';

describe('demo language', () => {
  it('uses explicit Marathi labels for inventory workflows', () => {
    expect(getNavigationLabels('mr')).toEqual({
      overview: 'आढावा',
      billing: 'बिलिंग',
      returns: 'परतावा',
      inventory: 'साठा',
      receiving: 'साठा प्राप्ती',
      transfers: 'साठा हस्तांतरण',
      activity: 'हालचाली',
      ai: 'विश्लेषण',
    });
  });

  it('accepts supported languages and falls back to English', () => {
    expect(resolveLocale('mr')).toBe('mr');
    expect(resolveLocale('en')).toBe('en');
    expect(resolveLocale(null)).toBe('en');
    expect(resolveLocale('invalid')).toBe('en');
  });
});