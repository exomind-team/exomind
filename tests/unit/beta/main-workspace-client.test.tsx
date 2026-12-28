import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MainOverlayBridge } from '@/beta/overlay/MainOverlayBridge';
const native=vi.hoisted(()=>({invoke:vi.fn(async(_name:string,_args?:unknown)=>null),unlisten:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>true,invoke:native.invoke}));
vi.mock('@tauri-apps/api/event',()=>({listen:vi.fn(async()=>native.unlisten)}));
beforeEach(()=>{localStorage.clear();native.invoke.mockClear();native.unlisten.mockClear();});
afterEach(()=>vi.restoreAllMocks());

describe('B12-07: Main is an application client, never the overlay state owner',()=>{
  it('independent windows catch up after subscribing and only observe their own profile', async () => {
    const { listen } = await import('@tauri-apps/api/event');
    const refresh = vi.fn();
    const view = render(<MainOverlayBridge observeOnly profileId="P" onCommitted={refresh}/>);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    const [event, notify] = vi.mocked(listen).mock.calls.at(-1)!;
    expect(event).toBe('beta-workspace-committed');
    notify({ event, id: 1, payload: { profile_id: 'Q' } });
    expect(refresh).toHaveBeenCalledTimes(1);
    notify({ event, id: 2, payload: { profile_id: 'P' } });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(native.invoke).not.toHaveBeenCalled();
    view.unmount();
    expect(native.unlisten).toHaveBeenCalledOnce();
  });
  it('changing Main profile or unmounting cannot retarget, publish, execute for, or revoke the overlay',async()=>{
    const view=render(<MainOverlayBridge profileId="P" onCommitted={()=>{}}/>);
    await waitFor(()=>expect(native.invoke).toHaveBeenCalledWith('beta_workspace_preferences',expect.any(Object)));
    view.rerender(<MainOverlayBridge profileId="Q" onCommitted={()=>{}}/>);
    view.unmount();await Promise.resolve();
    expect(native.invoke.mock.calls.every(([name])=>name==='beta_workspace_preferences')).toBe(true);
    expect(native.unlisten).toHaveBeenCalled();
  });
});
