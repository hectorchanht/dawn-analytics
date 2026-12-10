// Studio roll-up seams: it only ever counts per product — never selects an
// individual ID, never joins products — and it fails loudly without a key.
import { describe, expect, it, vi } from 'vitest';
import { coreActionQuery, formatReport, productQuery, runHogQL } from '../scripts/rollup.mjs';

describe('studio roll-up', () => {
  for (const [name, q] of [
    ['productQuery', productQuery(30)],
    ['coreActionQuery', coreActionQuery(30)],
  ] as const) {
    it(`${name} aggregates per product and never exposes or joins an ID`, () => {
      expect(q).toMatch(/GROUP BY product/);
      expect(q).toMatch(/properties\.\$lib = 'dawn-analytics'/);
      // distinct_id may only appear inside count(DISTINCT …)
      const bare = q.replace(/count\(DISTINCT distinct_id\)/g, '');
      expect(bare).not.toMatch(/distinct_id|person_id|\bperson\b|JOIN/i);
    });
  }

  it('rejects out-of-range windows', () => {
    expect(() => productQuery(0)).toThrow(RangeError);
    expect(() => productQuery('1; DROP' as unknown as number)).not.toThrow(); // parsed to 1
    expect(productQuery('7' as unknown as number)).toMatch(/INTERVAL 7 DAY/);
  });

  it('refuses to run without a read key, and surfaces HTTP errors', async () => {
    await expect(runHogQL('SELECT 1', {})).rejects.toThrow(/POSTHOG_PERSONAL_API_KEY/);
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 403 }));
    await expect(runHogQL('SELECT 1', { key: 'k', fetchImpl })).rejects.toThrow(/HTTP 403/);
  });

  it('posts a HogQLQuery to the project query endpoint', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ columns: ['a'], results: [[1]] }));
    const r = await runHogQL('SELECT 1', { key: 'k', projectId: '9', host: 'https://ph.test', fetchImpl });
    expect(r.rows).toEqual([[1]]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ph.test/api/projects/9/query/');
    expect(JSON.parse(String(init.body))).toEqual({ query: { kind: 'HogQLQuery', query: 'SELECT 1' } });
  });

  it('labels the all-products line as a sum, not unique people', () => {
    const txt = formatReport(
      { rows: [['openmusic', 'app', 10, 12, 30], ['nighthunt', 'game', 5, 6, 0]] },
      { rows: [['openmusic', 'play_track', 25, 9]] },
      30,
    );
    expect(txt).toMatch(/all products: 15 \(sum of per-product users — NOT unique people/);
    expect(txt).toMatch(/openmusic · play_track: 25 \(9 users\)/);
  });
});
