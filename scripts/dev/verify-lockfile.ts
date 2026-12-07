import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Dependency reproducibility gate.
 *
 * `bun install --frozen-lockfile` does NOT fail when the lockfile is missing;
 * it resolves fresh and succeeds. Bun documents that behaviour, and it is how
 * beta33's first build silently compiled against @noble/hashes 2.5.0 instead
 * of the pinned 2.0.1. The missing-lock case therefore has to be asserted
 * separately; an out-of-sync lock is already a hard failure in `bun ci`.
 *
 * npm's `npm ci` semantics are the reference: missing lock fails, desynced
 * lock fails, nothing is rewritten silently. */
export const ROOT_LOCKFILE = 'bun.lock';

export type LockfileGateErrorCode =
  | 'lockfile_missing'
  | 'lockfile_untracked_expected'
  | 'lockfile_unreadable'
  | 'lockfile_not_bun_format'
  | 'lockfile_missing_pin';

/** Versions this repository verified its build against. The lockfile must
 * keep them; other packages stay range-based on purpose so upgrades arrive as
 * reviewable lockfile diffs instead of a wall of pinned versions. */
export const REQUIRED_LOCKED_PACKAGES: Readonly<Record<string, string>> = {
  '@noble/hashes': '2.0.1',
  '@types/node': '25.3.3',
};

export class LockfileGateError extends Error {
  constructor(readonly code: LockfileGateErrorCode, message: string) {
    super(message);
    this.name = 'LockfileGateError';
  }
}

export interface LockfileGateResult {
  path: string;
  bytes: number;
  pins: Array<{ name: string; version: string }>;
}

function fail(code: LockfileGateErrorCode, message: string): never {
  throw new LockfileGateError(code, message);
}

/** Verifies the lockfile exists, is Bun's text format, and still carries the
 * versions this repository's TypeScript version is known to accept. */
export function verifyRootLockfile(root = process.cwd()): LockfileGateResult {
  const path = resolve(root, ROOT_LOCKFILE);
  if (!existsSync(path)) {
    fail(
      'lockfile_missing',
      `${ROOT_LOCKFILE} is missing. CI installs must be reproducible: commit the lockfile ` +
        'generated with the Bun version pinned in the workflow (BUN_VERSION), or the build ' +
        'silently resolves whatever the registry returns that day.',
    );
  }
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    fail('lockfile_unreadable', `Cannot read ${ROOT_LOCKFILE}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!/"lockfileVersion"\s*:/.test(text) || !/"packages"\s*:/.test(text)) {
    fail(
      'lockfile_not_bun_format',
      `${ROOT_LOCKFILE} is not a Bun text lockfile (it needs "lockfileVersion" and "packages"). ` +
        'Regenerate it with `bun install`, not with npm or pnpm.',
    );
  }
  const pins: LockfileGateResult['pins'] = [];
  for (const [name, version] of Object.entries(REQUIRED_LOCKED_PACKAGES)) {
    const entry = new RegExp(`"${name.replace(/[/\\^$*+?.()|[\]{}]/g, '\\$&')}":\\s*\\["${name.replace(/[/\\^$*+?.()|[\]{}]/g, '\\$&')}@([^"]+)"`);
    const found = entry.exec(text)?.[1];
    if (found !== version) {
      fail(
        'lockfile_missing_pin',
        `${ROOT_LOCKFILE} resolves ${name} to ${found ?? '(absent)'}, expected ${version}. ` +
          'Run `bun install`, review the lockfile diff, and commit it with the build that proves it.',
      );
    }
    pins.push({ name, version });
  }
  return { path, bytes: Buffer.byteLength(text), pins };
}

/** Prints the versions actually installed, so a future drift is one line of
 * CI log away instead of a bisect. Never fails the build: it is evidence. */
export function reportInstalledVersions(root = process.cwd()): Record<string, string> {
  const names = ['@noble/hashes', '@types/node', 'typescript'];
  const installed: Record<string, string> = {};
  for (const name of names) {
    try {
      const manifest = JSON.parse(readFileSync(resolve(root, 'node_modules', name, 'package.json'), 'utf8')) as {
        version?: unknown;
      };
      installed[name] = typeof manifest.version === 'string' ? manifest.version : 'unknown';
    } catch {
      installed[name] = 'not-installed';
    }
  }
  return installed;
}

function main(): void {
  const mode = process.argv[2];
  try {
    if (mode === 'verify') {
      const result = verifyRootLockfile();
      console.log(JSON.stringify({ lockfile: result.path, bytes: result.bytes, pins: result.pins }));
    } else if (mode === 'report-installed') {
      const installed = reportInstalledVersions();
      const summary = Object.entries(installed).map(([name, version]) => `${name}@${version}`).join(' ');
      console.log(`installed: ${summary}`);
      // Keep them visible in the job summary as well as the raw log.
      if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- installed: ${summary}\n`);
      }
    } else {
      throw new Error('Expected mode: verify or report-installed.');
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
