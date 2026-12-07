// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ROOT_LOCKFILE, verifyRootLockfile } from '@/../scripts/dev/verify-lockfile';

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lockfile-gate-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function bunLock(entries: Record<string, string>): string {
  const lines = Object.entries(entries).map(([name, version]) => `    "${name}": ["${name}@${version}", "", {}, "sha512-x"],`);
  return `{\n  "lockfileVersion": 1,\n  "configVersion": 1,\n  "workspaces": { "": { "name": "exomind" } },\n  "packages": {\n${lines.join('\n')}\n  }\n}\n`;
}

describe('root lockfile gate', () => {
  it('accepts a Bun lockfile carrying the verified pins', () => {
    const dir = root();
    writeFileSync(join(dir, ROOT_LOCKFILE), bunLock({ '@noble/hashes': '2.0.1', '@types/node': '25.3.3' }));
    const result = verifyRootLockfile(dir);
    expect(result.pins).toEqual([
      { name: '@noble/hashes', version: '2.0.1' },
      { name: '@types/node', version: '25.3.3' },
    ]);
  });

  it('rejects a missing lockfile', () => {
    // bun install --frozen-lockfile would happily succeed here; that is the
    // exact failure mode this gate exists to catch.
    expect(() => verifyRootLockfile(root())).toThrowError(/is missing/);
  });

  it('rejects a lockfile that resolved a pin to another version', () => {
    const dir = root();
    writeFileSync(join(dir, ROOT_LOCKFILE), bunLock({ '@noble/hashes': '2.5.0', '@types/node': '25.3.3' }));
    expect(() => verifyRootLockfile(dir)).toThrowError(/@noble\/hashes to 2\.5\.0, expected 2\.0\.1/);
  });

  it('rejects a lockfile that dropped a pin entirely', () => {
    const dir = root();
    writeFileSync(join(dir, ROOT_LOCKFILE), bunLock({ '@noble/hashes': '2.0.1' }));
    expect(() => verifyRootLockfile(dir)).toThrowError(/@types\/node to \(absent\)/);
  });

  it('rejects a non-Bun lockfile', () => {
    const dir = root();
    writeFileSync(join(dir, ROOT_LOCKFILE), '{"name":"exomind","lockfileVersion":3}\n');
    expect(() => verifyRootLockfile(dir)).toThrowError(/not a Bun text lockfile/);
  });
});
