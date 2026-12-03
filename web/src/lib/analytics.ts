import type { CaptureResult, PostHogConfig } from 'posthog-js';

export type BrowserAnalyticsClient = {
  readonly capture: (
    eventName: string,
    properties: { readonly boundary: 'server_message' },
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

// Caddyfile connect-src lists this origin; the image build swaps in the
// origin of a configured VITE_POSTHOG_HOST.
export const defaultAnalyticsHost = 'https://eu.i.posthog.com';

// Failures before the SDK loads wait here; the cap bounds memory if loading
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

// Rebuild the event: SDK and caller fields such as $set, URLs, referrers and
// device properties are not sent.
export const sanitizeAnalyticsEvent = (
  event: CaptureResult | null,
  token: string,
  revision: unknown,
): CaptureResult | null => {
  if (event?.event !== 'lab_protocol_failure' || !isUuid(event.uuid)) {
    return null;
  }
  const input: Record<string, unknown> = event.properties;
  if (input['boundary'] !== 'server_message') return null;

  const libVersion = input['$lib_version'];
  /* eslint-disable camelcase -- PostHog wire fields use snake_case. */
  const properties: Record<string, unknown> = {
    $geoip_disable: true,
    $lib: 'web',
    $process_person_profile: false,
    analytics_schema_version: 2,
    boundary: 'server_message',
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
  disableProductTours: 'disable_product_tours',
  disableScrollProperties: 'disable_scroll_properties',
  disableSessionRecording: 'disable_session_recording',
  disableSurveys: 'disable_surveys',
  disableSurveysAutomaticDisplay: 'disable_surveys_automatic_display',
  disableWebExperiments: 'disable_web_experiments',
  enableRecordingConsoleLog: 'enable_recording_console_log',
  maskAllElementAttributes: 'mask_all_element_attributes',
  maskAllText: 'mask_all_text',
  personProfiles: 'person_profiles',
  respectDnt: 'respect_dnt',
  saveCampaignParams: 'save_campaign_params',
  saveReferrer: 'save_referrer',
  sessionRecording: 'session_recording',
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
    [postHogOption.capturePerformance]: false,
    [postHogOption.disableCaptureUrlHashes]: true,
    [postHogOption.disableConversations]: true,
    [postHogOption.disableExternalDependencyLoading]: true,
    [postHogOption.disablePersistence]: true,
    [postHogOption.disableProductTours]: true,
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
  const queue: Date[] = [];

  const send = (target: BrowserAnalyticsClient, timestamp: Date): void => {
    target.capture(
      'lab_protocol_failure',
      { boundary: 'server_message' },
      { timestamp },
    );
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
        for (const timestamp of queue.splice(0)) {
          try {
            send(loadedClient, timestamp);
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

  const captureFailure = (): void => {
    // eslint-disable-next-line unicorn/prefer-temporal -- PostHog requires a Date timestamp.
    const timestamp = new Date();
    if (client !== null) {
      send(client, timestamp);
      return;
    }
    if (!loading) return;
    // Keep the newest failures if loading stalls.
    if (queue.length >= MAX_QUEUED_EVENTS) queue.shift();
    queue.push(timestamp);
  };

  return { captureProtocolFailure: captureFailure, initialize };
};

const browserEnvironment = { ...import.meta.env };

const analytics = createAnalyticsController({
  host: browserEnvironment['VITE_POSTHOG_HOST'],
  key: browserEnvironment['VITE_POSTHOG_KEY'],
  load: async () => {
    const module = await import('posthog-js');
    return module.default;
  },
  revision: browserEnvironment['VITE_APP_REVISION'],
});

export const initializeAnalytics = analytics.initialize;
export const captureProtocolFailure = analytics.captureProtocolFailure;
