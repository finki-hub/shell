/* eslint-disable camelcase -- PostHog wire fields use snake_case. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  describeError,
  observeErrors,
  sanitizeException,
} from '@/lib/browser-errors';

const ORIGIN = 'https://site.example';
const SCRIPT = `${ORIGIN}/assets/index-CoybQE0X.js`;
const PRIVATE = 'private@example.test';

const errorWith = (stack: string | undefined, message = PRIVATE): Error => {
  const error = new TypeError(message);
  // eslint-disable-next-line unicorn/no-error-property-assignment -- Stacks of other browsers.
  error.stack = stack;
  return error;
};

const listOf = (properties: null | Record<string, unknown>) =>
  (
    properties?.['$exception_list'] as Array<{
      readonly stacktrace?: {
        readonly frames: ReadonlyArray<Record<string, unknown>>;
      };
      readonly type: string;
      readonly value: string;
    }>
  )[0];

const functionsOf = (stack: string, message?: string): undefined | unknown[] =>
  listOf(
    describeError(errorWith(stack, message), ORIGIN),
  )?.stacktrace?.frames.map((frame) => frame['function']);

describe('describeError', () => {
  it('sends the type and own frames of a V8 stack, oldest first', () => {
    const result = describeError(
      errorWith(
        [
          `TypeError: ${PRIVATE}`,
          `    at inner (${SCRIPT}?dpl=secret:1:20)`,
          '    at evil (chrome-extension://abc/content.js:3:4)',
          `    at async outer (${SCRIPT}:2:30)`,
          `    at ${ORIGIN}/page/${PRIVATE}:5:6`,
        ].join('\n'),
      ),
      ORIGIN,
    );

    expect(result).toEqual({
      $exception_fingerprint: 'shell:TypeError:index:inner',
      $exception_list: [
        {
          mechanism: { handled: false, synthetic: false },
          stacktrace: {
            frames: [
              {
                colno: 30,
                filename: SCRIPT,
                function: 'outer',
                in_app: true,
                lineno: 2,
                platform: 'web:javascript',
              },
              {
                colno: 20,
                filename: SCRIPT,
                function: 'inner',
                in_app: true,
                lineno: 1,
                platform: 'web:javascript',
              },
            ],
            type: 'raw',
          },
          type: 'TypeError',
          value: 'Redacted',
        },
      ],
    });
    expect(sanitizeException(result ?? {}, ORIGIN)).toEqual(result);
  });

  it('reads Firefox and Safari stacks and hides unusual function names', () => {
    const result = describeError(
      errorWith(`run@${SCRIPT}:1:2\nodd name@${SCRIPT}:3:4\n@${SCRIPT}:5:6`),
      ORIGIN,
    );

    expect(
      listOf(result)?.stacktrace?.frames.map((frame) => frame['function']),
    ).toEqual(['?', '?', 'run']);
    expect(JSON.stringify(result)).not.toContain(PRIVATE);
  });

  it('never reads frames out of the message', () => {
    const message = `x\nat secret (${SCRIPT}:1:1)`;
    const error = errorWith(
      `TypeError: ${message}\n    at real (${SCRIPT}:2:2)`,
      message,
    );

    expect(
      listOf(describeError(error, ORIGIN))?.stacktrace?.frames.map(
        (frame) => frame['function'],
      ),
    ).toEqual(['real']);
  });

  it.each([
    ['a changed name', `Error: ${PRIVATE}\n    at real (${SCRIPT}:2:2)`],
    ['the message alone', `${PRIVATE}\n    at real (${SCRIPT}:2:2)`],
    ['no header', `real@${SCRIPT}:2:2`],
  ])('reads a stack with %s', (_, stack) => {
    expect(functionsOf(stack)).toEqual(['real']);
  });

  it('keeps Firefox frames whose URL contains the message', () => {
    for (const message of ['assets', '//site.example', 'static', 'x: y'])
      expect(functionsOf(`run@${SCRIPT}:1:2\n`, message)).toEqual(['run']);
  });

  it('reads the function name in front of the location', () => {
    expect(
      functionsOf(
        [
          'TypeError: x',
          `    at httpRequest (${SCRIPT}:1:1)`,
          `    at async https_run (${SCRIPT}:1:2)`,
          `    at new Http (${SCRIPT}:1:3)`,
          `    at async ${SCRIPT}:1:4`,
          `    at ${SCRIPT}:1:5`,
        ].join('\n'),
        'x',
      ),
    ).toEqual(['?', '?', 'Http', 'https_run', 'httpRequest']);
    expect(functionsOf(`httpFailure@${SCRIPT}:1:1`)).toEqual(['httpFailure']);
  });

  it.each([
    `at run (https://other.example${new URL(SCRIPT).pathname}:1:1)`,
    `at run (https://other.example/a.js?u=${SCRIPT}:1:1)`,
    `at run (https://other.example/a.js?u=@${SCRIPT}:1:1)`,
    `at eval (eval at run (${SCRIPT}:1:1), <anonymous>:1:1)`,
    `at run (blob:${SCRIPT}:1:1)`,
    `at run (${ORIGIN}/other/a.js:1:1)`,
    `run@https://other.example/a.js?u=@${SCRIPT}:1:1`,
    `run@${SCRIPT} line 3 > eval:1:1`,
  ])('rejects the frame %s', (line) => {
    expect(describeError(errorWith(line), ORIGIN)).toBeNull();
  });

  it('survives fields that are not strings', () => {
    const error = {
      message: 1,
      name: { toString: () => PRIVATE },
      stack: `run@${SCRIPT}:1:1`,
    } as unknown as Error;

    expect(listOf(describeError(error, ORIGIN))?.type).toBe('Error');
  });

  it('drops errors without an own frame and keeps those without a stack', () => {
    expect(
      describeError(
        errorWith('TypeError: x\n    at a (chrome-extension://abc/a.js:1:1)'),
        ORIGIN,
      ),
    ).toBeNull();
    expect(describeError(errorWith(undefined), ORIGIN)).toEqual({
      $exception_fingerprint: 'shell:TypeError',
      $exception_list: [
        {
          mechanism: { handled: false, synthetic: false },
          type: 'TypeError',
          value: 'Redacted',
        },
      ],
    });
  });
});

describe('sanitizeException', () => {
  it('rebuilds the exception and drops foreign or malformed fields', () => {
    const input = {
      $exception_fingerprint: PRIVATE,
      $exception_list: [
        {
          stacktrace: {
            frames: [
              { colno: 1, filename: `${ORIGIN}/${PRIVATE}`, lineno: 1 },
              {
                colno: 1,
                context_line: PRIVATE,
                filename: `${SCRIPT}?q=${PRIVATE}`,
                function: 'run',
                lineno: 1,
              },
            ],
          },
          type: 'TypeError',
          value: PRIVATE,
        },
        { type: PRIVATE },
      ],
      $exception_message: PRIVATE,
    };
    const result = sanitizeException(input, ORIGIN);

    expect(listOf(result)?.stacktrace?.frames).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(PRIVATE);
    for (const invalid of [
      {},
      { $exception_list: [] },
      { $exception_list: [{ type: PRIVATE }] },
    ])
      expect(sanitizeException(invalid, ORIGIN)).toBeNull();
  });

  it.each([
    `https://other.example${new URL(SCRIPT).pathname}`,
    `https://other.example/a.js?u=${SCRIPT}`,
    `${ORIGIN}/page?u=${SCRIPT}`,
    `run@${SCRIPT}`,
  ])('drops an exception whose only frame is in %s', (filename) => {
    expect(
      sanitizeException(
        {
          $exception_list: [
            {
              stacktrace: { frames: [{ colno: 1, filename, lineno: 1 }] },
              type: 'TypeError',
            },
          ],
        },
        ORIGIN,
      ),
    ).toBeNull();
  });
});

describe('observeErrors', () => {
  type Listener = (event: { error?: unknown; reason?: unknown }) => void;
  const listeners = new Map<string, Listener>();
  const send = vi.fn<(properties: Record<string, unknown>) => void>();

  beforeEach(() => {
    listeners.clear();
    send.mockReset();
    observeErrors(
      {
        addEventListener: (type: string, listener: unknown) => {
          listeners.set(type, listener as Listener);
        },
        location: { origin: ORIGIN } as Location,
      },
      send,
    );
  });

  const raise = (column: number): void => {
    listeners.get('error')?.({
      error: errorWith(
        `TypeError: x\n    at run (${SCRIPT}:1:${String(column)})`,
        'x',
      ),
    });
  };

  it('sends each failure once and at most ten per page load', () => {
    raise(100);
    raise(100);
    expect(send).toHaveBeenCalledOnce();

    for (let index = 0; index < 20; index += 1) raise(index);
    expect(send).toHaveBeenCalledTimes(10);
  });

  it('ignores reports without an error and names plain rejections', () => {
    listeners.get('error')?.({ error: null });
    expect(send).not.toHaveBeenCalled();

    listeners.get('unhandledrejection')?.({ reason: PRIVATE });
    expect(listOf(send.mock.calls[0]?.[0] ?? null)?.type).toBe(
      'UnhandledRejection',
    );
    expect(JSON.stringify(send.mock.calls)).not.toContain(PRIVATE);
  });

  it('never throws when sending fails', () => {
    send.mockImplementation(() => {
      throw new Error('blocked');
    });

    expect(() => {
      raise(1);
      listeners.get('unhandledrejection')?.({ reason: PRIVATE });
    }).not.toThrow();
  });
});

describe('native V8 stacks', () => {
  it('never reads a message as a frame', () => {
    const message = `x\n    at secret (${SCRIPT}:1:1)`;
    const CustomError = class extends Error {};
    Object.defineProperty(CustomError.prototype, 'name', {
      value: 'Custom Error',
    });
    const named = new CustomError(message);
    const changed = new Error(message);
    // V8 writes the header when the error is made.
    expect(changed.stack).toContain('at secret');
    changed.message = 'changed';

    expect(describeError(named, ORIGIN)).toBeNull();
    expect(describeError(changed, ORIGIN)).toBeNull();
    const misplaced = errorWith(`yx\n    at secret (${SCRIPT}:1:1)`, 'x');
    expect(describeError(misplaced, ORIGIN)).toBeNull();
  });

  it('ignores a page URL inside a foreign location', () => {
    const stack = `moz-extension://a/b.js?u=@${SCRIPT}:1:2`;

    expect(describeError(errorWith(stack), ORIGIN)).toBeNull();
  });
});
