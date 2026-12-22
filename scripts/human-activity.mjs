#!/usr/bin/env node
/**
 * Build a source-preserving human-activity report from T3Code and ExoMind.
 *
 * The report is derived evidence. It never becomes an operational ledger,
 * infers authorization, dispatches work, or changes source records.
 *
 * The coverage block is part of the output contract. A stale source may still
 * produce a useful historical slice, but the report then explicitly forbids a
 * current or complete claim. Use --require-current when a fresh snapshot is a
 * hard precondition for the caller.
 *
 * Examples
 *   node scripts/human-activity.mjs --since 2026-12-19 --until 2026-12-22 `
 *     --out G:/ai_manage/output/human-activity.jsonl `
 *     --markdown G:/ai_manage/output/human-activity.md `
 *     --meta G:/ai_manage/output/human-activity.meta.json
 *
 *   node scripts/human-activity.mjs --since 2026-12-19 --until 2026-12-22 `
 *     --require-current
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
const DEFAULT_TIME_ZONE_OFFSET = '+08:00';
const DEFAULT_T3 = 'G:/ai_manage/output/global-audit/human-messages.full.jsonl';
const DEFAULT_EXOMIND = 'C:/Users/56506/temp/debug-exomind-beta-history.json';

export function arg(argumentsList, name, fallback = undefined) {
  const index = argumentsList.indexOf(`--${name}`);
  return index >= 0 ? argumentsList[index + 1] : fallback;
}

export function hasFlag(argumentsList, name) {
  return argumentsList.includes(`--${name}`);
}

/**
 * Date-only arguments use the user's configured CST/China Standard Time
 * working convention. Full ISO timestamps remain accepted for precise calls.
 */
export function parseDate(value, end = false) {
  if (!value) return undefined;
  const normalized = value.length === 10
    ? `${value}T${end ? '23:59:59.999' : '00:00:00.000'}${DEFAULT_TIME_ZONE_OFFSET}`
    : value;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid date: ${value}`);
  return date;
}

function isoOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function inRange(iso, since, until) {
  const timestamp = new Date(iso).getTime();
  return Number.isFinite(timestamp)
    && (!since || timestamp >= since.getTime())
    && (!until || timestamp <= until.getTime());
}

function normalizeText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function fileSnapshot(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      path: filePath ?? null,
      exists: false,
      file_mtime_at: null,
      snapshot_sha256: null,
    };
  }

  const content = fs.readFileSync(filePath);
  const stats = fs.statSync(filePath);
  return {
    path: filePath,
    exists: true,
    file_mtime_at: stats.mtime.toISOString(),
    snapshot_sha256: sha256(content),
  };
}

function maxTimestamp(records, readTimestamp) {
  let maximum = null;
  for (const record of records) {
    const timestamp = isoOrNull(readTimestamp(record));
    if (timestamp && (!maximum || timestamp > maximum)) maximum = timestamp;
  }
  return maximum;
}

function coverageStatus(sourceSnapshot, sourceMaxAt, requestedUntil, recordsSeen) {
  if (!sourceSnapshot.exists) return 'missing';
  if (recordsSeen === 0) return 'empty';
  if (!requestedUntil || !sourceMaxAt) return 'unknown';
  return new Date(sourceMaxAt).getTime() >= requestedUntil.getTime() ? 'fresh' : 'stale';
}

function missingRange(sourceMaxAt, requestedUntil) {
  if (!sourceMaxAt || !requestedUntil) return null;
  const sourceMaximum = new Date(sourceMaxAt);
  if (sourceMaximum.getTime() >= requestedUntil.getTime()) return null;
  return {
    from: sourceMaximum.toISOString(),
    to: requestedUntil.toISOString(),
  };
}

function attachmentCount(attachments) {
  if (Array.isArray(attachments)) return attachments.length;
  if (attachments && typeof attachments === 'object') return Object.keys(attachments).length;
  return attachments ? 1 : 0;
}

function classifyHumanActivity(text, attachments) {
  const normalized = String(text ?? '');
  if (!normalized.trim() && attachmentCount(attachments) > 0) return 'attachment_only';
  if (!normalized.trim()) return 'empty_text';
  if (/\[Assistant quote\]|t3-citation:\/\/|exomind-citation:\/\//i.test(normalized)) {
    return 'quote_or_forward';
  }
  return 'human_activity';
}

function modality(text, raw) {
  const normalized = String(text ?? '');
  if (/【语音】|\[语音\]|语音输入|ASR|口述|转写/.test(normalized)) return 'voice_related';
  if (/【打字】|\[打字\]/.test(normalized)) return 'typed_marker';
  const rawModality = raw?.modality;
  return rawModality && rawModality !== 'unknown' ? String(rawModality) : 'unknown';
}

function readJsonl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { records: [], parse_errors: 0 };
  }

  const records = [];
  let parseErrors = 0;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      parseErrors += 1;
    }
  }
  return { records, parse_errors: parseErrors };
}

function buildCoverage({
  source,
  filePath,
  sourceSnapshot,
  recordsSeen,
  candidateRecords,
  recordsInRange,
  recordsOutsideRange,
  parseErrors,
  sourceMaxAt,
  requestedSince,
  requestedUntil,
}) {
  return {
    source,
    ...sourceSnapshot,
    records_seen: recordsSeen,
    candidate_records: candidateRecords,
    records_in_range: recordsInRange,
    records_outside_range: recordsOutsideRange,
    parse_errors: parseErrors,
    source_max_at: sourceMaxAt,
    requested_since: isoOrNull(requestedSince),
    requested_until: isoOrNull(requestedUntil),
    missing_range: missingRange(sourceMaxAt, requestedUntil),
    status: coverageStatus(sourceSnapshot, sourceMaxAt, requestedUntil, candidateRecords),
    authorization_inferred: false,
    source_role: source === 't3' ? 'human-origin candidate records' : 'author_kind=human records',
    source_path: filePath,
  };
}

export function loadT3(filePath, since, until) {
  const sourceSnapshot = fileSnapshot(filePath);
  const parsed = readJsonl(filePath);
  const candidateRecords = parsed.records.filter(record => record.createdBy === 'user');
  const sourceMaxAt = maxTimestamp(candidateRecords, record => record.createdAt);
  const inRangeRecords = candidateRecords.filter(record => inRange(record.createdAt, since, until));

  const rows = inRangeRecords.map(record => {
    const text = String(record.text ?? '');
    const normalizedText = normalizeText(text);
    return {
      source: 't3',
      source_id: record.messageId ?? record.itemId ?? `${record.threadId}:${record.createdAt}`,
      created_at: new Date(record.createdAt).toISOString(),
      thread_id: record.threadId ?? null,
      thread_title: record.threadTitle ?? null,
      author: 'human-origin-candidate',
      input_modality: modality(text, record),
      activity_kind: classifyHumanActivity(text, record.attachments),
      has_text: Boolean(text),
      attachment_count: attachmentCount(record.attachments),
      content_sha256: normalizedText ? sha256(normalizedText) : null,
      text,
      refs: record.refs ?? null,
      attachments: record.attachments ?? null,
      evidence: {
        createdBy: record.createdBy,
        creationSource: record.creationSource ?? null,
        runId: record.runId ?? null,
      },
      authorization_inferred: false,
    };
  });

  return {
    rows,
    coverage: buildCoverage({
      source: 't3',
      filePath,
      sourceSnapshot,
      recordsSeen: parsed.records.length,
      candidateRecords: candidateRecords.length,
      recordsInRange: inRangeRecords.length,
      recordsOutsideRange: candidateRecords.length - inRangeRecords.length,
      parseErrors: parsed.parse_errors,
      sourceMaxAt,
      requestedSince: since,
      requestedUntil: until,
    }),
  };
}

export function loadExomind(filePath, since, until) {
  const sourceSnapshot = fileSnapshot(filePath);
  let snapshot = {};
  let parseErrors = 0;
  if (sourceSnapshot.exists) {
    try {
      snapshot = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      parseErrors = 1;
    }
  }

  const records = Array.isArray(snapshot.records) ? snapshot.records : [];
  const candidateRecords = records.filter(record => record.author_kind === 'human');
  const sourceMaxAt = maxTimestamp(candidateRecords, record => {
    const occurredAt = Number(record.occurred_at_ms);
    return Number.isFinite(occurredAt) ? new Date(occurredAt).toISOString() : null;
  });
  const inRangeRecords = candidateRecords.filter(record => {
    const occurredAt = Number(record.occurred_at_ms);
    return Number.isFinite(occurredAt)
      && inRange(new Date(occurredAt).toISOString(), since, until);
  });

  const rows = inRangeRecords.map(record => {
    const text = String(record.text ?? '');
    const normalizedText = normalizeText(text);
    const occurredAt = new Date(Number(record.occurred_at_ms)).toISOString();
    return {
      source: 'exomind',
      source_id: record.event_id ?? `local_seq:${record.local_seq}`,
      created_at: occurredAt,
      thread_id: null,
      thread_title: null,
      author: 'human-origin-candidate',
      input_modality: modality(text, record),
      activity_kind: classifyHumanActivity(text, record.attachments),
      has_text: Boolean(text),
      attachment_count: attachmentCount(record.attachments),
      content_sha256: normalizedText ? sha256(normalizedText) : null,
      text,
      refs: null,
      attachments: record.attachments ?? null,
      evidence: {
        local_seq: record.local_seq ?? null,
        event_id: record.event_id ?? null,
        author_kind: record.author_kind,
        kind: record.kind,
      },
      authorization_inferred: false,
    };
  });

  return {
    rows,
    coverage: buildCoverage({
      source: 'exomind',
      filePath,
      sourceSnapshot,
      recordsSeen: records.length,
      candidateRecords: candidateRecords.length,
      recordsInRange: inRangeRecords.length,
      recordsOutsideRange: candidateRecords.length - inRangeRecords.length,
      parseErrors,
      sourceMaxAt,
      requestedSince: since,
      requestedUntil: until,
    }),
  };
}

function dedupe(rows) {
  const seen = new Set();
  const uniqueRows = [];
  for (const row of rows) {
    const key = `${row.source}:${row.source_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueRows.push({ ...row, activity_id: key });
  }

  const sameContent = new Map();
  for (const row of uniqueRows) {
    if (!row.content_sha256) continue;
    const matchingRows = sameContent.get(row.content_sha256) ?? [];
    matchingRows.push(row);
    sameContent.set(row.content_sha256, matchingRows);
  }

  for (const matchingRows of sameContent.values()) {
    if (matchingRows.length < 2) continue;
    const matchingIds = matchingRows.map(row => row.activity_id);
    for (const row of matchingRows) {
      row.possible_duplicate_activity_ids = matchingIds.filter(id => id !== row.activity_id);
    }
  }

  return uniqueRows.sort((left, right) => {
    const timeOrder = left.created_at.localeCompare(right.created_at);
    return timeOrder || left.activity_id.localeCompare(right.activity_id);
  });
}

function overallCoverage(coverage) {
  const statuses = coverage.map(item => item.status);
  if (statuses.includes('missing')) return 'missing';
  if (statuses.includes('stale')) return 'stale';
  if (statuses.includes('unknown')) return 'unknown';
  if (statuses.includes('empty')) return 'partial';
  return 'fresh';
}

export function buildHumanActivityReport({
  t3File = DEFAULT_T3,
  exomindFile = DEFAULT_EXOMIND,
  since,
  until,
}) {
  const t3 = loadT3(t3File, since, until);
  const exomind = loadExomind(exomindFile, since, until);
  const coverage = [t3.coverage, exomind.coverage];
  const coverageStatusValue = overallCoverage(coverage);
  const rows = dedupe([...t3.rows, ...exomind.rows]);

  const meta = {
    generated_at: new Date().toISOString(),
    timezone: DEFAULT_TIME_ZONE,
    since: isoOrNull(since),
    until: isoOrNull(until),
    total: rows.length,
    coverage_status: coverageStatusValue,
    current_claim_allowed: coverageStatusValue === 'fresh',
    complete_claim_allowed: coverageStatusValue === 'fresh',
    authorization_inferred: false,
    derived_report: true,
    coverage,
    source_paths: {
      t3: t3File,
      exomind: exomindFile,
    },
  };

  return { rows, meta };
}

function quoteMarkdown(text) {
  return String(text ?? '').split(/\r?\n/).map(line => `> ${line}`).join('\n');
}

export function renderMarkdown(rows, meta) {
  const lines = [
    '# 人类活动审阅稿',
    '',
    `- generated_at: ${meta.generated_at}`,
    `- timezone: ${meta.timezone}`,
    `- range: ${meta.since ?? '*'} → ${meta.until ?? '*'}`,
    `- total: ${meta.total}`,
    `- coverage_status: ${meta.coverage_status}`,
    `- current_claim_allowed: ${meta.current_claim_allowed}`,
    `- complete_claim_allowed: ${meta.complete_claim_allowed}`,
    '- authorization_inferred: false',
    '- report_role: derived evidence, not an operational ledger',
    '',
    '## 覆盖与边界',
    '',
  ];

  for (const coverage of meta.coverage) {
    lines.push(`### ${coverage.source}`);
    lines.push(`- source_path: ${coverage.source_path}`);
    lines.push(`- source_snapshot_sha256: ${coverage.snapshot_sha256 ?? 'unavailable'}`);
    lines.push(`- file_mtime_at: ${coverage.file_mtime_at ?? 'unavailable'}`);
    lines.push(`- source_max_at: ${coverage.source_max_at ?? 'unavailable'}`);
    lines.push(`- requested_until: ${coverage.requested_until ?? 'unbounded'}`);
    lines.push(`- status: ${coverage.status}`);
    lines.push(`- records_seen: ${coverage.records_seen}`);
    lines.push(`- candidate_records: ${coverage.candidate_records}`);
    lines.push(`- records_in_range: ${coverage.records_in_range}`);
    lines.push(`- records_outside_range: ${coverage.records_outside_range}`);
    lines.push(`- parse_errors: ${coverage.parse_errors}`);
    lines.push(`- missing_range: ${coverage.missing_range ? JSON.stringify(coverage.missing_range) : 'none'}`);
    lines.push('');
  }

  lines.push(
    '## 逐条原文',
    '',
    '每条记录只证明来源中的一条人类来源候选活动。它不自动证明直接意图、授权或任务派发。',
    '',
  );

  for (const [index, row] of rows.entries()) {
    lines.push(`### ${index + 1}. ${row.source} · ${row.created_at} · ${row.activity_id}`);
    lines.push(`- thread_id: ${row.thread_id ?? 'unknown'}`);
    lines.push(`- input_modality: ${row.input_modality}`);
    lines.push(`- activity_kind: ${row.activity_kind}`);
    lines.push(`- has_text: ${row.has_text}`);
    lines.push(`- attachment_count: ${row.attachment_count}`);
    lines.push('- authorization_inferred: false');
    if (row.possible_duplicate_activity_ids?.length) {
      lines.push(`- possible_duplicate_activity_ids: ${row.possible_duplicate_activity_ids.join(', ')}`);
    }
    lines.push(`- evidence: \`${JSON.stringify(row.evidence)}\``);
    lines.push('', quoteMarkdown(row.text), '');
  }
  return `${lines.join('\n')}\n`;
}

function writeJsonl(filePath, rows) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, `${rows.map(row => JSON.stringify(row)).join('\n')}\n`, 'utf8');
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function main(argumentsList = process.argv.slice(2)) {
  const since = parseDate(arg(argumentsList, 'since'));
  const until = parseDate(arg(argumentsList, 'until'), true);
  const t3File = arg(argumentsList, 't3', DEFAULT_T3);
  const exomindFile = arg(argumentsList, 'exomind', DEFAULT_EXOMIND);
  const outputPath = arg(argumentsList, 'out');
  const markdownPath = arg(argumentsList, 'markdown');
  const metadataPath = arg(argumentsList, 'meta');
  const report = buildHumanActivityReport({ t3File, exomindFile, since, until });

  if (outputPath) writeJsonl(outputPath, report.rows);
  if (markdownPath) {
    fs.mkdirSync(path.dirname(path.resolve(markdownPath)), { recursive: true });
    fs.writeFileSync(markdownPath, renderMarkdown(report.rows, report.meta), 'utf8');
  }
  if (metadataPath) writeJson(metadataPath, report.meta);

  const output = {
    ...report.meta,
    output: {
      jsonl: outputPath ?? null,
      markdown: markdownPath ?? null,
      metadata: metadataPath ?? null,
    },
  };
  if (!outputPath && !markdownPath && !metadataPath) {
    output.records = report.rows;
  }
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);

  if (hasFlag(argumentsList, 'require-current') && !report.meta.current_claim_allowed) {
    process.exitCode = 2;
  }
  return report;
}

const currentFile = fileURLToPath(import.meta.url);
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedFile && path.resolve(currentFile) === invokedFile) {
  main();
}
