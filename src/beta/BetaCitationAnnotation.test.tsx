// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaCitationAnnotation } from './BetaCitationAnnotation';
import { BetaMessageActions } from './BetaMessageActions';
import { citationFromSource, currentCitationSelection, selectionOffsets } from './citation-selection';
import { parseBetaCitationMarker, serializeBetaCitation } from './citation-markers';

afterEach(cleanup);
const source = {
  profileId: '00000000-0000-4000-8000-000000000001', eventId: '00000000-0000-4000-8000-000000000002',
  body: '🙂重复，重复',
};

describe('message selection and pending annotations', () => {
  it('uses the selected occurrence and actual UTF-16 source offsets', () => {
    const { container } = render(<p data-citation-source={source.eventId}>{source.body}</p>);
    const range = document.createRange();
    const text = container.querySelector('p')!.firstChild!;
    range.setStart(text, 5); range.setEnd(text, 7);
    const selection = window.getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    const captured = currentCitationSelection(container)!;
    expect(captured.text).toBe('重复');
    const offsets = selectionOffsets(source.body, captured)!;
    expect(offsets).toEqual([5, 7]);
    expect(parseBetaCitationMarker(serializeBetaCitation(citationFromSource(source, ...offsets, '第二处'))))
      .toMatchObject({ kind: 'annotation', text: '重复', comment: '第二处', prefix: '🙂重复，' });
    selection.removeAllRanges();
  });

  it('requires a source selection when Markdown cannot identify a unique occurrence', () => {
    expect(selectionOffsets('**相同** **相同**', { eventId: source.eventId, text: '相同', before: '', after: '' })).toBeNull();
    const insert = vi.fn(() => true);
    render(<BetaCitationAnnotation target={{ source, offsets: null, selectedText: '重复' }} onClose={() => {}} onInsert={insert}/>);
    fireEvent.change(screen.getByLabelText('批注文字'), { target: { value: '只要片段' } });
    const save = screen.getByRole('button', { name: '加入待发送' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const original = screen.getByDisplayValue(source.body) as HTMLTextAreaElement;
    original.focus(); original.setSelectionRange(5, 7); fireEvent.select(original);
    fireEvent.click(save);
    expect(insert).toHaveBeenCalledWith([5, 7], '只要片段');
  });

  it('offers reply, annotation and old quote as independent message actions', () => {
    const reply = vi.fn(), annotate = vi.fn(), quote = vi.fn();
    render(<BetaMessageActions {...source} content={source.body} align="start" expanded
      onReply={reply} onQuote={quote} onAnnotate={annotate} hasSelection/>);
    fireEvent.click(screen.getByRole('button', { name: '回复' }));
    fireEvent.click(screen.getByRole('button', { name: '批注选中文本' }));
    fireEvent.click(screen.getByRole('button', { name: '引用消息' }));
    expect(reply).toHaveBeenCalledTimes(1); expect(annotate).toHaveBeenCalledTimes(1);
    expect(quote).toHaveBeenCalledWith(expect.objectContaining({ text: source.body, eventId: source.eventId }));
    const whole = citationFromSource(source, 0, source.body.length);
    expect(whole.text).toBe(source.body); expect(whole).not.toHaveProperty('comment');
  });

  it('keeps the modal and its text on a rejected insert, and accepts once on retry', () => {
    const close = vi.fn(), insert = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<BetaCitationAnnotation target={{ source, offsets: [5,7] }} onClose={close} onInsert={insert}/>);
    const input = screen.getByLabelText('批注文字');
    fireEvent.change(input, { target: { value: '第二处' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(insert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '加入待发送' }));
    expect(close).not.toHaveBeenCalled(); expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(insert).toHaveBeenLastCalledWith([5,7], '第二处');
    expect(close).toHaveBeenCalledTimes(1);
  });
});

