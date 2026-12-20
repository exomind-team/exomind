import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BetaSettingsPage } from '@/beta/BetaSettingsPage';
import { betaDesktopPreferences } from '@/beta/desktop-preferences';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }));

afterEach(() => { cleanup(); invoke.mockReset(); });

const preferences = {
  shortcut: 'control+alt+KeyE', registered_shortcut: 'control+alt+KeyE',
  registered_shortcuts: ['control+alt+KeyE'], quick_focus: true, error: null,
  shortcut_hide_to_tray: true, tray_ready: true,
};

it('locates the tray preference and uses the confirmed native value independently of quick focus', async () => {
  let current = preferences;
  invoke.mockImplementation(async (command, args) => {
    if (command === 'beta_set_desktop_shortcut_hide_to_tray') {
      current = { ...current, shortcut_hide_to_tray: args.enabled };
    }
    return command.startsWith('beta_desktop_') || command === 'beta_set_desktop_shortcut_hide_to_tray' ? current : null;
  });
  render(<BetaSettingsPage profileName="测试" diagnosticsClient={null} deadlineAlerts={null}/>);
  const search = await screen.findByRole('searchbox', { name: '搜索设置' });
  fireEvent.change(search, { target: { value: '最小化' } });
  fireEvent.click(await screen.findByRole('button', { name: '定位到快捷键隐藏到托盘' }));
  expect(screen.getByText(/主窗口失焦时先显示并聚焦；已有焦点时才隐藏到托盘/)).toBeInTheDocument();
  const toggle = screen.getByTestId('beta-shortcut-hide-to-tray-switch');
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(toggle);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('beta_set_desktop_shortcut_hide_to_tray', { enabled: false }));
  await waitFor(() => expect(screen.getByTestId('beta-shortcut-hide-to-tray-switch')).toHaveAttribute('aria-checked', 'false'));
  expect(betaDesktopPreferences.get()).toMatchObject({ shortcut: preferences.shortcut, quick_focus: true });
  expect(invoke).not.toHaveBeenCalledWith('beta_set_desktop_shortcut', expect.anything());
});

it('reports missing tray support and restores the confirmed switch after a failed save', async () => {
  invoke.mockImplementation(async command => {
    if (command === 'beta_set_desktop_shortcut_hide_to_tray') throw new Error('本机写入失败');
    if (command === 'beta_desktop_preferences') return { ...preferences, tray_ready: false };
    return null;
  });
  render(<BetaSettingsPage profileName="测试" diagnosticsClient={null} deadlineAlerts={null}/>);
  await screen.findByText(/系统托盘未就绪/);
  fireEvent.click(screen.getByTestId('beta-shortcut-hide-to-tray-switch'));
  await screen.findByText(/快捷键隐藏方式未能保存/);
  expect(screen.getByTestId('beta-shortcut-hide-to-tray-switch')).toHaveAttribute('aria-checked', 'true');
  expect(betaDesktopPreferences.get()).toMatchObject({ tray_ready: false, shortcut_hide_to_tray: true });
});
