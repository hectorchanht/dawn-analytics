// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://realapp.test/"}
//
// The preset against a REAL posthog-js — no vi.mock. analytics.test.ts pins
// what we pass to posthog.init; this file proves the SDK actually honours it.
// A posthog-js version that silently ignored a key (person_profiles,
// persistence, autocapture, respect_dnt …) would pass the mocked suite and
// fail here. CI runs this file against the peer floor (the lowest version
// package.json allows) and against the latest 1.x, so the peer range is a
// tested contract, not a guess.
//
// Events are intercepted with `before_send` (returning null drops them), and
// fetch / XHR / sendBeacon are stubbed, so the suite never touches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Node >= 25 ships its own global `localStorage` accessor (undefined without
// --localstorage-file) that shadows jsdom's. Point both at jsdom's storage so
// the SDK and the assertions see the same, real Storage.
const jsdomStorage = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom?.window
  .localStorage;
if (jsdomStorage && !globalThis.localStorage) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: jsdomStorage });
}

type CapturedEvent = { event: string; properties: Record<string, unknown> };

const API_KEY = 'phc_dawn_real_sdk_test';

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

// What the PostHog servers answer for remote config / flags (`/decide` on
// older SDKs): autocapture allowed server-side, so ONLY the client-side
// preset decides whether autocapture runs — which is what we test.
const SERVER_CONFIG = JSON.stringify({
  autocapture_opt_out: false,
  featureFlags: {},
  flags: {},
  sessionRecording: false,
  supportedCompression: [],
});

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

function setDoNotTrack(value: string | null) {
  Object.defineProperty(window.navigator, 'doNotTrack', { configurable: true, value });
}

async function freshInit(extra: Record<string, unknown> = {}) {
  vi.resetModules();
  const lib = await import('../src/index.js');
  const posthog = (await import('posthog-js')).default;
  const events: CapturedEvent[] = [];
  const performed = lib.initAnalytics({
    app: 'realapp',
    apiKey: API_KEY,
    overrides: {
      before_send: (e: CapturedEvent | null) => {
        if (e) events.push(e);
        return null;
      },
      ...extra,
    } as never,
  });
  // posthog-js defers the initial pageview a tick past init().
  await new Promise((r) => setTimeout(r, 50));
  return { lib, posthog, events, performed };
}

beforeEach(() => {
  stubNetwork();
  setDoNotTrack(null);
  window.localStorage.clear();
  document.cookie.split(';').forEach((c) => {
    const name = c.split('=')[0]?.trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('real posthog-js honours the Dawn preset', () => {
  it('the initial $pageview carries the app super property', async () => {
    const { events, performed } = await freshInit();
    expect(performed).toBe(true);
    const pageview = events.find((e) => e.event === '$pageview');
    expect(pageview, `no $pageview captured; saw ${events.map((e) => e.event)}`).toBeDefined();
    expect(pageview!.properties.app).toBe('realapp');
  });

  it("person_profiles 'identified_only': anonymous events skip person processing", async () => {
    const { events } = await freshInit();
    const pageview = events.find((e) => e.event === '$pageview');
    expect(pageview!.properties.$process_person_profile).toBe(false);
  });

  it('guardrail: every event leaves with no IP, no geoip, no person profile', async () => {
    const { posthog, events } = await freshInit();
    posthog.capture('song_played', { id: 1 });
    expect(events.length).toBeGreaterThan(1);
    for (const e of events) {
      expect(e.properties.$ip, e.event).toBe('0.0.0.0');
      expect(e.properties.$geoip_disable, e.event).toBe(true);
      expect(e.properties.$process_person_profile, e.event).toBe(false);
    }
  });

  it('guardrail holds even if an app calls posthog.identify() directly', async () => {
    const { posthog, events } = await freshInit();
    posthog.identify('user_42');
    posthog.capture('after_identify');
    const after = events.find((e) => e.event === 'after_identify')!;
    // Control: the raw SDK would turn person processing on here.
    expect(after.properties.distinct_id).toBe('user_42');
    expect(after.properties.$process_person_profile).toBe(false);
    expect(after.properties.$ip).toBe('0.0.0.0');
  });

  it('identifyUser is retired: throws, identity unchanged', async () => {
    const { lib, posthog, events } = await freshInit();
    const before = posthog.get_distinct_id();
    expect(() => lib.identifyUser('user_42')).toThrow(/retired/);
    posthog.capture('after_attempt');
    expect(events.find((e) => e.event === 'after_attempt')!.properties.distinct_id).toBe(before);
  });

  it('every manual event carries app', async () => {
    const { posthog, events } = await freshInit();
    posthog.capture('song_played', { id: 1 });
    expect(events.find((e) => e.event === 'song_played')!.properties.app).toBe('realapp');
  });

  it("persistence 'localStorage': state in localStorage, no posthog cookie", async () => {
    await freshInit();
    expect(document.cookie).not.toMatch(/ph_/);
    const keys = Object.keys(window.localStorage);
    expect(keys.some((k) => k.startsWith(`ph_${API_KEY}`))).toBe(true);
  });

  it('autocapture off: clicking a button produces no $autocapture event', async () => {
    const { events } = await freshInit();
    document.body.innerHTML = '<button id="b">Buy now</button>';
    document.getElementById('b')!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(events.map((e) => e.event)).not.toContain('$autocapture');
  });

  it('control: with autocapture forced on, the same click IS captured (the test can fail)', async () => {
    const { events } = await freshInit({ autocapture: true });
    document.body.innerHTML = '<button id="b">Buy now</button>';
    document.getElementById('b')!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(events.map((e) => e.event)).toContain('$autocapture');
  });

  it('session recording stays off', async () => {
    const { posthog } = await freshInit();
    expect(posthog.config.disable_session_recording).toBe(true);
    // The recorder is never started without an explicit opt-in.
    const started = (posthog as unknown as { sessionRecordingStarted?: () => boolean })
      .sessionRecordingStarted?.();
    expect(started ?? false).toBe(false);
  });

  it('respect_dnt: a Do-Not-Track browser sends nothing', async () => {
    setDoNotTrack('1');
    const { posthog, events } = await freshInit();
    posthog.capture('should_not_send');
    expect(posthog.has_opted_out_capturing()).toBe(true);
    expect(events).toEqual([]);
  });

  it('control: without DNT the same flow does send (the DNT test can fail)', async () => {
    const { posthog, events } = await freshInit();
    posthog.capture('should_send');
    expect(posthog.has_opted_out_capturing()).toBe(false);
    expect(events.map((e) => e.event)).toContain('should_send');
  });
});
