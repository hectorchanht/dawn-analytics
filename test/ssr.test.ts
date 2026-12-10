// @vitest-environment node
//
// The server branch: no `window`. analytics.test.ts runs in jsdom, where
// window always exists, so this is the only unit test that reaches the SSR
// no-op path (`typeof window === 'undefined'`).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('posthog-js', () => ({
  default: { init: vi.fn(), register: vi.fn(), identify: vi.fn(), reset: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SSR (no window)', () => {
  it('runs without a window', () => {
    expect(typeof window).toBe('undefined');
  });

  it('initAnalytics is a no-op that returns false and leaves state unset', async () => {
    vi.resetModules();
    const lib = await import('../src/index.js');
    const ph = (await import('posthog-js')).default as unknown as Record<string, ReturnType<typeof vi.fn>>;
    expect(lib.initAnalytics({ app: 'ssr', apiKey: 'phc_ssr' })).toBe(false);
    expect(lib.isAnalyticsInitialized()).toBe(false);
    expect(lib.analyticsApp()).toBeNull();
    expect(ph.init).not.toHaveBeenCalled();
    expect(ph.register).not.toHaveBeenCalled();
  });

  it('still validates input on the server (bad config fails at build/render time)', async () => {
    vi.resetModules();
    const lib = await import('../src/index.js');
    expect(() => lib.initAnalytics({ app: '', apiKey: 'k' })).toThrow(TypeError);
    expect(() => lib.identifyUser('user_1')).toThrow(/retired/);
  });

  it('resetUser never reaches the SDK on the server; identifyUser throws', async () => {
    vi.resetModules();
    const lib = await import('../src/index.js');
    const ph = (await import('posthog-js')).default as unknown as Record<string, ReturnType<typeof vi.fn>>;
    lib.initAnalytics({ app: 'ssr', apiKey: 'phc_ssr' });
    expect(() => lib.identifyUser('user_1')).toThrow(/retired/);
    lib.resetUser();
    expect(ph.identify).not.toHaveBeenCalled();
    expect(ph.reset).not.toHaveBeenCalled();
  });
});
