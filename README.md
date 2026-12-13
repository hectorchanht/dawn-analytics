# @dawn-studio/analytics

**The fleet module (start here).** Every Dawn product — game, app or site —
reports through ONE module: [`browser/dawn-analytics.js`](browser/dawn-analytics.js),
a hand-rolled PostHog capture client (`$lib_version` **1.5.0**) that each product inlines byte-for-byte
(standard: 「Dawn 分析事件標準」 v1.1). This repo is its canonical home.

- **Pseudonymous guardrails** (Hector 2026-11-20): a random, resettable
  device ID (`DA.resetId()`); never bound to an account (no identify, no
  person profiles, `$`-props dropped); no IP stored (`$ip:'0.0.0.0'` +
  `$geoip_disable` on every event); opt-out + Do-Not-Track; never sold.
  Pinned by `test/browser-guardrails.test.ts` — one suite, inherited by every
  adopter because adopters carry the identical file.
- **Client error capture (module v1.3.0):** uncaught errors and unhandled
  promise rejections each send ONE `error` event (`error_kind`, scrubbed
  `message`, `source` file, `line`, `col`, `page_path`; no stack, no query
  strings, quoted text / e-mails / long numbers stripped), at most 5 per page
  load (`errorLimit`) and the same error once. On by default; a product opts out with
  `DA.init({ …, errors: false })`; a user's opt-out / DNT stops it too.
  Pinned by `test/browser-errors.test.ts` (real jsdom page, a thrown error →
  exactly one event).
- **Durations (module v1.5.0):** `session_end` and `run_end` carry the
  standard's `duration_s` (coarse bucket `<60` / `60-300` / `300-900` / `>900`).
  The module times runs itself (from the last `run_start`), so a call site
  sends only `run_end {result}`. Pinned by `test/browser-guardrails.test.ts`.
- **Adopt / update a product:** inline `browser/dawn-analytics.js` in the
  product's HTML shell, call `DA.init({ game: '<slug>', type: 'app'|'game'|'site', version })`,
  then prove the copy is current: `node scripts/check-inline.mjs <shell.html>`, and after deploy against the live page: `node scripts/check-inline.mjs https://<product>/` (read-only; a dead page fails)
  (exit 1 on a stale or edited copy — wire it into the product's tests/CI).
- **Data promise:** [`PROMISE.md`](PROMISE.md) — one canonical text, per-app
  slots only (draft until Hector approves).
- **Studio roll-up:** `POSTHOG_PERSONAL_API_KEY=phx_… node scripts/rollup.mjs 30`
  — per-product distinct users, sessions and core actions; counts only, never
  a cross-product person graph.

---

## The posthog-js preset (framework apps)

Dawn Studio's **PostHog preset**: one privacy-first init for every Dawn app.

This is not a PostHog wrapper. Apps keep using `posthog-js` directly for
`capture()` — it stays a **peer dependency**, so each app owns its SDK
version. This package owns exactly one thing: the fleet's **init posture**,
encoded once instead of copy-pasted (and drifting) across every app's
`analytics.ts`.

## Install

```bash
npm i @dawn-studio/analytics posthog-js
```

Supported `posthog-js`: **`^1.187.0`** (the peer range). That floor is the
lowest version CI proves honours every preset key against the real SDK —
see [CI](#ci-and-the-peer-range).

## Quickstart

```ts
import { initAnalytics, resetUser } from '@dawn-studio/analytics';

// Once, in the browser, at app startup. Key/host resolution stays in the
// app — env var names are framework-specific (NEXT_PUBLIC_*, VITE_*, …).
initAnalytics({
  app: 'openmusic', // the fleet tag — becomes the `app` super property
  apiKey: process.env.NEXT_PUBLIC_POSTHOG_KEY!, // public client key
  // host: 'https://eu.i.posthog.com', // default: the shared project's US host
});

// No identify: Dawn analytics is pseudonymous (see below).

// On sign-out, or a user's "reset my id": rotate the device id.
resetUser();
```

`initAnalytics` is browser-only (a no-op during SSR) and idempotent — safe
to call from a provider's effect or a root layout's `onMount`.

## Options

Every setting is an option; every default is exported as a frozen object that
the code itself reads, so you read or spread it instead of copying literals.
All options are optional and backwards compatible: leave one out and you get
exactly the pre-option behaviour. The privacy guardrail
(`DAWN_EVENT_GUARDRAIL`: `$ip:'0.0.0.0'`, `$geoip_disable`,
`$process_person_profile:false`) is **not** an option, by design — no option
or override can drop it.

### `initAnalytics(options)` — defaults in `DEFAULT_INIT_OPTIONS`

```ts
import { DEFAULT_INIT_OPTIONS, initAnalytics } from '@dawn-studio/analytics';
initAnalytics({ app: 'openmusic', apiKey, ...DEFAULT_INIT_OPTIONS, host: 'https://eu.i.posthog.com' });
```

| option | type | default | why |
| --- | --- | --- | --- |
| `app` | `string` | — (required) | fleet tag, registered as the `app` super property; the shared project is unusable without it |
| `apiKey` | `string` | — (required) | the app's public PostHog client key; key resolution stays in the app (env var names are framework-specific) |
| `host` | `string` | `'https://us.i.posthog.com'` | ingest host of the shared dawn-studio project; set the EU host for an EU project. Also exported as `DEFAULT_POSTHOG_HOST` |
| `sessionRecording` | `boolean` | `false` | replay records the DOM (privacy surface, WebView CPU/battery); an app opts in deliberately |
| `overrides` | `Partial<PostHogConfig>` | — | escape hatch merged last over the preset (`DAWN_ANALYTICS_DEFAULTS`); the guardrail still wraps it |

### Fleet module `DA.init(options)` — defaults in `DA.DEFAULT_OPTIONS`

The inlined module reads its defaults from the frozen `DA.DEFAULT_OPTIONS`
(module v1.4.0). A product passes what it needs; the per-rollout key/host
literals are now just the defaults of `key` / `host`.

```js
DA.init({ game: 'openmusic', type: 'app', version: 'v12', host: 'https://eu.i.posthog.com', key: 'phc_…' });
```

| option | type | default | why |
| --- | --- | --- | --- |
| `game` | `string` | `''` | product slug, sent as the fleet-wide `game` property (historical name, shared by games/apps/sites) |
| `type` | `'game' \| 'app' \| 'site'` | `'game'` | sent as `product_type` |
| `version` | `string` | `''` | build tag, sent as `game_version` |
| `key` | `string` | the shared project's `phc_…` key | PostHog public client key; `''` makes the module inert (a product never breaks because analytics is unconfigured) |
| `host` | `string` | `'https://us.i.posthog.com'` | ingest host; batches POST to `<host>/batch/` (a trailing slash is tolerated) |
| `errors` | `boolean` | `true` | client error capture; `false` opts the product out |
| `flushIntervalMs` | `number` | `5000` | how often the queue is flushed, ms |
| `batchSize` | `number` | `10` | queue length that flushes at once |
| `errorLimit` | `number` | `5` | `error` events per page load (`0` = none); bounds noise from an error loop |
| `errorMessageMaxLength` | `number` | `200` | characters of the scrubbed error message kept |
| `storagePrefix` | `string` | `'dawn'` | localStorage keys become `<prefix>-anon-id`, `<prefix>-analytics-off`, `<prefix>-last-visit`; call `DA.setOptOut` after `DA.init` so it uses the same prefix |

A value of the wrong kind (a non-number, a negative size, an empty host or
prefix) keeps its default instead of breaking the product. Pinned by
`test/browser-options.test.ts`.

## The Dawn defaults — defaults are decisions

All Dawn apps report into **one shared PostHog project** (org "dawn
studio"). These are the options `initAnalytics` passes to `posthog.init`:

| Option | Dawn default | Why |
| --- | --- | --- |
| `api_host` | `https://us.i.posthog.com` | The shared project's ingest host. Override with the `host` option. |
| `app` super property | registered at init | One shared project is only usable if every event is attributable per app. Registered via `posthog.register({ app })` immediately after init — not optional. |
| `autocapture` | `false` | Manual events only. Autocapture harvests DOM text, including things users typed — a privacy surface and a noise firehose. |
| `capture_pageview` | `true` | Pageviews are the basic product signal. |
| `capture_pageleave` | `true` | Pageleave makes time-on-page measurable. |
| `disable_session_recording` | `true` | Session replay records the DOM: a real privacy surface, plus CPU/battery cost inside mobile WebViews. An app opts in deliberately with `sessionRecording: true`. |
| `person_profiles` | `'identified_only'` | Anonymous visitors never spawn person profiles. Belt and braces with the guardrail below, which turns person processing off on every event — so no profile is ever built. |
| `persistence` | `'localStorage'` | No cookies: no cookie-consent surface, and every Dawn app lives on its own domain, so the cross-subdomain continuity cookies buy is worth nothing here. |
| `respect_dnt` | `true` | A user's Do-Not-Track signal is an explicit opt-out. It wins. |
| `before_send` guardrail | every event gets `$ip:'0.0.0.0'`, `$geoip_disable:true`, `$process_person_profile:false` (`DAWN_EVENT_GUARDRAIL`) | No IP stored, no person profile — the same pseudonymous guardrail as the fleet module. Wraps any `overrides.before_send` (applied before AND after it), so an override cannot drop it. |

Per-app deviations go through the `overrides` option, which is merged last
and wins over the preset — visibly, in the app's own code, where the
decision belongs:

```ts
initAnalytics({ app, apiKey, overrides: { capture_pageview: false } });
```

## Identify is retired (0.2.0)

Dawn analytics is pseudonymous: the fleet standard (§2) and Hector's
2026-11-20 ruling forbid binding analytics to an account. From 0.2.0
`identifyUser()` **always throws** (it stays exported only so an old call
site fails loudly instead of silently identifying), and every event carries
the guardrail above — even if an app calls `posthog.identify()` directly,
`$process_person_profile:false` keeps PostHog from building a person
profile. `resetUser()` stays: it rotates the anonymous device id and
re-registers the `app` super property (which `posthog.reset()` wipes).

## What this package is not

- Not a capture API: use `posthog-js` directly for events.
- Not an env/config loader: the app resolves its key and host.
- Not a consent manager: `respect_dnt` is the floor, not a banner system.

## CI and the peer range

`.github/workflows/ci.yml` runs on every push, every PR and weekly:

- **unit + SSR + real SDK** (Node 20 and 22) — `test/analytics.test.ts` pins
  what is passed to `posthog.init` (mocked SDK); `test/ssr.test.ts` covers the
  server no-op; `test/real-sdk.test.ts` runs a **real** `posthog-js` in jsdom
  (network stubbed) and proves the SDK honours the preset: the initial
  `$pageview` carries `app`, anonymous events skip person processing, no
  posthog cookie, no `$autocapture`, Do-Not-Track sends nothing. Each has a
  control case proving the test can fail.
- **posthog-js floor / latest** — the real-SDK suite at both ends of the peer
  range. Below 1.187.0 the SDK has no `before_send`, so the suite cannot
  verify the preset there; hence the floor.
- **smoke-packed** — `npm run smoke:local`: the tarball this commit would
  publish, installed into a clean consumer, checked by `smoke/check.mjs`.
- **smoke-published** — the same check against what npm serves today.
- **consumers** — the fleet consumer register (shared reusable workflow in
  [dawn-test-kit](https://github.com/hectorchanht/dawn-test-kit)): which apps
  import this package at which range, which still use `posthog-js` directly;
  fails on version drift.

## License

Apache-2.0 — Dawn Studio.
