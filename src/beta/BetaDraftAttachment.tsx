import type { ReactNode } from 'react';
import { BetaAttachmentCard, BetaOpenWithButton } from './BetaAttachmentCard';
import { BetaImagePreview, canPreviewImage } from './BetaImagePreview';
import { BetaMediaPreview } from './BetaMediaPreview';
import { BetaTextPreview } from './BetaTextPreview';
import { isTextPreviewCandidate } from './text-preview';
import { resolveMediaPreviewFormat } from './media-preview';
import { readFileSource, type FileSource } from './file-source-store';
import { ORIGINAL_CHUNK_BYTES } from './original-types';
import { MAX_BASIC_DOWNLOAD_BYTES } from './original-download';

export function BetaDraftAttachment({ children, className, identity, sourceScope, visible, ready, fileName, mediaType, byteLength, load }: {
  children: ReactNode; className?: string; identity: string; sourceScope: object; visible: boolean;
  ready: boolean; fileName: string; mediaType: string; byteLength: number; load: () => Promise<FileSource | null>;
}) {
  async function readDraft(limit = byteLength, current = () => true): Promise<Blob> {
    if (!ready || limit > MAX_BASIC_DOWNLOAD_BYTES) throw new Error('当前草稿原件超出本地预览范围');
    const source = await load();
    if (!source || source.size !== byteLength) throw new Error('本机草稿原件不可用，请重选附件');
    if (source instanceof Blob) return source.slice(0, limit, mediaType);
    const parts: ArrayBuffer[] = [];
    for (let offset = 0; offset < limit; offset += ORIGINAL_CHUNK_BYTES) {
      if (!current()) throw new Error("预览已关闭");
      const bytes = await readFileSource(source, offset, Math.min(ORIGINAL_CHUNK_BYTES, limit - offset));
      parts.push(new Uint8Array(bytes).buffer);
    }
    return new Blob(parts, { type: mediaType });
  }
  const common = { identity, sourceScope, visible, fileName, mediaType, byteLength };
  const format = resolveMediaPreviewFormat(fileName, mediaType);
  return <BetaAttachmentCard {...common} className={className} ready={ready} load={readDraft}>
    {ready && (canPreviewImage(mediaType) ? <BetaImagePreview {...common} load={load} thumbnail /> :
      format ? <BetaMediaPreview {...common} load={readDraft} fallbackActionMessage="可关闭预览并保留草稿原件" /> :
      isTextPreviewCandidate(fileName, mediaType) ? <BetaTextPreview {...common} load={readDraft} loadPrefix={readDraft} /> :
      <BetaOpenWithButton fileName={fileName} visible={visible} sourceScope={sourceScope} />)}
    {children}
  </BetaAttachmentCard>;
}
