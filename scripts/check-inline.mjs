#!/usr/bin/env node
// check-inline — proves a product's inlined Dawn Analytics module is a
// byte-for-byte copy of the canonical browser/dawn-analytics.js.
//
// The fleet inlines the module into each product's HTML shell (no build step
// in most products), so copies can go stale. This is the seam that catches it:
//   node scripts/check-inline.mjs path/to/app.html [more.html …]
//   node scripts/check-inline.mjs --write path/to/app.html …   (update stale copies in place)
//   node scripts/check-inline.mjs https://game.example/play/ …  (check a live page; read-only)
// Exit 0 = every file carries the current module; exit 1 = a file has no
// module, or a stale/edited one (its $lib_version is printed).

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const START = '/* Dawn Game Analytics — shared fleet module';
export const CANONICAL_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'browser', 'dawn-analytics.js');

/** The inlined module block of an HTML/JS text, or null when absent. */
export function extractModule(text) {
  const i = text.indexOf(START);
  if (i < 0) return null;
  const rest = text.slice(i);
  const m = /^\}\)\(\);?[ \t]*$/m.exec(rest);
  if (!m) return null;
  return rest.slice(0, m.index + m[0].length);
}

export function canonical() {
  return extractModule(readFileSync(CANONICAL_PATH, 'utf8'));
}

export function md5(s) {
  return createHash('md5').update(s).digest('hex');
}

/**
 * The text with its inlined module replaced by the canonical one (null when
 * the text carries no module). Only the module block changes; the product's
 * own DA.init / call sites around it are left as they are.
 */
export function syncText(text, canon = canonical()) {
  const block = extractModule(text);
  if (!block) return null;
  return text.replace(block, () => canon);
}

/** { ok, reason } for one text against the canonical module. */
export function checkText(text, canon = canonical()) {
  const block = extractModule(text);
  if (!block) return { ok: false, reason: 'no Dawn Analytics module found' };
  if (block === canon) return { ok: true, reason: `current (md5 ${md5(canon)})` };
  const v = /\$lib_version:\s*'([^']+)'/.exec(block);
  return {
    ok: false,
    reason: `stale or edited copy ($lib_version ${v ? v[1] : '?'}, md5 ${md5(block)}; canonical md5 ${md5(canon)})`,
  };
}

/** True when a CLI argument names a live page rather than a local file. */
export function isUrl(arg) {
  return /^https?:\/\//i.test(arg);
}

/**
 * The text behind one CLI argument: a local file, or a live page fetched
 * uncached. A failed fetch throws (non-2xx included), so a dead page is never
 * reported as "no module" or as current.
 */
export async function readSource(arg, fetchImpl = globalThis.fetch) {
  if (!isUrl(arg)) return readFileSync(arg, 'utf8');
  const res = await fetchImpl(arg, { headers: { 'cache-control': 'no-cache' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${arg}`);
  return res.text();
}

// Compare real paths: run through a symlink (macOS /var → /private/var temp
// dirs) the raw argv path differs, and the CLI once exited 0 printing nothing.
const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isMain) {
  const write = process.argv[2] === '--write';
  const files = process.argv.slice(write ? 3 : 2);
  if (!files.length) {
    console.error('usage: check-inline.mjs <file> [file…]');
    process.exit(2);
  }
  if (write && files.some(isUrl)) {
    console.error('--write takes local files only; a live page is fixed by rebuilding and redeploying its product');
    process.exit(2);
  }
  let bad = 0;
  for (const f of files) {
    if (write) {
      const next = syncText(readFileSync(f, 'utf8'));
      if (next !== null) writeFileSync(f, next);
    }
    let r;
    try {
      r = checkText(await readSource(f));
    } catch (e) {
      r = { ok: false, reason: `could not read (${e.message})` };
    }
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${f}: ${r.reason}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
}
