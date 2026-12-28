import { StrictMode, useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BetaNativeStartup } from '@/beta/BetaNativeStartup';
import { deferred } from './fixtures';

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const probes = () => native.invoke.mock.calls.filter(([cmd]) => cmd === 'beta_native_ready').length;
const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  fireEvent(document, new Event('visibilitychange'));
}

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: native.invoke }));

function StartupConsumer() {
  useEffect(() => {
    void native.invoke('beta_status');
    void native.invoke('mobile_fullscreen_set');
  }, []);
  return <p>档案已打开</p>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { ...navigator, userAgent: 'Android' });
  native.invoke.mockReset();
});

afterEach(() => {
  cleanup();
  if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden);
  else Reflect.deleteProperty(document, 'hidden');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Android Beta startup', () => {
  it('holds the entire workspace and system bar write until the native host is ready', async () => {
    let ready = false;
    native.invoke.mockImplementation(async () => ready);
    render(<StrictMode><BetaNativeStartup><StartupConsumer /></BetaNativeStartup></StrictMode>);
    await act(() => vi.advanceTimersByTimeAsync(6500));
    expect(native.invoke.mock.calls.every(([command]) => command === 'beta_native_ready')).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('6 秒');
    ready = true;
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(screen.getByText('档案已打开')).toBeInTheDocument();
    expect(native.invoke).toHaveBeenCalledWith('beta_status');
    expect(native.invoke).toHaveBeenCalledWith('mobile_fullscreen_set');
  });

  it('recovers a rejected cold-start probe without opening the workspace on a subsequent false', async () => {
    native.invoke.mockRejectedValueOnce(new Error('private Android path')).mockResolvedValueOnce(false).mockResolvedValue(true);
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(0);
    expect(screen.getByRole('status')).toHaveTextContent('自动重试');
    expect(document.body).not.toHaveTextContent('private Android path');
    await advance(250);
    expect(native.invoke.mock.calls).toEqual([['beta_native_ready'], ['beta_native_ready']]);
    await advance(1000);
    expect(screen.getByText('档案已打开')).toBeVisible();
    expect(native.invoke.mock.calls.slice(-2)).toEqual([['beta_status'], ['mobile_fullscreen_set']]);
    const calls = probes();
    await advance(31000);
    expect(probes()).toBe(calls);
  });

  it('allows one fresh check for an unanswered probe and never accepts its late reply', async () => {
    const old = deferred<boolean>(); const fresh = deferred<boolean>();
    native.invoke.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise).mockResolvedValue(true);
    render(<StrictMode><BetaNativeStartup><StartupConsumer /></BetaNativeStartup></StrictMode>);
    await advance(0);
    expect(probes()).toBe(1);
    await advance(3500);
    expect(probes()).toBe(2);
    await act(async () => old.resolve(true));
    expect(screen.queryByText('档案已打开')).toBeNull();
    expect(native.invoke).not.toHaveBeenCalledWith('mobile_fullscreen_set');
    await act(async () => fresh.resolve(true));
    expect(screen.getByText('档案已打开')).toBeVisible();
  });

  it('bounds a stuck startup, ignores late readiness and retries only on request after timeout', async () => {
    const stalled = deferred<boolean>();
    native.invoke.mockReturnValue(stalled.promise);
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(29999);
    expect(screen.getByRole('status')).toHaveTextContent('29 秒');
    expect(probes()).toBe(2);
    await advance(1);
    expect(screen.getByRole('alert')).toHaveTextContent('未能确认');
    expect(screen.getByRole('alert')).toHaveTextContent('未收到回应');
    await advance(30000);
    expect(probes()).toBe(2);
    await act(async () => stalled.resolve(true));
    expect(screen.queryByText('档案已打开')).toBeNull();
    native.invoke.mockResolvedValue(true);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '重新检查' })));
    expect(screen.getByText('档案已打开')).toBeInTheDocument();
  });

  it('recovers when the first IPC reply is lost but the host is already available', async () => {
    native.invoke.mockReturnValueOnce(deferred<boolean>().promise).mockResolvedValue(true);
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(3500);
    expect(screen.getByText('档案已打开')).toBeVisible();
    expect(probes()).toBe(2);
  });

  it('backs off within a single budget instead of continuously checking a starting host', async () => {
    native.invoke.mockResolvedValue(false);
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(30000);
    expect(probes()).toBeGreaterThan(1);
    expect(probes()).toBeLessThanOrEqual(33);
    expect(screen.getByRole('alert')).toHaveTextContent('仍未就绪');
    expect(native.invoke).not.toHaveBeenCalledWith('beta_status');
  });

  it('rechecks window availability once but never opens on a repeated refusal or a malformed response', async () => {
    native.invoke.mockRejectedValue({ code: 'forbidden', message: 'private origin' });
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(30000);
    expect(probes()).toBe(2);
    expect(screen.getByRole('alert')).toHaveTextContent('窗口来源');
    expect(document.body).not.toHaveTextContent('private origin');
    native.invoke.mockResolvedValue('true');
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    await advance(0);
    expect(screen.getByRole('alert')).toHaveTextContent('回应格式');
    expect(native.invoke.mock.calls.every(([command]) => command === 'beta_native_ready')).toBe(true);
  });

  it('stops explicitly, isolates the next manual check and disposes all scheduled work', async () => {
    const old = deferred<boolean>();
    native.invoke.mockReturnValueOnce(old.promise).mockResolvedValue(false);
    const view = render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: '停止等待' }));
    expect(screen.getByRole('alert')).toHaveTextContent('已停止等待');
    setHidden(true); setHidden(false);
    await advance(31000);
    expect(probes()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    await advance(0);
    await act(async () => old.resolve(true));
    expect(screen.getByRole('status')).toHaveTextContent('0 秒');
    expect(screen.queryByText('档案已打开')).toBeNull();
    view.unmount();
    setHidden(true); setHidden(false);
    await advance(31000);
    expect(probes()).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the foreground budget through a long background interval and checks again on return', async () => {
    const old = deferred<boolean>();
    native.invoke.mockReturnValueOnce(old.promise).mockResolvedValue(true);
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(1000);
    setHidden(true);
    await act(async () => old.resolve(true));
    await advance(40000);
    expect(native.invoke.mock.calls).toEqual([['beta_native_ready']]);
    expect(screen.queryByRole('alert')).toBeNull();
    setHidden(false);
    await advance(0);
    expect(screen.getByText('档案已打开')).toBeVisible();
    expect(probes()).toBe(2);
  });

  it('does not spend or reset the foreground budget while hidden, even when no reply arrives', async () => {
    setHidden(true);
    native.invoke.mockReturnValue(deferred<boolean>().promise);
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(40000);
    expect(probes()).toBe(0);
    setHidden(false);
    await advance(10000);
    expect(probes()).toBe(2);
    for (let i = 0; i < 3; i++) {
      setHidden(true);
      await advance(40000);
      setHidden(false);
      await advance(1000);
    }
    await advance(16999);
    expect(screen.getByRole('status')).toHaveTextContent('29 秒');
    await advance(1);
    expect(screen.getByRole('alert')).toHaveTextContent('前台等待已达 30 秒');
    expect(probes()).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns control after repeated IPC errors, with a clean retry and no raw error details', async () => {
    native.invoke.mockRejectedValue(new Error('private detail'));
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await advance(30000);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('检查未能完成');
    expect(alert).not.toHaveTextContent('private detail');
    const count = probes();
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThanOrEqual(33);
    await advance(60000);
    expect(probes()).toBe(count);
    native.invoke.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    await advance(0);
    expect(screen.getByText('档案已打开')).toBeVisible();
  });

  it('keeps the desktop shell unmounted while the host is starting or owned elsewhere', async () => {
    vi.stubGlobal('navigator', { ...navigator, userAgent: 'Windows' });
    native.invoke.mockResolvedValueOnce(false).mockRejectedValueOnce({ code: 'root_in_use', message: 'state not managed' });
    render(<BetaNativeStartup><StartupConsumer/></BetaNativeStartup>);
    await advance(1000);
    expect(screen.queryByText('档案已打开')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('已有外心正在使用这份资料');
    expect(document.body).not.toHaveTextContent('state not managed');
    expect(native.invoke.mock.calls).toEqual([['beta_native_ready'], ['beta_native_ready']]);
    native.invoke.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole('button', { name: '重新打开' }));
    expect(native.invoke).toHaveBeenCalledWith('beta_retry_startup');
  });

  it('admits a ready desktop without waiting out the retry budget', async () => {
    vi.stubGlobal('navigator', { ...navigator, userAgent: 'Windows' });
    native.invoke.mockResolvedValue(true);
    render(<BetaNativeStartup><p>桌面档案</p></BetaNativeStartup>);
    await advance(0);
    expect(screen.getByText('桌面档案')).toBeInTheDocument();
    expect(probes()).toBe(1);
  });

  it('keeps the web demo independent of Native startup', () => {
    render(<BetaNativeStartup bypass><p>内存档案</p></BetaNativeStartup>);
    expect(screen.getByText('内存档案')).toBeInTheDocument();
    expect(native.invoke).not.toHaveBeenCalled();
  });
});
