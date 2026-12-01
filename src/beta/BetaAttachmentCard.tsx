import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FileText, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MAX_BASIC_DOWNLOAD_BYTES } from './original-download';
import type { BetaOriginalShareOutcome } from './original-share';

type CardProps = {
  children: ReactNode;
  className?: string;
  identity: string;
  sourceScope?: object;
  visible: boolean;
  ready: boolean;
  byteLength: number;
  fileName: string;
  mediaType: string;
  load: () => Promise<Blob>;
  nativeShare?: () => Promise<BetaOriginalShareOutcome>;
  cancelNativeShare?: () => Promise<void>;
};

/** The gesture selects a local action sheet. No file leaves this scope until
 * the user chooses an action. Portalled dialog events are not card gestures. */
export function BetaAttachmentCard(props: CardProps) {
  const { children, className, identity, sourceScope, visible, ready, fileName, mediaType, byteLength, load, nativeShare, cancelNativeShare } = props;
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const working = useRef(false);
  const suppressClick = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const press = useRef<{ id: number; x: number; y: number } | null>(null);
  function clearPress() {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    press.current = null;
  }
  function close() {
    generation.current++;
    working.current = false;
    setOpen(false);
    setBusy(false);
    setFile(null);
    setNotice('');
    clearPress();
  }
  useLayoutEffect(() => {
    close();
    suppressClick.current = false;
    return () => { generation.current++; clearPress(); };
  }, [identity, sourceScope, visible, ready]);
  useEffect(() => {
    window.addEventListener('blur', clearPress);
    return () => window.removeEventListener('blur', clearPress);
  }, []);
  function show() {
    clearPress();
    if (visible) setOpen(true);
  }
  async function share() {
    if (!visible || !ready || working.current) return;
    const current = generation.current;
    working.current = true;
    setBusy(true); setNotice('');
    try {
      if (nativeShare) {
        const outcome = await nativeShare();
        if (current === generation.current) setNotice(outcome === 'cancelled' ? '已取消分享准备' : '已打开系统分享；接收应用的结果待确认');
      } else if (file) {
        await navigator.share({ files: [file], title: fileName });
        if (current === generation.current) setNotice('已交给系统分享');
      } else {
        const blob = await load();
        if (current !== generation.current) return;
        if (blob.size !== byteLength) throw new Error('length');
        const local = new File([blob], fileName, { type: mediaType });
        if (navigator.canShare && !navigator.canShare({ files: [local] })) {
          setNotice('系统不支持分享此类型；可关闭后从文件管理器分享');
        } else {
          setFile(local);
          setNotice('原件已就绪，请点系统分享选择接收应用');
        }
      }
    } catch (error) {
      if (current === generation.current) setNotice((error as { name?: string })?.name === 'AbortError' ? '已取消分享' : '分享未完成，请重试或关闭面板');
    } finally {
      if (current === generation.current) { working.current = false; setBusy(false); }
    }
  }
  const available = !!nativeShare || (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && byteLength <= MAX_BASIC_DOWNLOAD_BYTES);
  return <div className={className}
    onContextMenu={e => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      e.preventDefault(); e.stopPropagation(); show();
    }}
    onPointerDown={e => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      clearPress(); suppressClick.current = false;
      if (!e.isPrimary || e.button !== 0 || e.pointerType === 'mouse') return;
      press.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => { suppressClick.current = true; show(); }, 550);
    }}
    onPointerMove={e => {
      if (press.current?.id === e.pointerId && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 8) clearPress();
    }}
    onPointerLeave={clearPress} onPointerUp={clearPress} onPointerCancel={clearPress}
    onClickCapture={e => {
      if (suppressClick.current && e.currentTarget.contains(e.target as Node)) {
        e.preventDefault(); e.stopPropagation(); suppressClick.current = false;
      }
    }}
    onClick={e => {
      if (!(e.target instanceof Element) || !e.currentTarget.contains(e.target) || !e.target.closest('[data-beta-attachment-name]')) return;
      if (e.target.closest('button,a,input,select')) return;
      const button = e.currentTarget.querySelector<HTMLButtonElement>('button[data-beta-attachment-primary]:not(:disabled)')
        ?? e.currentTarget.querySelector<HTMLButtonElement>('button[data-beta-attachment-fallback]:not(:disabled)');
      button?.click();
    }}>
    {children}
    <Dialog open={open && visible} onOpenChange={next => { if (!next) close(); }}>
      <DialogContent className="beta-ui"><DialogHeader><DialogTitle>分享附件</DialogTitle>
        <DialogDescription className="break-all">{fileName}</DialogDescription></DialogHeader>
        {!ready ? <p role="status">原件尚未就绪，请在附件卡核对进度。</p> :
          available ? <Button type="button" disabled={busy} onClick={() => void share()}><Share2 size={16} />
            {busy ? '正在准备分享…' : nativeShare || file ? '系统分享' : '准备分享原件'}
          </Button> : <p role="status">此环境没有可用的系统分享入口，可从文件管理器分享。</p>}
        {busy && cancelNativeShare && <Button variant="outline" onClick={() => { void cancelNativeShare(); }}>取消分享准备</Button>}
        {notice && <p role="status">{notice}</p>}
        <Button type="button" variant="outline" onClick={close}>关闭分享面板</Button>
      </DialogContent>
    </Dialog>
  </div>;
}

/** Existing Host supports handoff to the system. It does not report the
 * chosen application or its subsequent result. */
export function BetaOpenWithButton({ fileName, openSystem, disabled, onCancel, visible = true, sourceScope, primary = true }: {
  fileName: string; openSystem?: () => void; disabled?: boolean; onCancel?: () => void; visible?: boolean; sourceScope?: object; primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => { setOpen(false); }, [fileName, sourceScope, visible]);
  return <>
    <Button disabled={!visible} data-beta-attachment-primary={primary || undefined} data-beta-attachment-fallback={!primary || undefined} type="button" size="sm" variant="ghost" aria-label={'打开方式 ' + fileName} onClick={() => setOpen(true)}>
      <FileText size={16} />打开方式
    </Button>
    <Dialog open={open && visible} onOpenChange={value => { setOpen(value); if (!value) onCancel?.(); }}>
      <DialogContent className="beta-ui"><DialogHeader><DialogTitle>选择打开方式</DialogTitle>
        <DialogDescription className="break-all">{fileName}</DialogDescription></DialogHeader>
        {openSystem ? <><p className="text-sm">由系统按文件类型处理。可用应用与选择器取决于系统设置。</p>
          <Button type="button" disabled={disabled} onClick={() => { setOpen(false); openSystem(); }}>使用系统应用打开</Button></> :
          <p role="status">当前环境没有此原件的系统打开入口。可在保存原件后从文件管理器选择应用。</p>}
        <Button type="button" variant="outline" onClick={() => { setOpen(false); onCancel?.(); }}>取消打开</Button>
      </DialogContent>
    </Dialog>
  </>;
}
