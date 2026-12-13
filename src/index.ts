// @dawn-studio/analytics — Dawn Studio's PostHog preset.
//
// NOT a PostHog wrapper: apps keep using posthog-js directly for capture().
// This package owns exactly one thing — the fleet's init posture — so every
// Dawn app initialises product analytics identically, with privacy defaults
// that are decisions, not accidents:
//
//   - ONE shared PostHog project (org "dawn studio") for the whole fleet,
//     so every event carries the super property { app: '<app>' } — without
//     it the shared project's data is unattributable. Registered here,
//     once, immediately after init.
//   - Autocapture OFF: only events an app captures manually exist.
//     Autocapture harvests DOM text — including things users typed.
//   - Session recording OFF unless an app explicitly opts in
//     (sessionRecording: true): replay records the DOM, a real privacy
//     surface, and burns CPU/battery inside mobile WebViews.
//   - Person profiles 'identified_only': anonymous visitors never spawn
//     person profiles (privacy + cost); with identify retired and the
//     guardrail below, no profile is ever built.
//   - Persistence 'localStorage': no cookies — no cookie-consent surface,
//     and every Dawn app lives on its own domain, so the cross-subdomain
//     continuity cookies buy is worth nothing here.
//   - Do-Not-Track respected: a user's explicit opt-out signal wins.
//   - Pseudonymous guardrail (Hector 2026-11-20, fleet standard §2): every
//     event leaves with $ip:'0.0.0.0' + $geoip_disable:true (no IP stored)
//     and $process_person_profile:false (never a person profile). Applied
//     in before_send around any caller hook, so `overrides` cannot drop it.
//   - identifyUser() is RETIRED (0.2.0): binding analytics to an account is
//     forbidden; it throws. resetUser() remains — it rotates the device id.
//
// Key/host resolution is deliberately NOT in this package: env var names
// are framework-specific (NEXT_PUBLIC_*, VITE_*, …), so the app resolves
// its public client key and passes it in. Browser-only: init is a no-op
// during SSR, and safe to call more than once.

import posthog from 'posthog-js';
import type { PostHogConfig } from 'posthog-js';

/**
 * Defaults of every optional InitAnalyticsOptions key — the values
 * initAnalytics() itself reads. Frozen: spread it to derive your own.
 * (`app` and `apiKey` are required and have no default.)
 */
export const DEFAULT_INIT_OPTIONS = Object.freeze({
  /** Ingest host of the shared dawn-studio PostHog project. */
  host: 'https://us.i.posthog.com',
  /** Session recording is OFF fleet-wide. */
  sessionRecording: false,
} as const satisfies Required<Pick<InitAnalyticsOptions, 'host' | 'sessionRecording'>>);

/** Ingest host of the shared dawn-studio PostHog project (= DEFAULT_INIT_OPTIONS.host). */
export const DEFAULT_POSTHOG_HOST: string = DEFAULT_INIT_OPTIONS.host;

export interface InitAnalyticsOptions {
  /**
   * The app's fleet tag, e.g. 'openmusic'. Registered as the `app` super
   * property on every event — the shared project is useless without it.
   */
  app: string;
  /** The app's public PostHog client key (safe to ship in a bundle). */
  apiKey: string;
  /** Ingest host. Default `DEFAULT_INIT_OPTIONS.host` (the shared project's US host). */
  host?: string;
  /**
   * Session recording is OFF fleet-wide. Only an app that has made a
   * deliberate privacy call passes true here. Default
   * `DEFAULT_INIT_OPTIONS.sessionRecording` (false).
   */
  sessionRecording?: boolean;
  /**
   * Escape hatch: merged over the preset, last. Anything set here wins —
   * including over the privacy defaults — so reaching for it is a decision
   * the calling app owns. Prefer the named options above.
   */
  overrides?: Partial<PostHogConfig>;
}

/**
 * The Dawn preset, exactly as passed to posthog.init (minus api_host,
 * which comes from the `host` option). Frozen: it is a standard, not a
 * suggestion — per-app changes go through `overrides`, visibly.
 */
export const DAWN_ANALYTICS_DEFAULTS = Object.freeze({
  autocapture: false,
  capture_pageview: true,
  capture_pageleave: true,
  disable_session_recording: true,
  person_profiles: 'identified_only',
  persistence: 'localStorage',
  respect_dnt: true,
} satisfies Partial<PostHogConfig>);

/**
 * The per-event privacy guardrail, applied to every outgoing event. Exported
 * so adopters and tests can see exactly what leaves the browser.
 */
export const DAWN_EVENT_GUARDRAIL = Object.freeze({
  $ip: '0.0.0.0',
  $geoip_disable: true,
  $process_person_profile: false,
} as const);

type BeforeSendEvent = { properties?: Record<string, unknown> } & Record<string, unknown>;
type BeforeSendFn = (event: BeforeSendEvent | null) => BeforeSendEvent | null;

function guard(event: BeforeSendEvent | null): BeforeSendEvent | null {
  if (!event) return event;
  event.properties = { ...(event.properties ?? {}), ...DAWN_EVENT_GUARDRAIL };
  return event;
}

/**
 * Wrap the caller's before_send (if any) so the guardrail holds on both
 * sides of it: the caller sees a guarded event, and whatever it returns is
 * guarded again — a caller hook cannot re-add an IP or a person profile.
 */
function guardedBeforeSend(caller: unknown): BeforeSendFn {
  const hooks: BeforeSendFn[] = (Array.isArray(caller) ? caller : caller ? [caller] : []).filter(
    (h): h is BeforeSendFn => typeof h === 'function',
  );
  return (event) => {
    let out = guard(event);
    for (const hook of hooks) {
      if (!out) return null;
      out = guard(hook(out));
    }
    return out;
  };
}

let initialized = false;
let initializedApp: string | null = null;

function isBrowser(): boolean {
  return typeof window !== 'undefined';
}

/**
 * Initialise PostHog with the Dawn preset and register the `app` super
 * property. Returns true when this call performed the init; false when it
 * was a no-op (already initialised, or running on the server).
 */
export function initAnalytics(options: InitAnalyticsOptions): boolean {
  if (!options || typeof options.app !== 'string' || options.app.trim() === '') {
    throw new TypeError('@dawn-studio/analytics: initAnalytics requires a non-empty `app` tag');
  }
  if (typeof options.apiKey !== 'string' || options.apiKey.trim() === '') {
    throw new TypeError('@dawn-studio/analytics: initAnalytics requires a non-empty `apiKey`');
  }
  if (initialized || !isBrowser()) return false;

  const config: Partial<PostHogConfig> = {
    ...DAWN_ANALYTICS_DEFAULTS,
    api_host: options.host ?? DEFAULT_INIT_OPTIONS.host,
    ...((options.sessionRecording ?? DEFAULT_INIT_OPTIONS.sessionRecording) ? { disable_session_recording: false } : {}),
    ...options.overrides,
    // Last, so no override removes it: the caller's hook runs inside it.
    before_send: guardedBeforeSend(options.overrides?.before_send) as unknown as PostHogConfig['before_send'],
  };
  posthog.init(options.apiKey, config);
  // CRITICAL: every event from this app must carry { app } — the shared
  // project splits per-app dashboards on this super property.
  posthog.register({ app: options.app });
  initialized = true;
  initializedApp = options.app;
  return true;
}

/** True after initAnalytics() has performed an init in this page. */
export function isAnalyticsInitialized(): boolean {
  return initialized;
}

/** The `app` tag this page initialised with, or null before init. */
export function analyticsApp(): string | null {
  return initializedApp;
}

/**
 * RETIRED in 0.2.0 — always throws. Dawn analytics is pseudonymous: the
 * fleet standard (§2) and Hector's 2026-11-20 ruling forbid binding events
 * to an account. Kept as an export only so an old call site fails loudly
 * instead of silently identifying (or silently doing nothing).
 */
export function identifyUser(_userId?: unknown, _traits?: unknown): never {
  throw new Error(
    '@dawn-studio/analytics: identifyUser is retired — Dawn analytics never binds events to an account (fleet standard §2). Remove the call; use resetUser() to rotate the device id.',
  );
}

/**
 * Rotate the device id (e.g. on sign-out or a user's "reset my id"): starts
 * a fresh anonymous distinct id. Re-registers the `app` super property,
 * which posthog.reset() wipes. No-op before init or on the server.
 */
export function resetUser(): void {
  if (!initialized || !isBrowser()) return;
  posthog.reset();
  posthog.register({ app: initializedApp });
}
