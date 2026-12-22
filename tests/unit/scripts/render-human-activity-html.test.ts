import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const renderer = resolve(dirname(fileURLToPath(import.meta.url)), '../../../scripts/render-human-activity-html.mjs');

describe('human-activity HTML hierarchy', () => {
  it('keeps records flat and leaves full text available behind per-record disclosure', () => {
    const directory = mkdtempSync(join(tmpdir(), 'human-activity-html-'));
    const markdown = join(directory, 'activity.md');
    const output = join(directory, 'activity.html');

    try {
      writeFileSync(markdown, [
        '# 人类活动审阅稿',
        '',
        '### 1. t3 · 2026-12-21T00:00:00.000Z · t3:one',
        '- input_modality: typed_marker',
        '- activity_kind: human_activity',
        '',
        '> [原始引用](t3-citation://v1/example?text=%E5%BC%95%E7%94%A8%E5%86%85%E5%AE%B9)',
        '> https://example.com/reference',
        '',
        '### 2. exomind · 2026-12-21T01:00:00.000Z · exomind:two',
        '- input_modality: unknown',
        '- activity_kind: attachment_only',
        '',
        '> 第二条完整原文',
        '',
      ].join('\n'), 'utf8');

      execFileSync(process.execPath, [renderer, markdown, output], { stdio: 'pipe' });
      const html = readFileSync(output, 'utf8');
      const openingArticles = html.match(/<article class="record"/g) ?? [];
      const closingArticles = html.match(/<\/article>/g) ?? [];
      const recordDetails = html.match(/<details class="record-details"/g) ?? [];
      let articleDepth = 0;
      let nestedArticle = false;
      for (const token of html.match(/<article class="record"|<\/article>/g) ?? []) {
        if (token.startsWith('<article')) {
          if (articleDepth > 0) nestedArticle = true;
          articleDepth += 1;
        } else {
          articleDepth -= 1;
        }
      }

      expect(openingArticles).toHaveLength(2);
      expect(closingArticles).toHaveLength(2);
      expect(recordDetails).toHaveLength(2);
      expect(articleDepth).toBe(0);
      expect(nestedArticle).toBe(false);
      expect(html).not.toContain('<details class="record-details" open>');
      expect(html).toContain('citation-block');
      expect(html).toContain('raw-ref');
      expect(html).toContain('href="https://example.com/reference"');
      expect(html).toContain('引用内容');
      expect(html).toContain('展开短文');
      expect(html).not.toMatch(/<span class="summary-preview"[^>]*>[^<]*t3-citation/);
      expect(html).toContain('第二条完整原文');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
