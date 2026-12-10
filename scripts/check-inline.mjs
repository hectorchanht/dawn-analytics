#!/usr/bin/env node
// check-inline — proves a product's inlined Dawn Analytics module is a
// byte-for-byte copy of the canonical browser/dawn-analytics.js.
//
// The fleet inlines the module into each product's HTML shell (no build step
// in most products), so copies can go stale. This is the seam that catches it:
//   node scripts/check-inline.mjs path/to/app.html [more.html …]
// Exit 0 = every file carries the current module; exit 1 = a file has no
// module, or a stale/edited one (its $lib_version is printed).

import { readFileSync } from 'node:fs';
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('usage: check-inline.mjs <file> [file…]');
    process.exit(2);
  }
  let bad = 0;
  for (const f of files) {
    const r = checkText(readFileSync(f, 'utf8'));
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${f}: ${r.reason}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
}
