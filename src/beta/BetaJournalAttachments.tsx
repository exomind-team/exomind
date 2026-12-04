import { useRef, useState } from 'react';
import { Share2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { BetaClient } from './client';
import type { BetaOriginal } from './original-types';
import { BetaAttachmentCard } from './BetaAttachmentCard';
import { BetaImagePreview, canPreviewImage, MAX_IMAGE_PREVIEW_BYTES } from './BetaImagePreview';
import { BetaMediaPreview } from './BetaMediaPreview';
import { BetaTextPreview } from './BetaTextPreview';
import { collectOriginalDownload, collectVerifiedPrefix, exportOriginalDownload } from './original-download';
import { betaUuid } from './initialization';
import { useIsDesktop } from '@/ui/app/hooks/useIsDesktop';
import { resolveMediaPreviewFormat } from './media-preview';
import { isTextPreviewCandidate } from './text-preview';
import { OriginalDownloads } from './OriginalDownloads';
import { previewFailureMessage } from './attachment-preview-error';
import type { BetaOriginalShareOutcome } from './original-share';
import { BetaApiError } from './api-error';

type AttachmentKind = 'text' | 'image' | 'pdf' | 'audio' | 'video' | 'binary';

const KIND_LABEL: Record<AttachmentKind, string> = {
  text: '文本', image: '图片', pdf: 'PDF', audio: '音频', video: '视频', binary: '二进制',
};
const KIND_CLASS: Record<AttachmentKind, string> = {
  text: 'beta-now-kind-text', image: 'beta-now-kind-image', pdf: 'beta-now-kind-pdf',
  audio: 'beta-now-kind-audio', video: 'beta-now-kind-video', binary: 'beta-now-kind-binary',
};

function attachmentKind(original: BetaOriginal): AttachmentKind {
  if (canPreviewImage(original.media_type) && original.byte_length > 0 && original.byte_length <= MAX_IMAGE_PREVIEW_BYTES) return 'image';
  const media = resolveMediaPreviewFormat(original.file_name, original.media_type);
  if (media?.kind === 'audio') return 'audio';
  if (media?.kind === 'video') return 'video';
  if (original.media_type.split(';', 1)[0].trim().toLowerCase() === 'application/pdf' || /\.pdf$/i.test(original.file_name)) return 'pdf';
  if (isTextPreviewCandidate(original.file_name, original.media_type)) return 'text';
  return 'binary';
}

function badgeText(original: BetaOriginal, kind: AttachmentKind): string {
  const extension = original.file_name.split('.').pop();
  if (extension && extension.length <= 4) return extension.toUpperCase();
  return kind === 'binary' ? 'FILE' : kind.toUpperCase();
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function actionHint(kind: AttachmentKind): string {
  if (kind === 'image' || kind === 'text') return '点击预览';
  if (kind === 'audio' || kind === 'video') return '点击播放';
  return '点击选择应用';
}

function JournalCard({ client, deviceId, profileId, original, visible }: {
  client: BetaClient; deviceId: string; profileId: string; original: BetaOriginal; visible: boolean;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareCancelBusy, setShareCancelBusy] = useState(false);
  const [shareNotice, setShareNotice] = useState('');
  const [shareError, setShareError] = useState('');
  const shareFlight = useRef<{ requestId: string; promise: Promise<BetaOriginalShareOutcome> } | null>(null);
  const desktop = useIsDesktop(1024);
  const kind = attachmentKind(original);
  const sharer = client.originalSharer;
  const identity = `${deviceId}:${profileId}:${original.original_id}:${original.sha256}`;
  const load = () => collectOriginalDownload(client, profileId, original);
  // The Host verifies a complete local copy before the chooser opens, so this
  // reuses the exact native path of the full attachment card.
  function beginNativeShare(): Promise<BetaOriginalShareOutcome> {
    if (!sharer) return Promise.reject(new BetaApiError('share_unavailable', '当前环境没有系统分享入口；可下载原件后再分享'));
    const pending = shareFlight.current;
    if (pending) return pending.promise;
    const requestId = betaUuid();
    const promise = sharer.share(profileId, original.original_id, requestId);
    shareFlight.current = { requestId, promise };
    setSharing(true); setShareCancelBusy(false);
    const finish = () => {
      if (shareFlight.current?.requestId !== requestId) return;
      shareFlight.current = null; setSharing(false); setShareCancelBusy(false);
    };
    void promise.then(finish, finish);
    return promise;
  }
  async function shareOriginal() {
    if (!sharer || sharing) return;
    setShareError(''); setShareNotice('');
    try {
      const outcome = await beginNativeShare();
      setShareNotice(outcome === 'system_chooser_opened' ? '已打开系统分享；接收应用尚未确认发送' : '分享准备已取消；原件保持不变');
    } catch (failure) {
      setShareError(previewFailureMessage(failure));
    }
  }
  async function cancelSharePreparation() {
    const flight = shareFlight.current;
    if (!flight || !sharer || shareCancelBusy) return;
    setShareCancelBusy(true); setShareError('');
    try {
      const accepted = await sharer.cancel(flight.requestId);
      if (shareFlight.current?.requestId !== flight.requestId) return;
      setShareNotice(accepted ? '已请求取消分享准备；正在确认本机状态' : '分享已进入系统阶段；如选择器已打开，请在系统界面取消');
    } catch (failure) {
      if (shareFlight.current?.requestId === flight.requestId) setShareError(previewFailureMessage(failure));
    } finally {
      if (shareFlight.current?.requestId === flight.requestId) setShareCancelBusy(false);
    }
  }
  async function downloadFromPreview(): Promise<string> {
    const result = await exportOriginalDownload(client, profileId, original, betaUuid());
    if (result.kind === 'native') {
      if (!result.result.cancelled) return '原件已下载并完成校验';
      return result.result.partial_output ? '下载已取消；保存位置可能留下未完成文件，请检查后清理' : '下载已取消';
    }
    const url = URL.createObjectURL(result.blob);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = original.file_name;
    document.body.append(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
    return '已开始浏览器下载，请查看下载目录';
  }
  const preview = kind === 'image'
    ? <BetaImagePreview identity={identity} sourceScope={client} visible={visible} thumbnail
      fileName={original.file_name} mediaType={original.media_type} byteLength={original.byte_length} load={load}
      onDownload={desktop ? downloadFromPreview : undefined}
      onShare={sharer ? beginNativeShare : undefined} shareDisabled={sharing} />
    : kind === 'audio' || kind === 'video'
      ? <span className="beta-now-media-wrap">
        <BetaMediaPreview identity={identity} sourceScope={client} visible={visible}
          fileName={original.file_name} mediaType={original.media_type} byteLength={original.byte_length}
          fallbackActionMessage="此格式暂不能在此设备播放；可打开完整附件卡选择其它应用。" load={load} />
      </span>
      : kind === 'text'
        ? <span className="beta-now-visual-trigger">
          <BetaTextPreview identity={identity} sourceScope={client} visible={visible}
            fileName={original.file_name} mediaType={original.media_type} byteLength={original.byte_length}
            load={load} loadPrefix={(limit, current) => collectVerifiedPrefix(client, profileId, original, limit, current)} />
        </span>
        : <button type="button" data-beta-attachment-primary className="beta-now-visual-trigger"
          aria-label={`打开 ${original.file_name}`} onClick={() => setMoreOpen(true)} />;
  return <>
    <BetaAttachmentCard identity={identity} sourceScope={client} visible={visible}
      ready fileName={original.file_name} mediaType={original.media_type}
      byteLength={original.byte_length} load={load} className="beta-now-att-shell"
      nativeShare={sharer ? beginNativeShare : undefined}
      cancelNativeShare={sharer ? cancelSharePreparation : undefined}>
      <div className="beta-now-att" data-testid="beta-now-attachment" data-kind={kind}>
        <span className="beta-now-att-visual" data-media-kind={kind}>
          <span className={`beta-now-att-icon beta-now-fallback-badge ${KIND_CLASS[kind]}`} aria-hidden="true">
            {badgeText(original, kind)}
          </span>
          {preview}
          {kind === 'video' && <span className="beta-now-play" aria-hidden="true" />}
        </span>
        <span className="beta-now-att-main" data-beta-attachment-name>
          <b>{original.file_name}</b>
          <span>{KIND_LABEL[kind]} · {formatSize(original.byte_length)} · {actionHint(kind)}</span>
        </span>
        {sharer && !desktop && (sharing
          ? <button type="button" className="beta-now-att-share" aria-label={`取消分享准备 ${original.file_name}`}
            disabled={shareCancelBusy} onClick={event => { event.stopPropagation(); event.preventDefault(); void cancelSharePreparation(); }}>
            {shareCancelBusy ? '…' : '取消'}</button>
          : <button type="button" className="beta-now-att-share" aria-label={`分享 ${original.file_name}`}
            onClick={event => { event.stopPropagation(); event.preventDefault(); void shareOriginal(); }}>
            <Share2 size={13} aria-hidden="true" /></button>)}
        <button type="button" className="beta-now-att-more" aria-label={`更多操作 ${original.file_name}`}
          title="完整附件操作" onClick={() => setMoreOpen(true)}>⋯</button>
      </div>
      {(shareNotice || shareError) && <p role={shareError ? 'alert' : 'status'} className={shareError ? 'beta-now-att-share-error' : 'beta-now-att-share-notice'}>{shareError || shareNotice}</p>}
    </BetaAttachmentCard>
    <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
      <DialogContent className="max-w-xl">
        <DialogHeader><DialogTitle className="break-all">{original.file_name}</DialogTitle></DialogHeader>
        <OriginalDownloads client={client} deviceId={deviceId} profileId={profileId}
          originals={[original]} visible={visible} />
      </DialogContent>
    </Dialog>
  </>;
}

/** Compact journal attachment grid. Media cards use the same real thumbnail
 * and preview components as the full attachment card; the full lifecycle,
 * open/share/download controls stay behind the per-card more action. */
export function BetaJournalAttachments({ client, deviceId, profileId, originals, visible }: {
  client: BetaClient; deviceId: string; profileId: string; originals: BetaOriginal[]; visible: boolean;
}) {
  return <div className="beta-now-att-grid" data-testid="beta-now-attachments">
    {originals.map(original => <JournalCard key={original.original_id}
      client={client} deviceId={deviceId} profileId={profileId} original={original} visible={visible} />)}
  </div>;
}
