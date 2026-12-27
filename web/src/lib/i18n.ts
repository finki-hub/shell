import { en } from './locales/en.ts';
import { mk } from './locales/mk.ts';
import { sq } from './locales/sq.ts';
import { tr } from './locales/tr.ts';

export type Language = 'en' | 'mk' | 'sq' | 'tr';

// Keep reasons and file errors in sync with their typed unions.
export type Translations = Localized<typeof en>;

type Localized<T> = T extends string
  ? string
  : { readonly [Key in keyof T]: Localized<T[Key]> };

export const translations: Record<Language, Translations> = { en, mk, sq, tr };

export const languageNames = {
  en: 'English',
  mk: 'Македонски',
  sq: 'Shqip',
  tr: 'Türkçe',
} as const satisfies Record<Language, string>;

export const languageLocales: Record<Language, string> = {
  en: 'en-GB',
  mk: 'mk-MK',
  sq: 'sq-AL',
  tr: 'tr-TR',
};

export const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && Object.hasOwn(translations, value);

const NO_BREAK_SPACE = '\u{A0}';

// Chrome ships no Macedonian or Albanian number and date data, so Intl silently
// falls back to the browser's own locale. Those languages are then formatted as
// en-US with their own separators. Albanian groups only from five digits.
const FALLBACK_SEPARATORS: Partial<
  Record<
    Language,
    { decimal: string; group: string; useGrouping: 'auto' | 'min2' }
  >
> = {
  mk: { decimal: ',', group: '.', useGrouping: 'auto' },
  sq: { decimal: ',', group: NO_BREAK_SPACE, useGrouping: 'min2' },
};

export const formatNumber = (
  value: number,
  language: Language,
  options?: Intl.NumberFormatOptions,
): string => {
  const locale = languageLocales[language];
  const separators = FALLBACK_SEPARATORS[language];
  return !separators || Intl.NumberFormat.supportedLocalesOf(locale).length > 0
    ? new Intl.NumberFormat(locale, options).format(value)
    : new Intl.NumberFormat('en-US', {
        ...options,
        useGrouping: separators.useGrouping,
      })
        .formatToParts(value)
        .map(({ type, value: text }) =>
          type === 'decimal' || type === 'group' ? separators[type] : text,
        )
        .join('');
};

const pad = (part: number): string => String(part).padStart(2, '0');

export const formatDateTime = (
  date: Date,
  language: Language,
  options?: Intl.DateTimeFormatOptions,
): string => {
  const locale = languageLocales[language];
  const separators = FALLBACK_SEPARATORS[language];
  if (
    !separators ||
    Intl.DateTimeFormat.supportedLocalesOf(locale).length > 0
  ) {
    return date.toLocaleString(locale, options);
  }

  // The year is left out when the caller asks for specific fields without it.
  const year = options && !options.year ? '' : String(date.getFullYear());
  const day = `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${year}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
