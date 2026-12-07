// Pack THIS checkout exactly as npm would publish it, install the tarball into
// a throwaway consumer (with a real posthog-js), and run smoke/check.mjs
// against it — so the built, packed artifact is proven before it ships, not
// only the published one after. Usage: npm run smoke:local
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString();

run('npm', ['run', 'build', '--silent'], root);
const work = mkdtempSync(join(tmpdir(), 'dawn-analytics-smoke-'));
try {
  const tarball = run('npm', ['pack', '--silent', '--pack-destination', work], root).trim().split('\n').pop();
  const smoke = JSON.parse(readFileSync(join(root, 'smoke/package.json'), 'utf8'));
  smoke.dependencies['@dawn-studio/analytics'] = `file:${join(work, tarball)}`;
  writeFileSync(join(work, 'package.json'), JSON.stringify(smoke));
  cpSync(join(root, 'smoke/check.mjs'), join(work, 'check.mjs'));
  run('npm', ['install', '--silent', '--no-audit', '--no-fund'], work);
  process.stdout.write(run('node', ['check.mjs'], work));
  console.log(`smoke:local OK — packed ${tarball}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
