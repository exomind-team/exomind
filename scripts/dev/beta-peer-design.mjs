import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import ts from 'typescript';

const baselineFile = 'scripts/dev/beta-peer-design-baseline.json';
const root = fileURLToPath(new URL('../../', import.meta.url));
const literalColor = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|hwb|oklch|oklab)a?\(\s*[\d.]/i;
const palette = /\b(?:text|bg|border|fill|stroke|ring)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|pink|slate|gray|zinc|stone|neutral)-\d+\b/;

export function auditFile(file, source) {
  const findings = [];
  function report(rule, line, owner, fragment) {
    const fingerprint = createHash('sha256').update(fragment.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 20);
    findings.push({ rule, file, line, key: [file, owner, rule, fingerprint].join('|') });
  }
  if (file.endsWith('.css')) {
    postcss.parse(source, { from: file }).walkDecls(declaration => {
      if (literalColor.test(declaration.value)) {
        report('fixed-color', declaration.source.start.line, declaration.parent.selector, declaration.toString());
      }
    });
    return findings;
  }
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (tree.parseDiagnostics.length) throw new Error(`${file} could not be parsed`);
  function visit(node, owner, depth) {
    if (ts.isFunctionDeclaration(node) && node.name) owner = node.name.text;
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer)) {
      owner = node.name.getText(tree);
    }
    const flag = rule => report(rule, tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1, owner, node.getText(tree));
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.text?.startsWith('@tauri-apps/')) {
      flag('view-owns-transport');
    }
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(tree);
      if (name === 'invoke' || name === 'fetch' || name === 'window.fetch') flag('view-owns-transport');
      if (name === 'JSON.stringify' && node.arguments[0] && /^(?:peer|status|attempt|invitation|preview)$/.test(node.arguments[0].getText(tree))) {
        flag('raw-diagnostic');
      }
      if (/^(?:window\.)?setInterval$/.test(name) && !['usePeerController', 'useSecondClock'].includes(owner)) {
        flag('extra-interval');
      }
    }
    if (ts.isStringLiteralLike(node) && (palette.test(node.text) || literalColor.test(node.text))) flag('fixed-color');
    if (ts.isJsxElement(node)) {
      const opening = node.openingElement;
      const tag = opening.tagName.getText(tree);
      if (tag === 'details' && ++depth > 1) flag('nested-disclosure');
      const attributes = new Map(opening.attributes.properties.filter(ts.isJsxAttribute)
        .map(attribute => [attribute.name.getText(tree), attribute.initializer?.getText(tree)]));
      if (['p', 'span', 'div'].includes(tag) && /\btext-destructive\b/.test(attributes.get('className') ?? '')
          && !/['"](?:alert|status)['"]/.test(attributes.get('role') ?? '') && !attributes.has('aria-live')) {
        flag('unannounced-error');
      }
    }
    ts.forEachChild(node, child => visit(child, owner, depth));
  }
  visit(tree, 'module', 0);
  return findings;
}

export function compareDebt(findings, baseline) {
  const remaining = {};
  const added = [];
  for (const finding of findings) {
    const count = (remaining[finding.key] ?? 0) + 1;
    remaining[finding.key] = count;
    if (count > (baseline[finding.key] ?? 0)) added.push(finding);
  }
  return { added, remaining };
}

function parseBaseline(source) {
  const value = JSON.parse(source);
  if (value.version !== 1 || !value.debt || Array.isArray(value.debt) || typeof value.debt !== 'object'
      || !Object.values(value.debt).every(count => Number.isSafeInteger(count) && count > 0)) {
    throw new Error('Invalid Beta peer design baseline');
  }
  return value.debt;
}

function check() {
  const baseline = parseBaseline(readFileSync(resolve(root, baselineFile), 'utf8'));
  const base = process.env.BASE_SHA;
  if (base && !/^0+$/.test(base)) {
    if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Invalid design baseline revision');
    const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
    const previous = git(['ls-tree', '--name-only', base, '--', baselineFile]).trim()
      ? parseBaseline(git(['show', `${base}:${baselineFile}`])) : {};
    for (const [key, count] of Object.entries(baseline)) {
      if (count > (previous[key] ?? 0)) throw new Error(`Design allowance increased for ${key}`);
    }
  }
  const files = readdirSync(resolve(root, 'src/beta')).filter(name =>
    /^(?:BetaPeersPage|Peer\w+|usePeer\w+|peer-[\w-]+|NearbyDeviceCandidates)\.tsx?$|^beta-peers\.css$/.test(name)
  ).sort();
  if (!files.includes('BetaPeersPage.tsx') || !files.includes('beta-peers.css')) throw new Error('Missing Beta peer surfaces');
  const findings = files.flatMap(name => {
    const file = `src/beta/${name}`;
    return auditFile(file, readFileSync(resolve(root, file), 'utf8'));
  });
  const { added, remaining } = compareDebt(findings, baseline);
  for (const item of added) console.error(`${item.file}:${item.line} ${item.rule} (${item.key})`);
  const removed = Object.keys(baseline).filter(key => (remaining[key] ?? 0) < baseline[key]);
  if (!added.length && removed.length && process.argv.includes('--prune')) {
    writeFileSync(resolve(root, baselineFile), JSON.stringify({ version: 1, debt: remaining }, null, 2) + '\n');
  } else if (removed.length) {
    console.error('Tighten obsolete allowances with --prune');
    process.exitCode = 2;
  }
  if (added.length) process.exitCode = 2;
  console.log(`Beta sync design: ${files.length} files, ${added.length} new, ${findings.length - added.length} inherited, ${removed.length} reduced`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) check();
