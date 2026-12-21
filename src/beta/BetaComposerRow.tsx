import { useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { pasteCommands, pasteShortcut, type PasteCommand } from './composer-commands';
import { ArrowUp, Camera, ClipboardPaste, Images, Mic, Paperclip, Plus, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { canRequestCameraCapture, useBetaComposerShortcut } from './preferences';

/** The Beta-specific body editor shares the existing controller and attachment controls. */
export function BetaComposerRow({ editor, voiceControl, beforeControls, inputStatus, onSend, onPasteClick,
  onAttachmentClick, onImages, onDictate, dictating = false, pasteFeedback, sendLabel, sendDisabled, hasContent, tags, showTags, variant = 'default' }: {
  tags: ReactNode; showTags: boolean; editor: ReactNode; voiceControl: ReactNode; beforeControls: ReactNode; inputStatus: ReactNode;
  onSend: () => void; onPasteClick: (command: PasteCommand) => void; onAttachmentClick?: () => void;
  onImages?: (images: File[]) => void;
  onDictate?: () => void;
  dictating?: boolean;
  pasteFeedback: 'idle' | 'success' | 'error'; sendLabel: string; sendDisabled: boolean; hasContent: boolean;
  variant?: 'default' | 'journal';
}) {
  const [focused, setFocused] = useState(false);
  const [tools, setTools] = useState(false);
  const toolPanelId = useId();
  const toolTrigger = useRef<HTMLButtonElement>(null);
  const [pasteOptions, setPasteOptions] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  function cancelHold() {
    if (hold.current !== null) clearTimeout(hold.current);
    hold.current = null;
  }
  useEffect(() => cancelHold, []);
  function openPasteOptions() {
    cancelHold();
    held.current = true;
    setTools(false);
    setPasteOptions(true);
  }
  function runPaste(command: PasteCommand) {
    setPasteOptions(false);
    onPasteClick(command);
  }
  const camera = useRef<HTMLInputElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const [imageError, setImageError] = useState('');
  const shortcut = useBetaComposerShortcut();
  const showCamera = onImages && canRequestCameraCapture();
  const expanded = focused || hasContent || !sendDisabled;
  const journal = variant === 'journal';
  function selectImages(event: ChangeEvent<HTMLInputElement>) {
    const images = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!images.length || !onImages) return;
    if (images.some(image => !image.size || !image.type.startsWith('image/'))) {
      setImageError('未加入图片。请重新选择非空图片，其他文件可用「附件」添加。');
      return;
    }
    setImageError('');
    setTools(false);
    onImages(images);
  }
  const actions = [
    ...(showCamera ? [{ key: 'camera', label: '拍照', icon: Camera, run: () => camera.current?.click() }] : []),
    ...(onImages ? [{ key: 'album', label: '相册', icon: Images, run: () => album.current?.click() }] : []),
    ...(onAttachmentClick ? [{ key: 'file', label: '附件', icon: Paperclip, run: onAttachmentClick }] : []),
    { key: 'paste', label: '剪贴板', icon: ClipboardPaste, run: () => runPaste('plain') },
  ];
  const pinned = actions.find(action => action.key === shortcut);
  return <section data-testid="new-now-input-row" aria-label="记录输入区"
    className={journal ? 'beta-now-composer' : 'shrink-0 max-h-[65dvh] overflow-y-auto border-t border-border-page bg-background px-3 py-2'}
    onFocus={event => { if (event.target.getAttribute('role') === 'textbox') setFocused(true); }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    }} onKeyDown={event => {
      const command = pasteShortcut(event.nativeEvent);
      if (command && !dictating && !event.defaultPrevented && !event.getModifierState('AltGraph') && (event.target as HTMLElement).closest('[role="textbox"]')) {
        event.preventDefault();
        if (!event.repeat) runPaste(command);
      }
      if (event.key === 'Escape' && (tools || pasteOptions)) {
        event.preventDefault();
        event.stopPropagation();
        setTools(false);
        setPasteOptions(false);
        toolTrigger.current?.focus({ preventScroll: true });
      }
    }}>
    {beforeControls}
    {showCamera && <input type="file" ref={camera} hidden aria-label="拍摄照片" accept="image/*" capture="environment" onChange={selectImages} />}
    {onImages && <input type="file" ref={album} hidden aria-label="从相册选择图片" accept="image/*" multiple onChange={selectImages} />}
    <div className={journal ? 'beta-now-composer-row' : 'flex items-end gap-1 rounded-2xl border border-border-card bg-card p-2 shadow-sm focus-within:border-brand-accent'}>
      <div className={journal ? 'beta-now-input min-w-0 flex-1' : 'min-w-0 flex-1'}>{editor}</div>
      {onDictate && <Tooltip content={dictating ? '结束听写并保留文字' : '听写到当前草稿'}><Button type="button" variant="ghost" size="icon"
        aria-label={dictating ? '结束听写' : '听写'} aria-pressed={dictating}
        className={'beta-now-icon-btn' + (dictating ? ' beta-dictating' : '')}
        onMouseDown={event => event.preventDefault()} onClick={() => { setTools(false); onDictate(); }}>
        {dictating ? <Square aria-hidden size={17}/> : <Mic aria-hidden size={19}/>}
      </Button></Tooltip>}
      {!dictating && voiceControl}
      {pinned && <Button type="button" variant="ghost" size="icon" aria-label={'快捷打开' + pinned.label}
        title={pinned.label} onClick={pinned.run} className={journal ? 'beta-now-icon-btn' : undefined}><pinned.icon aria-hidden="true" size={18} /></Button>}
      <Tooltip content="输入工具；长按或右键选择粘贴格式"><Button ref={toolTrigger} type="button" variant="ghost" size="icon" aria-label="更多输入工具" aria-expanded={tools || pasteOptions} aria-controls={toolPanelId}
        onPointerDown={event => { cancelHold(); held.current = false; if (event.pointerType === 'touch' && event.isPrimary !== false) hold.current = setTimeout(openPasteOptions, 500); }}
        onPointerCancel={cancelHold} onPointerUp={cancelHold} onPointerLeave={cancelHold}
        onContextMenu={event => { event.preventDefault(); openPasteOptions(); }}
        onClick={event => { if (held.current && event.detail !== 0) { held.current = false; return; } setPasteOptions(false); setTools(value => !value); }}
        className={journal ? 'beta-now-icon-btn beta-now-more' : undefined}><Plus aria-hidden="true" size={18} /></Button></Tooltip>
      {expanded && <Button type="button" size="icon" title={sendLabel} aria-label={sendLabel} disabled={sendDisabled || dictating}
          className={journal ? 'beta-now-send' : undefined}
          onMouseDown={e => e.preventDefault()} onClick={onSend}><ArrowUp aria-hidden="true" size={18} /></Button>}
    </div>
    <div id={toolPanelId} hidden={!tools && !pasteOptions && !showTags}>
      {pasteOptions && <div role="group" aria-label="粘贴格式" className="beta-now-tools">
        {(Object.keys(pasteCommands) as PasteCommand[]).map(command => <Button key={command} type="button" variant="ghost"
          onClick={() => runPaste(command)}>{pasteCommands[command].label}</Button>)}
      </div>}
      {tools && <div role="group" aria-label="输入工具与附件" className="beta-now-tools">
        {actions.map(({ key, label, icon: Icon, run }) => <Button key={key} type="button" variant="ghost" onClick={run}>
          <Icon aria-hidden="true" size={21} />{label}
        </Button>)}
      </div>}
      {(tools || showTags) && tags}
    </div>
    {imageError && <div role="alert" className="mt-1 text-xs text-destructive">{imageError}
      <Button type="button" size="sm" variant="ghost" onClick={() => setImageError('')}>知道了</Button></div>}
    {pasteFeedback !== 'idle' && <span role="status" className="text-xs text-muted">{pasteFeedback === 'success' ? '已粘贴' : '未粘贴'}</span>}
    {inputStatus ? <div className={journal ? 'beta-now-hint' : undefined}>{inputStatus}</div> : null}
  </section>;
}

