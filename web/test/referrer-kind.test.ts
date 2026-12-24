import { describe, expect, it } from 'vitest';

import { isReferrerKind, referrerKind } from '@/lib/referrer-kind';

describe('referrerKind', () => {
  it.each([
    ['', 'direct'],
    ['https://finki-hub.com/', 'internal'],
    ['https://courses.finki-hub.com/x?q=1', 'internal'],
    ['https://www.finki.ukim.mk/mk', 'finki'],
    ['https://discord.com/channels/1', 'discord'],
    ['https://gemini.google.com/app', 'ai'],
    ['https://www.google.com/search?q=secret', 'search'],
    ['https://l.facebook.com/l.php', 'social'],
    ['https://notfinki-hub.com/', 'other'],
    ['not a url', 'other'],
  ])('maps %j to %s', (referrer, kind) => {
    expect(referrerKind(referrer)).toBe(kind);
    expect(isReferrerKind(kind)).toBe(true);
  });

  it('accepts only the fixed kinds', () => {
    expect(isReferrerKind('https://www.google.com/')).toBe(false);
  });
});
