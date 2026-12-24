/* eslint-disable camelcase -- PostHog wire fields use snake_case. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type BrowserAnalyticsClient,
  type BrowserAnalyticsOptions,
  createAnalyticsController,
  sanitizeAnalyticsEvent,
} from '@/lib/analytics';

const ID = '11111111-1111-4111-8111-111111111111';
const PRIVATE = 'PRIVATE_TEST_INPUT';
const REVISION = 'a'.repeat(40);

const sendException = (origin: string) =>
  sanitizeAnalyticsEvent(
    {
      event: '$exception',
      properties: {
        $exception_list: [
          {
            stacktrace: {
              frames: [
                { colno: 1, filename: `${origin}/assets/a.js`, lineno: 1 },
              ],
            },
            type: 'TypeError',
            value: PRIVATE,
          },
        ],
      },
      uuid: ID,
    },
    'token',
    REVISION,
  );

describe('browser analytics privacy boundary', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends exceptions with frames of the page origin only', () => {
    vi.stubGlobal('location', { origin: 'https://shell.example' });
    expect(sendException('https://shell.example')?.properties).toMatchObject({
      $exception_list: [{ type: 'TypeError', value: 'Redacted' }],
    });
    expect(sendException('https://other.example')).toBeNull();
  });

  it('does nothing for missing or whitespace-only build keys', async () => {
    let loads = 0;
    const controller = createAnalyticsController({
      host: ' '.repeat(3),
      key: ' '.repeat(3),
      load: () => {
        loads += 1;
        return Promise.resolve({
          capture: () => null,
          init: () => null,
        });
      },
    });

    await controller.initialize();
    controller.captureProtocolFailure();

    expect(loads).toBe(0);
  });

  it('loads once after an intentional key and emits only the stable protocol marker', async () => {
    type AnalyticsCall = {
      readonly eventName: string;
      readonly properties: Readonly<Record<string, unknown>>;
      readonly timestamp: Date;
    };
    const load = Promise.withResolvers<BrowserAnalyticsClient>();
    const calls: AnalyticsCall[] = [];
    let loads = 0;
    const initialization: {
      value: null | {
        readonly key: string;
        readonly options: BrowserAnalyticsOptions;
      };
    } = { value: null };
    const controller = createAnalyticsController({
      host: ' '.repeat(3),
      key: ' configured ',
      load: () => {
        loads += 1;
        return load.promise;
      },
    });

    const firstInitialization = controller.initialize();
    const repeatedInitialization = controller.initialize();
    controller.captureProtocolFailure();
    const queuedBefore = Date.now();
    load.resolve({
      capture: (eventName, properties, { timestamp }) => {
        calls.push({ eventName, properties, timestamp });
      },
      init: (key, options) => {
        initialization.value = { key, options };
      },
    });
    await Promise.all([firstInitialization, repeatedInitialization]);
    controller.captureProtocolFailure();

    expect(loads).toBe(1);
    expect(initialization.value?.key).toBe('configured');
    expect(initialization.value?.options).toMatchObject({
      advanced_disable_flags: true,
      api_host: 'https://eu.i.posthog.com',
      autocapture: false,
      capture_dead_clicks: false,
      capture_exceptions: false,
      capture_heatmaps: false,
      capture_pageleave: false,
      capture_pageview: false,
      capture_performance: {
        network_timing: false,
        web_vitals: true,
        web_vitals_attribution: false,
      },
      disable_external_dependency_loading: true,
      disable_persistence: true,
      disable_session_recording: true,
      enable_recording_console_log: false,
      mask_all_element_attributes: true,
      mask_all_text: true,
      persistence: 'memory',
      rageclick: false,
      respect_dnt: true,
      session_recording: { captureCanvas: { recordCanvas: false } },
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.eventName).toBe('lab_protocol_failure');
      expect(call.properties).toEqual({ boundary: 'server_message' });
    }
    expect(calls[0]?.timestamp.getTime()).toBeLessThanOrEqual(queuedBefore);
  });

  it('keeps only the newest 50 failures captured before the SDK loads', async () => {
    const load = Promise.withResolvers<BrowserAnalyticsClient>();
    const timestamps: Date[] = [];
    const controller = createAnalyticsController({
      host: '',
      key: 'configured',
      load: () => load.promise,
    });

    const initialization = controller.initialize();
    for (let index = 0; index < 60; index += 1) {
      controller.captureProtocolFailure();
    }
    load.resolve({
      capture: (_eventName, _properties, { timestamp }) => {
        timestamps.push(timestamp);
      },
      init: () => null,
    });
    await initialization;

    expect(timestamps).toHaveLength(50);
  });
});

describe('browser analytics event sanitizer', () => {
  it('rebuilds events from an allowlist and drops everything else', () => {
    const input = {
      $set: { secret: PRIVATE },
      event: 'lab_protocol_failure',
      properties: {
        $current_url: `https://shell.example/?q=${PRIVATE}`,
        $device_id: ID,
        $lib: PRIVATE,
        $lib_version: '1.455.4',
        $referrer: PRIVATE,
        $session_id: ID,
        $window_id: PRIVATE,
        boundary: 'server_message',
        distinct_id: ID,
        service: PRIVATE,
        token: PRIVATE,
      },
      // eslint-disable-next-line unicorn/prefer-temporal -- SDK timestamp is a Date.
      timestamp: new Date(1_767_225_600_000),
      uuid: ID,
    };

    expect(sanitizeAnalyticsEvent(input, 'token', REVISION)).toEqual({
      event: 'lab_protocol_failure',
      properties: {
        $device_id: ID,
        $geoip_disable: true,
        $lib: 'web',
        $lib_version: '1.455.4',
        $process_person_profile: false,
        $session_id: ID,
        analytics_schema_version: 2,
        app_revision: REVISION,
        boundary: 'server_message',
        distinct_id: ID,
        service: 'shell',
        token: 'token',
      },
      timestamp: input.timestamp,
      uuid: ID,
    });
    for (const revision of [undefined, '', 'A'.repeat(40), PRIVATE]) {
      expect(
        sanitizeAnalyticsEvent(input, 'token', revision)?.properties,
      ).not.toHaveProperty('app_revision');
    }
    expect(
      sanitizeAnalyticsEvent(
        {
          ...input,
          properties: { ...input.properties, $lib_version: PRIVATE },
        },
        'token',
        REVISION,
      )?.properties,
    ).not.toHaveProperty('$lib_version');
    for (const event of ['$identify', 'unknown']) {
      expect(
        sanitizeAnalyticsEvent({ ...input, event }, 'token', REVISION),
      ).toBeNull();
    }
    expect(
      sanitizeAnalyticsEvent(
        { ...input, properties: { boundary: PRIVATE } },
        'token',
        REVISION,
      ),
    ).toBeNull();
    expect(
      sanitizeAnalyticsEvent({ ...input, uuid: PRIVATE }, 'token', REVISION),
    ).toBeNull();
    expect(sanitizeAnalyticsEvent(null, 'token', REVISION)).toBeNull();
  });

  it.each([
    [
      '$pageview',
      { referrer_kind: 'search' },
      {
        $current_url: 'https://shell.example/',
        $host: 'shell.example',
        $pathname: '/',
        referrer_kind: 'search',
      },
    ],
    [
      '$web_vitals',
      { $web_vitals_LCP_event: PRIVATE, $web_vitals_LCP_value: 900 },
      {
        $current_url: 'https://shell.example/',
        $host: 'shell.example',
        $pathname: '/',
        $web_vitals_LCP_value: 900,
      },
    ],
    ['lab_expired', {}, {}],
    ['lab_reset', {}, {}],
    ['lab_start_failed', { reason: 'capacity' }, { reason: 'capacity' }],
    [
      'lab_started',
      { duration_ms: 1_200, resumed: true },
      { duration_ms: 1_200, resumed: true },
    ],
  ])('sends only the known fields of %s', (event, fields, expected) => {
    const result = sanitizeAnalyticsEvent(
      {
        event,
        properties: {
          ...fields,
          $browser: 'Firefox',
          $current_url: `https://shell.example/${PRIVATE}?q=${PRIVATE}`,
          $device_type: 'Desktop',
          $os: PRIVATE.repeat(10),
          message: PRIVATE,
          username: PRIVATE,
        },
        uuid: ID,
      },
      'token',
      REVISION,
    );

    expect(result?.properties).toEqual({
      ...expected,
      $browser: 'Firefox',
      $device_type: 'Desktop',
      $geoip_disable: true,
      $lib: 'web',
      $process_person_profile: false,
      analytics_schema_version: 2,
      app_revision: REVISION,
      service: 'shell',
      token: 'token',
    });
  });

  it.each([
    ['lab_start_failed', { reason: PRIVATE }],
    ['lab_started', { duration_ms: -1, resumed: true }],
    ['lab_started', { duration_ms: 1, resumed: PRIVATE }],
    ['$pageview', { $current_url: PRIVATE }],
    ['$web_vitals', { $current_url: 'https://shell.example/' }],
  ])('drops %s with invalid fields', (event, properties) => {
    expect(
      sanitizeAnalyticsEvent(
        { event, properties, uuid: ID },
        'token',
        REVISION,
      ),
    ).toBeNull();
  });

  it('contains loader failure without retrying or blocking the caller', async () => {
    let loads = 0;
    const controller = createAnalyticsController({
      host: '',
      key: 'configured',
      load: () => {
        loads += 1;
        return Promise.reject(new Error('unavailable'));
      },
    });

    await controller.initialize();
    await controller.initialize();
    controller.captureProtocolFailure();

    expect(loads).toBe(1);
  });
});
