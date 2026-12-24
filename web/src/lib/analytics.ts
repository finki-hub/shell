import type { CaptureResult, PostHogConfig } from 'posthog-js';

import { observeErrors, sanitizeException } from '@/lib/browser-errors';
import {
  START_FAILURE_REASONS,
  type StartFailureReason,
} from '@/lib/end-reasons';
import { isReferrerKind, referrerKind } from '@/lib/referrer-kind';

export type BrowserAnalyticsClient = {
  readonly capture: (
    eventName: string,
    properties: Properties,
    options: { readonly timestamp: Date },
  ) => void;
  readonly init: (key: string, options: BrowserAnalyticsOptions) => void;
};

export type BrowserAnalyticsOptions = Partial<PostHogConfig>;

type BrowserAnalyticsInput = {
  readonly host: unknown;
  readonly key: unknown;
  readonly load: () => Promise<BrowserAnalyticsClient>;
  readonly revision?: unknown;
};

type Properties = Readonly<Record<string, unknown>>;

// Caddyfile connect-src lists this origin; the image build swaps in the
// origin of a configured VITE_POSTHOG_HOST.
export const defaultAnalyticsHost = 'https://eu.i.posthog.com';

// Events before the SDK loads wait here; the cap bounds memory if loading
// stalls.
const MAX_QUEUED_EVENTS = 50;
const UUID_PATTERN = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const REVISION_PATTERN = /^[\da-f]{40}$/u;
const LIB_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[+-][\w.-]+)?$/u;
const SDK_ID_FIELDS = [
  'distinct_id',
  '$device_id',
  '$session_id',
  '$window_id',
] as const;

const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID_PATTERN.test(value);

const SDK_STRING_FIELDS = ['$browser', '$device_type', '$os'] as const;
const MAX_STRING_LENGTH = 64;
const WEB_VITALS = ['CLS', 'FCP', 'INP', 'LCP'] as const;

const isShortString = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_STRING_LENGTH;

/* eslint-disable camelcase -- PostHog wire fields use snake_case. */
// The app is a single page, so only the origin of its URL is kept.
const pageProperties = (input: Properties): null | Properties => {
  const url = input['$current_url'];
  if (typeof url !== 'string') return null;
  try {
    const { host, protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:'
      ? {
          $current_url: `${protocol}//${host}/`,
          $host: host,
          $pathname: '/',
        }
      : null;
  } catch {
    return null;
  }
};

// Only the metric values: the `_event` objects carry URLs and DOM targets.
const webVitalsProperties = (input: Properties): null | Properties => {
  const values = WEB_VITALS.flatMap((metric) => {
    const key = `$web_vitals_${metric}_value`;
    const value = input[key];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? [[key, value] as const]
      : [];
  });
  const page = pageProperties(input);
  return page !== null && values.length > 0
    ? { ...page, ...Object.fromEntries(values) }
    : null;
};

// The fields of each event that may be sent; null drops the event.
const eventProperties = (
  event: string,
  input: Properties,
): null | Properties => {
  switch (event) {
    case '$exception':
      return sanitizeException(input, location.origin);
    case '$pageview': {
      const page = pageProperties(input);
      const kind = input['referrer_kind'];
      return (
        page && {
          ...page,
          ...(isReferrerKind(kind) && { referrer_kind: kind }),
        }
      );
    }
    case '$web_vitals':
      return webVitalsProperties(input);
    case 'lab_expired':
    case 'lab_reset':
      return {};
    case 'lab_protocol_failure':
      return input['boundary'] === 'server_message'
        ? { boundary: 'server_message' }
        : null;
    case 'lab_start_failed':
      return START_FAILURE_REASONS.has(input['reason'])
        ? { reason: input['reason'] }
        : null;
    case 'lab_started': {
      const duration = input['duration_ms'];
      const resumed = input['resumed'];
      return typeof resumed === 'boolean' &&
        typeof duration === 'number' &&
        Number.isSafeInteger(duration) &&
        duration >= 0
        ? { duration_ms: duration, resumed }
        : null;
    }
    default:
      return null;
  }
};
/* eslint-enable camelcase -- Back to project naming. */

// Rebuild the event: SDK and caller fields such as $set, URLs, referrers and
// device properties are not sent.
export const sanitizeAnalyticsEvent = (
  event: CaptureResult | null,
  token: string,
  revision: unknown,
): CaptureResult | null => {
  if (event === null || !isUuid(event.uuid)) return null;
  const input: Record<string, unknown> = event.properties;
  const fields = eventProperties(event.event, input);
  if (fields === null) return null;

  const libVersion = input['$lib_version'];
  /* eslint-disable camelcase -- PostHog wire fields use snake_case. */
  const properties: Record<string, unknown> = {
    ...fields,
    $geoip_disable: true,
    $lib: 'web',
    $process_person_profile: false,
    analytics_schema_version: 2,
    service: 'shell',
    token,
    ...(typeof libVersion === 'string' &&
      LIB_VERSION_PATTERN.test(libVersion) && { $lib_version: libVersion }),
    ...(typeof revision === 'string' &&
      REVISION_PATTERN.test(revision) && { app_revision: revision }),
  };
  /* eslint-enable camelcase -- Back to project naming. */
  for (const field of SDK_ID_FIELDS) {
    if (isUuid(input[field])) properties[field] = input[field];
  }
  for (const field of SDK_STRING_FIELDS) {
    if (isShortString(input[field])) properties[field] = input[field];
  }
  return {
    event: event.event,
    properties,
    ...(event.timestamp instanceof Date &&
      Number.isFinite(event.timestamp.getTime()) && {
        // eslint-disable-next-line unicorn/prefer-temporal -- PostHog requires a Date timestamp.
        timestamp: new Date(event.timestamp),
      }),
    uuid: event.uuid,
  };
};

const postHogOption = {
  advancedDisableFeatureFlags: 'advanced_disable_feature_flags',
  advancedDisableFeatureFlagsOnFirstLoad:
    'advanced_disable_feature_flags_on_first_load',
  advancedDisableFlags: 'advanced_disable_flags',
  advancedDisableToolbarMetrics: 'advanced_disable_toolbar_metrics',
  apiHost: 'api_host',
  beforeSend: 'before_send',
  captureDeadClicks: 'capture_dead_clicks',
  captureExceptions: 'capture_exceptions',
  captureHeatmaps: 'capture_heatmaps',
  capturePageleave: 'capture_pageleave',
  capturePageview: 'capture_pageview',
  capturePerformance: 'capture_performance',
  disableCaptureUrlHashes: 'disable_capture_url_hashes',
  disableConversations: 'disable_conversations',
  disableExternalDependencyLoading: 'disable_external_dependency_loading',
  disablePersistence: 'disable_persistence',
  disableScrollProperties: 'disable_scroll_properties',
  disableSessionRecording: 'disable_session_recording',
  disableSurveys: 'disable_surveys',
  disableSurveysAutomaticDisplay: 'disable_surveys_automatic_display',
  disableWebExperiments: 'disable_web_experiments',
  enableRecordingConsoleLog: 'enable_recording_console_log',
  maskAllElementAttributes: 'mask_all_element_attributes',
  maskAllText: 'mask_all_text',
  networkTiming: 'network_timing',
  personProfiles: 'person_profiles',
  respectDnt: 'respect_dnt',
  saveCampaignParams: 'save_campaign_params',
  saveReferrer: 'save_referrer',
  sessionRecording: 'session_recording',
  webVitals: 'web_vitals',
  webVitalsAttribution: 'web_vitals_attribution',
} as const;

const readNonemptyString = (value: unknown): null | string => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const analyticsOptions = (host: string, key: string, revision: unknown) =>
  ({
    autocapture: false,
    disableDeviceModel: true,
    persistence: 'memory',
    [postHogOption.advancedDisableFeatureFlags]: true,
    [postHogOption.advancedDisableFeatureFlagsOnFirstLoad]: true,
    [postHogOption.advancedDisableFlags]: true,
    [postHogOption.advancedDisableToolbarMetrics]: true,
    [postHogOption.apiHost]: host,
    [postHogOption.beforeSend]: (event) =>
      sanitizeAnalyticsEvent(event, key, revision),
    [postHogOption.captureDeadClicks]: false,
    [postHogOption.captureExceptions]: false,
    [postHogOption.captureHeatmaps]: false,
    [postHogOption.capturePageleave]: false,
    [postHogOption.capturePageview]: false,
    [postHogOption.capturePerformance]: {
      [postHogOption.networkTiming]: false,
      [postHogOption.webVitals]: true,
      [postHogOption.webVitalsAttribution]: false,
    },
    [postHogOption.disableCaptureUrlHashes]: true,
    [postHogOption.disableConversations]: true,
    [postHogOption.disableExternalDependencyLoading]: true,
    [postHogOption.disablePersistence]: true,
    [postHogOption.disableScrollProperties]: true,
    [postHogOption.disableSessionRecording]: true,
    [postHogOption.disableSurveys]: true,
    [postHogOption.disableSurveysAutomaticDisplay]: true,
    [postHogOption.disableWebExperiments]: true,
    [postHogOption.enableRecordingConsoleLog]: false,
    [postHogOption.maskAllElementAttributes]: true,
    [postHogOption.maskAllText]: true,
    [postHogOption.personProfiles]: 'never',
    [postHogOption.respectDnt]: true,
    [postHogOption.saveCampaignParams]: false,
    [postHogOption.saveReferrer]: false,
    [postHogOption.sessionRecording]: {
      blockClass: 'ph-no-capture',
      captureCanvas: { recordCanvas: false },
      maskAllElementAttributes: true,
      maskAllInputs: true,
    },
    rageclick: false,
  }) satisfies BrowserAnalyticsOptions;

export const createAnalyticsController = ({
  host,
  key,
  load,
  revision,
}: BrowserAnalyticsInput) => {
  const configuredKey = readNonemptyString(key);
  const configuredHost = readNonemptyString(host) ?? defaultAnalyticsHost;
  let client: BrowserAnalyticsClient | null = null;
  let initialization: null | Promise<void> = null;
  let loading = false;
  type QueuedEvent = {
    readonly event: string;
    readonly properties: Properties;
    readonly timestamp: Date;
  };
  const queue: QueuedEvent[] = [];

  const send = (
    target: BrowserAnalyticsClient,
    { event, properties, timestamp }: QueuedEvent,
  ): void => {
    target.capture(event, properties, { timestamp });
  };

  const initialize = (): Promise<void> => {
    if (configuredKey === null || initialization !== null) {
      return initialization ?? Promise.resolve();
    }
    loading = true;
    initialization = (async (): Promise<void> => {
      try {
        const loadedClient = await load();
        loadedClient.init(
          configuredKey,
          analyticsOptions(configuredHost, configuredKey, revision),
        );
        client = loadedClient;
        for (const queued of queue.splice(0)) {
          try {
            send(loadedClient, queued);
          } catch {
            // One failed capture must not drop the rest of the queue.
          }
        }
      } catch {
        client = null;
      } finally {
        loading = false;
        queue.length = 0;
      }
    })();
    return initialization;
  };

  const capture = (event: string, properties: Properties = {}): void => {
    // eslint-disable-next-line unicorn/prefer-temporal -- PostHog requires a Date timestamp.
    const queued = { event, properties, timestamp: new Date() };
    if (client !== null) {
      try {
        send(client, queued);
      } catch {
        // Telemetry must never affect the lab.
      }
      return;
    }
    if (!loading) return;
    // Keep the newest events if loading stalls.
    if (queue.length >= MAX_QUEUED_EVENTS) queue.shift();
    queue.push(queued);
  };

  return {
    capture,
    captureProtocolFailure: () => {
      capture('lab_protocol_failure', { boundary: 'server_message' });
    },
    enabled: configuredKey !== null,
    initialize,
  };
};

// Bundled because external scripts are never loaded. A failed chunk only loses
// web vitals.
const loadWebVitals = async (): Promise<void> => {
  try {
    await import('posthog-js/dist/web-vitals');
  } catch {
    // Web vitals are optional.
  }
};

const browserEnvironment = { ...import.meta.env };

const analytics = createAnalyticsController({
  host: browserEnvironment['VITE_POSTHOG_HOST'],
  key: browserEnvironment['VITE_POSTHOG_KEY'],
  load: async () => {
    const [module] = await Promise.all([import('posthog-js'), loadWebVitals()]);
    return module.default;
  },
  revision: browserEnvironment['VITE_APP_REVISION'],
});

export const initializeAnalytics = async (): Promise<void> => {
  if (!analytics.enabled) return;
  const loaded = analytics.initialize();
  analytics.capture('$pageview', {
    // eslint-disable-next-line camelcase -- PostHog wire fields use snake_case.
    referrer_kind: referrerKind(document.referrer),
  });
  observeErrors(globalThis, (properties) => {
    analytics.capture('$exception', properties);
  });
  await loaded;
};
export const captureProtocolFailure = analytics.captureProtocolFailure;

// How long the visitor waited for a usable terminal, a challenge included.
export const captureLabStarted = (
  durationMs: number,
  resumed: boolean,
): void => {
  analytics.capture('lab_started', {
    // eslint-disable-next-line camelcase -- PostHog wire fields use snake_case.
    duration_ms: Math.max(0, Math.round(durationMs)),
    resumed,
  });
};

export const captureLabStartFailed = (reason: StartFailureReason): void => {
  analytics.capture('lab_start_failed', { reason });
};

export const captureLabExpired = (): void => {
  analytics.capture('lab_expired');
};

export const captureLabReset = (): void => {
  analytics.capture('lab_reset');
};
