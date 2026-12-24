/* eslint-disable camelcase -- Exercise the actual SDK wire schema. */
import type { PostHog } from 'posthog-js';

import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  type BrowserAnalyticsClient,
  createAnalyticsController,
} from '@/lib/analytics';

const HOST = 'https://ingest.example';
const REVISION = 'a'.repeat(40);
const TOKEN = 'test-public-key';
const COLLATOR = new Intl.Collator('en');

type WireEvent = {
  readonly event: string;
  readonly properties: Record<string, unknown>;
  readonly timestamp: string;
  readonly uuid: string;
};

const decode = async (body: unknown): Promise<WireEvent[]> => {
  const text =
    typeof body === 'string'
      ? body
      : await new Response(
          new Blob([body as BlobPart])
            .stream()
            .pipeThrough(new DecompressionStream('gzip')),
        ).text();
  const parsed = JSON.parse(text) as {
    readonly api_key: string;
    readonly batch: WireEvent[];
  };
  expect(parsed.api_key).toBe(TOKEN);
  return parsed.batch;
};

describe('browser analytics wire format', () => {
  const sdk: { instance: null | PostHog } = { instance: null };

  afterAll(async () => {
    await sdk.instance?.shutdown();
    vi.unstubAllGlobals();
  });

  it('sends only sanitized events, including queued ones with their capture time', async () => {
    const requests: Array<{ readonly body: unknown; readonly url: string }> =
      [];
    const delivered = Promise.withResolvers<undefined>();
    vi.stubGlobal('fetch', (url: string, options?: RequestInit) => {
      requests.push({ body: options?.body, url });
      if (requests.length === 2) delivered.resolve(undefined);
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    // The SDK picks its transport on import, so import it after stubbing fetch.
    const { default: posthog } = await import('posthog-js');
    sdk.instance = posthog;
    const load = Promise.withResolvers<BrowserAnalyticsClient>();
    const controller = createAnalyticsController({
      host: HOST,
      key: TOKEN,
      load: () => load.promise,
      revision: REVISION,
    });

    const initialization = controller.initialize();
    controller.captureProtocolFailure();
    const queuedBefore = Date.now();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    load.resolve({
      capture: (eventName, properties, options) => {
        posthog.capture(
          eventName,
          { ...properties, $set: { secret: 'private' }, extra: 'private' },
          options,
        );
      },
      init: (key, options) => {
        // Send each event at once so the test does not wait for batching.
        posthog.init(key, { ...options, request_batching: false });
      },
    });
    await initialization;
    controller.captureProtocolFailure();
    posthog.capture('$identify');
    await delivered.promise;

    expect(posthog.config.persistence).toBe('memory');
    expect(posthog.config.respect_dnt).toBe(true);
    expect(requests).toHaveLength(2);
    const batches = await Promise.all(
      requests.map(({ body, url }) => {
        expect(url.startsWith(`${HOST}/e/`)).toBe(true);
        return decode(body);
      }),
    );
    const events = batches.flat();
    expect(events.map(({ event }) => event)).toEqual([
      'lab_protocol_failure',
      'lab_protocol_failure',
    ]);
    for (const { properties } of events) {
      expect(
        Object.keys(properties).toSorted((a, b) => COLLATOR.compare(a, b)),
      ).toEqual(
        [
          '$device_id',
          '$device_type',
          '$geoip_disable',
          '$lib',
          '$lib_version',
          '$process_person_profile',
          '$session_id',
          '$window_id',
          'analytics_schema_version',
          'app_revision',
          'boundary',
          'distinct_id',
          'service',
          'token',
        ].toSorted((a, b) => COLLATOR.compare(a, b)),
      );
      expect(properties).toMatchObject({
        $geoip_disable: true,
        $lib: 'web',
        $lib_version: posthog.version,
        $process_person_profile: false,
        analytics_schema_version: 2,
        app_revision: REVISION,
        boundary: 'server_message',
        service: 'shell',
        token: TOKEN,
      });
    }

    const timestamps = events.map(({ timestamp }) =>
      // eslint-disable-next-line unicorn/prefer-temporal -- PostHog sends ISO Date strings.
      new Date(timestamp).getTime(),
    );
    expect(Math.min(...timestamps)).toBeLessThanOrEqual(queuedBefore);
  });
});
