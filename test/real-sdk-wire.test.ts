// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://realapp.test/"}
//
// What leaves the page, against a REAL posthog-js (no vi.mock).
// real-sdk.test.ts / real-sdk-lifecycle.test.ts drop every event in
// before_send, so nothing there proves an event is actually SENT, to WHICH
// host, or with WHICH project key — the part that, if broken, silently
// empties the shared dashboard. This file lets events through to a stubbed
// network and inspects the requests. Nothing leaves the process.
//
// Also covered here: $pageleave (capture_pageleave in the preset), the
// device id surviving a page reload (persistence 'localStorage'), and the
// retired identifyUser() before init leaving no stale identity.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const jsdomStorage = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom?.window
  .localStorage;
if (jsdomStorage && !globalThis.localStorage) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: jsdomStorage });
}

type CapturedEvent = { event: string; properties: Record<string, unknown> };

const API_KEY = 'phc_dawn_wire_test';

const SERVER_CONFIG = JSON.stringify({
  autocapture_opt_out: false,
  featureFlags: {},
  flags: {},
  sessionRecording: false,
  supportedCompression: [],
});

/** Every URL the SDK tried to reach, by any transport. */
let requests: { url: string; body: string }[] = [];

function bodyText(body: unknown): string {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  return String(body);
}

class FakeXHR {
  status = 200;
  readyState = 4;
  responseText = SERVER_CONFIG;
  response = SERVER_CONFIG;
  onreadystatechange: (() => void) | null = null;
  onload: (() => void) | null = null;
  private url = '';
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send(body?: unknown) {
    requests.push({ url: this.url, body: bodyText(body) });
    this.onreadystatechange?.();
    this.onload?.();
  }
  abort() {}
}

function stubNetwork() {
  requests = [];
  const fetchStub = vi.fn(async (input: unknown, init?: { body?: unknown }) => {
    const url = typeof input === 'string' ? input : String((input as { url?: string }).url ?? input);
    requests.push({ url, body: bodyText(init?.body) });
    return {
      status: 200,
      ok: true,
      headers: new Map(),
      json: async () => JSON.parse(SERVER_CONFIG),
      text: async () => SERVER_CONFIG,
    };
  });
  vi.stubGlobal('fetch', fetchStub);
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
  Object.defineProperty(window.navigator, 'sendBeacon', {
    configurable: true,
    value: vi.fn((url: string, body?: unknown) => {
      requests.push({ url, body: bodyText(body) });
      return true;
    }),
  });
}

const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

/** Init with events captured (but NOT dropped) unless `drop` is set. */
async function freshInit(
  opts: { host?: string; drop?: boolean; overrides?: Record<string, unknown> } = {},
) {
  vi.resetModules();
  const lib = await import('../src/index.js');
  const posthog = (await import('posthog-js')).default;
  const events: CapturedEvent[] = [];
  lib.initAnalytics({
    app: 'wireapp',
    apiKey: API_KEY,
    host: opts.host,
    overrides: {
      // Send each event immediately instead of on the batch timer.
      request_batching: false,
      before_send: (e: CapturedEvent | null) => {
        if (e) events.push(e);
        return opts.drop ? null : e;
      },
      ...opts.overrides,
    } as never,
  });
  await tick();
  return { lib, posthog, events };
}

/** Parse an uncompressed ingest body (raw JSON, or `data=` urlencoded JSON/base64). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function decodeBody(body: string): any[] {
  const tryJson = (t: string) => {
    try {
      const v = JSON.parse(t);
      return Array.isArray(v) ? v : v?.batch ?? [v];
    } catch {
      return null;
    }
  };
  const direct = tryJson(body);
  if (direct) return direct;
  const data = new URLSearchParams(body).get('data');
  if (!data) return [];
  return tryJson(data) ?? tryJson(Buffer.from(data, 'base64').toString('utf8')) ?? [];
}

/** Event-ingest requests (not remote config / flags). */
function ingest(host: string) {
  return requests.filter((r) => r.url.startsWith(host) && /\/(e|i\/v0\/e|batch|capture)\/?(\?|$)/.test(r.url));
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

describe('real posthog-js: events reach the wire', () => {
  it('a manual event is sent to the default shared-project host', async () => {
    const { lib, posthog } = await freshInit();
    posthog.capture('wire_default');
    await tick();
    const sent = ingest(lib.DEFAULT_POSTHOG_HOST);
    expect(sent.length, `requests: ${requests.map((r) => r.url).join(', ')}`).toBeGreaterThan(0);
  });

  it('the host option routes ALL traffic to that host — none to the default', async () => {
    const custom = 'https://ph.dawn.test';
    const { lib, posthog } = await freshInit({ host: custom });
    posthog.capture('wire_custom');
    await tick();
    expect(ingest(custom).length, `requests: ${requests.map((r) => r.url).join(', ')}`).toBeGreaterThan(0);
    expect(requests.filter((r) => r.url.startsWith(lib.DEFAULT_POSTHOG_HOST))).toEqual([]);
  });

  it('the guardrail is in what actually leaves: $ip 0.0.0.0, geoip off, no person profile', async () => {
    const { lib, posthog } = await freshInit({ overrides: { disable_compression: true } });
    posthog.capture('wire_guardrail');
    await tick();
    const bodies = ingest(lib.DEFAULT_POSTHOG_HOST).map((r) => decodeBody(r.body));
    const ev = bodies.flat().find((e) => e?.event === 'wire_guardrail');
    expect(ev, `bodies: ${JSON.stringify(bodies).slice(0, 400)}`).toBeDefined();
    expect(ev.properties.$ip).toBe('0.0.0.0');
    expect(ev.properties.$geoip_disable).toBe(true);
    expect(ev.properties.$process_person_profile).toBe(false);
  });

  it('a Do-Not-Track browser sends no ingest request at all', async () => {
    Object.defineProperty(window.navigator, 'doNotTrack', { configurable: true, value: '1' });
    const { lib, posthog } = await freshInit();
    posthog.capture('wire_dnt');
    await tick();
    expect(ingest(lib.DEFAULT_POSTHOG_HOST)).toEqual([]);
  });
});

describe('real posthog-js: capture_pageleave', () => {
  it('unloading the page emits $pageleave carrying the app tag', async () => {
    const { events } = await freshInit({ drop: true });
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('unload'));
    await tick();
    const leave = events.find((e) => e.event === '$pageleave');
    expect(leave, `saw ${events.map((e) => e.event)}`).toBeDefined();
    expect(leave!.properties.app).toBe('wireapp');
  });
});

describe('real posthog-js: device id across a page reload (localStorage persistence)', () => {
  it('the anonymous device id survives reload, and events still carry app', async () => {
    const first = await freshInit({ drop: true });
    const deviceId = first.posthog.get_distinct_id();
    // "Reload": fresh module graph + fresh SDK singleton, same localStorage.
    const second = await freshInit({ drop: true });
    second.posthog.capture('after_reload');
    const ev = second.events.find((e) => e.event === 'after_reload')!;
    expect(ev.properties.distinct_id).toBe(deviceId);
    expect(ev.properties.app).toBe('wireapp');
  });
});

describe('real posthog-js: identifyUser (retired) before init', () => {
  it('throws and leaves no stale identity — events after init are anonymous', async () => {
    vi.resetModules();
    const lib = await import('../src/index.js');
    expect(() => lib.identifyUser('too_early')).toThrow(/retired/);
    const posthog = (await import('posthog-js')).default;
    const events: CapturedEvent[] = [];
    lib.initAnalytics({
      app: 'wireapp',
      apiKey: API_KEY,
      overrides: {
        before_send: (e: CapturedEvent | null) => {
          if (e) events.push(e);
          return null;
        },
      } as never,
    });
    await tick();
    posthog.capture('post_init');
    const ev = events.find((e) => e.event === 'post_init')!;
    expect(ev.properties.distinct_id).not.toBe('too_early');
    expect(ev.properties.$process_person_profile).toBe(false);
  });
});
