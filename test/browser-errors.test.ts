// Client error capture (v1.3.0) pinned against the ONE fleet module,
// browser/dawn-analytics.js. Each case runs the module inside a real jsdom
// page with scripts on, exactly as a product's inline <script> runs it, so a
// thrown error travels the browser's own path (report the exception → window
// 'error' event) instead of a hand-built call into the module. Every test
// fails if its seam breaks; the first one fails against v1.2.0, which has no
// error capture at all.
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
type Win = Window & {
  __sent: { batch: Ev[] }[];
  __appHandlerCalls: number;
  DA: { init: (o: Record<string, unknown>) => void; flush: () => void; setOptOut: (b: boolean) => void };
};

// The stub runs before the module, the way a probe would: sendBeacon records
// the batch, and Blob keeps its text readable synchronously.
const STUB = `<script>
window.__sent = [];
window.__appHandlerCalls = 0;
window.Blob = function (parts) { this.t = parts.join(''); };
navigator.sendBeacon = function (u, b) { window.__sent.push(JSON.parse(b.t)); return true; };
</script>`;

function page(opts: { init?: string; body?: string; url?: string; pre?: string } = {}) {
  const init = opts.init ?? "DA.init({ game: 'fixture', type: 'app', version: 't' });";
  const html = `<!doctype html><html lang="en"><head>${STUB}${opts.pre ?? ''}<script>\n${SRC}\n${init}\n</script></head><body>${opts.body ?? ''}</body></html>`;
  const uncaught: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => uncaught.push(String(e.message)));
  const dom = new JSDOM(html, {
    url: opts.url ?? 'https://fixture.example/play/?token=secret#frag',
    runScripts: 'dangerously',
    virtualConsole: vc,
  });
  const win = dom.window as unknown as Win;
  const all = () => win.__sent.flatMap((s) => s.batch);
  const errors = () => all().filter((e) => e.event === 'error');
  return { dom, win, all, errors, uncaught };
}

// A rejection event the way a browser fires it. jsdom has no
// PromiseRejectionEvent, so build the same shape: type + reason.
function reject(win: Win, reason: unknown) {
  const ev = new win.Event('unhandledrejection', { cancelable: true }) as Event & { reason?: unknown };
  ev.reason = reason;
  win.dispatchEvent(ev);
}

describe('client error capture: one event per error', () => {
  it('a thrown error in a fixture page produces exactly one error event', () => {
    const { errors, all, uncaught } = page({ body: `<script>throw new TypeError('boom');</script>` });
    expect(uncaught.length).toBe(1); // the throw really was uncaught — the page saw it
    const evs = errors();
    expect(evs).toHaveLength(1);
    const p = evs[0].properties;
    expect(p.error_kind).toBe('error');
    expect(p.message).toBe('TypeError: boom');
    expect(p.page_path).toBe('/play/');
    expect(p.source).toBe('/play/'); // an inline script's file is the page itself
    expect(typeof p.line).toBe('number');
    expect(p.game).toBe('fixture');
    // the guardrails ride along like on every other event
    expect(p.$ip).toBe('0.0.0.0');
    expect(p.$process_person_profile).toBe(false);
    // sent at once, not left in the queue for a page that may be dying
    expect(all().some((e) => e.event === 'session_start')).toBe(true);
  });

  it('an unhandled promise rejection produces exactly one error event', () => {
    const { win, errors } = page();
    reject(win, new RangeError('bad range'));
    const evs = errors();
    expect(evs).toHaveLength(1);
    expect(evs[0].properties.error_kind).toBe('rejection');
    expect(evs[0].properties.message).toBe('RangeError: bad range');
    reject(win, 'plain string reason');
    expect(errors().at(-1)!.properties.message).toBe('plain string reason');
    reject(win, { some: 'object' });
    expect(errors().at(-1)!.properties.message).toBe('non-error rejection');
  });

  it("does not replace the app's own window.onerror", () => {
    const { win, errors } = page({
      pre: `<script>window.onerror = function () { window.__appHandlerCalls++; };</script>`,
      body: `<script>throw new Error('x');</script>`,
    });
    expect(win.__appHandlerCalls).toBe(1);
    expect(errors()).toHaveLength(1);
  });

  it('ignores error events that are not script errors (e.g. a synthetic Event)', () => {
    const { win, errors } = page();
    win.dispatchEvent(new win.Event('error'));
    expect(errors()).toHaveLength(0);
  });
});

describe('client error capture: rate cap per page load', () => {
  it('sends at most 5 error events per page load, however many errors fire', () => {
    const { win, errors } = page();
    for (let i = 0; i < 20; i++) reject(win, new Error('distinct ' + i));
    expect(errors()).toHaveLength(5);
  });

  it('the same error repeating (a render loop) counts once', () => {
    const { win, errors } = page();
    for (let i = 0; i < 10; i++) reject(win, new Error('same'));
    expect(errors()).toHaveLength(1);
  });
});

describe('client error capture: no PII', () => {
  it('drops quoted text, e-mail addresses, long numbers and URL queries from the message', () => {
    const { win, errors } = page();
    reject(
      win,
      new SyntaxError(
        `Unexpected token 'h', "hello my secret" is not valid JSON for a@b.example at https://api.example/x?key=abc#f amount 1234567`,
      ),
    );
    const m = String(errors()[0].properties.message);
    expect(m).not.toMatch(/hello my secret|a@b\.example|key=abc|1234567/);
    expect(m).toContain('SyntaxError: Unexpected token');
    expect(m).toContain('https://api.example/x');
  });

  it('caps message length', () => {
    const { win, errors } = page();
    reject(win, new Error('x'.repeat(5000)));
    expect(String(errors()[0].properties.message).length).toBeLessThanOrEqual(200);
  });

  it('page_path and source carry no query string or fragment; a cross-origin source keeps origin + path only', () => {
    const { win, errors } = page();
    const ev = new win.ErrorEvent('error', {
      message: 'Uncaught Error: cdn',
      filename: 'https://cdn.example/lib.js?v=1&user=42#x',
      lineno: 3,
      colno: 7,
      error: new win.Error('cdn'),
    });
    win.dispatchEvent(ev);
    const p = errors()[0].properties;
    expect(p.source).toBe('https://cdn.example/lib.js');
    expect(p.page_path).toBe('/play/');
    expect(p.line).toBe(3);
    expect(p.col).toBe(7);
    expect(JSON.stringify(p)).not.toMatch(/token=secret|user=42|frag/);
    expect(p).not.toHaveProperty('stack');
  });
});

describe('client error capture: opt-out', () => {
  it('a product opts out with DA.init({ errors: false })', () => {
    const { errors, uncaught } = page({
      init: "DA.init({ game: 'fixture', errors: false });",
      body: `<script>throw new Error('nope');</script>`,
    });
    expect(uncaught.length).toBe(1);
    expect(errors()).toHaveLength(0);
  });

  it('a user who switched counting off sends no error events', () => {
    const { win, errors } = page();
    win.DA.setOptOut(true);
    reject(win, new Error('after opt-out'));
    expect(errors()).toHaveLength(0);
  });

  it('Do-Not-Track sends no error events', () => {
    const { win, errors } = page({
      pre: `<script>Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });</script>`,
    });
    reject(win, new Error('dnt'));
    expect(errors()).toHaveLength(0);
  });

  it('an error inside the capture path never throws back into the page', () => {
    const { win, errors, uncaught } = page();
    // a reason whose message getter itself throws
    const evil = Object.create(win.Error.prototype, {
      message: { get() { throw new Error('evil'); } },
    });
    reject(win, evil);
    expect(uncaught).toEqual([]);
    expect(errors().length).toBeLessThanOrEqual(1);
  });
});
