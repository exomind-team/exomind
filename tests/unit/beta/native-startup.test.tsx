import { StrictMode, useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BetaNativeStartup } from '@/beta/BetaNativeStartup';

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

  it('bounds a stuck startup, ignores late readiness and retries only on request', async () => {
    let release!: (ready: boolean) => void;
    native.invoke.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    render(<BetaNativeStartup><StartupConsumer /></BetaNativeStartup>);
    await act(() => vi.advanceTimersByTimeAsync(31000));
    expect(screen.getByRole('alert')).toHaveTextContent('未能确认');
    await act(async () => release(true));
    expect(screen.queryByText('档案已打开')).toBeNull();
    native.invoke.mockResolvedValue(true);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '重新检查' })));
    expect(screen.getByText('档案已打开')).toBeInTheDocument();
  });

  it('keeps the web demo independent of Native startup', () => {
    render(<BetaNativeStartup bypass><p>内存档案</p></BetaNativeStartup>);
    expect(screen.getByText('内存档案')).toBeInTheDocument();
    expect(native.invoke).not.toHaveBeenCalled();
  });
});
