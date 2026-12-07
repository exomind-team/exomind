// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BetaDisplayWarning } from '@/beta/BetaDisplayWarning';
import { useMobileDisplayWarning } from '@/beta/use-mobile-display-warning';

const apply = vi.hoisted(() => ({ current: vi.fn<() => Promise<void>>() }));
vi.mock('@/beta/initialization', () => ({
  applyBetaMobileDisplayPreference: () => apply.current(),
}));

beforeEach(() => { apply.current = vi.fn(async () => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('startup display warning', () => {
  it('stays silent when the native preference applies', async () => {
    const { result } = renderHook(() => useMobileDisplayWarning(true));
    await waitFor(() => expect(apply.current).toHaveBeenCalledOnce());
    expect(result.current.visible).toBe(false);
  });

  it('does not call native at all when the warning is disabled', async () => {
    const { result } = renderHook(() => useMobileDisplayWarning(false));
    await act(async () => {});
    expect(apply.current).not.toHaveBeenCalled();
    expect(result.current.visible).toBe(false);
  });

  it('keeps the failure retryable and clears it once a retry succeeds', async () => {
    apply.current = vi.fn()
      .mockRejectedValueOnce(new Error('JNI timeout'))
      .mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useMobileDisplayWarning(true));
    await waitFor(() => expect(result.current.visible).toBe(true));
    expect(result.current.error).toContain('JNI timeout');

    act(() => { void result.current.retry(); });
    await waitFor(() => expect(result.current.visible).toBe(false));
    expect(apply.current).toHaveBeenCalledTimes(2);
  });

  it('restores a dismissed warning when a new retry fails again', async () => {
    apply.current = vi.fn().mockRejectedValue(new Error('still failing'));
    const { result } = renderHook(() => useMobileDisplayWarning(true));
    await waitFor(() => expect(result.current.visible).toBe(true));

    act(() => result.current.dismiss());
    expect(result.current.visible).toBe(false);

    act(() => { void result.current.retry(); });
    await waitFor(() => expect(result.current.visible).toBe(true));
    expect(result.current.error).toContain('still failing');
  });
});

describe('display warning banner', () => {
  it('exposes retry and dismiss without claiming the setting was applied', () => {
    const retry = vi.fn();
    const dismiss = vi.fn();
    render(<BetaDisplayWarning error="JNI timeout" retrying={false} onRetry={retry} onDismiss={dismiss} />);
    expect(screen.getByTestId('beta-display-warning')).toHaveTextContent('系统栏显示设置未能应用：JNI timeout');
    fireEvent.click(screen.getByTestId('beta-display-retry'));
    fireEvent.click(screen.getByTestId('beta-display-dismiss'));
    expect(retry).toHaveBeenCalledOnce();
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it('disables the retry button while a retry is in flight', () => {
    render(<BetaDisplayWarning error="JNI timeout" retrying onRetry={() => {}} onDismiss={() => {}} />);
    expect(screen.getByTestId('beta-display-retry')).toBeDisabled();
    expect(screen.getByTestId('beta-display-retry')).toHaveTextContent('正在重试…');
  });
});
