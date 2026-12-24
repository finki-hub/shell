/* eslint-disable camelcase -- PostHog wire fields use snake_case. */

// Reports uncaught browser errors by type and code location only. Messages,
// page URLs and frames outside this site's own scripts are never sent.

type ErrorTarget = Pick<Window, 'addEventListener' | 'location'>;

type ExceptionProperties = {
  readonly $exception_fingerprint: string;
  readonly $exception_list: readonly [
    {
      readonly mechanism: {
        readonly handled: false;
        readonly synthetic: false;
      };
      readonly stacktrace?: {
        readonly frames: readonly Frame[];
        readonly type: 'raw';
      };
      readonly type: string;
      readonly value: string;
    },
  ];
};

type Frame = {
  readonly colno: number;
  readonly filename: string;
  readonly function: string;
  readonly in_app: true;
  readonly lineno: number;
  readonly platform: 'web:javascript';
};

type Properties = Record<string, unknown>;

type SendException = (properties: ExceptionProperties) => void;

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
const ASYNC_PREFIX = /^async /u;
const NEW_PREFIX = /^new /u;
const V8_FRAME = /^\s+at /u;
const HEADER_NAME = /^[^:]+: $/u;
const POSITION_PATTERN = /^\d{1,9}$/u;
// Vite appends an eight-character content hash to each file name.
const BUILD_HASH = /-[\w-]{8}\.js$/u;

const isPosition = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

// Origin and path of a script this site built, else null.
const assetUrl = (value: unknown, origin: string): null | URL => {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.origin === origin &&
      url.pathname.startsWith(ASSET_PREFIX) &&
      url.pathname.endsWith('.js')
      ? url
      : null;
  } catch {
    return null;
  }
};

// Splits a stack line into the function name and the location.
const splitLine = (text: string): readonly [string, string] => {
  // V8: `at fn (url:line:column)` or `at url:line:column`.
  if (text.startsWith('at ')) {
    const call = text.slice('at '.length).replace(ASYNC_PREFIX, '');
    const open = call.indexOf(' (');
    return open !== -1 && call.endsWith(')')
      ? [call.slice(0, open).replace(NEW_PREFIX, ''), call.slice(open + 2, -1)]
      : ['', call];
  }
  // Firefox and Safari: `fn@url:line:column` or `url:line:column`.
  // A colon before the `@` means that it belongs to a URL.
  const at = text.indexOf('@');
  return at === -1 || text.slice(0, at).includes(':')
    ? ['', text]
    : [text.slice(0, at), text.slice(at + 1)];
};

const parseLine = (line: string, origin: string): Frame | null => {
  const text = line.trim();
  if (text.length > MAX_LINE_LENGTH) return null;
  const [name, location] = splitLine(text);
  const parts = location.split(':');
  const colno = parts.pop() ?? '';
  const lineno = parts.pop() ?? '';
  const url = assetUrl(parts.join(':'), origin);
  if (
    url === null ||
    !POSITION_PATTERN.test(colno) ||
    !POSITION_PATTERN.test(lineno)
  )
    return null;

  return {
    colno: Number(colno),
    filename: `${url.origin}${url.pathname}`,
    function: FUNCTION_PATTERN.test(name) ? name : UNKNOWN_FUNCTION,
    in_app: true,
    lineno: Number(lineno),
    platform: 'web:javascript',
  };
};

// The frame lines of a stack. V8 starts one with `Name: message`, which must
// never be read as frames, so a V8 stack is only used below a header that holds
// exactly this message. Firefox and Safari write no header.
const frameLines = (stack: string, message: unknown): string[] => {
  const lines = stack.split('\n');
  const [first = ''] = lines;
  if (!first.includes(': ') && lines.every((line) => !V8_FRAME.test(line)))
    return lines;
  if (typeof message !== 'string') return [];
  const height = message.split('\n').length;
  const header = lines.slice(0, height).join('\n');
  const name = header.slice(0, header.length - message.length);
  const isExact =
    message === ''
      ? !header.includes(': ') && !V8_FRAME.test(header)
      : header.endsWith(message) && (name === '' || HEADER_NAME.test(name));
  return isExact
    ? lines.slice(height).filter((line) => V8_FRAME.test(line))
    : [];
};

// Oldest call first, as the PostHog SDK sends them.
const parseFrames = (
  stack: string,
  message: unknown,
  origin: string,
): Frame[] =>
  frameLines(stack, message)
    .slice(0, MAX_LINES)
    .map((line) => parseLine(line, origin))
    .filter((frame) => frame !== null)
    .slice(0, MAX_FRAMES)
    // eslint-disable-next-line unicorn/no-array-reverse -- Firefox 114, which the build supports, has no toReversed.
    .reverse();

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
): ExceptionProperties => ({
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
): ExceptionProperties | null => {
  // Any code can set these fields to anything.
  const { message, name, stack } = error as Readonly<
    Partial<Record<'message' | 'name' | 'stack', unknown>>
  >;
  const trace = typeof stack === 'string' ? stack : '';
  const frames = parseFrames(trace, message, origin);
  if (trace !== '' && frames.length === 0) return null;
  return exceptionProperties(
    typeof name === 'string' && TYPE_PATTERN.test(name) ? name : 'Error',
    frames,
  );
};

const sanitizeFrame = (value: unknown, origin: string): Frame | null => {
  if (typeof value !== 'object' || value === null) return null;
  const frame = value as Properties;
  const url = assetUrl(frame['filename'], origin);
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
export const sanitizeException = (
  input: Properties,
  origin: string,
): ExceptionProperties | null => {
  const list: unknown = input['$exception_list'];
  const exception: unknown = Array.isArray(list) ? list[0] : undefined;
  if (typeof exception !== 'object' || exception === null) return null;
  const { stacktrace, type } = exception as Properties;
  if (typeof type !== 'string' || !TYPE_PATTERN.test(type)) return null;
  const rawFrames =
    typeof stacktrace === 'object' && stacktrace !== null
      ? (stacktrace as Properties)['frames']
      : undefined;
  const supplied: readonly unknown[] = Array.isArray(rawFrames)
    ? rawFrames
    : [];
  const frames = supplied
    .map((frame) => sanitizeFrame(frame, origin))
    .filter((frame) => frame !== null)
    .slice(-MAX_FRAMES);
  // Only foreign frames: not an error of this site.
  if (supplied.length > 0 && frames.length === 0) return null;
  const properties = exceptionProperties(type, frames);
  return properties.$exception_fingerprint.length > MAX_FINGERPRINT_LENGTH
    ? null
    : properties;
};

// Tells failures apart within a page load. Unlike the fingerprint it has the
// position, since most functions of a minified script share a few names.
const failureKey = (properties: ExceptionProperties): string => {
  const [{ stacktrace, type }] = properties.$exception_list;
  const newest = stacktrace?.frames.at(-1);
  return newest === undefined
    ? type
    : `${type}:${newest.filename}:${String(newest.lineno)}:${String(newest.colno)}`;
};

// Listens for uncaught errors. Each distinct failure is sent once per page
// load, up to a cap, so a render loop cannot flood PostHog.
export const observeErrors = (
  target: ErrorTarget,
  send: SendException,
): void => {
  const reported = new Set<string>();

  const report = (properties: ExceptionProperties | null): void => {
    if (properties === null || reported.size >= MAX_REPORTS) return;
    const failure = failureKey(properties);
    if (reported.has(failure)) return;
    reported.add(failure);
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
