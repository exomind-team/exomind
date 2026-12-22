# human-activity

`human-activity.mjs` produces a source-preserving derived report from two
independent human-origin candidate sources.

- T3Code records where `createdBy=user`
- ExoMind records where `author_kind=human`

The script keeps complete text, source IDs, timestamps, thread IDs, creation
metadata, attachments, input-modality evidence, activity kind and possible
cross-source duplicates. Attachment-only and empty-text human records stay in
the result. The report never infers authorization, creates task cards,
dispatches agents or changes source records.

## Freshness and coverage

Every output includes a coverage section with the source snapshot hash, file
modification time, maximum source event time, requested time range, record
counts, parse errors and any missing range.

`coverage_status` can be `fresh`, `stale`, `partial`, `missing` or `unknown`.
Only `fresh` allows `current_claim_allowed=true` and
`complete_claim_allowed=true`. A stale report remains useful as a historical
slice and must be described as stale.

Use `--require-current` when the caller must stop instead of accepting a stale
slice. The script writes requested outputs first and exits with status `2`
when the current-coverage gate fails.

## Usage

```powershell
node scripts/human-activity.mjs `
  --since 2026-12-19 `
  --until 2026-12-22 `
  --out G:/ai_manage/output/human-activity.jsonl `
  --markdown G:/ai_manage/output/human-activity.md `
  --meta G:/ai_manage/output/human-activity.meta.json
```

For a hard freshness requirement:

```powershell
node scripts/human-activity.mjs `
  --since 2026-12-19 `
  --until 2026-12-22 `
  --require-current
```

## HTML evidence view

`render-human-activity-html.mjs` creates a human-facing evidence view for
on-demand trace-back. It is intentionally not a task dashboard and does not
ask the user to read every record.

- The default view keeps one flat card per record and folds the full text.
- Citation bodies are decoded for reading, while the original URI remains in a
  secondary disclosure.
- Source, time, modality, date, exact sequence search and coverage proof stay
  available for a disputed conclusion.
- A human activity record still does not become intent, authorization, a task,
  or a next action by itself. The main report must first relate evidence to a
  workstream, current state and an actionable entry point.
