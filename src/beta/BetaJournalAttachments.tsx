import { useState } from 'react';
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
  const desktop = useIsDesktop();
  const kind = attachmentKind(original);
  const identity = `${deviceId}:${profileId}:${original.original_id}:${original.sha256}`;
  const load = () => collectOriginalDownload(client, profileId, original);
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
      onDownload={desktop ? downloadFromPreview : undefined} />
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
      ready={true} fileName={original.file_name} mediaType={original.media_type}
      byteLength={original.byte_length} load={load} className="beta-now-att-shell">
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
        <button type="button" className="beta-now-att-more" aria-label={`更多操作 ${original.file_name}`}
          title="完整附件操作" onClick={() => setMoreOpen(true)}>⋯</button>
      </div>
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
