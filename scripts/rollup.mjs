#!/usr/bin/env node
// rollup — Dawn Studio's cross-product statistics view (the "harvest"):
// per-product distinct users, sessions and core actions, from the ONE shared
// PostHog project every Dawn product reports into via browser/dawn-analytics.js.
//
// Pseudonymous rules hold here too: each product's IDs live in that product's
// own origin storage, so they are per-product by construction. The roll-up
// only COUNTS per product — it never selects, exports or joins an individual
// ID across products (no merged person graph). The "all products" line is a
// sum of per-product users, not unique people, and says so.
//
//   POSTHOG_PERSONAL_API_KEY=phx_… node scripts/rollup.mjs [days=30]
// Optional: POSTHOG_PROJECT_ID (default 657661), POSTHOG_APP_HOST
// (default https://us.posthog.com). Read-only: it runs HogQL SELECTs only.

import { fileURLToPath } from 'node:url';

export const DEFAULT_PROJECT_ID = '657661';
export const DEFAULT_APP_HOST = 'https://us.posthog.com';

function days(n) {
  const d = Number.parseInt(String(n), 10);
  if (!Number.isFinite(d) || d < 1 || d > 365) throw new RangeError('days must be 1..365');
  return d;
}

/** Per-product totals. Only module traffic ($lib = dawn-analytics) counts. */
export function productQuery(n = 30) {
  return `SELECT properties.game AS product,
       any(properties.product_type) AS type,
       count(DISTINCT distinct_id) AS users,
       countIf(event = 'session_start') AS sessions,
       countIf(event = 'core_action') AS core_actions
FROM events
WHERE timestamp > now() - INTERVAL ${days(n)} DAY
  AND properties.$lib = 'dawn-analytics'
  AND notEmpty(properties.game)
GROUP BY product
ORDER BY users DESC`;
}

/** Core actions per product and action_id (the "what do people do" table). */
export function coreActionQuery(n = 30) {
  return `SELECT properties.game AS product,
       properties.action_id AS action_id,
       count() AS actions,
       count(DISTINCT distinct_id) AS users
FROM events
WHERE timestamp > now() - INTERVAL ${days(n)} DAY
  AND properties.$lib = 'dawn-analytics'
  AND event = 'core_action'
GROUP BY product, action_id
ORDER BY product, actions DESC`;
}

export async function runHogQL(query, { key, projectId = DEFAULT_PROJECT_ID, host = DEFAULT_APP_HOST, fetchImpl = fetch } = {}) {
  if (!key) throw new Error('POSTHOG_PERSONAL_API_KEY is not set (a read-only personal API key, scope query:read)');
  const res = await fetchImpl(`${host}/api/projects/${projectId}/query/`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  if (!res.ok) throw new Error(`PostHog query failed: HTTP ${res.status} ${await res.text()}`);
  const json = await res.json();
  return { columns: json.columns, rows: json.results };
}

/** Plain-text report. Every row is a per-product aggregate. */
export function formatReport(products, actions, n) {
  const out = [`Dawn Studio roll-up — last ${n} days (PostHog project, $lib=dawn-analytics)`, ''];
  out.push('product            type   users  sessions  core_actions');
  let sum = 0;
  for (const [product, type, users, sessions, core] of products.rows) {
    sum += Number(users) || 0;
    out.push(
      `${String(product).padEnd(18)} ${String(type ?? '').padEnd(6)} ${String(users).padStart(5)} ${String(sessions).padStart(9)} ${String(core).padStart(13)}`,
    );
  }
  out.push(`all products: ${sum} (sum of per-product users — NOT unique people; IDs are never linked across products)`);
  out.push('', 'core actions');
  for (const [product, actionId, count, users] of actions.rows) {
    out.push(`  ${product} · ${actionId}: ${count} (${users} users)`);
  }
  return out.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const n = days(process.argv[2] ?? 30);
  const opts = {
    key: process.env.POSTHOG_PERSONAL_API_KEY,
    projectId: process.env.POSTHOG_PROJECT_ID || DEFAULT_PROJECT_ID,
    host: process.env.POSTHOG_APP_HOST || DEFAULT_APP_HOST,
  };
  try {
    const products = await runHogQL(productQuery(n), opts);
    const actions = await runHogQL(coreActionQuery(n), opts);
    console.log(formatReport(products, actions, n));
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  }
}
