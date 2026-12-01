/** Messages constructed here or by the local decoders contain no file paths,
 * credentials or attachment text. Raw browser/Host errors stay out of the UI. */
export class AttachmentPreviewError extends Error {}

export function previewFailureMessage(error: unknown, fallback = '原件操作未完成，请检查本机副本后重试'): string {
  if (error instanceof AttachmentPreviewError) return error.message;
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'original_integrity' || code === 'original_integrity_mismatch' || code === 'original_hash_mismatch') return '原件完整性校验失败，请重新检查本机副本';
  if (code === 'original_incomplete' || code === 'source_incomplete') return '原件读取不完整，请重新检查本机副本';
  if (code === 'original_missing' || code === 'original_not_ready' || code === 'unknown_original') return '本机没有完整原件，请检查或重新获取副本';
  if (code === 'system_open_failed') return '系统无法打开此格式，可重新选择打开方式或下载原件';
  if (code === 'unsupported_capability') return '此环境暂不支持该原件操作';
  if (code === 'unauthorized' || code === 'forbidden') return '当前档案没有此原件的读取权限';
  if (code === 'download_too_large') return '已超出本机网页读取预算，可在独立应用中使用原件';
  return fallback;
}
