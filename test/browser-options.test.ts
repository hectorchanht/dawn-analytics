// Config surface of the fleet module (v1.4.0, conv-458): every per-rollout
// literal is a DA.init option, every default lives in the frozen
// DA.DEFAULT_OPTIONS that the module itself reads, and the privacy guardrail
// is NOT an option. Each case runs the module in a real jsdom page, exactly
// as a product's inline <script> runs it, and fails if its seam breaks.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';

const SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'browser', 'dawn-analytics.js'),
  'utf8',
);

type Ev = { event: string; distinct_id: string; properties: Record<string, unknown> };
type DA = {
  init: (o?: Record<string, unknown>) => void;
  track: (e: string, p?: Record<string, unknown>) => void;
  flush: () => void;
  setOptOut: (b: boolean) => void;
  resetId: () => string;
  DEFAULT_OPTIONS: Record<string, unknown>;
  _state: Record<string, unknown>;
};
type Win = Window & { __sent: { url: string; body: { api_key: string; batch: Ev[] } }[]; DA: DA };

const STUB = `<script>
window.__sent = [];
window.Blob = function (parts) { this.t = parts.join(''); };
navigator.sendBeacon = function (u, b) { window.__sent.push({ url: u, body: JSON.parse(b.t) }); return true; };
</script>`;

/** A page that has loaded the module; init is left to the test. */
function page() {
  const html = `<!doctype html><html lang="en"><head>${STUB}<script>\n${SRC}\n</script></head><body></body></html>`;
  const vc = new VirtualConsole();
  const dom = new JSDOM(html, { url: 'https://fixture.example/play/', runScripts: 'dangerously', virtualConsole: vc });
  const win = dom.window as unknown as Win;
  const all = () => win.__sent.flatMap((s) => s.body.batch);
  return { win, DA: win.DA, all };
}

function reject(win: Win, message: string) {
  const ev = new (win as unknown as typeof globalThis).Event('unhandledrejection') as Event & { reason?: unknown };
  ev.reason = new Error(message);
  win.dispatchEvent(ev);
}

const KEY = 'phc_Dn2EebGR8eVrLKfQwArtfwxE4cUKQq2NPhwMRph4LqUf';

describe('DA.DEFAULT_OPTIONS', () => {
  it('names every option with the default the module had before options existed (backwards compatible)', () => {
    const { DA } = page();
    expect(DA.DEFAULT_OPTIONS).toEqual({
      key: KEY,
      host: 'https://us.i.posthog.com',
      game: '',
      type: 'game',
      version: '',
      errors: true,
      flushIntervalMs: 5000,
      batchSize: 10,
      errorLimit: 5,
      errorMessageMaxLength: 200,
      storagePrefix: 'dawn',
    });
  });

  it('is frozen, and the privacy guardrail is not among its keys', () => {
    const { DA } = page();
    expect(Object.isFrozen(DA.DEFAULT_OPTIONS)).toBe(true);
    for (const k of Object.keys(DA.DEFAULT_OPTIONS)) expect(k).not.toMatch(/^\$|ip|geoip|person|guard/i);
  });

  it('every key is documented in the README Options table (dawn-config-surface checks only the npm entry)', () => {
    const { DA } = page();
    const readme = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'README.md'), 'utf8');
    const opts = readme.slice(readme.indexOf('## Options'));
    const missing = Object.keys(DA.DEFAULT_OPTIONS).filter((k) => !opts.includes('| `' + k + '` |'));
    expect(missing).toEqual([]);
  });

  it('is the one copy: each tunable literal appears once in the module source', () => {
    // A second copy of a default (the pre-1.4.0 MAX_ERRORS, setInterval 5000,
    // slice(0, 200), 'dawn-anon-id' …) would silently ignore the option.
    for (const lit of [/\b5000\b/g, /\b200\b/g, /\bqueue\.length >= \d/g, /'dawn-(anon-id|analytics-off|last-visit)'/g, /us\.i\.posthog\.com'/g])
      expect(SRC.match(lit)?.length ?? 0, String(lit)).toBeLessThanOrEqual(1);
  });
});

describe('DA.init options', () => {
  it('no options: sends where and as it always did', () => {
    const { DA, win } = page();
    DA.init({ game: 'fixture' });
    DA.flush();
    expect(win.__sent[0].url).toBe('https://us.i.posthog.com/batch/');
    expect(win.__sent[0].body.api_key).toBe(KEY);
    expect(win.localStorage.getItem('dawn-anon-id')).toBeTruthy();
    expect(win.localStorage.getItem('dawn-last-visit')).toBeTruthy();
  });

  it('key + host route the batch to another project (trailing slash tolerated)', () => {
    const { DA, win } = page();
    DA.init({ game: 'fixture', key: 'phc_other', host: 'https://eu.i.posthog.com/' });
    DA.flush();
    expect(win.__sent[0].url).toBe('https://eu.i.posthog.com/batch/');
    expect(win.__sent[0].body.api_key).toBe('phc_other');
  });

  it("key '' makes the module inert", () => {
    const { DA, win, all } = page();
    DA.init({ game: 'fixture', key: '' });
    DA.track('core_action', { action_id: 'x' });
    DA.flush();
    expect(all()).toEqual([]);
    expect(win.localStorage.length).toBe(0);
  });

  it('storagePrefix renames every localStorage key, opt-out included', () => {
    const { DA, win } = page();
    DA.init({ game: 'fixture', storagePrefix: 'acme' });
    expect(win.localStorage.getItem('acme-anon-id')).toBeTruthy();
    expect(win.localStorage.getItem('acme-last-visit')).toBeTruthy();
    expect(win.localStorage.getItem('dawn-anon-id')).toBeNull();
    DA.setOptOut(true);
    expect(win.localStorage.getItem('acme-analytics-off')).toBe('1');
    expect(win.localStorage.getItem('acme-anon-id')).toBeNull();
    expect(win.localStorage.getItem('dawn-analytics-off')).toBeNull();
  });

  it('batchSize flushes the queue at that length', () => {
    const { DA, all } = page();
    DA.init({ game: 'fixture', batchSize: 2 }); // session_start is 1
    expect(all()).toEqual([]);
    DA.track('a');
    expect(all().map((e) => e.event)).toEqual(['session_start', 'a']);
  });

  it('flushIntervalMs sets the flush timer', async () => {
    const { DA, all } = page();
    DA.init({ game: 'fixture', flushIntervalMs: 20 });
    expect(all()).toEqual([]);
    await new Promise((r) => setTimeout(r, 80));
    expect(all().map((e) => e.event)).toContain('session_start');
  });

  it('errorLimit caps error events; errorLimit 0 sends none', () => {
    const a = page();
    a.DA.init({ game: 'fixture', errorLimit: 2 });
    for (let i = 0; i < 5; i++) reject(a.win, `boom ${'#'.repeat(i + 1)}`);
    expect(a.all().filter((e) => e.event === 'error')).toHaveLength(2);
    const b = page();
    b.DA.init({ game: 'fixture', errorLimit: 0 });
    reject(b.win, 'boom');
    b.DA.flush();
    expect(b.all().filter((e) => e.event === 'error')).toHaveLength(0);
  });

  it('errorMessageMaxLength cuts the scrubbed message', () => {
    const { DA, win, all } = page();
    DA.init({ game: 'fixture', errorMessageMaxLength: 12 });
    reject(win, 'x'.repeat(500));
    expect(String(all().find((e) => e.event === 'error')!.properties.message)).toHaveLength(12);
  });

  it('a bad option value keeps its default instead of breaking the product', () => {
    const { DA, win } = page();
    DA.init({ game: 'fixture', key: 42, host: '', batchSize: -1, flushIntervalMs: 'soon', errorLimit: NaN, errorMessageMaxLength: 0, storagePrefix: '' });
    const s = DA._state;
    expect([s.key, s.host, s.batchSize, s.flushIntervalMs, s.errorLimit, s.errorMessageMaxLength, s.storagePrefix]).toEqual([
      KEY, 'https://us.i.posthog.com', 10, 5000, 5, 200, 'dawn',
    ]);
    DA.flush();
    expect(win.__sent[0].url).toBe('https://us.i.posthog.com/batch/');
  });

  it('no option can drop the privacy guardrail', () => {
    const { DA, all } = page();
    DA.init({ game: 'fixture', key: 'phc_x', $ip: '203.0.113.7', $geoip_disable: false, $process_person_profile: true, guardrail: false });
    DA.track('core_action', { action_id: 'x' });
    DA.flush();
    for (const e of all()) {
      expect(e.properties.$ip).toBe('0.0.0.0');
      expect(e.properties.$geoip_disable).toBe(true);
      expect(e.properties.$process_person_profile).toBe(false);
    }
  });
});
