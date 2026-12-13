import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BetaSettingsPage } from '@/beta/BetaSettingsPage';
import type { BetaDiagnosticsClient } from '@/beta/diagnostics-client';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }));

afterEach(cleanup);

it('locates settings by option without firing actions, remounting panels or searching private values', async () => {
  const disconnect = vi.fn();
  const sample = vi.fn();
  render(<BetaSettingsPage profileName="私有实验档案" onDisconnect={disconnect} deadlineAlerts={null}
    diagnosticsClient={{ sample, scanStorage: vi.fn(), cancelStorage: vi.fn() }}/>);
  const search = await screen.findByRole('searchbox', { name: '搜索设置' });
  const entry = screen.getByRole('button', { name: '查看运行诊断' });
  fireEvent.change(search, { target: { value: '私有实验档案' } });
  expect(screen.getByText(/没有匹配的设置/)).toBeVisible();
  fireEvent.change(search, { target: { value: '相册' } });
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
  expect(search).toHaveValue('相册');
  fireEvent.click(screen.getByRole('button', { name: '定位到当下快捷入口' }));
  expect(document.activeElement).toHaveAttribute('data-setting-id', 'beta-composer-shortcut');
  expect(search).toHaveValue('');
  fireEvent.change(search, { target: { value: '断开' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(document.activeElement).toHaveAttribute('data-setting-id', 'beta-disconnect');
  expect(disconnect).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: '引用' } });
  expect(screen.getByRole('button', { name: '定位到回复与批注' })).toBeVisible();
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(search).toHaveValue('');
  expect(screen.getByRole('button', { name: '查看运行诊断' })).toBe(entry);
  expect(sample).not.toHaveBeenCalled();
});

it('opens diagnostics from Settings on demand and restores the entry after close', async () => {
  const client: BetaDiagnosticsClient = {
    sample: vi.fn().mockRejectedValue(new Error('synthetic unavailable')),
    scanStorage: vi.fn(),
    cancelStorage: vi.fn(),
  };
  const view = render(<BetaSettingsPage profileName="Synthetic profile" deadlineAlerts={null} diagnosticsClient={client} />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(client.sample).not.toHaveBeenCalled();
  const entry = await screen.findByRole('button', { name: '查看运行诊断' });
  fireEvent.click(entry);
  expect(await screen.findByRole('dialog', { name: '运行诊断' })).toBeInTheDocument();
  await waitFor(() => expect(client.sample).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '关闭运行诊断' }));
  await waitFor(() => expect(entry).toHaveFocus());
  view.rerender(<BetaSettingsPage profileName="Synthetic profile" deadlineAlerts={null} diagnosticsClient={client} visible={false} />);
  view.rerender(<BetaSettingsPage profileName="Synthetic profile" deadlineAlerts={null} diagnosticsClient={client} visible />);
  expect(screen.queryByRole('dialog', { name: '运行诊断' })).not.toBeInTheDocument();
  expect(client.sample).toHaveBeenCalledTimes(1);
});
