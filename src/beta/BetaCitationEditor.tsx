import {
  forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef,
  type ClipboardEvent, type KeyboardEvent,
} from 'react';
import type { InputSendMode } from '@/lib/input-send-shortcut';
import { isComposingKey } from '@/ui/app/components/dialog-submit-shortcuts';
import { shouldSubmitOnEnter } from './input-preferences';
import { parseBetaCitationBody, type BetaCitation } from './citation-markers';
import {
  applyDraftSelection, chipRange, inspectEditor, projectDraft, readDraftSelection, type DraftSelection,
} from './citation-editor-dom';
import './beta-citation-editor.css';

export interface BetaCitationEditorHandle {
  readonly element: HTMLDivElement | null;
  focus(options?: FocusOptions): void;
  isFocused(): boolean;
  getSelection(): DraftSelection;
  setSelectionRange(start: number, end: number): void;
  insertText(text: string): boolean;
  insertAtCaret(text: string): boolean;
  previewDictation(text: string): void;
  insertCitation(marker: string): boolean;
}

interface Props {
  value: string;
  onChange: (text: string) => boolean | void;
  onEditPosition?: (text: string, caret: number) => void;
  sendMode: InputSendMode;
  onSubmit: () => void;
  onEscape?: () => void;
  onPaste?: (event: ClipboardEvent<HTMLDivElement>) => void;
  onFocus?: () => void;
  onResumeWriting?: () => void;
  onBlur?: () => void;
  disabled?: boolean;
  sourceLabel?: (citation: BetaCitation) => string | undefined;
  ariaLabel?: string;
}

interface Edit { text: string; selection: DraftSelection }
function caret(pos: number): DraftSelection { return { start: pos, end: pos }; }

function remember(stack: Edit[], entry: Edit) {
  stack.push(entry);
  if (stack.length > 64) stack.shift();
}

/** The controller owns the string; this component owns only the active
 * selection and a bounded editing history for this mounted profile. */
export const BetaCitationEditor = forwardRef<BetaCitationEditorHandle, Props>(function BetaCitationEditor(props, ref) {
  const root = useRef<HTMLDivElement>(null);
  const model = useRef(props.value);
  const preview = useRef<{ anchor: DraftSelection; node: HTMLElement } | null>(null);
  const lastSelection = useRef<DraftSelection>(caret(props.value.length));
  const history = useRef<{ undo: Edit[]; redo: Edit[] }>({ undo: [], redo: [] });
  const composition = useRef<Edit | null>(null);
  const compositionEndTime = useRef(-Infinity);
  const beforeInputSelection = useRef<DraftSelection | null>(null);
  const latest = useRef(props);
  latest.current = props;

  function selection(): DraftSelection {
    if (preview.current) return preview.current.anchor;
    // Reprojecting a blurred editor can collapse a live browser range to zero.
    // Only a focused editor can supersede the selection saved at blur.
    const el = root.current;
    if (!el || el.ownerDocument.activeElement !== el) return lastSelection.current;
    return readDraftSelection(el) ?? lastSelection.current;
  }

  function select(next: DraftSelection) {
    lastSelection.current = next;
    if (root.current) applyDraftSelection(root.current, next);
  }

  function focus(options?: FocusOptions) {
    const el = root.current;
    if (!el || latest.current.disabled) return;
    const saved = selection();
    el.focus(options);
    select(saved);
  }

  function project(text: string, next: DraftSelection, forceSelection: boolean) {
    const el = root.current;
    if (!el) return;
    const active = el.ownerDocument.activeElement === el;
    const changed = projectDraft(el, text, latest.current.sourceLabel);
    if ((active && changed) || forceSelection) select(next);
    else lastSelection.current = next;
    el.dataset.empty = String(text.length === 0);
  }

  function publish(text: string): boolean {
    try { return latest.current.onChange(text) !== false; }
    catch { return false; }
  }

  function restoreControlledValue() {
    composition.current = null;
    model.current = latest.current.value;
    project(model.current, lastSelection.current, false);
  }

  function apply(text: string, next: DraftSelection, forceSelection: boolean): boolean {
    const changed = model.current !== text;
    model.current = text;
    if (changed && !publish(text)) {
      restoreControlledValue();
      return false;
    }
    project(text, next, forceSelection);
    if (changed) latest.current.onEditPosition?.(text, next.start);
    return true;
  }

  function replace(text: string, range = selection()) {
    const el = root.current;
    if (!el || latest.current.disabled || composition.current || preview.current) return false;
    const before = model.current;
    const start = Math.min(range.start, before.length);
    const end = Math.min(range.end, before.length);
    const after = before.slice(0, start) + text + before.slice(end);
    el.focus({ preventScroll: true });
    if (!apply(after, caret(start + text.length), true)) return false;
    if (after !== before) {
      remember(history.current.undo, { text: before, selection: range });
      history.current.redo = [];
    }
    return true;
  }

  function travel(direction: 'undo' | 'redo') {
    if (latest.current.disabled || composition.current) return;
    const stack = history.current[direction];
    const entry = stack[stack.length - 1];
    if (!entry) return;
    const opposite = direction === 'undo' ? 'redo' : 'undo';
    const previous = { text: model.current, selection: selection() };
    if (apply(entry.text, entry.selection, true)) {
      stack.pop();
      remember(history.current[opposite], previous);
    }
  }

  function nativeInput() {
    const el = root.current;
    if (!el || latest.current.disabled) return;
    const inspected = inspectEditor(el);
    const text = inspected.text;
    const next = preview.current?.anchor ?? readDraftSelection(el, inspected) ?? lastSelection.current;
    const changed = text !== model.current;
    if (composition.current) {
      // Keep pre-send cancellation and draft persistence live while the IME
      // owns the DOM. Avoid replacing its marked text or its native selection.
      lastSelection.current = next;
      if (changed) {
        model.current = text;
        if (!publish(text)) restoreControlledValue();
      }
    } else {
      const previous = { text: model.current, selection: beforeInputSelection.current ?? lastSelection.current };
      if (apply(text, next, false) && changed) {
        remember(history.current.undo, previous);
        history.current.redo = [];
      }
    }
    beforeInputSelection.current = null;
  }

  useImperativeHandle(ref, () => ({
    get element() { return root.current; },
    focus,
    isFocused: () => !!root.current && root.current.ownerDocument.activeElement === root.current,
    getSelection: selection,
    setSelectionRange: (start, end) => select({ start, end }),
    insertText: replace,
    insertAtCaret: text => replace(text, caret(selection().start)),
    previewDictation(text) {
      const el = root.current;
      if (!el || composition.current) return;
      if (!text) {
        const saved = preview.current;
        if (!saved) return;
        preview.current = null;
        saved.node.remove();
        el.contentEditable = String(!latest.current.disabled);
        project(model.current, saved.anchor, false);
        if (el.ownerDocument.activeElement === el) select(saved.anchor);
        return;
      }
      if (!preview.current) {
        const anchor = selection();
        const [node, offset] = inspectEditor(el).point(anchor.start, false);
        const range = el.ownerDocument.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        const partial = el.ownerDocument.createElement('span');
        partial.className = 'text-brand-accent underline decoration-dotted';
        partial.dataset.dictationPreview = '';
        preview.current = { anchor, node: partial };
        range.insertNode(partial);
        el.contentEditable = 'false';
        el.dataset.empty = 'false';
      }
      preview.current.node.textContent = text;
      el.scrollTop = el.scrollHeight;
    },
    insertCitation(marker) {
      const { start } = selection();
      const draft = model.current.slice(0, start) + marker + model.current.slice(start);
      if (!parseBetaCitationBody(draft).some(part => part.type === 'citation' && part.start === start && part.raw === marker)) return false;
      return replace(marker, caret(start));
    },
  }));

  useLayoutEffect(() => {
    const external = model.current !== props.value;
    if (preview.current && !external) return;
    if (preview.current && external) {
      preview.current = null;
      if (root.current) root.current.contentEditable = String(!props.disabled);
    }
    // Replacement by the controller (profile restore, send, pre-send restore,
    // etc.) starts a new undo lineage, so undo cannot resurrect a sent draft.
    if (external) {
      history.current = { undo: [], redo: [] };
      composition.current = null;
      model.current = props.value;
    }
    if (composition.current) return;
    const current = external ? caret(props.value.length) : selection();
    project(props.value, current, false);
  });

  useEffect(() => {
    const el = root.current!;
    const doc = el.ownerDocument;
    const track = () => { lastSelection.current = selection(); };
    // React's synthetic beforeinput is keypress-based in some WebViews. Use
    // native inputType for mobile line breaks, IME and system undo/redo.
    function beforeInput(event: InputEvent) {
      if (latest.current.disabled || preview.current) { event.preventDefault(); return; }
      if (event.isComposing || composition.current) return;
      beforeInputSelection.current = selection();
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        event.preventDefault();
        travel(event.inputType === 'historyUndo' ? 'undo' : 'redo');
      } else if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') {
        event.preventDefault();
        // Some virtual keyboards deliver the conversion-confirming Enter as a
        // trailing beforeinput after firing compositionend. A later hardware
        // keydown is handled independently and does not use this guard.
        if (performance.now() - compositionEndTime.current < 40) return;
        if (event.inputType === 'insertParagraph' && latest.current.sendMode === 'enter-send') latest.current.onSubmit();
        else replace('\n');
      } else if (event.inputType.startsWith('format') || event.inputType === 'insertHTML') {
        event.preventDefault();
      }
    }
    doc.addEventListener('selectionchange', track);
    el.addEventListener('beforeinput', beforeInput);
    return () => {
      doc.removeEventListener('selectionchange', track);
      el.removeEventListener('beforeinput', beforeInput);
    };
  }, []);

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (preview.current) { event.preventDefault(); return; }
    if (event.target !== root.current || props.disabled || isComposingKey(event.nativeEvent) || composition.current) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (event.key === 'Escape') { props.onEscape?.(); return; }
    if (mod && !event.altKey && (key === 'z' || key === 'y')) {
      event.preventDefault();
      travel(key === 'y' || event.shiftKey ? 'redo' : 'undo');
      return;
    }
    if (mod && !event.altKey && ['b', 'i', 'u'].includes(key)) { event.preventDefault(); return; }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (shouldSubmitOnEnter(props.sendMode, event)) {
        if (!event.repeat) props.onSubmit();
      } else replace('\n');
      return;
    }
    if (!['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight'].includes(event.key) || mod || event.altKey || event.shiftKey) return;
    const range = selection();
    if (range.start !== range.end) return;
    const backwards = event.key === 'Backspace' || event.key === 'ArrowLeft';
    const part = parseBetaCitationBody(model.current).find(segment => segment.type === 'citation'
      && (backwards ? segment.end === range.start : segment.start === range.end));
    if (!part) return;
    event.preventDefault();
    if (event.key === 'Backspace' || event.key === 'Delete') replace('', { start: part.start, end: part.end });
    else select(caret(backwards ? part.start : part.end));
  }

  function copy(event: ClipboardEvent<HTMLDivElement>, cut: boolean) {
    const range = selection();
    if (range.start === range.end) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', model.current.slice(range.start, range.end));
    if (cut) replace('', range);
  }

  return <div ref={root} className="beta-citation-editor" role="textbox" aria-label={props.ariaLabel ?? '记录当下'}
    data-testid="new-now-input-textarea" data-beta-citation-editor="" aria-multiline="true" aria-disabled={!!props.disabled}
    aria-placeholder="记录此刻…" data-placeholder="记录此刻…" data-empty={props.value.length === 0}
    contentEditable={!props.disabled} suppressContentEditableWarning tabIndex={props.disabled ? -1 : 0}
    onFocus={props.onFocus} onBlur={event => {
      lastSelection.current = preview.current?.anchor ?? readDraftSelection(event.currentTarget) ?? lastSelection.current;
      props.onBlur?.();
    }}
    onInput={nativeInput} onKeyDown={keyDown}
    onCompositionStart={() => { composition.current = { text: model.current, selection: selection() }; }}
    onCompositionEnd={() => {
      const previous = composition.current;
      const el = root.current;
      if (!previous || !el) return;
      compositionEndTime.current = performance.now();
      const text = inspectEditor(el).text;
      const next = selection();
      composition.current = null;
      const publishedDuringComposition = model.current === text;
      if (apply(text, next, false) && previous.text !== text) {
        if (publishedDuringComposition) latest.current.onEditPosition?.(text, next.start);
        remember(history.current.undo, previous); history.current.redo = [];
      }
    }}
    onPaste={event => {
      if (props.disabled) { event.preventDefault(); return; }
      props.onPaste?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      const plain = event.clipboardData.getData('text/plain');
      if (plain) replace(plain);
    }}
    onCopy={event => copy(event, false)} onCut={event => copy(event, true)}
    onDrop={event => {
      // File drops bubble to the existing attachment handler. Rich HTML drops
      // must never insert arbitrary markup into the live contenteditable.
      event.preventDefault();
      if (event.dataTransfer.files.length) return;
      const plain = event.dataTransfer.getData('text/plain');
      if (plain) replace(plain);
    }}
    onMouseDown={event => {
      if (event.target instanceof Element && event.target.closest('[data-remove-citation]')) event.preventDefault();
    }}
    onClick={event => {
      if (!(event.target instanceof Element)) return;
      if (!event.target.closest('[data-remove-citation]')) {
        if (event.target === event.currentTarget && selection().start === selection().end) props.onResumeWriting?.();
        return;
      }
      const range = chipRange(event.currentTarget, event.target);
      if (range) replace('', range);
    }} />;
});
