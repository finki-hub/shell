/* eslint-disable camelcase -- PostHog wire fields use snake_case. */
import { describe, expect, it } from 'vitest';

import {
  type BrowserAnalyticsClient,
  type BrowserAnalyticsOptions,
  createAnalyticsController,
  sanitizeAnalyticsEvent,
} from '@/lib/analytics';

const ID = '11111111-1111-4111-8111-111111111111';
const PRIVATE = 'PRIVATE_TEST_INPUT';
const REVISION = 'a'.repeat(40);

describe('browser analytics privacy boundary', () => {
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
      readonly properties: { readonly boundary: 'server_message' };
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
    expect(initialization.value?.options.api_host).toBe(
      'https://eu.i.posthog.com',
    );
    expect(initialization.value?.options.autocapture).toBe(false);
    expect(initialization.value?.options.advanced_disable_flags).toBe(true);
    expect(initialization.value?.options.capture_dead_clicks).toBe(false);
    expect(initialization.value?.options.capture_exceptions).toBe(false);
    expect(initialization.value?.options.capture_heatmaps).toBe(false);
    expect(initialization.value?.options.capture_pageleave).toBe(false);
    expect(initialization.value?.options.capture_pageview).toBe(false);
    expect(initialization.value?.options.capture_performance).toBe(false);
    expect(
      initialization.value?.options.disable_external_dependency_loading,
    ).toBe(true);
    expect(initialization.value?.options.disable_persistence).toBe(true);
    expect(initialization.value?.options.persistence).toBe('memory');
    expect(initialization.value?.options.respect_dnt).toBe(true);
    expect(initialization.value?.options.disable_session_recording).toBe(true);
    expect(initialization.value?.options.enable_recording_console_log).toBe(
      false,
    );
    expect(initialization.value?.options.mask_all_element_attributes).toBe(
      true,
    );
    expect(initialization.value?.options.mask_all_text).toBe(true);
    expect(initialization.value?.options.rageclick).toBe(false);
    expect(
      initialization.value?.options.session_recording?.captureCanvas
        ?.recordCanvas,
    ).toBe(false);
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
    for (const event of ['$pageview', '$exception', '$identify', 'unknown']) {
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
