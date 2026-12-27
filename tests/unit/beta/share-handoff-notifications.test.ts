import { afterEach, expect, it, vi } from 'vitest';
import { nativeBetaShareHandoffsClient } from '@/beta/share-handoff-client';

const { plugin, listen } = vi.hoisted(() => ({ plugin: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ addPluginListener: plugin, invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen }));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

it('receives Android new-intent notifications and Rust completion events, and releases both', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 14');
  const unregister = vi.fn(async () => {}), unlisten = vi.fn();
  plugin.mockResolvedValue({ unregister });
  listen.mockResolvedValue(unlisten);
  const receive = vi.fn();
  const stop = await nativeBetaShareHandoffsClient().onAvailable(receive);
  expect(plugin).toHaveBeenCalledWith('exomind-android-share-handoff', 'beta-share-handoff-available', expect.any(Function));
  const android = plugin.mock.calls[0][2];
  const native = listen.mock.calls[0][1];
  android({ handoff_id: 'bad id' });
  android({ handoff_id: 'queued' });
  native({ payload: { handoff_id: 'ready' } });
  expect(receive.mock.calls).toEqual([['queued'], ['ready']]);
  stop();
  expect(unlisten).toHaveBeenCalledOnce();
  expect(unregister).toHaveBeenCalledOnce();
  android({ handoff_id: 'late' });
  expect(receive).toHaveBeenCalledTimes(2);
});

it.each(['plugin', 'application'])('keeps the other channel when %s registration fails', async failed => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 14');
  const release = vi.fn(), unregister = vi.fn(async () => {}), receive = vi.fn();
  listen.mockResolvedValue(release);
  plugin.mockResolvedValue({ unregister });
  (failed === 'plugin' ? plugin : listen).mockRejectedValueOnce(new Error('registration failed'));
  const stop = await nativeBetaShareHandoffsClient().onAvailable(receive);
  const notify = (id: string) => failed === 'plugin'
    ? listen.mock.calls[0][1]({ payload: { handoff_id: id } })
    : plugin.mock.calls[0][2]({ handoff_id: id });
  notify('ready');
  expect(receive).toHaveBeenCalledExactlyOnceWith('ready');
  expect(release).not.toHaveBeenCalled();
  expect(unregister).not.toHaveBeenCalled();
  stop();
  expect(failed === 'plugin' ? release : unregister).toHaveBeenCalledOnce();
  notify('late');
  expect(receive).toHaveBeenCalledOnce();
});

it('reports registration failure if neither Android notification path works', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android 14');
  listen.mockRejectedValueOnce(new Error('application unavailable'));
  plugin.mockRejectedValueOnce(new Error('plugin unavailable'));
  await expect(nativeBetaShareHandoffsClient().onAvailable(vi.fn())).rejects.toThrow('application unavailable');
});

it('does not open Android channels on desktop', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0');
  const unlisten = vi.fn();
  listen.mockResolvedValue(unlisten);
  const stop = await nativeBetaShareHandoffsClient().onAvailable(vi.fn());
  stop();
  expect(plugin).not.toHaveBeenCalled();
  expect(unlisten).toHaveBeenCalledOnce();
});
