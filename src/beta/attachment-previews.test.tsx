// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BetaAttachmentCard, BetaOpenWithButton } from './BetaAttachmentCard';
import { BetaTextPreview } from './BetaTextPreview';
import { BetaImagePreview } from './BetaImagePreview';
import { BetaMediaPreview } from './BetaMediaPreview';
import { waveformPeaks } from './BetaMediaThumbnail';
import { evaluateMediaPreview } from './media-preview';
import { highlightPreviewPage, previewLanguage } from './text-preview-highlight';
import { collectVerifiedPrefix } from './original-download';
import { decodeTextPreview } from './text-preview';
import type { BetaClient } from './client';
import { previewFailureMessage } from './attachment-preview-error';

afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe('真实原件的展示分流', () => {
  it('按槽宽重采样且保留瞬时峰值和第二声道', () => {
    expect(waveformPeaks([Float32Array.of(0, -1, 0, 0), Float32Array.of(0, 0, .5, 0)], 2)).toEqual([1, .5]);
  });

  it('视频必须匹配本机能力、容器与预算', () => {
    const video = { fileName: 'short.mp4', mediaType: 'video/mp4', byteLength: 99, canPlayType: () => 'maybe' };
    expect(evaluateMediaPreview(video).kind).toBe('supported');
    expect(evaluateMediaPreview({ ...video, canPlayType: () => '' }).kind).toBe('unsupported-browser');
    expect(evaluateMediaPreview({ ...video, fileName: 'list.m3u8' }).kind).toBe('unsupported-format');
    expect(evaluateMediaPreview({ ...video, byteLength: 32 * 1024 * 1024 }).kind).toBe('too-large');
  });

  it.each([['a.json','"key":true'],['a.md','# 标题'],['a.rs','fn f() {}'],['a.py','def run():'],['a.csv','"a",2'],['a.log','WARN 2026-01-01']])(
    '格式着色保留每个字符：%s', (name, sample) => {
      const tokens = highlightPreviewPage(sample, previewLanguage(name, 'text/plain'));
      expect(tokens.map(t => t.text).join('')).toBe(sample);
      expect(tokens.some(t => t.style)).toBe(true);
    });
  it('纯文本保持原样，失败回执不泄露原始消息', () => {
    expect(highlightPreviewPage('<script>literal</script>', '纯文本')).toEqual([{ text: '<script>literal</script>' }]);
    expect(previewFailureMessage(new Error('private-file-path'))).not.toContain('private-file-path');
  });

  it('只保留前缀时仍核对整个原件的摘要', async () => {
    const original = { original_id: 'a', byte_length: 3, file_name: 'a.txt', media_type: 'text/plain',
      sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }; // abc
    const readOriginal = vi.fn().mockResolvedValueOnce(Uint8Array.of(97,98,99)).mockResolvedValueOnce(Uint8Array.of(97,98,100));
    const client = { originals: { readOriginal } } as unknown as BetaClient;
    expect((await collectVerifiedPrefix(client, 'P', original, 1)).size).toBe(1);
    await expect(collectVerifiedPrefix(client, 'P', original, 1)).rejects.toMatchObject({ code: 'original_integrity' });
  });
  it('预览截断点落在 UTF-8 字符中间时只显示完整字符', async () => {
    const bytes = Uint8Array.of(97, 0xe4, 0xb8);
    const blob = Object.assign(new Blob([bytes]), { arrayBuffer: async () => bytes.buffer });
    expect(await decodeTextPreview(blob, 3, true)).toBe('a');
    await expect(decodeTextPreview(blob, 3)).rejects.toThrow();
  });

  it('文本读取失败可重试；重试显示只读原文，有明确关闭出口', async () => {
    const text = '{"key":"<img>"}';
    const bytes = new TextEncoder().encode(text);
    const blob = Object.assign(new Blob([text]), { arrayBuffer: async () => bytes.buffer });
    const load = vi.fn().mockRejectedValueOnce(new Error('private')).mockResolvedValue(blob);
    render(<BetaTextPreview identity="a" fileName="a.json" mediaType="application/json" byteLength={bytes.length} load={load} />);
    fireEvent.click(screen.getByRole('button', { name: '预览文本 a.json' }));
    expect(await screen.findByText('重试预览')).toBeTruthy();
    fireEvent.click(screen.getByText('重试预览'));
    expect((await screen.findByTestId('beta-text-preview-body')).textContent).toBe(text);
    expect(screen.queryByRole('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('图片缺失后仍可重试或关闭', async () => {
    const load = vi.fn().mockResolvedValue(null);
    render(<BetaImagePreview identity="img" fileName="a.png" mediaType="image/png" byteLength={6} load={load} />);
    fireEvent.click(screen.getByRole('button', { name: '预览图片 a.png' }));
    fireEvent.click(await screen.findByRole('button', { name: '重新预览' }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('视频在点击后读取，失败重试后呈现原生播放器并在关闭时释放 URL', async () => {
    const revoke = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = () => 'blob:synthetic';
      static revokeObjectURL = revoke;
    });
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const load = vi.fn().mockRejectedValueOnce(new Error('private')).mockResolvedValue(new Blob(['x'], { type: 'video/mp4' }));
    render(<BetaMediaPreview identity="v" fileName="a.mp4" mediaType="video/mp4" byteLength={1} load={load}/>);
    fireEvent.click(screen.getByRole('button', { name: '预览视频 a.mp4' }));
    fireEvent.click(await screen.findByRole('button', { name: '重试预览' }));
    const video = await screen.findByTestId('beta-media-element') as HTMLVideoElement;
    expect(video.tagName).toBe('VIDEO');
    expect(video.controls).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('beta-media-element')).toBeNull();
    expect(revoke).toHaveBeenCalled();
  });
});

describe('文件操作保留用户手势与权限', () => {
  const props = { identity: 'p/file', ready: true, visible: true, fileName: 'example.zip', mediaType: 'application/zip', byteLength: 1, load: async () => new Blob(['x']) };
  it('普通点击从打开方式交给宿主；取消不会发送打开请求', () => {
    const open = vi.fn(); const cancel = vi.fn();
    render(<BetaAttachmentCard {...props}><BetaOpenWithButton fileName={props.fileName} openSystem={open} onCancel={cancel}/><span data-beta-attachment-name>文件名</span></BetaAttachmentCard>);
    fireEvent.click(screen.getByText('文件名'));
    fireEvent.click(screen.getByText('取消打开'));
    expect(cancel).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('文件名'));
    fireEvent.click(screen.getByText('使用系统应用打开'));
    expect(open).toHaveBeenCalledOnce();
  });
  it('右键仅打开分享面板，显式分享后按系统回执显示取消', async () => {
    const nativeShare = vi.fn().mockResolvedValue('cancelled');
    render(<BetaAttachmentCard {...props} nativeShare={nativeShare}><span>附件</span></BetaAttachmentCard>);
    fireEvent.contextMenu(screen.getByText('附件'));
    expect(nativeShare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '系统分享' }));
    expect(await screen.findByText('已取消分享准备')).toBeTruthy();
  });
  it('长按触发展示，移动则取消手势', () => {
    vi.useFakeTimers();
    render(<BetaAttachmentCard {...props}><span>附件</span></BetaAttachmentCard>);
    const target = screen.getByText('附件');
    function pointer(type: string, x: number) {
      fireEvent(target, Object.assign(new MouseEvent(type, { clientX: x, clientY: 0, bubbles: true, button: 0 }), { pointerId: 1, pointerType: 'touch', isPrimary: true }));
    }
    pointer('pointerdown', 0); pointer('pointermove', 12);
    act(() => { vi.advanceTimersByTime(700); });
    expect(screen.queryByRole('dialog')).toBeNull();
    pointer('pointerdown', 0);
    act(() => { vi.advanceTimersByTime(700); });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
