/* eslint-disable camelcase -- PostHog wire fields use snake_case. */

// Reports uncaught browser errors by type and code location only. Messages,
// page URLs and frames outside this site's own scripts are never sent.

type ErrorTarget = Pick<Window, 'addEventListener' | 'location'>;

type Frame = {
  readonly colno: number;
  readonly filename: string;
  readonly function: string;
  readonly in_app: true;
  readonly lineno: number;
  readonly platform: 'web:javascript';
};

type Properties = Record<string, unknown>;

type SendException = (properties: Properties) => void;

const SERVICE = 'shell';
const ASSET_PREFIX = '/assets/';
const REDACTED = 'Redacted';
const UNKNOWN_FUNCTION = '?';
const MAX_FRAMES = 30;
const MAX_LINES = 200;
const MAX_LINE_LENGTH = 1_024;
const MAX_REPORTS = 10;
const MAX_FINGERPRINT_LENGTH = 300;

const TYPE_PATTERN = /^[$A-Z_a-z][\w$]{0,63}$/u;
const FUNCTION_PATTERN = /^[$A-Z_a-z][\w$.]{0,99}$/u;
const POSITION_PATTERN = /^\d{1,9}$/u;
// Vite appends an eight-character content hash to each file name.
const BUILD_HASH = /-[\w-]{8}\.js$/u;

const isPosition = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

// Origin and path of a script this site serves, else null.
const assetUrl = (value: unknown): null | URL => {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.pathname.startsWith(ASSET_PREFIX) &&
      url.pathname.endsWith('.js')
      ? url
      : null;
  } catch {
    return null;
  }
};

// V8 writes `at fn (url:line:column)`, Firefox and Safari `fn@url:line:column`.
const parseLine = (line: string, origin: string): Frame | null => {
  const text = line.trim();
  const start = text.indexOf('http');
  if (start === -1 || text.length > MAX_LINE_LENGTH) return null;
  const before = text.slice(0, start);
  const isV8 = before.startsWith('at ');
  if (!isV8 && before !== '' && !before.endsWith('@')) return null;

  const end = text.endsWith(')') ? text.length - 1 : text.length;
  const location = text.slice(start, end);
  const parts = location.split(':');
  const colno = parts.pop() ?? '';
  const lineno = parts.pop() ?? '';
  const url = assetUrl(parts.join(':'));
  if (
    url?.origin !== origin ||
    !POSITION_PATTERN.test(colno) ||
    !POSITION_PATTERN.test(lineno)
  )
    return null;

  const name = isV8
    ? before
        .slice('at '.length)
        .replace('(', '')
        .replace('async ', '')
        .replace('new ', '')
        .trim()
    : before.slice(0, -1);
  return {
    colno: Number(colno),
    filename: `${url.origin}${url.pathname}`,
    function: FUNCTION_PATTERN.test(name) ? name : UNKNOWN_FUNCTION,
    in_app: true,
    lineno: Number(lineno),
    platform: 'web:javascript',
  };
};

// V8 stacks begin with the message, which must not be read as frames.
const stackBody = ({ message, stack = '' }: Error): string => {
  const header = stack.indexOf(`: ${message}`);
  return message === '' || header === -1
    ? stack
    : stack.slice(header + message.length + 2);
};

// Oldest call first, as the PostHog SDK sends them.
const parseFrames = (error: Error, origin: string): Frame[] =>
  stackBody(error)
    .split('\n')
    .slice(0, MAX_LINES)
    .map((line) => parseLine(line, origin))
    .filter((frame) => frame !== null)
    .slice(0, MAX_FRAMES)
    .toReversed();

const fingerprintOf = (type: string, frames: readonly Frame[]): string => {
  const newest = frames.at(-1);
  if (newest === undefined) return `${SERVICE}:${type}`;
  const file = newest.filename
    .slice(newest.filename.lastIndexOf('/') + 1)
    .replace(BUILD_HASH, '');
  return `${SERVICE}:${type}:${file === '' ? 'chunk' : file}:${newest.function}`;
};

const exceptionProperties = (
  type: string,
  frames: readonly Frame[],
): Properties => ({
  $exception_fingerprint: fingerprintOf(type, frames),
  $exception_list: [
    {
      mechanism: { handled: false, synthetic: false },
      type,
      value: REDACTED,
      ...(frames.length > 0 && { stacktrace: { frames, type: 'raw' } }),
    },
  ],
});

// Null for errors that are not this site's: no own script in the stack.
export const describeError = (
  error: Error,
  origin: string,
): null | Properties => {
  const frames = parseFrames(error, origin);
  if (frames.length === 0 && (error.stack ?? '') !== '') return null;
  return exceptionProperties(
    TYPE_PATTERN.test(error.name) ? error.name : 'Error',
    frames,
  );
};

const sanitizeFrame = (value: unknown): Frame | null => {
  if (typeof value !== 'object' || value === null) return null;
  const frame = value as Properties;
  const url = assetUrl(frame['filename']);
  const name = frame['function'];
  const colno = frame['colno'];
  const lineno = frame['lineno'];
  if (url === null || !isPosition(colno) || !isPosition(lineno)) return null;
  return {
    colno,
    filename: `${url.origin}${url.pathname}`,
    function:
      typeof name === 'string' && FUNCTION_PATTERN.test(name)
        ? name
        : UNKNOWN_FUNCTION,
    in_app: true,
    lineno,
    platform: 'web:javascript',
  };
};

// Rebuilds the exception fields of an event about to be sent.
export const sanitizeException = (input: Properties): null | Properties => {
  const list: unknown = input['$exception_list'];
  const exception: unknown = Array.isArray(list) ? list[0] : undefined;
  if (typeof exception !== 'object' || exception === null) return null;
  const { stacktrace, type } = exception as Properties;
  if (typeof type !== 'string' || !TYPE_PATTERN.test(type)) return null;
  const rawFrames =
    typeof stacktrace === 'object' && stacktrace !== null
      ? (stacktrace as Properties)['frames']
      : undefined;
  const frames = Array.isArray(rawFrames)
    ? rawFrames
        .map((frame) => sanitizeFrame(frame))
        .filter((frame) => frame !== null)
        .slice(-MAX_FRAMES)
    : [];
  const properties = exceptionProperties(type, frames);
  return String(properties['$exception_fingerprint']).length >
    MAX_FINGERPRINT_LENGTH
    ? null
    : properties;
};

// Listens for uncaught errors. Each distinct failure is sent once per page
// load, up to a cap, so a render loop cannot flood PostHog.
export const observeErrors = (
  target: ErrorTarget,
  send: SendException,
): void => {
  const reported = new Set<string>();

  const report = (properties: null | Properties): void => {
    if (properties === null || reported.size >= MAX_REPORTS) return;
    const fingerprint = String(properties['$exception_fingerprint']);
    if (reported.has(fingerprint)) return;
    reported.add(fingerprint);
    send(properties);
  };

  target.addEventListener('error', ({ error }) => {
    try {
      // Cross-origin "Script error." and ResizeObserver loop reports carry no
      // Error object.
      if (error instanceof Error)
        report(describeError(error, target.location.origin));
    } catch {
      // Reporting must never add another error.
    }
  });
  target.addEventListener('unhandledrejection', ({ reason }) => {
    try {
      report(
        reason instanceof Error
          ? describeError(reason, target.location.origin)
          : exceptionProperties('UnhandledRejection', []),
      );
    } catch {
      // Reporting must never add another error.
    }
  });
};
