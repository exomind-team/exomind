import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { BetaJournalAttachments } from '@/beta/BetaJournalAttachments';
import type { BetaClient } from '@/beta/client';
import { asyncDraftLocks, fakeClient } from './fixtures';

// The journal card only offers the image-preview download action on desktop;
// this suite exercises the mobile share path.
vi.mock('@/ui/app/hooks/useIsDesktop', () => ({ useIsDesktop: () => false }));

const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: asyncDraftLocks() });
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks();
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
  else Reflect.deleteProperty(navigator, 'locks');
});

// A real 1x1 PNG: the preview path validates raster headers, so a fake header
// would only exercise the error branch.
const IMAGE_BYTES = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
const IMAGE_DIGEST = Array.from(sha256(IMAGE_BYTES), byte => byte.toString(16).padStart(2, '0')).join('');
const IMAGE = { original_id: 'image-original', sha256: IMAGE_DIGEST, byte_length: IMAGE_BYTES.length, file_name: 'album.png', media_type: 'image/png' };
const ARCHIVE = { original_id: 'archive-original', sha256: 'b'.repeat(64), byte_length: 8, file_name: 'bundle.zip', media_type: 'application/zip' };

function readableOriginals() {
  return {
    begin: vi.fn(), status: vi.fn(), write: vi.fn(), verify: vi.fn(), readStage: vi.fn(),
    readOriginal: vi.fn(async (_profile: string, _id: string, offset: number, length: number) => IMAGE_BYTES.slice(offset, offset + length)),
  };
}

function renderCard(original: typeof IMAGE, client: BetaClient) {
  return render(<BetaJournalAttachments client={client} deviceId="device-a" profileId="p" originals={[original]} visible />);
}

describe('journal attachment native share', () => {
  it('shares an image through the owned native action and reports only chooser handoff', async () => {
    const share = vi.fn(async () => 'system_chooser_opened' as const);
    const cancel = vi.fn(async () => true);
    const client = { ...fakeClient(), originalSharer: { share, cancel } } as BetaClient;
    renderCard(IMAGE, client);

    fireEvent.click(screen.getByRole('button', { name: '分享 album.png' }));

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share).toHaveBeenCalledWith('p', 'image-original', expect.any(String));
    expect(await screen.findByText('已打开系统分享；接收应用尚未确认发送')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '分享 album.png' })).toBeEnabled();
  });

  it('offers the same native share for a non-previewable file card', async () => {
    const share = vi.fn(async () => 'cancelled' as const);
    const client = { ...fakeClient(), originalSharer: { share, cancel: vi.fn(async () => true) } } as BetaClient;
    renderCard(ARCHIVE, client);

    fireEvent.click(screen.getByRole('button', { name: '分享 bundle.zip' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('分享准备已取消；原件保持不变')).toBeInTheDocument();
  });

  it('cancels only the exact prepared request and keeps the card', async () => {
    let finish: ((outcome: 'system_chooser_opened' | 'cancelled') => void) | undefined;
    const share = vi.fn(() => new Promise<'system_chooser_opened' | 'cancelled'>(resolve => { finish = resolve; }));
    const cancel = vi.fn(async (_requestId: string) => { finish?.('cancelled'); return true; });
    const client = { ...fakeClient(), originalSharer: { share, cancel } } as BetaClient;
    renderCard(IMAGE, client);

    fireEvent.click(screen.getByRole('button', { name: '分享 album.png' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const requestId = share.mock.calls[0][2];
    fireEvent.click(await screen.findByRole('button', { name: '取消分享准备 album.png' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith(requestId));
    expect(await screen.findByText('分享准备已取消；原件保持不变')).toBeInTheDocument();
    expect(screen.getByText('album.png')).toBeInTheDocument();
  });

  it('never renders a share action when the environment has no native sharer', () => {
    renderCard(IMAGE, fakeClient() as BetaClient);
    expect(screen.queryByRole('button', { name: '分享 album.png' })).not.toBeInTheDocument();
  });

  it('opens the image preview and shares from it through the same native path', async () => {
    const share = vi.fn(async () => 'system_chooser_opened' as const);
    const client = { ...fakeClient(), originals: readableOriginals(), originalSharer: { share, cancel: vi.fn(async () => true) } } as unknown as BetaClient;
    renderCard(IMAGE, client);
    fireEvent.click(screen.getByRole('button', { name: '预览图片 album.png' }));
    const dialog = await screen.findByRole('dialog');
    const shareButton = await within(dialog).findByRole('button', { name: '分享图片 album.png' });
    await act(async () => { fireEvent.click(shareButton); });
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(await within(dialog).findByText('已打开系统分享；接收应用尚未确认发送')).toBeInTheDocument();
  });
});
