// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaCaptureMarkdown } from './BetaCaptureMarkdown';
import { serializeBetaCitation, type BetaCitation } from './citation-markers';

const ref: BetaCitation = { kind: 'reply', profileId: 'profile-A', eventId: 'event-A', text: '原句', start: 0, end: 2, prefix: '', suffix: '' };
const reply = serializeBetaCitation(ref);
const note = serializeBetaCitation({ ...ref, kind: 'annotation', comment: '请核对单价' });
const label = () => '午间记录';

afterEach(cleanup);

describe('BetaCaptureMarkdown citations', () => {
  it('retains a single Markdown structure across inline citations', () => {
    const locate = vi.fn();
    const markdown = [
      '> [!NOTE]', '> 见 **重点 ' + note + ' 结论**', '',
      '| 列 | 价格 |', '| --- | --- |', '| 来源 | ' + reply + ' |', '',
      '[普通链接](https://example.test/guide)', '', '$x^2$',
      '', '~~~markdown', note, '~~~',
    ].join('\n');
    const { container } = render(<BetaCaptureMarkdown content={markdown} citationSourceLabel={label} onLocateCitation={locate} />);
    const card = screen.getByRole('button', { name: '批注 · 午间记录' });
    expect(card.closest('strong')?.closest('aside')).toBeTruthy();
    expect(within(card).getByText('请核对单价')).toBeTruthy();
    const other = screen.getByRole('button', { name: '回复 · 午间记录' });
    expect(other.closest('td')).toBeTruthy();
    expect(within(other).queryByText('请核对单价')).toBeNull();
    fireEvent.click(card);
    expect(locate).toHaveBeenCalledWith({ ...ref, kind: 'annotation', comment: '请核对单价' });
    expect(screen.getByRole('link', { name: '普通链接' }).getAttribute('href')).toBe('https://example.test/guide');
    expect(container.querySelector('.katex')).toBeTruthy();
    expect(container.querySelector('pre code')?.textContent).toContain(note);
  });

  it('keeps malformed and escaped citations literal', () => {
    const corrupt = note.replace('kind=annotation', 'kind=future');
    const { container } = render(<BetaCaptureMarkdown content={corrupt + '\n\n\\' + reply} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(container.textContent).toContain(corrupt);
  });

  it('moves the projection to the below target or prefix without mutating the source', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    try {
      const content = 'before ' + reply + ' between ' + note + ' after';
      const props = { content, belowTarget: target, citationSourceLabel: label };
      const { container, rerender } = render(<BetaCaptureMarkdown {...props} citationMode="below" />);
      expect(within(target).getAllByRole('button').map(b => b.getAttribute('aria-label')))
        .toEqual(['回复 · 午间记录', '批注 · 午间记录']);
      expect(container.textContent).toContain('before  between  after');
      rerender(<BetaCaptureMarkdown {...props} citationMode="compact" />);
      expect(target.childElementCount).toBe(0);
      const group = container.querySelector('[data-beta-citation-group="compact"]');
      expect(group?.previousElementSibling).toBeNull();
      fireEvent.contextMenu(screen.getByRole('button', { name: '回复 · 午间记录' }));
      const dialog = screen.getByRole('dialog', { name: '引用原文' });
      expect(within(dialog).getAllByText('原句')).toHaveLength(2);
      expect(within(dialog).getByText('请核对单价')).toBeTruthy();
    } finally {
      target.remove();
    }
  });
});
