/**
 * Render the source-preserving human-activity Markdown report as a human
 * review page.
 *
 * The page keeps one flat article per source record. It shows the decision
 * fields first, keeps the full original text behind a native disclosure, and
 * isolates technical metadata and raw citation URIs behind secondary details.
 * This file changes presentation only. It never infers authorization, creates
 * tasks, dispatches agents, edits source records, or changes their timestamps.
 */
import fs from 'node:fs';
import path from 'node:path';

const input = process.argv[2] ?? '.tmp/human-activity-2026-12-19-to-21.md';
const output = process.argv[3] ?? '.tmp/human-activity-2026-12-19-to-21.html';
const metadataPath = process.argv[4] ?? input.replace(/\.md$/i, '.meta.json');
const TIME_ZONE = 'Asia/Shanghai';
const LONG_TEXT_LIMIT = 2000;

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[char]));

const readMetadata = filePath => {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
};

function parseMarkdown(filePath) {
  const records = [];
  let current = null;

  const flush = () => {
    if (current) records.push(current);
    current = null;
  };

  // renderMarkdown() prefixes every original text line with "> ". Parsing
  // those lines separately preserves original line breaks while keeping
  // machine metadata out of the human-facing quotation block.
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const heading = /^###\s+(\d+)\.\s+(.+?)\s+·\s+(\S+)\s+·\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      current = {
        ordinal: Number(heading[1]),
        source: heading[2],
        createdAt: heading[3],
        activityId: heading[4],
        metadata: [],
        quote: [],
      };
      continue;
    }

    if (!current) continue;
    if (line.startsWith('- ') && current.quote.length === 0) {
      current.metadata.push(line.slice(2));
      continue;
    }
    if (line.startsWith('> ')) {
      current.quote.push(line.slice(2));
      continue;
    }
    if (!line.trim() && current.quote.length > 0) current.quote.push('');
  }
  flush();
  return records;
}

function metadataValue(record, key) {
  const line = record.metadata.find(item => item.startsWith(`${key}:`));
  return line ? line.slice(key.length + 1).trim() : '';
}

function metadataBoolean(record, key) {
  return metadataValue(record, key).toLowerCase() === 'true';
}

function metadataNumber(record, key, fallback = 0) {
  const value = Number(metadataValue(record, key));
  return Number.isFinite(value) ? value : fallback;
}

function localParts(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { dateKey: 'unknown', dateLabel: '日期未知', timeLabel: '时间未知' };
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('zh-CN', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date).map(item => [item.type, item.value]));
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    dateLabel: `${parts.month}-${parts.day}`,
    timeLabel: `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`,
  };
}

function localWindow(meta) {
  if (!meta?.since || !meta?.until) return '时间范围未提供';
  const since = localParts(meta.since);
  const until = localParts(meta.until);
  return `北京时间 ${since.dateLabel} 00:00 → ${until.dateLabel} 23:59`;
}

function citationText(uri) {
  if (!/^(?:t3-citation|exomind-citation|t3-context):\/\//i.test(uri)) return null;
  try {
    const url = new URL(uri);
    let value = url.searchParams.get('text');
    if (!value) return null;
    // Some historical links were encoded twice. Decode only while a valid
    // percent escape remains so normal percent signs are not damaged.
    for (let index = 0; index < 2 && /%[0-9a-f]{2}/i.test(value); index += 1) {
      try {
        value = decodeURIComponent(value);
      } catch {
        break;
      }
    }
    return value;
  } catch {
    return null;
  }
}

function shortText(value, length = 120) {
  const normalized = String(value ?? '').replace(/\s+/g, ' ').trim();
  return normalized.length > length ? `${normalized.slice(0, length)}…` : normalized;
}

function readablePreview(value) {
  let readable = String(value ?? '');
  readable = readable.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label, uri) => citationText(uri) ?? label);
  readable = readable.replace(/(?:t3-citation|exomind-citation|t3-context):\/\/[^\s]+/gi, '引用内容');
  readable = readable.replace(/https?:\/\/[^\s]+/gi, '外部链接');
  return readable.replace(/\s+/g, ' ').trim();
}

function previewText(record) {
  const value = readablePreview(record.quote.join(' '));
  return value.length > 180 ? `${value.slice(0, 180)}…` : value;
}

function safeExternalHref(uri) {
  return /^https?:\/\//i.test(uri) ? uri : null;
}

const URL_TRAILING_PUNCTUATION = /[),\]}>&quot;"'`\uFF09\u300D\u3009\u300B\uFF0C\u3002\uFF01\uFF1F\uFF1B\uFF1A\u3001]+$/u;

function renderInline(text, citationDepth = 0) {
  const value = String(text ?? '');
  const protocol = '(?:https?|t3-citation|exomind-citation|t3-context)';
  const tokenPattern = new RegExp(`\\[([^\\]]+)\\]\\(([^)]+)\\)|((?:${protocol}):\\/\\/(?:(?!(?:${protocol}):\\/\\/)[^\\s<])+)`, 'gi');
  let html = '';
  let cursor = 0;
  let match;
  while ((match = tokenPattern.exec(value))) {
    html += escape(value.slice(cursor, match.index));
    const label = match[1];
    const rawUri = match[2] ?? match[3];
    const isRawUrl = Boolean(match[3]);
    const uri = isRawUrl ? rawUri.replace(URL_TRAILING_PUNCTUATION, '') : rawUri;
    const trailing = isRawUrl ? rawUri.slice(uri.length) : '';
    const decoded = citationText(uri);
    if (decoded && citationDepth === 0) {
      const bodyClass = decoded.length > LONG_TEXT_LIMIT ? ' citation-long' : '';
      html += `<details class="citation-block"><summary><span class="citation-label">${escape(label || '引用内容')}</span><span class="citation-preview">${escape(shortText(decoded))}</span></summary><div class="citation-body${bodyClass}">${renderInline(decoded, 1)}</div><details class="raw-ref"><summary>查看原始引用</summary><code>${escape(uri)}</code></details></details>`;
    } else if (decoded) {
      html += escape(decoded);
    } else if (safeExternalHref(uri)) {
      html += `<a href="${escape(uri)}" target="_blank" rel="noopener noreferrer">${escape(label || uri)}</a>`;
    } else {
      // A non-web reference remains visible as a label. Its exact URI is
      // retained in a local disclosure instead of becoming a URL wall.
      html += `<span class="unresolved-link">${escape(label || uri)}</span><details class="raw-ref"><summary>查看原始引用</summary><code>${escape(uri)}</code></details>`;
    }
    html += escape(trailing);
    cursor = match.index + match[0].length;
  }
  return `${html}${escape(value.slice(cursor))}`;
}

function renderQuote(record) {
  return record.quote.map(line => `${renderInline(line)}<br>`).join('');
}

function renderMeta(record) {
  return record.metadata.map(line => {
    const split = line.indexOf(':');
    const key = split >= 0 ? line.slice(0, split) : line;
    const value = split >= 0 ? line.slice(split + 1).trim() : '';
    return `<div class="meta-item"><dt>${escape(key)}</dt><dd>${escape(value)}</dd></div>`;
  }).join('');
}

function renderTechnicalMeta(record) {
  return `<details class="technical-meta"><summary>技术元数据（${record.metadata.length} 项）</summary><dl class="meta-grid">${renderMeta(record)}</dl></details>`;
}

function renderCoverage(meta) {
  if (!meta) {
    return '<section class="coverage warning"><strong>覆盖证明未随审阅稿提供</strong><span>当前页面只呈现源 Markdown 中解析出的记录。</span></section>';
  }

  const status = String(meta.coverage_status ?? 'unknown');
  const statusText = status === 'fresh'
    ? '新鲜快照，可作当前审阅'
    : status === 'stale'
      ? '陈旧切片，只能作历史审阅'
      : status === 'partial'
        ? '部分覆盖，只能作受限审阅'
        : `覆盖状态：${status}`;
  // Coverage is one compact human sentence by default. Hashes, booleans and
  // missing ranges remain available in the secondary proof disclosure.
  const sourceCards = (meta.coverage ?? []).map(source => {
    const missing = source.missing_range
      ? `${source.missing_range.from} → ${source.missing_range.to}`
      : '无';
    return `<details class="coverage-source"><summary>${escape(source.source)} · ${escape(source.status ?? 'unknown')}</summary><dl class="coverage-grid">
      <div><dt>快照哈希</dt><dd><code>${escape(source.snapshot_sha256 ?? 'unavailable')}</code></dd></div>
      <div><dt>文件时间</dt><dd>${escape(source.file_mtime_at ?? 'unavailable')}</dd></div>
      <div><dt>最大事件时间</dt><dd>${escape(source.source_max_at ?? 'unavailable')}</dd></div>
      <div><dt>读取数量</dt><dd>${escape(source.records_seen)}</dd></div>
      <div><dt>候选数量</dt><dd>${escape(source.candidate_records)}</dd></div>
      <div><dt>范围内</dt><dd>${escape(source.records_in_range)}</dd></div>
      <div><dt>范围外</dt><dd>${escape(source.records_outside_range)}</dd></div>
      <div><dt>解析错误</dt><dd>${escape(source.parse_errors)}</dd></div>
      <div><dt>缺失区间</dt><dd>${escape(missing)}</dd></div>
    </dl></details>`;
  }).join('');

  return `<section class="coverage ${escape(status)}"><div class="coverage-title"><strong>${escape(statusText)}</strong><span>${escape(localWindow(meta))} · ${escape(meta.total)} 条记录</span></div><details class="coverage-details"><summary>查看覆盖证明</summary><div class="coverage-flags"><span>当前声明许可：${escape(meta.current_claim_allowed ? '允许' : '禁止')}</span><span>完整声明许可：${escape(meta.complete_claim_allowed ? '允许' : '禁止')}</span><span>授权推断：禁止</span></div>${sourceCards}</details></section>`;
}

const MODALITY_LABELS = {
  voice_related: '语音相关',
  typed_marker: '打字标记',
  typed_or_web_unknown: '打字/网页未确认',
  mobile_unknown: '移动端未确认',
  unknown: '未知',
};

function modalityLabel(value) {
  return MODALITY_LABELS[value] ?? value;
}

function prepareRecord(record) {
  const modality = metadataValue(record, 'input_modality') || 'unknown';
  const activityKind = metadataValue(record, 'activity_kind') || 'human_activity';
  const quoteText = record.quote.join('\n');
  const hasText = metadataBoolean(record, 'has_text') || Boolean(quoteText.trim());
  const attachmentCount = metadataNumber(record, 'attachment_count');
  const threadId = metadataValue(record, 'thread_id');
  const local = localParts(record.createdAt);
  const longText = quoteText.length > LONG_TEXT_LIMIT;
  const preview = hasText
    ? previewText(record)
    : attachmentCount > 0
      ? `无文字 · ${attachmentCount} 个附件`
      : '无正文 · 无附件';
  return {
    ...record,
    modality,
    activityKind,
    hasText,
    attachmentCount,
    threadId,
    local,
    longText,
    preview,
  };
}

const rows = parseMarkdown(input).map(prepareRecord);
const meta = readMetadata(metadataPath);
const modalityCounts = new Map();
const sourceCounts = new Map();
const dateCounts = new Map();
for (const row of rows) {
  modalityCounts.set(row.modality, (modalityCounts.get(row.modality) ?? 0) + 1);
  sourceCounts.set(row.source, (sourceCounts.get(row.source) ?? 0) + 1);
  dateCounts.set(row.local.dateKey, (dateCounts.get(row.local.dateKey) ?? 0) + 1);
}

const sourceOptions = [...sourceCounts.entries()].map(([source, count]) => `<option value="${escape(source)}">${escape(source === 't3' ? 'T3Code' : source === 'exomind' ? 'ExoMind' : source)} (${count})</option>`).join('');
const modalityOptions = [...modalityCounts.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([value, count]) => `<option value="${escape(value)}">${escape(modalityLabel(value))} (${count})</option>`).join('');
const dateOptions = [...dateCounts.keys()].sort().map(date => `<option value="${escape(date)}">${escape(date)} · ${dateCounts.get(date)} 条</option>`).join('');

function renderRecord(record) {
  const context = record.threadId || record.activityId;
  const contextLabel = record.threadId ? `线程 ${record.threadId}` : `事件 ${record.activityId}`;
  const details = record.hasText || record.attachmentCount > 0
    ? `<details class="record-details" data-record-details><summary><span class="summary-preview" data-preview="${escape(record.preview)}">${escape(record.preview)}</span><span class="summary-action">展开全文</span></summary><blockquote class="${record.longText ? 'long-text' : ''}">${renderQuote(record)}</blockquote>${renderTechnicalMeta(record)}</details>`
    : `<details class="record-details metadata-only" data-record-details><summary><span class="summary-preview" data-preview="${escape(record.preview)}">${escape(record.preview)}</span><span class="summary-action">查看元数据</span></summary>${renderTechnicalMeta(record)}</details>`;
  const searchText = [
    `#${record.ordinal}`,
    `ordinal:${record.ordinal}`,
    record.activityId,
    record.source,
    record.createdAt,
    record.local.dateKey,
    record.threadId,
    ...record.metadata,
    ...record.quote,
  ].filter(Boolean).join(' ').toLowerCase();
  return `<article class="record" data-source="${escape(record.source)}" data-modality="${escape(record.modality)}" data-date="${escape(record.local.dateKey)}" data-ordinal="${escape(record.ordinal)}" data-long="${record.longText}" data-preview="${escape(record.preview)}" data-search="${escape(searchText)}">
    <div class="record-head"><div class="record-ident"><span class="source-badge source-${escape(record.source)}">${escape(record.source === 't3' ? 'T3Code' : record.source)}</span><span class="ordinal">#${escape(record.ordinal)}</span><time datetime="${escape(record.createdAt)}" title="原始 UTC：${escape(record.createdAt)}">${escape(record.local.timeLabel)}</time><span class="record-context" title="${escape(contextLabel)}">${escape(contextLabel)}</span></div><div class="record-badges"><span class="modality-badge">${escape(modalityLabel(record.modality))}</span><span class="kind-badge">${escape(record.activityKind)}</span></div></div>
    ${details}
  </article>`;
}

const records = rows.map(renderRecord).join('');
const title = '人类活动证据页（按需溯源）';
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${escape(localWindow(meta))}</title>
<style>
:root{color-scheme:light dark;--bg:#f5f7fb;--surface:#fff;--surface-2:#f8fafc;--text:#172033;--muted:#667085;--line:#d9e0ea;--accent:#2563eb;--accent-soft:#eff6ff;--warn:#b45309;--warn-bg:#fff7ed;--source-exomind-fg:#0f766e;--source-exomind-bg:#ecfdf5;--source-t3-fg:#1d4ed8;--source-t3-bg:#eff6ff}
@media (prefers-color-scheme:dark){:root{--bg:#111827;--surface:#1b2432;--surface-2:#141c29;--text:#e5e7eb;--muted:#a8b0bf;--line:#334155;--accent:#93c5fd;--accent-soft:#172554;--warn:#fbbf24;--warn-bg:#2b2110;--source-exomind-fg:#5eead4;--source-exomind-bg:#113b39;--source-t3-fg:#93c5fd;--source-t3-bg:#172554}}
*{box-sizing:border-box}body{font-family:system-ui,-apple-system,"Segoe UI","Noto Sans SC",sans-serif;max-width:1120px;margin:0 auto;padding:24px 20px 64px;background:var(--bg);color:var(--text);line-height:1.5}.hero{padding:0 0 16px}h1{font-size:clamp(24px,3vw,34px);letter-spacing:-.02em;margin:0 0 4px}.hero p{color:var(--muted);margin:0}.toolbar-shell{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:8px 0}.search-row{display:flex}.search-row input,.toolbar select,.toolbar button{font:inherit;padding:8px 10px;background:var(--surface);color:var(--text);border:1px solid var(--line);border-radius:8px}.search-row input{width:100%;min-width:210px}.search-row input::placeholder{color:var(--muted);opacity:1}.toolbar{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 10px}.toolbar select,.toolbar button{cursor:pointer}.toolbar button:hover{border-color:var(--accent)}#count{color:var(--muted);font-size:13px;margin-top:7px}.coverage{margin:0 0 16px;padding:12px 14px;border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:10px;background:var(--surface)}.coverage.stale,.coverage.partial,.coverage.warning{border-left-color:var(--warn);background:var(--warn-bg)}.coverage-title{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}.coverage-title span{color:var(--muted)}.coverage-details{margin-top:7px}.coverage-flags{display:flex;gap:8px;flex-wrap:wrap;color:var(--muted);font:12px ui-monospace,SFMono-Regular,Consolas,monospace;margin:8px 0}.coverage-flags span{padding:3px 6px;border:1px solid var(--line);border-radius:5px}.coverage-source{margin-top:8px;padding:8px 10px;border:1px solid var(--line);border-radius:7px;background:var(--surface-2)}summary{cursor:pointer;list-style:none;display:flex;gap:8px;align-items:baseline}summary::-webkit-details-marker{display:none}summary::before{content:'▸';color:var(--muted);flex:0 0 auto}details[open]>summary::before{content:'▾'}.coverage-grid,.meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;margin:10px 0 0}.coverage-grid div,.meta-item{min-width:0}.coverage-grid dt,.meta-item dt{color:var(--muted);font-size:12px}.coverage-grid dd,.meta-item dd{margin:2px 0 0;overflow-wrap:anywhere}.coverage-grid code{font-size:11px;overflow-wrap:anywhere}.date-divider{scroll-margin-top:100px;margin:20px 0 8px;padding:0 2px;color:var(--muted);font-size:14px;font-weight:700}.date-divider span{font-weight:400;margin-left:6px}.record{margin:9px 0;border:1px solid var(--line);border-radius:10px;background:var(--surface);overflow:hidden}.record[hidden]{display:none}.record-head{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:10px 14px 8px}.record-ident,.record-badges{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}.source-badge,.modality-badge,.kind-badge,.ordinal{font-size:12px;padding:3px 7px;border-radius:999px;white-space:nowrap}.source-badge{font-weight:700}.source-exomind{color:var(--source-exomind-fg);background:var(--source-exomind-bg)}.source-t3{color:var(--source-t3-fg);background:var(--source-t3-bg)}.ordinal{color:var(--muted);font-family:ui-monospace,SFMono-Regular,Consolas,monospace}.record time{color:var(--muted);font-size:12px;overflow-wrap:anywhere}.record-context{max-width:30ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px}.modality-badge,.kind-badge{background:var(--surface-2);color:var(--muted);font-family:ui-monospace,SFMono-Regular,Consolas,monospace}.record-details{border-top:1px solid var(--line)}.record-details>summary{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;padding:11px 14px;color:var(--text)}.record-details>summary::before{grid-column:1;grid-row:1/3;align-self:start}.record-details>summary .summary-preview{grid-column:1;grid-row:1;padding-left:18px}.record-details>summary .summary-action{grid-column:2;grid-row:1}.record-details>summary:hover,.coverage details>summary:hover,.technical-meta>summary:hover,.raw-ref>summary:hover{background:var(--surface-2)}.summary-preview{min-width:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;color:var(--text);font-weight:500;overflow-wrap:anywhere}.summary-action{font-size:12px;color:var(--accent);white-space:nowrap}.record-details[open] .summary-action{font-size:0}.record-details[open] .summary-action::after{content:'收起';font-size:12px}.record blockquote{border-left:4px solid var(--accent);padding:13px 16px;margin:0 14px 12px;max-width:70ch;background:var(--surface-2);white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.72}.long-text,.citation-long{max-height:800px;overflow:auto}.technical-meta{margin:0 14px 14px;border-top:1px dashed var(--line);padding-top:8px}.technical-meta>summary{color:var(--muted);font-size:12px}.meta-grid{padding-bottom:4px}.meta-item{padding:7px 9px;background:var(--surface-2);border-radius:6px}.citation-block{display:block;margin:8px 0;border:1px solid var(--line);border-radius:7px;background:var(--surface)}.citation-block>summary{padding:8px 10px}.citation-label{font-weight:650;color:var(--accent)}.citation-preview{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}.citation-body{padding:10px;border-top:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere}.raw-ref{margin:8px 10px;border-top:1px dashed var(--line);padding-top:6px}.raw-ref>summary{color:var(--muted);font-size:12px}.raw-ref code{display:block;margin-top:6px;padding:7px;background:var(--surface-2);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-all;font-size:11px}.unresolved-link{color:var(--muted)}a{color:var(--accent);text-decoration:underline;text-underline-offset:2px}#no-results{margin:24px 0;padding:20px;text-align:center;border:1px dashed var(--line);border-radius:10px;color:var(--muted)}#no-results button{margin-left:8px;padding:6px 10px;background:var(--surface);color:var(--text);border:1px solid var(--line);border-radius:6px;cursor:pointer}
@media (max-width:640px){body{padding:14px 10px 44px}.toolbar-shell{padding:6px 0;max-height:72px}.search-row input{min-width:0;padding:7px 8px}.toolbar{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin:6px 0 8px}.toolbar select,.toolbar button{min-width:0;width:100%;padding:7px 5px;font-size:12px}.record-head{align-items:flex-start;flex-direction:column;gap:6px}.record-badges{width:100%}.record-context{max-width:100%}.record-details>summary{grid-template-columns:minmax(0,1fr) auto}.coverage-title{display:block}.coverage-title span{display:block;margin-top:4px}.record blockquote{margin-left:10px;margin-right:10px;padding:11px 12px}.technical-meta{margin-left:10px;margin-right:10px}.long-text,.citation-long{max-height:480px}}
</style></head><body>
<header class="hero"><h1>${title}</h1><p>覆盖窗口：${escape(localWindow(meta))}。默认先看可判断信息，逐条展开后查看完整原文；原始引用地址保留在对应的次级入口。</p></header>
${renderCoverage(meta)}
<div class="toolbar-shell"><div class="search-row"><input id="q" type="search" aria-label="&#x641C;&#x7D22;&#x539F;&#x6587;&#x3001;&#x7EBF;&#x7A0B;&#x3001;&#x5E8F;&#x53F7;&#x6216;&#x8BC1;&#x636E;" placeholder="&#x641C;&#x7D22;&#x539F;&#x6587;&#x3001;&#x7EBF;&#x7A0B;&#x3001;&#x5E8F;&#x53F7;&#x6216;&#x8BC1;&#x636E;"></div><div id="count"></div></div><div class="toolbar"><select id="source" aria-label="&#x6765;&#x6E90;"><option value="">&#x5168;&#x90E8;&#x6765;&#x6E90; (${rows.length})</option>${sourceOptions}</select><select id="mod" aria-label="&#x8F93;&#x5165;&#x6A21;&#x6001;"><option value="">&#x5168;&#x90E8;&#x6A21;&#x6001; (${rows.length})</option>${modalityOptions}</select><select id="date" aria-label="&#x65E5;&#x671F;"><option value="">&#x5168;&#x90E8;&#x65E5;&#x671F;</option>${dateOptions}</select><select id="sort" aria-label="&#x6392;&#x5E8F;"><option value="asc">&#x65F6;&#x95F4;&#x5347;&#x5E8F;</option><option value="desc">&#x65F6;&#x95F4;&#x964D;&#x5E8F;</option></select><button id="expand-short" type="button">&#x5C55;&#x5F00;&#x77ED;&#x6587;</button><button id="collapse" type="button">&#x6536;&#x8D77;&#x5168;&#x90E8;</button></div><main id="list">${records}</main><div id="no-results" hidden>没有匹配记录。<button id="clear" type="button">清空筛选</button></div>
<script>
const q=document.querySelector('#q'), source=document.querySelector('#source'), mod=document.querySelector('#mod'), date=document.querySelector('#date'), sort=document.querySelector('#sort'), count=document.querySelector('#count'), list=document.querySelector('#list'), empty=document.querySelector('#no-results'), expandShort=document.querySelector('#expand-short'), cards=[...document.querySelectorAll('.record')];
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const dateLabels={};
for(const card of cards){if(!dateLabels[card.dataset.date]){const time=card.querySelector('time');dateLabels[card.dataset.date]=card.dataset.date==='unknown'?'日期未知':(time?.textContent?.slice(0,5)||card.dataset.date);}}
function highlight(text,query){if(!query||/^#?(?:ordinal:)?\\d+$/.test(query))return escapeHtml(text);const needle=query.toLowerCase(),value=String(text??'');let result='',cursor=0,index;const lower=value.toLowerCase();while((index=lower.indexOf(needle,cursor))>=0){result+=escapeHtml(value.slice(cursor,index))+'<mark>'+escapeHtml(value.slice(index,index+needle.length))+'</mark>';cursor=index+needle.length;}return result+escapeHtml(value.slice(cursor));}
function rebuildList(){const ordered=cards.slice().sort((a,b)=>{const first=a.dataset.date.localeCompare(b.dataset.date);const dateOrder=sort.value==='desc'?-first:first;return dateOrder||((Number(a.dataset.ordinal)-Number(b.dataset.ordinal))*(sort.value==='desc'?-1:1));});const fragment=document.createDocumentFragment();let current='';for(const card of ordered){if(card.dataset.date!==current){current=card.dataset.date;const heading=document.createElement('h2');heading.className='date-divider';heading.dataset.date=current;heading.textContent=dateLabels[current]||current;const number=document.createElement('span');number.textContent='';heading.append(number);fragment.append(heading);}fragment.append(card);}list.replaceChildren(fragment);}
function isExactOrdinal(query){const match=query.match(/^#?(?:ordinal:)?(\\d+)$/);return match?match[1]:null;}
function filter(){const query=q.value.trim().toLowerCase(), exactOrdinal=isExactOrdinal(query), selectedSource=source.value, selectedMod=mod.value, selectedDate=date.value;let visible=0, shortVisible=0, longVisible=0;for(const card of cards){const searchMatch=exactOrdinal?card.dataset.ordinal===exactOrdinal:(!query||card.dataset.search.includes(query));const match=searchMatch&&(!selectedSource||card.dataset.source===selectedSource)&&(!selectedMod||card.dataset.modality===selectedMod)&&(!selectedDate||card.dataset.date===selectedDate);card.hidden=!match;if(match){visible+=1;if(card.dataset.long==='true')longVisible+=1;else shortVisible+=1;const preview=card.querySelector('[data-preview]');if(preview)preview.innerHTML=highlight(card.dataset.preview,query);}}document.querySelectorAll('.date-divider').forEach(heading=>{const dateCards=cards.filter(card=>card.dataset.date===heading.dataset.date);heading.hidden=!dateCards.some(card=>!card.hidden);const number=heading.querySelector('span');if(number)number.textContent=' · '+dateCards.filter(card=>!card.hidden).length+' 条';});count.textContent='显示 '+visible+' / '+cards.length+' 条记录'+(exactOrdinal?' · 已按序号精确匹配':'');empty.hidden=visible!==0;expandShort.textContent='展开短文（'+shortVisible+'）'+(longVisible?' · 长文 '+longVisible+' 条保持收起':'');}
q.addEventListener('input',filter);source.addEventListener('change',filter);mod.addEventListener('change',filter);date.addEventListener('change',filter);sort.addEventListener('change',()=>{rebuildList();filter();});expandShort.addEventListener('click',()=>cards.filter(card=>!card.hidden&&card.dataset.long!=='true').forEach(card=>card.querySelector('[data-record-details]').open=true));document.querySelector('#collapse').addEventListener('click',()=>cards.forEach(card=>card.querySelector('[data-record-details]').open=false));document.querySelector('#clear').addEventListener('click',()=>{q.value='';source.value='';mod.value='';date.value='';sort.value='asc';rebuildList();filter();q.focus();});rebuildList();filter();
</script></body></html>`;

fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
fs.writeFileSync(output, html, 'utf8');
console.log(JSON.stringify({ input, metadataPath, output, records: rows.length, bytes: Buffer.byteLength(html) }));
