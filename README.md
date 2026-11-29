# @dawn-studio/analytics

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

`identifyUser(userId, traits?)` enforces the fleet rule: **identify by the
app's own user id only**. An email-shaped id throws a `TypeError` — emails
are PII and must never become the distinct id. Traits must be
non-identifying (plan, locale, buckets) — never names, emails, or raw user
input.

## What this package is not

- Not a capture API: use `posthog-js` directly for events.
- Not an env/config loader: the app resolves its key and host.
- Not a consent manager: `respect_dnt` is the floor, not a banner system.

## License

Apache-2.0 — Dawn Studio.
