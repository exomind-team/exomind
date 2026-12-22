import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildHumanActivityReport,
  parseDate,
  renderMarkdown,
} from '../../../scripts/human-activity.mjs';

describe('human-activity coverage gates', () => {
  it('keeps attachment-only activity and blocks current claims for a stale source', () => {
    const directory = mkdtempSync(join(tmpdir(), 'human-activity-'));
    const t3Path = join(directory, 't3.jsonl');
    const exomindPath = join(directory, 'exomind.json');

    try {
      writeFileSync(
        t3Path,
        [
          JSON.stringify({
            createdBy: 'user',
            createdAt: '2026-12-20T00:00:00.000Z',
            messageId: 't3-1',
            threadId: 'thread-1',
            text: '[Assistant quote] historical material',
          }),
          JSON.stringify({
            createdBy: 'agent',
            createdAt: '2026-12-21T00:00:00.000Z',
            messageId: 'agent-1',
            text: 'excluded',
          }),
        ].join('\n'),
        'utf8',
      );
      writeFileSync(
        exomindPath,
        JSON.stringify({
          records: [
            {
              author_kind: 'human',
              occurred_at_ms: Date.parse('2026-12-20T01:00:00.000Z'),
              event_id: 'exo-1',
              local_seq: 10,
              attachments: [{ name: 'image.png' }],
              text: '',
            },
            {
              author_kind: 'agent',
              occurred_at_ms: Date.parse('2026-12-21T01:00:00.000Z'),
              event_id: 'agent-2',
              text: 'excluded',
            },
          ],
        }),
        'utf8',
      );

      const report = buildHumanActivityReport({
        t3File: t3Path,
        exomindFile: exomindPath,
        since: parseDate('2026-12-19'),
        until: parseDate('2026-12-21', true),
      });

      expect(report.rows).toHaveLength(2);
      expect(report.rows.find(row => row.source === 't3')).toMatchObject({
        activity_kind: 'quote_or_forward',
        authorization_inferred: false,
      });
      expect(report.rows.find(row => row.source === 'exomind')).toMatchObject({
        activity_kind: 'attachment_only',
        attachment_count: 1,
      });
      expect(report.meta.coverage_status).toBe('stale');
      expect(report.meta.current_claim_allowed).toBe(false);
      expect(report.meta.complete_claim_allowed).toBe(false);

      const markdown = renderMarkdown(report.rows, report.meta);
      expect(markdown).toContain('coverage_status: stale');
      expect(markdown).toContain('current_claim_allowed: false');
      expect(markdown).toContain('activity_kind: attachment_only');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('allows current claims when every candidate source reaches the requested cutoff', () => {
    const directory = mkdtempSync(join(tmpdir(), 'human-activity-fresh-'));
    const t3Path = join(directory, 't3.jsonl');
    const exomindPath = join(directory, 'exomind.json');

    try {
      writeFileSync(
        t3Path,
        JSON.stringify({
          createdBy: 'user',
          createdAt: '2026-12-21T02:00:00.000Z',
          messageId: 't3-1',
          threadId: 'thread-1',
          text: 'fresh',
        }),
        'utf8',
      );
      writeFileSync(
        exomindPath,
        JSON.stringify({
          records: [{
            author_kind: 'human',
            occurred_at_ms: Date.parse('2026-12-21T02:00:00.000Z'),
            event_id: 'exo-1',
            text: 'fresh',
          }],
        }),
        'utf8',
      );

      const report = buildHumanActivityReport({
        t3File: t3Path,
        exomindFile: exomindPath,
        since: parseDate('2026-12-21'),
        until: parseDate('2026-12-21T02:00:00.000Z'),
      });

      expect(report.meta.coverage_status).toBe('fresh');
      expect(report.meta.current_claim_allowed).toBe(true);
      expect(report.meta.complete_claim_allowed).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
