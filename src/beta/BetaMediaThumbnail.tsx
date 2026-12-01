import { useEffect, useRef, useState } from 'react';
import { Music2, Video } from 'lucide-react';

type Thumbnail = { kind: 'video'; frame: string } | { kind: 'audio'; peaks: number[] };
type Props = {
  identity: string;
  sourceScope?: object;
  kind: 'audio' | 'video';
  visible: boolean;
  previewBlob?: Blob;
  byteLength: number;
  load: () => Promise<Blob>;
};

/** One bin per visible bar. Peak magnitude comes from real decoded samples. */
export function waveformPeaks(channels: readonly Float32Array[], bars: number): number[] {
  const length = channels[0]?.length ?? 0;
  if (!length || !Number.isSafeInteger(bars) || bars < 1 || bars > 54) return [];
  return Array.from({ length: Math.min(bars, length) }, (_, index) => {
    const count = Math.min(bars, length);
    const start = Math.floor(index * length / count);
    const end = Math.floor((index + 1) * length / count);
    let peak = 0;
    for (const samples of channels) {
      for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(samples[i] ?? 0));
    }
    return Math.min(1, peak);
  });
}

async function localThumbnail(blob: Blob, kind: Props['kind'], signal: AbortSignal): Promise<Thumbnail> {
  if (signal.aborted) throw new Error('已关闭');
  const media = document.createElement(kind);
  const url = URL.createObjectURL(blob);
  try {
    await new Promise<void>((resolve, reject) => {
      const event = kind === 'video' ? 'loadeddata' : 'loadedmetadata';
      const ready = () => { clean(); resolve(); };
      const failed = () => { clean(); reject(new Error('本机解码器未能读取缩略图')); };
      const timer = setTimeout(failed, 8000);
      function clean() {
        clearTimeout(timer);
        media.removeEventListener(event, ready);
        media.removeEventListener('error', failed);
        signal.removeEventListener('abort', failed);
      }
      media.addEventListener(event, ready);
      media.addEventListener('error', failed);
      signal.addEventListener('abort', failed, { once: true });
      media.muted = true;
      media.preload = kind === 'video' ? 'auto' : 'metadata';
      media.src = url;
    });
    if (signal.aborted) throw new Error('已关闭');
    if (media instanceof HTMLVideoElement) {
      if (!media.videoWidth || !media.videoHeight || media.videoWidth * media.videoHeight > 16777216) throw new Error('视频尺寸超出首帧预算');
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 108 / Math.max(media.videoWidth, media.videoHeight));
      canvas.width = Math.max(1, Math.round(media.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(media.videoHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('此环境未提供首帧预览');
      context.drawImage(media, 0, 0, canvas.width, canvas.height);
      return { kind: 'video', frame: canvas.toDataURL('image/jpeg', 0.75) };
    }
    if (!Number.isFinite(media.duration) || media.duration <= 0 || media.duration > 300 || typeof OfflineAudioContext === 'undefined') {
      throw new Error('此音频无法在本机生成短波形');
    }
    const audio = new OfflineAudioContext(1, 1, 8000);
    const samples = await audio.decodeAudioData(await blob.arrayBuffer());
    if (signal.aborted) throw new Error('已关闭');
    const channels = Array.from({ length: Math.min(8, samples.numberOfChannels) }, (_, index) => samples.getChannelData(index));
    return { kind: 'audio', peaks: waveformPeaks(channels, 16) };
  } finally {
    media.removeAttribute('src');
    try { media.load(); } finally { URL.revokeObjectURL(url); }
  }
}

// Decode one thumbnail at a time. The cached result lives on its scoped card
// and contains only a small JPEG or sixteen peak values.
let queue = Promise.resolve();
export function BetaMediaThumbnail({ identity, sourceScope, kind, visible, previewBlob, byteLength, load }: Props) {
  const slot = useRef<HTMLSpanElement>(null);
  const read = useRef(load);
  read.current = load;
  const [near, setNear] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ identity: string; sourceScope?: object; value?: Thumbnail; failed?: boolean }>();
  const selected = visible && result?.identity === identity && result.sourceScope === sourceScope ? result : undefined;
  useEffect(() => {
    const element = slot.current;
    if (!visible || !element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, [identity, visible]);
  const needed = visible && !selected && (attempt > 0 || !!previewBlob || (near && byteLength <= 4 * 1024 * 1024));
  useEffect(() => {
    if (!needed) return;
    const controller = new AbortController();
    const loadOriginal = read.current;
    queue = queue.then(async () => {
      if (controller.signal.aborted) return;
      try {
        const blob = previewBlob ?? await loadOriginal();
        if (controller.signal.aborted || blob.size !== byteLength) throw new Error('原件已变化');
        const value = await localThumbnail(blob, kind, controller.signal);
        if (!controller.signal.aborted) setResult({ identity, sourceScope, value });
      } catch {
        if (!controller.signal.aborted) setResult({ identity, sourceScope, failed: true });
      }
    });
    return () => controller.abort();
  }, [needed, attempt, byteLength, kind, identity, sourceScope, previewBlob]);
  const value = selected?.value;
  return <span className="inline-flex flex-col items-start gap-1">
    <span ref={slot} aria-label={kind === 'audio' ? '音频波形' : '视频首帧'} className="inline-flex h-[54px] w-[54px] shrink-0 items-center justify-center gap-px overflow-hidden rounded-lg bg-muted/15 text-brand-accent">
      {value?.kind === 'video' ? <img src={value.frame} alt="视频首帧" className="h-full w-full object-contain" /> :
        value?.kind === 'audio' ? value.peaks.map((peak, i) => <i key={i} aria-hidden="true" className="w-0.5 rounded-full bg-current" style={{ height: Math.max(1, Math.round(peak * 46)) }} />) :
        kind === 'audio' ? <Music2 size={16} /> : <Video size={16} />}
    </span>
    {selected?.failed && <button type="button" className="text-xs underline" onClick={() => { setResult(undefined); setAttempt(n => n + 1); }}>重试缩略图</button>}
  </span>;
}
