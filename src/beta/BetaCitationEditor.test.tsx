// @vitest-environment jsdom
import { createRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaCitationEditor, type BetaCitationEditorHandle } from './BetaCitationEditor';
import { inspectEditor } from './citation-editor-dom';
import { serializeBetaCitation, type BetaCitation } from './citation-markers';

afterEach(cleanup);

const annotation: BetaCitation = {
  kind: 'annotation', profileId: 'P', eventId: 'E', text: '当下', start: 3, end: 5,
  prefix: '', suffix: '', comment: '再看一次',
};
const marker = serializeBetaCitation(annotation);

function setup(initial = '', mode: 'enter-send' | 'ctrl-enter-send' = 'enter-send') {
  const ref = createRef<BetaCitationEditorHandle>();
  const submit = vi.fn();
  const escape = vi.fn();
  function Example() {
    const [value, setValue] = useState(initial);
    return <>
      <BetaCitationEditor ref={ref} value={value} onChange={setValue} sendMode={mode}
        onSubmit={submit} onEscape={escape} sourceLabel={() => '我的设备 · 10:22'}/>
      <output data-testid="stored">{value}</output>
      <button type="button" onClick={() => setValue('')}>已发送，清空草稿</button>
    </>;
  }
  render(<Example/>);
  const el = screen.getByRole('textbox') as HTMLDivElement;
  const text = () => screen.getByTestId('stored').textContent;
  function insert(value: string) { act(() => ref.current!.insertText(value)); }
  function place(start: number, end = start) {
    act(() => { ref.current!.focus(); ref.current!.setSelectionRange(start, end); });
  }
  function key(key: string, extra: KeyboardEventInit = {}) { fireEvent.keyDown(el, { key, ...extra }); }
  return { ref, el, text, insert, place, key, submit, escape };
}

it('keeps dictation previews transient, replaces hypotheses and undoes the final insertion once', () => {
  const editor = setup('前后');
  editor.place(1);
  act(() => editor.ref.current!.previewDictation('临时'));
  act(() => editor.ref.current!.previewDictation('初稿'));
  expect(editor.el.textContent).toBe('前初稿后');
  expect(editor.text()).toBe('前后');
  editor.key('Enter');
  expect(editor.submit).not.toHaveBeenCalled();
  act(() => editor.ref.current!.previewDictation(''));
  expect(editor.el.textContent).toBe('前后');
  act(() => { editor.ref.current!.insertAtCaret('文字'); });
  expect(editor.text()).toBe('前文字后');
  editor.key('z', { ctrlKey: true });
  expect(editor.text()).toBe('前后');
});

it('keeps the dictation anchor when the finish button owns focus and the preview DOM is replaced', () => {
  const editor = setup('前后');
  editor.place(1);
  const button = screen.getByRole('button', { name: '已发送，清空草稿' });
  act(() => button.focus());
  // Chromium retains a live editor range even when a toolbar button has focus.
  document.getSelection()!.collapse(editor.el.firstChild!, 1);
  act(() => editor.ref.current!.previewDictation('临时'));
  expect(editor.el.textContent).toBe('前临时后');
  expect(editor.text()).toBe('前后');
  act(() => editor.ref.current!.previewDictation(''));
  expect(button).toHaveFocus();
  fireEvent(document, new Event('selectionchange'));
  act(() => { editor.ref.current!.insertAtCaret('文字'); });
  expect(editor.text()).toBe('前文字后');
  editor.key('z', { ctrlKey: true });
  expect(editor.text()).toBe('前后');
  expect(editor.ref.current!.getSelection()).toEqual({ start: 1, end: 1 });
  editor.key('z', { ctrlKey: true, shiftKey: true });
  expect(editor.text()).toBe('前文字后');
  expect(editor.submit).not.toHaveBeenCalled();
});

describe('BetaCitationEditor', () => {
  it('preserves a long multiline paste through IME completion and a single undo', () => {
    const editor = setup('前后');
    editor.place(1);
    const paragraph = '今天的记录🙂，保留标点和换行。\n'.repeat(1200);
    fireEvent.paste(editor.el, { clipboardData: { getData: () => paragraph } });
    const pasted = `前${paragraph}后`;
    expect(editor.text()).toBe(pasted);
    expect(editor.el).toHaveFocus();
    fireEvent.compositionStart(editor.el);
    const node = editor.el.firstChild as Text;
    node.insertData(1 + paragraph.length, '晚饭');
    editor.place(3 + paragraph.length);
    fireEvent.input(editor.el, { isComposing: true });
    fireEvent.compositionEnd(editor.el);
    expect(editor.text()).toBe(`前${paragraph}晚饭后`);
    expect(editor.el.firstChild).toBe(node);
    editor.key('z', { ctrlKey: true });
    expect(editor.text()).toBe(pasted);
    editor.key('z', { ctrlKey: true });
    expect(editor.text()).toBe('前后');
  });

  it('reports the final IME edit position once even without an intermediate input', () => {
    const onEditPosition = vi.fn();
    render(<BetaCitationEditor value="" onChange={() => {}} onEditPosition={onEditPosition}
      sendMode="enter-send" onSubmit={vi.fn()}/>);
    const editor = screen.getByRole('textbox');
    editor.focus();
    fireEvent.compositionStart(editor);
    editor.prepend('吃饭');
    fireEvent.compositionEnd(editor);
    expect(onEditPosition).toHaveBeenCalledTimes(1);
  });

  it('keeps code literal and refuses a citation that would become a raw URI', () => {
    const editor = setup('`字面量`');
    editor.place(2);
    expect(editor.ref.current!.insertCitation(marker)).toBe(false);
    expect(editor.text()).toBe('`字面量`');
    editor.place(5);
    act(() => { expect(editor.ref.current!.insertCitation(marker)).toBe(true); });
    expect(editor.text()).toBe('`字面量`' + marker);
  });

  it('does not resubmit or insert a newline on keyboard repeat of the send gesture', () => {
    const editor = setup('待发送');
    editor.key('Enter', { repeat: true });
    expect(editor.submit).not.toHaveBeenCalled();
    expect(editor.text()).toBe('待发送');
    editor.key('Enter');
    expect(editor.submit).toHaveBeenCalledOnce();
  });

  it('reports a rejected edit and restores the controlled body after a native input or a throwing writer', () => {
    const ref = createRef<BetaCitationEditorHandle>();
    const rejected = vi.fn(() => false);
    const editor = (onChange: (text: string) => boolean | void, disabled = false) =>
      <BetaCitationEditor ref={ref} value="既有草稿" sendMode="enter-send" onSubmit={vi.fn()}
        onChange={onChange} disabled={disabled}/>;
    const view = render(editor(rejected));
    const el = screen.getByRole('textbox') as HTMLDivElement;
    act(() => { expect(ref.current!.insertText(marker)).toBe(false); });
    expect(inspectEditor(el).text).toBe('既有草稿');
    (el.firstChild as Text).appendData('临时');
    fireEvent.input(el, { inputType: 'insertText' });
    expect(inspectEditor(el).text).toBe('既有草稿');
    view.rerender(editor(() => { throw new Error('writer rejected'); }));
    act(() => { expect(ref.current!.insertText(marker)).toBe(false); });
    expect(inspectEditor(el).text).toBe('既有草稿');
    rejected.mockClear();
    view.rerender(editor(rejected, true));
    expect(ref.current!.insertText(marker)).toBe(false);
    expect(rejected).not.toHaveBeenCalled();
  });

  it('returns false while composing and for a stale unmounted handle', () => {
    const h = setup();
    fireEvent.compositionStart(h.el);
    expect(h.ref.current!.insertText(marker)).toBe(false);
    fireEvent.compositionEnd(h.el);
    act(() => { expect(h.ref.current!.insertText(marker)).toBe(true); });
    const handle = h.ref.current!;
    cleanup();
    expect(handle.insertText('另一条')).toBe(false);
  });

  it('inserts a chip at the saved UTF-16 selection and resumes ordinary typing after it', () => {
    const h = setup('甲😀乙');
    h.place(3);
    act(() => screen.getByText('已发送，清空草稿').focus());
    h.insert(marker);
    expect(h.text()).toBe('甲😀' + marker + '乙');
    expect(h.el.textContent).toContain('我的设备');
    expect(h.text()).not.toContain('移除批注');
    expect(h.el.dataset.empty).toBe('false');
    expect(inspectEditor(h.el).text).toBe(h.text());
    expect(h.ref.current!.getSelection()).toEqual({ start: 3 + marker.length, end: 3 + marker.length });
    h.insert('后续');
    expect(h.text()).toBe('甲😀' + marker + '后续乙');
    expect(h.submit).not.toHaveBeenCalled();
  });

  it('removes only the second occurrence and can undo and redo it', () => {
    const h = setup(marker + '-' + marker + '尾');
    const buttons = screen.getAllByRole('button', { name: /移除批注/ });
    fireEvent.click(buttons[1]);
    expect(h.text()).toBe(marker + '-尾');
    h.key('z', { ctrlKey: true });
    expect(h.text()).toBe(marker + '-' + marker + '尾');
    h.key('z', { metaKey: true, shiftKey: true });
    expect(h.text()).toBe(marker + '-尾');
  });

  it('steps over chips and removes them atomically with the keyboard', () => {
    const h = setup('A' + marker + 'B');
    h.place(1);
    h.key('ArrowRight');
    expect(h.ref.current!.getSelection().start).toBe(1 + marker.length);
    h.key('ArrowLeft');
    expect(h.ref.current!.getSelection().start).toBe(1);
    h.key('Delete');
    expect(h.text()).toBe('AB');
    h.insert(marker);
    h.key('Backspace');
    expect(h.text()).toBe('AB');
  });

  it('accepts only text/plain from rich paste and puts marker strings on the clipboard', () => {
    const h = setup();
    h.place(0);
    fireEvent.paste(h.el, { clipboardData: {
      getData: (kind: string) => kind === 'text/plain' ? marker + '\n纯文本' : '<b>格式文字</b>',
    } });
    expect(h.text()).toBe(marker + '\n纯文本');
    expect(h.el.querySelector('b')).toBeNull();
    h.place(0, marker.length);
    const setData = vi.fn();
    fireEvent.cut(h.el, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', marker);
    expect(h.text()).toBe('\n纯文本');
  });

  it('uses the existing Enter preference and never submits a composing Enter', () => {
    const h = setup('a');
    h.place(1);
    h.key('Enter', { shiftKey: true });
    h.key('Enter', { ctrlKey: true });
    expect(h.text()).toBe('a\n\n');
    fireEvent.compositionStart(h.el);
    h.key('Enter');
    fireEvent.compositionEnd(h.el);
    h.key('Enter', { keyCode: 229 });
    expect(h.submit).not.toHaveBeenCalled();
    h.key('Enter');
    expect(h.submit).toHaveBeenCalledTimes(1);
    h.key('Escape');
    expect(h.escape).toHaveBeenCalledTimes(1);
  });

  it('publishes native composition input without replacing the marked text node', () => {
    const h = setup('a');
    h.place(1);
    const composingNode = h.el.firstChild as Text;
    fireEvent.compositionStart(h.el);
    composingNode.appendData('中');
    fireEvent.input(h.el, { inputType: 'insertCompositionText', isComposing: true });
    expect(h.text()).toBe('a中');
    expect(h.el.firstChild).toBe(composingNode);
    fireEvent.compositionEnd(h.el);
    h.key('z', { metaKey: true });
    expect(h.text()).toBe('a');
    expect(h.submit).not.toHaveBeenCalled();
  });

  it('supports Ctrl/Cmd send, Shift+Enter newline and a fresh undo history after external clear', () => {
    const h = setup('x', 'ctrl-enter-send');
    h.place(1);
    h.key('Enter');
    h.key('Enter', { ctrlKey: true, shiftKey: true });
    h.key('Enter', { metaKey: true });
    h.key('Enter', { ctrlKey: true });
    expect(h.text()).toBe('x\n\n');
    expect(h.submit).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByText('已发送，清空草稿'));
    h.key('z', { ctrlKey: true });
    expect(h.text()).toBe('');
    expect(h.el.dataset.empty).toBe('true');
  });

  it('reprojects a stored draft without modifying raw marker characters', () => {
    const raw = marker.replace(/^\[[^\]]+\]/u, '[回复]');
    const body = '前\r\n' + raw + '后';
    const h = setup(body);
    expect(inspectEditor(h.el).text).toBe(body);
    expect(screen.getByRole('button', { name: /移除批注/ })).toBeTruthy();
    h.place(body.length);
    h.insert('!');
    expect(h.text()).toBe(body + '!');
  });
});
