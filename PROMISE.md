# The Dawn data promise — canonical text

**Status: DRAFT, awaiting Hector's one-tap approval.** No product may publish
this text, or change its published promise to it, before that approval
(public-facing wording gate, board item `dawn-pseudonymous-analytics-rollout`).
After approval, every Dawn product uses exactly this text with only the two
slots filled; a product never words its own promise.

The text describes what `browser/dawn-analytics.js` v1.3.0 actually sends, and
the guardrail suite (`test/browser-guardrails.test.ts`) pins each claim. If the
module changes what it collects, this file changes in the same commit.

## English

> Your data in **{App}** is used only to make {App} better — never sold, never
> used for ads, never used to profile or contact you.
>
> To count how many people use {App} and what they do in it, the app keeps a
> random anonymous ID on this device. It is never linked to your account, your
> email, your IP address or a device fingerprint, and it is different in every
> Dawn app. You can reset it at any time (Settings → Reset my anonymous ID), or
> switch counting off.
>
> What we record with that ID: **{events}**, the time, the app version, the
> screen language, and whether you are on a phone, tablet or computer. Nothing
> else — no names, no searches or text you type, no amounts.
>
> If {App} hits an error, we also record the error message — with any text
> you typed taken out — and where in the app it happened, so we can fix it.

## 繁體中文

> 你在 **{App}** 的資料只用來改進 {App}：永不出售、不用於廣告、不用來分析或聯絡你本人。
>
> 為了統計多少人使用 {App}、用了哪些功能，App 會在這部裝置上保存一個隨機的匿名 ID。
> 它不會連結到你的帳戶、電郵、IP 位址或裝置指紋，而且每個 Dawn app 各有不同的 ID。
> 你隨時可以重設它（設定 → 重設我的匿名 ID），或關閉統計。
>
> 我們以此 ID 記錄的只有：**{events}**、時間、App 版本、介面語言，以及你用手機、平板或電腦。
> 除此以外一概不收：不收姓名、不收搜尋字或你輸入的文字、不收金額。
>
> 若 {App} 出錯，我們亦會記錄錯誤訊息（已刪去你輸入的文字）及出錯位置，以便修正。

## Filling the slots

- `{App}` — the product's display name.
- `{events}` — plain-words list of the product's registered events: the
  module's built-in session events ("when you open and close the app") plus the
  product's `core_action` ids from the standard's appendix D, e.g. for
  OpenMusic: "when you open and close the app, which pages you open, and when
  you play, like, share or search for a song (not what you searched for)".

## What is technically true behind each claim

| Claim | Mechanism | Pinned by |
| --- | --- | --- |
| random anonymous ID | `crypto.randomUUID()` in `localStorage['dawn-anon-id']` | `distinct_id is the device-local random UUID…` |
| never linked to your account | no identify/alias API; `$process_person_profile:false`; caller `$`-props dropped | `the module exposes no identify / alias surface`, `caller props cannot smuggle…` |
| never linked to your IP | every event carries `$ip:'0.0.0.0'` + `$geoip_disable:true`, which PostHog stores instead of the request IP | `every event pins $ip…`, `a caller cannot put an IP…` |
| different in every Dawn app | each product is its own origin, so its own localStorage | browser same-origin policy |
| reset any time | `DA.resetId()` | `resetId swaps in a fresh random ID…` |
| switch counting off | `DA.setOptOut(true)`, Do-Not-Track | `setOptOut(true)…`, `DNT=1…` |
| error message, text you typed taken out | one `error` event per uncaught error / unhandled rejection: message with quoted text, e-mail addresses, 5+ digit numbers and URL queries stripped (≤200 chars), file path, line, col, page path; no stack; ≤5 per page load; off with counting off / DNT | `test/browser-errors.test.ts` (`no PII`, `opt-out`, `rate cap`) |

Belt and braces (recommended, needs the PostHog project admin): turn on
**Project settings → IP data capture → Discard client IP data** for project
657661, so even a stale inline copy cannot store an IP.
