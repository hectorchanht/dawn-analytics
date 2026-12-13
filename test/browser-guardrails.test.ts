// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.example/"}
//
// Pseudonymous-analytics guardrails (Hector 2026-11-20 ruling) pinned against
// the ONE fleet module, browser/dawn-analytics.js. Every adopter inlines that
// file byte-for-byte (scripts/check-inline.mjs proves it), so this suite is
// inherited by every adopter. Each test fails if its guardrail breaks.
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Node >= 22 ships its own (unconfigured) global localStorage that shadows
// jsdom's; hand the jsdom one back, as the real-SDK tests do.
const jsdomStorage = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom?.window
  .localStorage;
if (jsdomStorage && !globalThis.localStorage) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: jsdomStorage });
}

const SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'browser', 'dawn-analytics.js'),
  'utf8',
);

// The module's current version string, so "make it stale" really changes it
// whatever version is canonical (a hard-coded one silently stops replacing).
const CUR = /\$lib_version: '[^']+'/.exec(SRC)![0];
if (CUR === "$lib_version: '1.1.0'") throw new Error('canonical module cannot be 1.1.0 (used as the stale marker)');

type Ev = { event: string; distinct_id: string; properties: Record<string, unknown> };
type DA = {
  init: (o: Record<string, unknown>) => void;
  track: (e: string, p?: Record<string, unknown>) => void;
  setOptOut: (off: boolean) => void;
  resetId: () => string;
  flush: () => void;
  _state: Record<string, unknown>;
};

let sent: { url: string; body: { api_key: string; batch: Ev[] } }[] = [];

function load(src = SRC): DA {
  // Fresh module instance per test, exactly as a product's inline <script> runs it.
  new Function(src)();
  return (window as unknown as { DA: DA }).DA;
}

// The module hands sendBeacon a Blob; a synchronous stand-in keeps the
// captured payload readable without async FileReader plumbing.
class TextBlob {
  constructor(readonly parts: string[]) {}
  get text() {
    return this.parts.join('');
  }
}

async function events(): Promise<Ev[]> {
  return sent.flatMap((s) => s.body.batch);
}

beforeEach(() => {
  sent = [];
  (globalThis as unknown as { Blob: unknown }).Blob = TextBlob;
  window.localStorage.clear();
  delete (window as unknown as { DA?: DA }).DA;
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
  (navigator as unknown as { sendBeacon: unknown }).sendBeacon = vi.fn((url: string, blob: TextBlob) => {
    sent.push({ url, body: JSON.parse(blob.text) });
    return true;
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('guardrail: no IP stored', () => {
  it('every event pins $ip to 0.0.0.0 and disables GeoIP', async () => {
    const DA = load();
    DA.init({ game: 'testapp', type: 'app', version: 't' });
    DA.track('core_action', { action_id: 'play_track' });
    DA.flush();
    const evs = await events();
    expect(evs.length).toBeGreaterThanOrEqual(2);
    for (const e of evs) {
      // A non-empty $ip is what PostHog keeps instead of the request IP;
      // null/'' would be overwritten with the real one.
      expect(e.properties.$ip).toBe('0.0.0.0');
      expect(e.properties.$geoip_disable).toBe(true);
    }
  });

  it('a caller cannot put an IP (or any $-reserved key) back in', async () => {
    const DA = load();
    DA.init({ game: 'testapp' });
    DA.track('core_action', { action_id: 'x', $ip: '203.0.113.7', $geoip_disable: false });
    DA.flush();
    const e = (await events()).find((x) => x.event === 'core_action')!;
    expect(e.properties.$ip).toBe('0.0.0.0');
    expect(e.properties.$geoip_disable).toBe(true);
    expect(JSON.stringify(sent)).not.toMatch(/203\.0\.113\.7/);
  });
});

describe('guardrail: never bound to an account', () => {
  it('the module exposes no identify / alias surface', () => {
    const DA = load();
    expect(Object.keys(DA).sort()).toEqual(['DEFAULT_OPTIONS', '_state', 'flush', 'init', 'resetId', 'setOptOut', 'track']);
  });

  it('distinct_id is the device-local random UUID, and no person profile is processed', async () => {
    const DA = load();
    DA.init({ game: 'testapp' });
    DA.flush();
    const evs = await events();
    const id = window.localStorage.getItem('dawn-anon-id');
    expect(id).toMatch(UUID);
    for (const e of evs) {
      expect(e.distinct_id).toBe(id);
      expect(e.properties.$process_person_profile).toBe(false);
    }
  });

  it('caller props cannot smuggle $set / $identify / $anon_distinct_id', async () => {
    const DA = load();
    DA.init({ game: 'testapp' });
    DA.track('core_action', {
      action_id: 'x',
      $set: { email: 'a@b.c' },
      $set_once: { account: 'u1' },
      $anon_distinct_id: 'acct-1',
      $user_id: 'acct-1',
    });
    DA.flush();
    const e = (await events()).find((x) => x.event === 'core_action')!;
    for (const k of Object.keys(e.properties)) {
      expect(['$lib', '$lib_version', '$ip', '$geoip_disable', '$process_person_profile']).toContain(
        k.startsWith('$') ? k : '$lib',
      );
    }
    expect(JSON.stringify(sent)).not.toMatch(/a@b\.c|acct-1|u1/);
    for (const ev of await events()) expect(ev.event).not.toMatch(/^\$(identify|create_alias|set)$/);
  });
});

describe('guardrail: reset works', () => {
  it('resetId swaps in a fresh random ID; later events use it, the old one is never sent again', async () => {
    const DA = load();
    DA.init({ game: 'testapp' });
    const oldId = window.localStorage.getItem('dawn-anon-id')!;
    DA.track('core_action', { action_id: 'before' });
    const newId = DA.resetId();
    expect(newId).toMatch(UUID);
    expect(newId).not.toBe(oldId);
    expect(window.localStorage.getItem('dawn-anon-id')).toBe(newId);
    DA.track('core_action', { action_id: 'after' });
    DA.flush();
    const evs = await events();
    const before = evs.find((e) => e.properties.action_id === 'before')!;
    const after = evs.find((e) => e.properties.action_id === 'after')!;
    expect(before.distinct_id).toBe(oldId);
    expect(after.distinct_id).toBe(newId);
    expect(after.properties.is_returning).toBe(false);
    const afterIdx = evs.indexOf(after);
    expect(evs.slice(afterIdx).some((e) => e.distinct_id === oldId)).toBe(false);
  });

  it('after reload, the reset ID persists (the device is now a new person)', async () => {
    let DA = load();
    DA.init({ game: 'testapp' });
    const newId = DA.resetId();
    delete (window as unknown as { DA?: DA }).DA;
    DA = load();
    DA.init({ game: 'testapp' });
    DA.flush();
    const last = (await events()).at(-1)!;
    expect(last.distinct_id).toBe(newId);
  });

  it('resetId while opted out generates nothing', () => {
    window.localStorage.setItem('dawn-analytics-off', '1');
    const DA = load();
    DA.init({ game: 'testapp' });
    expect(DA.resetId()).toBe('');
    expect(window.localStorage.getItem('dawn-anon-id')).toBeNull();
  });
});

describe('guardrail: opt-out and Do-Not-Track stop collection', () => {
  it('setOptOut(true) sends the last analytics_optout, then nothing; the ID is erased', async () => {
    const DA = load();
    DA.init({ game: 'testapp' });
    DA.setOptOut(true);
    const n = (await events()).length;
    DA.track('core_action', { action_id: 'x' });
    DA.flush();
    const evs = await events();
    expect(evs.length).toBe(n);
    expect(evs.at(-1)!.event).toBe('analytics_optout');
    expect(window.localStorage.getItem('dawn-anon-id')).toBeNull();
    expect(window.localStorage.getItem('dawn-analytics-off')).toBe('1');
  });

  it('DNT=1 means no ID is created and nothing is sent', async () => {
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    const DA = load();
    DA.init({ game: 'testapp' });
    DA.track('core_action', { action_id: 'x' });
    DA.flush();
    expect(await events()).toEqual([]);
    expect(window.localStorage.getItem('dawn-anon-id')).toBeNull();
  });

  it('an empty project key makes the module inert', async () => {
    const DA = load(SRC.replace(/var PH_KEY = '[^']*'/, "var PH_KEY = ''"));
    DA.init({ game: 'testapp' });
    DA.track('core_action', { action_id: 'x' });
    DA.flush();
    expect(await events()).toEqual([]);
  });
});

describe('session_end is actually sent (drift fix #1, event-dictionary probe)', () => {
  it('pagehide sends session_end together with anything still queued', async () => {
    const DA = load();
    DA.init({ game: 'testapp' });
    DA.flush();
    DA.track('run_end', { result: 'quit' });
    window.dispatchEvent(new Event('pagehide'));
    const names = (await events()).map((e) => e.event);
    expect(names).toContain('run_end');
    expect(names).toContain('session_end');
    // and the module is off afterwards
    DA.track('core_action', { action_id: 'late' });
    DA.flush();
    expect((await events()).map((e) => e.event)).not.toContain('core_action');
  });
});

describe('session_end carries the standard\'s duration_s (dictionary v1.2 §4)', () => {
  it('sends duration_s as the coarse bucket and no undeclared duration_bucket', async () => {
    const DA = load();
    DA.init({ game: 'testapp' });
    DA.flush();
    await events();
    window.dispatchEvent(new Event('pagehide'));
    const end = (await events()).find((e) => e.event === 'session_end');
    expect(end).toBeDefined();
    expect(end!.properties.duration_s).toBe('<60');
    expect(end!.properties).not.toHaveProperty('duration_bucket');
  });
});

describe('run_end carries duration_s (dictionary v1.2 §4), timed by the module', () => {
  it('adds the bucketed run time from the last run_start when the call site gives none', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const DA = load();
      DA.init({ game: 'testapp' });
      DA.track('run_start', {});
      vi.setSystemTime(Date.now() + 75_000);
      DA.track('run_end', { result: 'win' });
      DA.flush();
      const end = (await events()).find((e) => e.event === 'run_end');
      expect(end!.properties.duration_s).toBe('60-300');
      expect(end!.properties.result).toBe('win');
    } finally {
      vi.useRealTimers();
    }
  });
  it('keeps a call site\'s own duration_s and times a run_end with no run_start from session start', async () => {
    const DA = load();
    DA.init({ game: 'testapp' });
    DA.track('run_end', { result: 'quit' });
    DA.track('run_end', { result: 'lose', duration_s: '>900' });
    DA.flush();
    const ends = (await events()).filter((e) => e.event === 'run_end');
    expect(ends.map((e) => e.properties.duration_s)).toEqual(['<60', '>900']);
  });
});

describe('canonical inline checker', () => {
  it('passes the canonical file and fails a stale copy', async () => {
    const mod = await import('../scripts/check-inline.mjs');
    const html = `<script>\n${SRC}\n</script>`;
    expect(mod.checkText(html).ok).toBe(true);
    const stale = html.replace(CUR, "$lib_version: '1.1.0'");
    const r = mod.checkText(stale);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/1\.1\.0/);
    expect(mod.checkText('<html></html>').ok).toBe(false);
    // --write path: a stale copy is brought current, surrounding markup kept
    const page = `<head><script>\n${SRC.replace(CUR, "$lib_version: '1.1.0'")}\nDA.init({ game: 'x' });\n</script></head>`;
    const synced = mod.syncText(page);
    expect(mod.checkText(synced).ok).toBe(true);
    expect(synced).toContain("DA.init({ game: 'x' });");
    expect(synced.startsWith('<head><script>')).toBe(true);
    expect(mod.syncText('<html></html>')).toBeNull();
  });

  it('CLI still runs when reached through a symlinked path (no silent exit 0)', () => {
    const scripts = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
    const tmp = mkdtempSync(join(tmpdir(), 'ci-link-'));
    try {
      const link = join(tmp, 'scripts');
      symlinkSync(scripts, link);
      const r = spawnSync(process.execPath, [join(link, 'check-inline.mjs'), join(tmp, 'missing.html')], { encoding: 'utf8' });
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/^FAIL /m);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('reads a live page by URL and never passes a dead one', async () => {
    const mod = await import('../scripts/check-inline.mjs');
    expect(mod.isUrl('https://nighthunt.dawnstudio.app/play/')).toBe(true);
    expect(mod.isUrl('play/index.html')).toBe(false);
    const page = `<script>\n${SRC}\n</script>`;
    const okFetch = async () => new Response(page, { status: 200 });
    expect(mod.checkText(await mod.readSource('https://x.test/', okFetch)).ok).toBe(true);
    const stale = page.replace(CUR, "$lib_version: '1.1.0'");
    const staleFetch = async () => new Response(stale, { status: 200 });
    expect(mod.checkText(await mod.readSource('https://x.test/', staleFetch)).ok).toBe(false);
    const deadFetch = async () => new Response(page, { status: 404 });
    await expect(mod.readSource('https://x.test/', deadFetch)).rejects.toThrow(/HTTP 404/);
  });
});
