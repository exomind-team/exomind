import assert from 'node:assert/strict';
import test from 'node:test';
import { auditFile, compareDebt } from '../../../scripts/dev/beta-peer-design.mjs';

const view = 'src/beta/PeerInspector.tsx';
const sample = (jsx) => `export function Details() { return (${jsx}); }`;

test('semantic tokens and an accessible failure message are valid', () => {
  assert.deepEqual(auditFile(view, sample('<p role="alert" className="text-destructive">重试</p>')), []);
  assert.deepEqual(auditFile('src/beta/beta-peers.css', '.lane{color:var(--bp-ink);fill:hsl(var(--destructive))}'), []);
});

test('views cannot introduce raw colors, nested disclosures, direct IPC or unannounced errors', () => {
  const findings = auditFile(view, `import {invoke as send} from '@tauri-apps/api/core';
    ${sample('<details><details><p className="text-destructive bg-[#ce4141]">出错</p></details></details>')}`);
  assert.deepEqual(findings.map(item => item.rule).sort(),
    ['fixed-color', 'nested-disclosure', 'unannounced-error', 'view-owns-transport']);
  assert.equal(auditFile('src/beta/beta-peers.css', '/* #fff */ .card{ color: #fff }').length, 1);
});

test('the same debt cannot move to a different control, file or component', () => {
  const previous = auditFile(view, sample('<span className="text-red-600"/>'));
  assert.equal(previous.length, 1);
  const baseline = { [previous[0].key]: 1 };
  assert.equal(compareDebt(previous, baseline).added.length, 0);
  for (const next of [
    auditFile(view, sample('<span className="text-red-700"/>')),
    auditFile(view, sample('<span className="text-red-600"/>').replace('Details', 'Summary')),
    auditFile('src/beta/PeerDiscovery.tsx', sample('<span className="text-red-600"/>')),
    [...previous, ...previous],
  ]) assert.equal(compareDebt(next, baseline).added.length, 1);
  assert.deepEqual(compareDebt([], baseline).remaining, {});
});

test('a malformed view cannot be mistaken for zero debt', () => {
  assert.throws(() => auditFile(view, 'function Preview(){return <div>'), /PeerInspector/);
});
