export type ReferrerKind =
  | 'ai'
  | 'direct'
  | 'discord'
  | 'finki'
  | 'internal'
  | 'other'
  | 'search'
  | 'social';

// The first match wins, so narrower hosts come before their parent domain.
const HOSTS: ReadonlyArray<readonly [ReferrerKind, readonly string[]]> = [
  ['internal', ['finki-hub.com']],
  ['finki', ['finki.ukim.mk']],
  ['discord', ['discord.com', 'discord.gg', 'discordapp.com']],
  [
    'ai',
    [
      'chat.mistral.ai',
      'chatgpt.com',
      'claude.ai',
      'copilot.microsoft.com',
      'deepseek.com',
      'gemini.google.com',
      'grok.com',
      'openai.com',
      'perplexity.ai',
    ],
  ],
  [
    'search',
    [
      'bing.com',
      'duckduckgo.com',
      'ecosia.org',
      'kagi.com',
      'qwant.com',
      'search.brave.com',
      'search.yahoo.com',
      'startpage.com',
      'yandex.com',
      'yandex.ru',
    ],
  ],
  [
    'social',
    [
      'facebook.com',
      'instagram.com',
      'linkedin.com',
      'lnkd.in',
      'messenger.com',
      'reddit.com',
      't.co',
      't.me',
      'threads.com',
      'threads.net',
      'tiktok.com',
      'twitter.com',
      'x.com',
      'youtube.com',
    ],
  ],
];

// Exact hosts, so Classroom or Gmail do not count as a search.
const GOOGLE_SEARCH = /^(?:w{3}\.)?google\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/u;

const KINDS: ReadonlySet<unknown> = new Set<ReferrerKind>([
  'direct',
  'other',
  ...HOSTS.map(([kind]) => kind),
]);

export const isReferrerKind = (value: unknown): value is ReferrerKind =>
  KINDS.has(value);

// Where a visit came from, as a category: the referrer itself is never sent.
export const referrerKind = (referrer: string): ReferrerKind => {
  if (referrer === '') return 'direct';
  let hostname: string;
  try {
    ({ hostname } = new URL(referrer));
  } catch {
    return 'other';
  }
  if (GOOGLE_SEARCH.test(hostname)) return 'search';
  const match = HOSTS.find(([, hosts]) =>
    hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`)),
  );
  return match?.[0] ?? 'other';
};
