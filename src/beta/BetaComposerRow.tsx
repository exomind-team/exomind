import { useEffect, useId, useRef, useState, useSyncExternalStore, type ChangeEvent, type PointerEvent, type ReactNode } from 'react';
import type { BetaAudioRecordingController } from './beta-audio-recording';
import type { BetaAudioRecordingSnapshot } from './beta-audio-recording';
import { pasteCommands, pasteShortcut, type PasteCommand } from './composer-commands';
import { useBetaKeyboardShortcuts } from './keyboard-shortcuts';
import { type BetaVoicePrimaryAction, useBetaVoicePrimaryAction } from './preferences';
import { ArrowUp, AudioLines, Camera, ClipboardPaste, Images, Mic, Paperclip, Plus, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { canRequestCameraCapture, useBetaComposerShortcut } from './preferences';

/** The Beta-specific body editor shares the existing controller and attachment controls. */
export function BetaComposerRow({ editor, voiceControl, beforeControls, inputStatus, onSend, onPasteClick,
  onAttachmentClick, onAlbumClick, onImages, onDictate, onStartAudio, audioController, dictating = false, pasteFeedback, pasteFeedbackLabel, sendLabel, sendDisabled, hasContent, tags, showTags, variant = 'default', onCaptureEditorSelection }: {
  tags: ReactNode; showTags: boolean; editor: ReactNode; voiceControl: ReactNode; beforeControls: ReactNode; inputStatus: ReactNode;
  onSend: () => void; onPasteClick: (command: PasteCommand) => void; onAttachmentClick?: () => void; onAlbumClick?: () => void;
  onImages?: (images: File[]) => void;
  onDictate?: () => void;
  onStartAudio?: () => void;
  audioController?: BetaAudioRecordingController;
  onCaptureEditorSelection?: () => void;
  dictating?: boolean;
  pasteFeedback: 'idle' | 'success' | 'error'; pasteFeedbackLabel?: string; sendLabel: string; sendDisabled: boolean; hasContent: boolean;
  variant?: 'default' | 'journal';
}) {
  const audioSnapshot = useSyncExternalStore<BetaAudioRecordingSnapshot>(audioController?.subscribe ?? (() => () => {}), audioController?.snapshot ?? (() => ({ phase: 'idle' } as BetaAudioRecordingSnapshot)));
  const audioPhase = audioSnapshot.phase;
  const [focused, setFocused] = useState(false);
  const [tools, setTools] = useState(false);
  const toolPanelId = useId();
  const toolTrigger = useRef<HTMLButtonElement>(null);
  const [pasteOptions, setPasteOptions] = useState(false);
  const [voiceOptions, setVoiceOptions] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const voiceHold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceHeld = useRef(false);
  function cancelHold() {
    if (hold.current !== null) clearTimeout(hold.current);
    hold.current = null;
  }
  useEffect(() => () => { cancelHold(); if (voiceHold.current !== null) clearTimeout(voiceHold.current); }, []);
  function runPaste(command: PasteCommand) {
    setPasteOptions(false);
    onPasteClick(command);
  }
  function startVoice(mode: BetaVoicePrimaryAction) {
    setVoiceOptions(false);
    if (mode === 'recording') onStartAudio?.();
    else onDictate?.();
  }
  const keyboard = useBetaKeyboardShortcuts();
  const preferredVoice = useBetaVoicePrimaryAction();
  const voicePrimaryAction = onStartAudio ? (onDictate ? preferredVoice : 'recording') : 'transcription';
  const chooseVoice = !!onStartAudio && !!onDictate;
  function pastePointerDown(event: PointerEvent<HTMLButtonElement>) {
    onCaptureEditorSelection?.();
    if (event.pointerType === 'touch') event.preventDefault();
    cancelHold();
    held.current = false;
    if (event.pointerType === 'touch' && event.isPrimary !== false) {
      hold.current = setTimeout(() => { held.current = true; setTools(false); setPasteOptions(true); }, 500);
    }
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
    ...(onImages || onAlbumClick ? [{ key: 'album', label: '相册', icon: Images, run: () => onAlbumClick?.() ?? album.current?.click() }] : []),
    ...(onAttachmentClick ? [{ key: 'file', label: '附件', icon: Paperclip, run: onAttachmentClick }] : []),
    { key: 'paste', label: '剪贴板', icon: ClipboardPaste, run: () => runPaste('plain') },
  ];
  const pinned = actions.find(action => action.key === shortcut);
  return <section data-testid="new-now-input-row" aria-label="记录输入区"
    className={journal ? 'beta-now-composer' : 'shrink-0 max-h-[65dvh] overflow-y-auto border-t border-border-page bg-background px-3 py-2'}
    onFocus={event => { if (event.target.getAttribute('role') === 'textbox') setFocused(true); }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    }} onKeyDown={event => {
      const command = pasteShortcut(event.nativeEvent, keyboard);
      if (command && !dictating && !event.defaultPrevented && !event.getModifierState('AltGraph') && (event.target as HTMLElement).closest('[role="textbox"]')) {
        event.preventDefault();
        if (!event.repeat) { onCaptureEditorSelection?.(); runPaste(command); }
      }
      if (event.key === 'Escape' && (tools || pasteOptions || voiceOptions)) {
        event.preventDefault();
        event.stopPropagation();
        setTools(false);
        setPasteOptions(false);
        setVoiceOptions(false);
        toolTrigger.current?.focus({ preventScroll: true });
      }
    }}>
    {beforeControls}
    {showCamera && <input type="file" ref={camera} hidden aria-label="拍摄照片" accept="image/*" capture="environment" onChange={selectImages} />}
    {onImages && !onAlbumClick && <input type="file" ref={album} hidden aria-label="从相册选择图片" accept="image/*" multiple onChange={selectImages} />}
    <div className={journal ? 'beta-now-composer-row' : 'flex items-end gap-1 rounded-2xl border border-border-card bg-card p-2 shadow-sm focus-within:border-brand-accent'}>
      <div className={journal ? 'beta-now-input min-w-0 flex-1' : 'min-w-0 flex-1'}>{editor}</div>
      {(onDictate || onStartAudio) && <Tooltip content={dictating ? '结束语音转写' : audioPhase === 'recording' ? '停止并保留原声' : chooseVoice ? '短按默认语音操作；长按选择语音转写或原声录音' : onDictate ? '开始语音转写' : '开始原声录音'}>
        <Button type="button" variant="ghost" size="icon" aria-label={dictating ? '结束语音转写' : audioPhase === 'recording' ? '停止原声录音' : voicePrimaryAction === 'transcription' ? '开始语音转写' : '开始原声录音'}
          aria-expanded={voiceOptions} aria-controls={toolPanelId} aria-pressed={dictating || audioPhase === 'recording'}
          disabled={['requesting_permission', 'stopping', 'attaching', 'awaiting_attachment'].includes(audioPhase)}
          className={'beta-now-icon-btn' + (dictating || audioPhase === 'recording' ? ' beta-dictating' : '')}
          onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
            voiceHeld.current = false;
            if (!chooseVoice || event.pointerType !== 'touch' || event.isPrimary === false) return;
            event.preventDefault();
            voiceHold.current = setTimeout(() => { voiceHeld.current = true; setVoiceOptions(true); }, 500);
          }}
          onPointerCancel={() => { if (voiceHold.current !== null) clearTimeout(voiceHold.current); }}
          onPointerUp={() => { if (voiceHold.current !== null) clearTimeout(voiceHold.current); }}
          onPointerLeave={() => { if (voiceHold.current !== null) clearTimeout(voiceHold.current); }}
          onContextMenu={event => {
            event.preventDefault();
            if (!chooseVoice) return;
            voiceHeld.current = true;
            setTools(false); setPasteOptions(false); setVoiceOptions(false);
            if (!dictating && audioPhase !== 'recording') startVoice('recording');
          }}
          onClick={() => {
            if (voiceHeld.current) { voiceHeld.current = false; return; }
            setTools(false); setPasteOptions(false);
            if (dictating) onDictate?.();
            else if (audioPhase === 'recording') onStartAudio?.();
            else startVoice(voicePrimaryAction);
          }}>
          {dictating ? <Square aria-hidden size={17}/> : voicePrimaryAction === 'transcription' ? <Mic aria-hidden size={19}/> : <AudioLines aria-hidden size={19}/>}
        </Button>
      </Tooltip>}
      {voiceControl}
      {pinned && <Button type="button" variant="ghost" size="icon" aria-label={'快捷打开' + pinned.label}
        title={pinned.label} onClick={pinned.run} className={journal ? 'beta-now-icon-btn' : undefined}><pinned.icon aria-hidden="true" size={18} /></Button>}
      <Tooltip content="打开输入工具"><Button ref={toolTrigger} type="button" variant="ghost" size="icon" aria-label="更多输入工具" aria-expanded={tools || pasteOptions} aria-controls={toolPanelId}
        onPointerDown={(event: PointerEvent<HTMLButtonElement>) => { if (event.pointerType === 'touch') event.preventDefault(); onCaptureEditorSelection?.(); }}
        onMouseDown={onCaptureEditorSelection}
        onClick={() => { onCaptureEditorSelection?.(); setPasteOptions(false); setTools(value => !value); }}
        className={journal ? 'beta-now-icon-btn beta-now-more' : undefined}><Plus aria-hidden="true" size={18} /></Button></Tooltip>
      {expanded && <Button type="button" size="icon" title={sendLabel} aria-label={sendLabel} disabled={sendDisabled || dictating}
          className={journal ? 'beta-now-send' : undefined}
          onMouseDown={e => e.preventDefault()} onClick={onSend}><ArrowUp aria-hidden="true" size={18} /></Button>}
    </div>
    <div id={toolPanelId} hidden={!tools && !pasteOptions && !voiceOptions && !showTags}>
      {voiceOptions && <div role="group" aria-label="语音输入方式" className="beta-now-tools">
        <Button type="button" variant="ghost" onPointerDown={event => event.preventDefault()} onClick={() => startVoice('transcription')}>语音转写</Button>
        <Button type="button" variant="ghost" onPointerDown={event => event.preventDefault()} onClick={() => startVoice('recording')}>原声录音</Button>
      </div>}
      {pasteOptions && <div role="group" aria-label="粘贴格式" className="beta-now-tools">
        {(Object.keys(pasteCommands) as PasteCommand[]).map(command => <Button key={command} type="button" variant="ghost"
          onPointerDown={event => { event.preventDefault(); onCaptureEditorSelection?.(); }}
          onClick={() => runPaste(command)}>{pasteCommands[command].label}</Button>)}
      </div>}
      {tools && <div role="group" aria-label="输入工具与附件" className="beta-now-tools">
        {actions.map(({ key, label, icon: Icon, run }) => <Button key={key} type="button" variant="ghost"
          onPointerDown={key === 'paste' ? pastePointerDown : undefined}
          onPointerCancel={key === 'paste' ? cancelHold : undefined}
          onPointerUp={key === 'paste' ? event => {
            if (hold.current === null) return;
            cancelHold();
            if (event.pointerType === 'touch' && !held.current && !pasteOptions) run();
          } : undefined}
          onPointerLeave={key === 'paste' ? cancelHold : undefined}
          onContextMenu={key === 'paste' ? event => { event.preventDefault(); onCaptureEditorSelection?.(); setPasteOptions(true); setTools(false); held.current = true; } : undefined}
          onClick={key === 'paste' ? event => {
            if (held.current && event.detail !== 0) { held.current = false; return; }
            run();
          } : run}>
          <Icon aria-hidden="true" size={21} />{label}
        </Button>)}
      </div>}
      {(tools || showTags) && tags}
    </div>
    {imageError && <div role="alert" className="mt-1 text-xs text-destructive">{imageError}
      <Button type="button" size="sm" variant="ghost" onClick={() => setImageError('')}>知道了</Button></div>}
    {pasteFeedback !== 'idle' && <span role="status" title={pasteFeedback === 'error' ? pasteFeedbackLabel : undefined} className={`text-xs ${pasteFeedback === 'error' ? 'text-destructive' : 'text-muted'}`}>{pasteFeedback === 'success' ? '已粘贴' : (pasteFeedbackLabel || '未粘贴')}</span>}
    {inputStatus ? <div className={journal ? 'beta-now-hint' : undefined}>{inputStatus}</div> : null}
  </section>;
}

