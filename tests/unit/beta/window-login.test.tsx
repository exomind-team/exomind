import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BetaWindowLogin } from '@/beta/BetaWindowLogin';
import { deferred } from './fixtures';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
const profiles = [
  { profile_id: 'aaaaaaaa-1', display_name: '日记' },
  { profile_id: 'bbbbbbbb-2', display_name: '日记' },
];
const login = { profile: 'aaaaaaaa-1', subject: 'first-id', name: '阿青', local: true };
const view = {
  revision: 3, number: 2, active: null, waiting: null, release: null, taking: false, notice: null,
  sessions: [[1, { id: 'first', binding: 'main', primary: true, login }]] as [number, {id: string; binding: string; primary: boolean; login: typeof login}][],
};
function setup() {
  invoke.mockReset().mockResolvedValueOnce(profiles);
  const action = vi.fn(async () => {});
  const ui = render(<BetaWindowLogin view={view} action={action}/>);
  return { action, ...ui };
}
it('shows the actual login, waits explicitly, cancels, and confirms replacement separately', async () => {
  const { action, rerender } = setup();
  expect(await screen.findByText('阿青')).toBeVisible();
  expect(await screen.findByText(/aaaaaaaa · 日记/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '等待登录' }));
  expect(action).toHaveBeenCalledWith({ kind: 'wait', id: 'first' });
  rerender(<BetaWindowLogin view={{ ...view, waiting: 'first' }} action={action}/>);
  fireEvent.click(screen.getByRole('button', { name: '取消等待' }));
  expect(action).toHaveBeenLastCalledWith({ kind: 'cancel' });
  rerender(<BetaWindowLogin view={view} action={action}/>);
  fireEvent.click(screen.getByRole('button', { name: '替换窗口' }));
  expect(action).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: '确认替换' }));
  expect(action).toHaveBeenLastCalledWith({ kind: 'replace', id: 'first' });
});
it('selects profile before identity, distinguishes duplicate names and never logs in a busy pair', async () => {
  const { action } = setup();
  fireEvent.click(await screen.findByRole('button', { name: '进入新的登录' }));
  invoke.mockResolvedValueOnce([{ ...login, current: true }, { subject: 'second-id', name: '阿青', local: false, current: false }]);
  fireEvent.click(await screen.findByRole('button', { name: 'aaaaaaaa · 日记' }));
  expect(await screen.findByRole('button', { name: /阿青.*first-id/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /阿青.*second-i/ }));
  expect(action).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '登录此窗口' }));
  expect(action).toHaveBeenCalledWith({ kind: 'login', profile: 'aaaaaaaa-1', subject: 'second-id' });
});
it('does not retain a withdrawn identity after refreshing the chooser', async () => {
  const { action } = setup();
  fireEvent.click(await screen.findByRole('button', { name: '进入新的登录' }));
  invoke.mockResolvedValueOnce([{ subject: 'former-id', name: '旧署名', local: false }]);
  fireEvent.click(await screen.findByRole('button', { name: 'aaaaaaaa · 日记' }));
  fireEvent.click(await screen.findByRole('button', { name: /旧署名/ }));
  invoke.mockResolvedValueOnce([login]);
  fireEvent.click(screen.getByRole('button', { name: '刷新身份' }));
  expect(await screen.findByText(/没有其他可用身份/)).toBeVisible();
  const submit = screen.getByRole('button', { name: '登录此窗口' });
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(action).not.toHaveBeenCalled();
});

it('requires the first login to settle and never silently retargets a selected session', async () => {
  const { action, rerender } = setup();
  const extra = { id: 'other', binding: 'new', primary: false, login: { ...login, name: '另一位', subject: 's2' } };
  rerender(<BetaWindowLogin view={{ ...view, sessions: [[1, { id: 'first', binding: 'main', primary: true, login: null }]] }} action={action}/>);
  expect(await screen.findByRole('button', { name: '进入新的登录' })).toBeDisabled();
  rerender(<BetaWindowLogin view={{ ...view, sessions: [...view.sessions, [3, extra]] }} action={action}/>);
  fireEvent.click(screen.getByRole('button', { name: '窗口 3' }));
  fireEvent.click(screen.getByRole('button', { name: '替换窗口' }));
  rerender(<BetaWindowLogin view={view} action={action}/>);
  expect(screen.queryByRole('button', { name: '确认替换' })).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('已变化');
  expect(action).not.toHaveBeenCalled();
});

it('ignores an old profile response and keeps a retry path when the new lookup fails', async () => {
  const { action } = setup();
  const earlier = deferred<unknown>();
  invoke.mockReturnValueOnce(earlier.promise).mockRejectedValueOnce(new Error('private details'));
  fireEvent.click(await screen.findByRole('button', { name: '进入新的登录' }));
  fireEvent.click(await screen.findByRole('button', { name: 'aaaaaaaa · 日记' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: '返回选择档案' }));
  fireEvent.click(screen.getByRole('button', { name: 'bbbbbbbb · 日记' }));
  expect(await screen.findByRole('alert')).not.toHaveTextContent('private details');
  earlier.resolve([{ ...login, name: '过期回复' }]);
  await waitFor(() => expect(screen.getByRole('button', { name: '重试' })).toBeEnabled());
  expect(screen.queryByText('过期回复')).toBeNull();
  expect(action).not.toHaveBeenCalled();
});
