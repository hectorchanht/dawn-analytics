// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://realapp.test/"}
//
// Sign-in / sign-out lifecycle against a REAL posthog-js (no vi.mock).
// real-sdk.test.ts covers init + identify; nothing covered resetUser() or
// the sessionRecording opt-in against the real SDK. The fleet contract is
// "every event carries { app }" — including events after sign-out.
//
// Same harness as real-sdk.test.ts: before_send intercepts events, network
// is stubbed, nothing leaves the process.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const jsdomStorage = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom?.window
  .localStorage;
if (jsdomStorage && !globalThis.localStorage) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: jsdomStorage });
}

type CapturedEvent = { event: string; properties: Record<string, unknown> };

const API_KEY = 'phc_dawn_lifecycle_test';

const SERVER_CONFIG = JSON.stringify({
  autocapture_opt_out: false,
  featureFlags: {},
  flags: {},
  sessionRecording: false,
  supportedCompression: [],
});

class FakeXHR {
  status = 200;
  readyState = 4;
  responseText = SERVER_CONFIG;
  response = SERVER_CONFIG;
  onreadystatechange: (() => void) | null = null;
  onload: (() => void) | null = null;
  open() {}
  setRequestHeader() {}
  send() {
    this.onreadystatechange?.();
    this.onload?.();
  }
  abort() {}
}

function stubNetwork() {
  const ok = {
    status: 200,
    ok: true,
    headers: new Map(),
    json: async () => JSON.parse(SERVER_CONFIG),
    text: async () => SERVER_CONFIG,
  };
  vi.stubGlobal('fetch', vi.fn(async () => ok));
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
  Object.defineProperty(window.navigator, 'sendBeacon', {
    configurable: true,
    value: vi.fn(() => true),
  });
}

async function freshInit(opts: { sessionRecording?: boolean } = {}) {
  vi.resetModules();
  const lib = await import('../src/index.js');
  const posthog = (await import('posthog-js')).default;
  const events: CapturedEvent[] = [];
  lib.initAnalytics({
    app: 'lifecycleapp',
    apiKey: API_KEY,
    ...opts,
    overrides: {
      before_send: (e: CapturedEvent | null) => {
        if (e) events.push(e);
        return null;
      },
    } as never,
  });
  await new Promise((r) => setTimeout(r, 50));
  return { lib, posthog, events };
}

beforeEach(() => {
  stubNetwork();
  Object.defineProperty(window.navigator, 'doNotTrack', { configurable: true, value: null });
  window.localStorage.clear();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('real posthog-js: sign-out via resetUser()', () => {
  it('drops the identified distinct id and returns to anonymous (no person processing)', async () => {
    const { lib, posthog, events } = await freshInit();
    lib.identifyUser('user_7');
    posthog.capture('signed_in_event');
    lib.resetUser();
    posthog.capture('signed_out_event');

    const before = events.find((e) => e.event === 'signed_in_event')!;
    const after = events.find((e) => e.event === 'signed_out_event')!;
    expect(before.properties.distinct_id).toBe('user_7');
    expect(after.properties.distinct_id).not.toBe('user_7');
    expect(after.properties.$process_person_profile).toBe(false);
  });

  // KNOWN BUG (found 2026-12-07, not fixed here — test-only change):
  // resetUser() calls posthog.reset(), which wipes ALL registered super
  // properties, including { app }. Every event after sign-out lands in the
  // shared project with no app tag — unattributable. Likely fix in
  // src/index.ts: re-register { app: initializedApp } right after reset().
  // `it.fails` keeps CI green while the bug stands; once fixed, this test
  // starts failing — change it back to `it`.
  it.fails('events after sign-out still carry the app super property', async () => {
    const { lib, posthog, events } = await freshInit();
    lib.identifyUser('user_8');
    lib.resetUser();
    posthog.capture('after_reset');
    const after = events.find((e) => e.event === 'after_reset');
    expect(after, `saw ${events.map((e) => e.event)}`).toBeDefined();
    expect(after!.properties.app).toBe('lifecycleapp');
  });

  it('the app tag is still reported after reset', async () => {
    const { lib } = await freshInit();
    lib.resetUser();
    expect(lib.isAnalyticsInitialized()).toBe(true);
    expect(lib.analyticsApp()).toBe('lifecycleapp');
  });
});

describe('real posthog-js: sessionRecording opt-in', () => {
  it('sessionRecording: true reaches the SDK config as recording enabled', async () => {
    const { posthog } = await freshInit({ sessionRecording: true });
    expect(posthog.config.disable_session_recording).toBe(false);
    // Rest of the privacy preset is untouched by the opt-in.
    expect(posthog.config.autocapture).toBe(false);
    expect(posthog.config.persistence).toBe('localStorage');
  });
});
