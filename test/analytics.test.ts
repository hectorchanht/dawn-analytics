// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('posthog-js', () => ({
  default: {
    init: vi.fn(),
    register: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
  },
}));

type PhMock = {
  init: ReturnType<typeof vi.fn>;
  register: ReturnType<typeof vi.fn>;
  identify: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
};

async function freshModule() {
  vi.resetModules();
  const lib = await import('../src/index.js');
  const ph = (await import('posthog-js')).default as unknown as PhMock;
  return { lib, ph };
}

const BASE = { app: 'testapp', apiKey: 'phc_test_key' };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('initAnalytics', () => {
  it('calls posthog.init with exactly the Dawn preset + default host', async () => {
    const { lib, ph } = await freshModule();
    expect(lib.initAnalytics(BASE)).toBe(true);
    expect(ph.init).toHaveBeenCalledTimes(1);
    expect(ph.init).toHaveBeenCalledWith('phc_test_key', {
      autocapture: false,
      capture_pageview: true,
      capture_pageleave: true,
      disable_session_recording: true,
      person_profiles: 'identified_only',
      persistence: 'localStorage',
      respect_dnt: true,
      api_host: 'https://us.i.posthog.com',
      before_send: expect.any(Function),
    });
  });

  it('registers the app super property right after init', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    expect(ph.register).toHaveBeenCalledTimes(1);
    expect(ph.register).toHaveBeenCalledWith({ app: 'testapp' });
    expect(ph.init.mock.invocationCallOrder[0]).toBeLessThan(
      ph.register.mock.invocationCallOrder[0],
    );
  });

  it('uses the host option as api_host', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics({ ...BASE, host: 'https://eu.i.posthog.com' });
    expect(ph.init.mock.calls[0][1].api_host).toBe('https://eu.i.posthog.com');
  });

  it('sessionRecording: true flips disable_session_recording off', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics({ ...BASE, sessionRecording: true });
    expect(ph.init.mock.calls[0][1].disable_session_recording).toBe(false);
  });

  it('overrides merge over the preset and win', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics({
      ...BASE,
      overrides: { capture_pageview: false, persistence: 'memory' },
    });
    const config = ph.init.mock.calls[0][1];
    expect(config.capture_pageview).toBe(false);
    expect(config.persistence).toBe('memory');
    // Untouched preset keys stay at the Dawn defaults.
    expect(config.autocapture).toBe(false);
    expect(config.disable_session_recording).toBe(true);
    expect(config.respect_dnt).toBe(true);
  });

  it('is idempotent: a second call does not re-init', async () => {
    const { lib, ph } = await freshModule();
    expect(lib.initAnalytics(BASE)).toBe(true);
    expect(lib.initAnalytics(BASE)).toBe(false);
    expect(ph.init).toHaveBeenCalledTimes(1);
    expect(lib.isAnalyticsInitialized()).toBe(true);
    expect(lib.analyticsApp()).toBe('testapp');
  });

  it('requires a non-empty app tag and apiKey', async () => {
    const { lib, ph } = await freshModule();
    expect(() => lib.initAnalytics({ app: '', apiKey: 'k' })).toThrow(TypeError);
    expect(() => lib.initAnalytics({ app: 'x', apiKey: ' ' })).toThrow(TypeError);
    expect(ph.init).not.toHaveBeenCalled();
  });

  it('exposes the preset as a frozen constant matching what init sends', async () => {
    const { lib } = await freshModule();
    expect(Object.isFrozen(lib.DAWN_ANALYTICS_DEFAULTS)).toBe(true);
    expect(lib.DAWN_ANALYTICS_DEFAULTS).toEqual({
      autocapture: false,
      capture_pageview: true,
      capture_pageleave: true,
      disable_session_recording: true,
      person_profiles: 'identified_only',
      persistence: 'localStorage',
      respect_dnt: true,
    });
    expect(lib.DEFAULT_POSTHOG_HOST).toBe('https://us.i.posthog.com');
  });
});

describe('DEFAULT_INIT_OPTIONS (config surface, conv-458)', () => {
  it('holds every optional key at its pre-0.4.0 default, frozen', async () => {
    const { lib } = await freshModule();
    expect(lib.DEFAULT_INIT_OPTIONS).toEqual({ host: 'https://us.i.posthog.com', sessionRecording: false });
    expect(Object.isFrozen(lib.DEFAULT_INIT_OPTIONS)).toBe(true);
    expect(lib.DEFAULT_POSTHOG_HOST).toBe(lib.DEFAULT_INIT_OPTIONS.host);
  });

  it('is what initAnalytics reads when an option is left out', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    const cfg = ph.init.mock.calls[0][1];
    expect(cfg.api_host).toBe(lib.DEFAULT_INIT_OPTIONS.host);
    expect(cfg.disable_session_recording).toBe(!lib.DEFAULT_INIT_OPTIONS.sessionRecording);
  });

  it('the privacy guardrail is not an init option', async () => {
    const { lib } = await freshModule();
    for (const k of Object.keys(lib.DEFAULT_INIT_OPTIONS)) expect(k).not.toMatch(/^\$|ip|geoip|person|guard/i);
  });
});

describe('identifyUser (retired in 0.2.0)', () => {
  it('throws for any input, before or after init, and never reaches the SDK', async () => {
    const { lib, ph } = await freshModule();
    expect(() => lib.identifyUser('user_123')).toThrow(/retired/);
    lib.initAnalytics(BASE);
    expect(() => lib.identifyUser('user_123', { plan: 'pro' })).toThrow(/retired/);
    expect(() => lib.identifyUser('someone@example.com')).toThrow(/retired/);
    expect(ph.identify).not.toHaveBeenCalled();
  });
});

describe('per-event guardrail (before_send)', () => {
  function beforeSendOf(ph: PhMock) {
    return ph.init.mock.calls[0][1].before_send as (e: unknown) => any;
  }

  it('stamps $ip 0.0.0.0, $geoip_disable and $process_person_profile:false on every event', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    const out = beforeSendOf(ph)({ event: 'x', properties: { $ip: '203.0.113.9', $process_person_profile: true, a: 1 } });
    expect(out.properties).toEqual({ a: 1, ...lib.DAWN_EVENT_GUARDRAIL });
    expect(lib.DAWN_EVENT_GUARDRAIL).toEqual({ $ip: '0.0.0.0', $geoip_disable: true, $process_person_profile: false });
  });

  it('wraps a caller before_send: it sees the guarded event and cannot undo the guardrail', async () => {
    const { lib, ph } = await freshModule();
    const seen: unknown[] = [];
    lib.initAnalytics({
      ...BASE,
      overrides: {
        before_send: ((e: any) => {
          seen.push(e.properties.$ip);
          e.properties.$ip = '198.51.100.1';
          e.properties.$process_person_profile = true;
          return e;
        }) as never,
      },
    });
    const out = beforeSendOf(ph)({ event: 'x', properties: {} });
    expect(seen).toEqual(['0.0.0.0']);
    expect(out.properties.$ip).toBe('0.0.0.0');
    expect(out.properties.$process_person_profile).toBe(false);
  });

  it('a caller before_send that drops the event (null) still drops it; arrays of hooks are honoured', async () => {
    const { lib, ph } = await freshModule();
    const second = vi.fn((e) => e);
    lib.initAnalytics({ ...BASE, overrides: { before_send: [(() => null) as never, second as never] } });
    expect(beforeSendOf(ph)({ event: 'x', properties: {} })).toBeNull();
    expect(second).not.toHaveBeenCalled();
    expect(beforeSendOf(ph)(null)).toBeNull();
  });
});

describe('resetUser', () => {
  it('resets after init; no-ops before init', async () => {
    const { lib, ph } = await freshModule();
    lib.resetUser();
    expect(ph.reset).not.toHaveBeenCalled();
    lib.initAnalytics(BASE);
    lib.resetUser();
    expect(ph.reset).toHaveBeenCalledTimes(1);
    // posthog.reset() wipes super properties: the app tag is re-registered.
    expect(ph.register).toHaveBeenLastCalledWith({ app: 'testapp' });
    expect(ph.register).toHaveBeenCalledTimes(2);
  });
});
