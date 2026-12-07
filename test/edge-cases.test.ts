// @vitest-environment jsdom
//
// Edge cases analytics.test.ts does not reach: option precedence
// (sessionRecording vs overrides vs host), validation of malformed input,
// state after a rejected call, and first-app-wins on a second init.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('posthog-js', () => ({
  default: { init: vi.fn(), register: vi.fn(), identify: vi.fn(), reset: vi.fn() },
}));

type PhMock = Record<'init' | 'register' | 'identify' | 'reset', ReturnType<typeof vi.fn>>;

async function freshModule() {
  vi.resetModules();
  const lib = await import('../src/index.js');
  const ph = (await import('posthog-js')).default as unknown as PhMock;
  return { lib, ph };
}

const BASE = { app: 'edgeapp', apiKey: 'phc_edge' };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('option precedence', () => {
  it('sessionRecording: false keeps recording disabled', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics({ ...BASE, sessionRecording: false });
    expect(ph.init.mock.calls[0][1].disable_session_recording).toBe(true);
  });

  it('overrides win over sessionRecording (overrides are merged last)', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics({
      ...BASE,
      sessionRecording: true,
      overrides: { disable_session_recording: true },
    });
    expect(ph.init.mock.calls[0][1].disable_session_recording).toBe(true);
  });

  it('overrides.api_host wins over the host option', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics({
      ...BASE,
      host: 'https://eu.i.posthog.com',
      overrides: { api_host: 'https://proxy.example.test' },
    });
    expect(ph.init.mock.calls[0][1].api_host).toBe('https://proxy.example.test');
  });

  it('host: undefined falls back to the default host', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics({ ...BASE, host: undefined });
    expect(ph.init.mock.calls[0][1].api_host).toBe(lib.DEFAULT_POSTHOG_HOST);
  });

  it('overrides cannot remove the app super property', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics({ ...BASE, overrides: { autocapture: true } });
    expect(ph.register).toHaveBeenCalledWith({ app: 'edgeapp' });
  });

  it('does not mutate the frozen preset when overrides are given', async () => {
    const { lib } = await freshModule();
    lib.initAnalytics({ ...BASE, overrides: { autocapture: true, persistence: 'memory' } });
    expect(lib.DAWN_ANALYTICS_DEFAULTS.autocapture).toBe(false);
    expect(lib.DAWN_ANALYTICS_DEFAULTS.persistence).toBe('localStorage');
    expect(() => {
      (lib.DAWN_ANALYTICS_DEFAULTS as { autocapture: boolean }).autocapture = true;
    }).toThrow(TypeError);
  });
});

describe('initAnalytics input validation', () => {
  it.each([
    ['null options', null],
    ['undefined options', undefined],
    ['non-string app', { app: 42, apiKey: 'k' }],
    ['whitespace app', { app: '   ', apiKey: 'k' }],
    ['missing apiKey', { app: 'x' }],
    ['non-string apiKey', { app: 'x', apiKey: 123 }],
  ])('%s throws a TypeError and never calls the SDK', async (_label, opts) => {
    const { lib, ph } = await freshModule();
    expect(() => lib.initAnalytics(opts as never)).toThrow(TypeError);
    expect(ph.init).not.toHaveBeenCalled();
    expect(ph.register).not.toHaveBeenCalled();
  });

  it('a rejected call leaves state unset, and a later valid call still inits', async () => {
    const { lib, ph } = await freshModule();
    expect(() => lib.initAnalytics({ app: '', apiKey: 'k' })).toThrow(TypeError);
    expect(lib.isAnalyticsInitialized()).toBe(false);
    expect(lib.analyticsApp()).toBeNull();
    expect(lib.initAnalytics(BASE)).toBe(true);
    expect(ph.init).toHaveBeenCalledTimes(1);
  });

  it('after init, a malformed second call still throws (validation runs first)', async () => {
    const { lib } = await freshModule();
    lib.initAnalytics(BASE);
    expect(() => lib.initAnalytics({ app: '', apiKey: 'k' })).toThrow(TypeError);
  });

  it('first app wins: a second init with another app tag changes nothing', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    expect(lib.initAnalytics({ app: 'other', apiKey: 'phc_other' })).toBe(false);
    expect(lib.analyticsApp()).toBe('edgeapp');
    expect(ph.register).toHaveBeenCalledTimes(1);
  });

  it('state getters are false/null before any init', async () => {
    const { lib } = await freshModule();
    expect(lib.isAnalyticsInitialized()).toBe(false);
    expect(lib.analyticsApp()).toBeNull();
  });
});

describe('identifyUser edge cases', () => {
  it('refuses a whitespace-padded email (trimmed before the check)', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    expect(() => lib.identifyUser('  someone@example.com  ')).toThrow(/email/);
    expect(ph.identify).not.toHaveBeenCalled();
  });

  it.each([
    ['uppercase email', 'SOMEONE@EXAMPLE.COM'],
    ['plus-addressed email', 'a+tag@mail.example.co.uk'],
  ])('refuses %s', async (_label, id) => {
    const { lib } = await freshModule();
    lib.initAnalytics(BASE);
    expect(() => lib.identifyUser(id)).toThrow(/email/);
  });

  it('refuses a non-string id', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    expect(() => lib.identifyUser(123 as never)).toThrow(TypeError);
    expect(() => lib.identifyUser(undefined as never)).toThrow(TypeError);
    expect(ph.identify).not.toHaveBeenCalled();
  });

  it('accepts uuid / prefixed ids; omitted traits pass as undefined', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    lib.identifyUser('2f1c9b9e-6a43-4c8e-9a52-0e3f5b1d7c11');
    lib.identifyUser('usr_01HXYZ');
    expect(ph.identify).toHaveBeenNthCalledWith(1, '2f1c9b9e-6a43-4c8e-9a52-0e3f5b1d7c11', undefined);
    expect(ph.identify).toHaveBeenNthCalledWith(2, 'usr_01HXYZ', undefined);
  });

  it('resetUser can be called repeatedly after init', async () => {
    const { lib, ph } = await freshModule();
    lib.initAnalytics(BASE);
    lib.resetUser();
    lib.resetUser();
    expect(ph.reset).toHaveBeenCalledTimes(2);
  });
});
