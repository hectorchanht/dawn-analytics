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
//     person profiles (privacy + cost); profiles exist only for users an
//     app deliberately identifies.
//   - Persistence 'localStorage': no cookies — no cookie-consent surface,
//     and every Dawn app lives on its own domain, so the cross-subdomain
//     continuity cookies buy is worth nothing here.
//   - Do-Not-Track respected: a user's explicit opt-out signal wins.
//
// The fleet rule for identify lives in identifyUser(): the app's own user
// id ONLY — an email address as the distinct id throws. Emails are PII;
// the user id is the join key, traits carry the rest.
//
// Key/host resolution is deliberately NOT in this package: env var names
// are framework-specific (NEXT_PUBLIC_*, VITE_*, …), so the app resolves
// its public client key and passes it in. Browser-only: init is a no-op
// during SSR, and safe to call more than once.

import posthog from 'posthog-js';
import type { PostHogConfig } from 'posthog-js';

/** Ingest host of the shared dawn-studio PostHog project. */
export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';

export interface InitAnalyticsOptions {
  /**
   * The app's fleet tag, e.g. 'openmusic'. Registered as the `app` super
   * property on every event — the shared project is useless without it.
   */
  app: string;
  /** The app's public PostHog client key (safe to ship in a bundle). */
  apiKey: string;
  /** Ingest host. Defaults to the shared project's US host. */
  host?: string;
  /**
   * Session recording is OFF fleet-wide. Only an app that has made a
   * deliberate privacy call passes true here.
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
    api_host: options.host ?? DEFAULT_POSTHOG_HOST,
    ...(options.sessionRecording ? { disable_session_recording: false } : {}),
    ...options.overrides,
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

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Identify the signed-in user by the app's OWN user id — never an email.
 * An email-shaped id throws: emails are PII and must not become the
 * distinct id. Pass non-identifying traits only (plan, locale, …); never
 * names, emails, or raw user input. No-op before init or on the server —
 * but the id is validated first, so the rule holds even then.
 */
export function identifyUser(
  userId: string,
  traits?: Record<string, unknown>,
): void {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw new TypeError('@dawn-studio/analytics: identifyUser requires a non-empty user id');
  }
  if (EMAIL_SHAPE.test(userId.trim())) {
    throw new TypeError(
      '@dawn-studio/analytics: identifyUser refuses an email address as the user id — pass the app user id',
    );
  }
  if (!initialized || !isBrowser()) return;
  posthog.identify(userId, traits);
}

/**
 * Forget the current user (call on sign-out): clears the identified
 * distinct id and starts a fresh anonymous one. No-op before init or on
 * the server.
 */
export function resetUser(): void {
  if (!initialized || !isBrowser()) return;
  posthog.reset();
}
