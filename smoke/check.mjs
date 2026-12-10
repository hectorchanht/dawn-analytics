// Consumption smoke for the @dawn-studio/analytics package as installed —
// the packed tarball (smoke:local / CI smoke-packed) or what the public
// registry serves (CI smoke-published, pinned in smoke/package.json).
// Runs in Node (no window): proves the package resolves, its API surface is
// intact, the preset constant is the Dawn standard, init is an SSR no-op,
// and the identify rule holds. The identify rule depends on the installed
// line: 0.1.x refuses an email id; from 0.2.0 identifyUser is retired and
// always throws, and the per-event guardrail ($ip / geoip / person profile)
// is exported.
import assert from 'node:assert';
import { createRequire } from 'node:module';
import * as lib from '@dawn-studio/analytics';

const {
  DAWN_ANALYTICS_DEFAULTS,
  DEFAULT_POSTHOG_HOST,
  analyticsApp,
  identifyUser,
  initAnalytics,
  isAnalyticsInitialized,
  resetUser,
} = lib;

const { version } = createRequire(import.meta.url)('@dawn-studio/analytics/package.json');
const [major, minor] = version.split('.').map(Number);
const retired = major > 0 || minor >= 2;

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

if (retired) {
  // Pseudonymous: identify is gone — any call throws, whatever the input.
  assert.throws(() => identifyUser('user_123'), /retired/);
  assert.throws(() => identifyUser('someone@example.com'), /retired/);
  assert.deepEqual(lib.DAWN_EVENT_GUARDRAIL, {
    $ip: '0.0.0.0',
    $geoip_disable: true,
    $process_person_profile: false,
  });
  assert.equal(Object.isFrozen(lib.DAWN_EVENT_GUARDRAIL), true);
} else {
  // 0.1.x: email-as-id throws; a non-email id is a no-op on the server.
  assert.throws(() => identifyUser('someone@example.com'), /email/);
  assert.throws(() => identifyUser(''), TypeError);
  identifyUser('user_123');
}
resetUser(); // safe no-op before init / on the server

console.log(
  `smoke OK: @dawn-studio/analytics@${version} consumed as an installed package (identify ${retired ? 'retired' : '0.1.x rule'})`,
);
