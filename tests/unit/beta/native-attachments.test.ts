import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { pickNativeImages, pickNativeFiles } from '@/beta/native-attachments';

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {},
  invoke: vi.fn(),
}));

describe('native attachment picker routing', () => {
  it('uses the dedicated image picker command for album selection', async () => {
    vi.mocked(invoke).mockResolvedValueOnce([{ path: 'a.jpg', name: 'a.jpg', size: 1, type: 'image/jpeg' }]);
    await expect(pickNativeImages()).resolves.toEqual([{ kind: 'native_file', path: 'a.jpg', name: 'a.jpg', size: 1, type: 'image/jpeg' }]);
    expect(invoke).toHaveBeenCalledWith('beta_pick_attachment_images');
  });

  it('keeps generic files on the generic picker command', async () => {
    vi.mocked(invoke).mockResolvedValueOnce([{ path: 'note.txt', name: 'note.txt', size: 1, type: 'text/plain' }]);
    await expect(pickNativeFiles(true)).resolves.toEqual([{ kind: 'native_file', path: 'note.txt', name: 'note.txt', size: 1, type: 'text/plain' }]);
    expect(invoke).toHaveBeenCalledWith('beta_pick_attachment_files', { multiple: true });
  });
});
