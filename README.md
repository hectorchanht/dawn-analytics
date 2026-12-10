# @dawn-studio/analytics

**The fleet module (start here).** Every Dawn product — game, app or site —
reports through ONE module: [`browser/dawn-analytics.js`](browser/dawn-analytics.js),
a hand-rolled PostHog capture client that each product inlines byte-for-byte
(standard: 「Dawn 分析事件標準」 v1.1). This repo is its canonical home.

- **Pseudonymous guardrails** (Hector 2026-11-20): a random, resettable
  device ID (`DA.resetId()`); never bound to an account (no identify, no
  person profiles, `$`-props dropped); no IP stored (`$ip:'0.0.0.0'` +
  `$geoip_disable` on every event); opt-out + Do-Not-Track; never sold.
  Pinned by `test/browser-guardrails.test.ts` — one suite, inherited by every
  adopter because adopters carry the identical file.
- **Adopt / update a product:** inline `browser/dawn-analytics.js` in the
  product's HTML shell, call `DA.init({ game: '<slug>', type: 'app'|'game'|'site', version })`,
  then prove the copy is current: `node scripts/check-inline.mjs <shell.html>`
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
import { initAnalytics, identifyUser, resetUser } from '@dawn-studio/analytics';

// Once, in the browser, at app startup. Key/host resolution stays in the
// app — env var names are framework-specific (NEXT_PUBLIC_*, VITE_*, …).
initAnalytics({
  app: 'openmusic', // the fleet tag — becomes the `app` super property
  apiKey: process.env.NEXT_PUBLIC_POSTHOG_KEY!, // public client key
  // host: 'https://eu.i.posthog.com', // default: the shared project's US host
});

// On sign-in — the app's OWN user id, never an email (an email throws).
identifyUser(user.id, { plan: user.plan });

// On sign-out.
resetUser();
```

`initAnalytics` is browser-only (a no-op during SSR) and idempotent — safe
to call from a provider's effect or a root layout's `onMount`.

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
| `person_profiles` | `'identified_only'` | Anonymous visitors never spawn person profiles — less PII-shaped data, less cost. Profiles exist only for users the app deliberately identifies. |
| `persistence` | `'localStorage'` | No cookies: no cookie-consent surface, and every Dawn app lives on its own domain, so the cross-subdomain continuity cookies buy is worth nothing here. |
| `respect_dnt` | `true` | A user's Do-Not-Track signal is an explicit opt-out. It wins. |

Per-app deviations go through the `overrides` option, which is merged last
and wins over the preset — visibly, in the app's own code, where the
decision belongs:

```ts
initAnalytics({ app, apiKey, overrides: { capture_pageview: false } });
```

## The identify rule

> **Not for Dawn product analytics.** The fleet standard (§2) and the
> pseudonymous ruling forbid binding analytics to an account: Dawn products
> must not call `identifyUser`. It stays only for non-product tooling until
> it is retired in the next published major (follow-up on the board).

`identifyUser(userId, traits?)` enforces the fleet rule: **identify by the
app's own user id only**. An email-shaped id throws a `TypeError` — emails
are PII and must never become the distinct id. Traits must be
non-identifying (plan, locale, buckets) — never names, emails, or raw user
input.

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
