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
    expect(sanitizeException(result ?? {})).toEqual(result);
  });

  it('reads Firefox and Safari stacks and hides unusual function names', () => {
    const result = describeError(
      errorWith(
        `run@${SCRIPT}:1:2\n${PRIVATE} x@${SCRIPT}:3:4\n@${SCRIPT}:5:6`,
      ),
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
    const result = sanitizeException({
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
    });

    expect(listOf(result)?.stacktrace?.frames).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(PRIVATE);
    for (const input of [
      {},
      { $exception_list: [] },
      { $exception_list: [{ type: PRIVATE }] },
    ])
      expect(sanitizeException(input)).toBeNull();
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

  const raise = (name: string): void => {
    listeners.get('error')?.({
      error: errorWith(`TypeError: x\n    at ${name} (${SCRIPT}:1:1)`, 'x'),
    });
  };

  it('sends each failure once and at most ten per page load', () => {
    raise('same');
    raise('same');
    expect(send).toHaveBeenCalledOnce();

    for (let index = 0; index < 20; index += 1) raise(`fn${String(index)}`);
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
      raise('run');
      listeners.get('unhandledrejection')?.({ reason: PRIVATE });
    }).not.toThrow();
  });
});
