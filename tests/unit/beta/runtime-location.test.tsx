import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { BetaRuntimeLocation } from '@/beta/BetaRuntimeLocation';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));

const location = {
  http_address: 'http://127.0.0.1:43344',
  listener_state: 'listening' as const,
  data_directory: 'C:\\synthetic\\beta-host',
  device_id: '33333333-3333-4333-8333-333333333333',
  runtime_id: '44444444-4444-4444-8444-444444444444',
  active_access_scope: 'local' as const,
  configured_access_scope: 'local' as const,
};

describe('Beta runtime access scope', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset().mockImplementation(async (command) => {
      if (command === 'beta_runtime_location') return location;
      if (command === 'beta_runtime_set_access_scope') {
        return { ...location, configured_access_scope: 'lan' };
      }
      throw new Error(`unexpected command ${command}`);
    });
  });

  it('offers local and LAN scopes, persists LAN, and distinguishes it from the active listener', async () => {
    render(<BetaRuntimeLocation />);
    fireEvent.click(await screen.findByRole('button', { name: '查看当前运行地址与资料目录' }));

    const local = await screen.findByRole('button', { name: '仅本机访问范围' });
    const lan = screen.getByRole('button', { name: '局域网访问范围' });
    expect(local).toHaveAttribute('aria-pressed', 'true');
    expect(lan).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(lan);

    await waitFor(() => expect(invoke).toHaveBeenCalledWith(
      'beta_runtime_set_access_scope',
      { accessScope: 'lan' },
    ));
    expect(lan).toHaveAttribute('aria-pressed', 'true');
    // The notice must name the face this setting actually governs. Calling it a
    // general "access scope" is what let a LAN-mode regression hide for weeks.
    expect(await screen.findByText(/重启外心后.*HTTP API.*局域网/)).toBeInTheDocument();
    expect(screen.getAllByText('局域网').length).toBeGreaterThan(0);
    expect(screen.getAllByText('仅本机').length).toBeGreaterThan(0);
  });

  it('discloses the unencrypted transport and offers a way back to the default', async () => {
    render(<BetaRuntimeLocation />);
    fireEvent.click(await screen.findByRole('button', { name: '查看当前运行地址与资料目录' }));

    // LAN is not the saved value yet, so no risk notice is shown.
    expect(screen.queryByTestId('beta-http-lan-risk')).not.toBeInTheDocument();

    const lan = await screen.findByRole('button', { name: '局域网访问范围' });
    await waitFor(() => expect(lan).not.toBeDisabled());
    fireEvent.click(lan);

    // The risk text must state both facts the user needs before consenting.
    await waitFor(() => expect(invoke).toHaveBeenCalledWith(
      'beta_runtime_set_access_scope',
      { accessScope: 'lan' },
    ));
    const risk = await screen.findByTestId('beta-http-lan-risk');
    expect(risk).toHaveTextContent(/传输不加密/);
    expect(risk).toHaveTextContent(/同一网段/);
    expect(screen.getByRole('button', { name: '恢复默认（仅本机）' })).toBeInTheDocument();
  });
});
