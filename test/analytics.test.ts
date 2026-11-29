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

describe('identifyUser', () => {
  it('identifies by the app user id, with traits', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    lib.identifyUser('user_123', { plan: 'pro' });
    expect(ph.identify).toHaveBeenCalledWith('user_123', { plan: 'pro' });
  });

  it('refuses an email address as the user id', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    expect(() => lib.identifyUser('someone@example.com')).toThrow(/email/);
    expect(ph.identify).not.toHaveBeenCalled();
  });

  it('refuses an empty id', async () => {
    const { lib } = await freshModule();
    lib.initAnalytics(BASE);
    expect(() => lib.identifyUser('  ')).toThrow(TypeError);
  });

  it('validates the id even before init, then no-ops', async () => {
    const { lib, ph } = await freshModule();
    expect(() => lib.identifyUser('a@b.co')).toThrow(/email/);
    lib.identifyUser('user_123');
    expect(ph.identify).not.toHaveBeenCalled();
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
  });
});
