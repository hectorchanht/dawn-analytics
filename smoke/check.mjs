// Consumption smoke for the PUBLISHED @dawn-studio/analytics package.
// Runs in Node (no window): proves the package resolves from the public
// registry, its API surface is intact, the preset constant is the Dawn
// standard, init is an SSR no-op, and the identify rule throws on an
// email even before init.
import assert from 'node:assert';
import { createRequire } from 'node:module';
import {
  DAWN_ANALYTICS_DEFAULTS,
  DEFAULT_POSTHOG_HOST,
  analyticsApp,
  identifyUser,
  initAnalytics,
  isAnalyticsInitialized,
  resetUser,
} from '@dawn-studio/analytics';

assert.equal(DEFAULT_POSTHOG_HOST, 'https://us.i.posthog.com');
assert.deepEqual(DAWN_ANALYTICS_DEFAULTS, {
  autocapture: false,
  capture_pageview: true,
  capture_pageleave: true,
  disable_session_recording: true,
  person_profiles: 'identified_only',
  persistence: 'localStorage',
  respect_dnt: true,
});
assert.equal(Object.isFrozen(DAWN_ANALYTICS_DEFAULTS), true);

// SSR: init is a safe no-op, state stays uninitialised.
assert.equal(initAnalytics({ app: 'smoke', apiKey: 'phc_smoke' }), false);
assert.equal(isAnalyticsInitialized(), false);
assert.equal(analyticsApp(), null);

// The fleet rule holds from the published build: email-as-id throws.
assert.throws(() => identifyUser('someone@example.com'), /email/);
assert.throws(() => identifyUser(''), TypeError);

// Non-email ids and reset are safe no-ops before init / on the server.
identifyUser('user_123');
resetUser();

const { version } = createRequire(import.meta.url)('@dawn-studio/analytics/package.json');
console.log(`smoke OK: @dawn-studio/analytics@${version} consumed as an installed package`);
