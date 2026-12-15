import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BetaPeersPage } from '@/beta/BetaPeersPage';
import { samplePeers, STREAM_LIMIT } from '@/beta/PeerDiagnosticStream';
import { BetaApiError } from '@/beta/api-error';
import { BetaPeerJoinError } from '@/beta/peers-client';
import type { BetaInvitationPreview, BetaJoinResult, BetaNetworkScan, BetaPeerStatus, BetaPeersClient } from '@/beta/peers-client';
import { deferred } from './fixtures';

const P='11111111-1111-4111-8111-111111111111';
const Q='22222222-2222-4222-8222-222222222222';
const D='33333333-3333-4333-8333-333333333333';
const R='44444444-4444-4444-8444-444444444444';
const B='55555555-5555-4555-8555-555555555555';
const status=(profile=P):BetaPeerStatus=>({runtime_id:R,device_id:D,profile_id:profile,network_enabled:false,local_addresses:[],peers:[]});
function peers(){return{
  status:vi.fn(async(profile:string)=>status(profile)),nearbyCandidates:vi.fn<BetaPeersClient['nearbyCandidates']>(async()=>[]),setEnabled:vi.fn(async()=>{}),
  networkEnabled:vi.fn(async()=>true),
  environmentAlias:vi.fn<BetaPeersClient['environmentAlias']>(async()=>({device_id:D,effective_alias:'Studio PC',source:'os_default',custom_alias:null,max_chars:64})),
  setEnvironmentAlias:vi.fn<BetaPeersClient['setEnvironmentAlias']>(async alias=>({device_id:D,effective_alias:alias??'DESKTOP-0001',source:alias===null?'os_default':'custom',custom_alias:alias,max_chars:64})),
  scanScopes:vi.fn(async()=>[{scope_id:'eth0:192.168.1.0/24',interface_name:'eth0',kind:'physical_lan',prefix:24,eligible:true,network:'192.168.1.0/24',reason:null}]),
  scanNearby:vi.fn<BetaPeersClient['scanNearby']>(async()=>({scan_id:B,started_at_ms:1000,finished_at_ms:2000,stage:'complete',scopes:[],attempted:0,discovered:0,skipped:0,cancelled:false,discovered_addresses:[],peer_transport_count:0,peer_transport_candidates:[]})),
  scanStatus:vi.fn(async()=>({scan_id:B,started_at_ms:1000,finished_at_ms:2000,stage:'complete',scopes:[],attempted:0,discovered:0,skipped:0,cancelled:false,discovered_addresses:[],peer_transport_count:0,peer_transport_candidates:[]})),
  cancelScan:vi.fn(async()=>({scan_id:B,started_at_ms:1000,finished_at_ms:2000,stage:'cancelled',scopes:[],attempted:0,discovered:0,skipped:0,cancelled:true,discovered_addresses:[],peer_transport_count:0,peer_transport_candidates:[]})),
  createInvitation:vi.fn(async()=>({invitation_text:'opaque-secret',invitation_id:B,expires_at_ms:2000,local_addresses:[]})),
  inspectInvitation:vi.fn<BetaPeersClient['inspectInvitation']>(async()=>({profile_id:P,profile_name:'目标档案',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),expires_at_ms:Date.now()+20_000,compatible:true,endpoints:[]})),
  joinInvitation:vi.fn<BetaPeersClient['joinInvitation']>(async()=>({profile_id:P,peer_device_id:B,state:'pending'})),
  sync:vi.fn(async()=>{}),revoke:vi.fn(async()=>{}),
  forgetPairing:vi.fn<NonNullable<BetaPeersClient['forgetPairing']>>(async()=>{}),
  greetAddress:vi.fn<NonNullable<BetaPeersClient['greetAddress']>>(async(address)=>({address,device_id:B,fingerprint_sha256:'b'.repeat(64),service_version:'v2',schema:11})),
  pairingCheck:vi.fn<NonNullable<BetaPeersClient['pairingCheck']>>(async()=>[]),
  repairPairing:vi.fn<NonNullable<BetaPeersClient['repairPairing']>>(async()=>{}),
} satisfies BetaPeersClient;}
const props={profileId:Q,profileName:'原档案Q',runtimeId:R,deviceId:D};

function openPairing() {
  fireEvent.click(screen.getByRole('button', { name: '配对设备' }));
}

function renderPairing(page: Parameters<typeof render>[0]) {
  const view = render(page);
  openPairing();
  return view;
}

describe('Beta device joining UI',()=>{
  it('shows the issuer name and fingerprint before accepting an invitation',async()=>{
    const client=peers();
    client.inspectInvitation.mockResolvedValue({
      profile_id:P,profile_name:'目标档案',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),
      expires_at_ms:Date.now()+20_000,compatible:true,endpoints:[],issuer_alias:'客厅电脑',
    });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'synthetic-invitation'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText('来自 客厅电脑')).toBeInTheDocument();
    expect(screen.getByText(/TLS 指纹 aaaaaaaaaaaaaaaa/)).toBeInTheDocument();
    expect(client.joinInvitation).not.toHaveBeenCalled();
  });
  it('reads the clipboard in one click, with the explanation on hover instead of a dialog',async()=>{
    const client=peers();
    const readClipboardText=vi.fn(async()=>'clipboard-invitation');
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} readClipboardText={readClipboardText}/>);
    // The consent text is available, but only as a tooltip: no extra click.
    expect(screen.getByRole('img',{name:'剪贴板读取说明'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'从剪贴板粘贴'}));
    expect(await screen.findByText('加入「目标档案」')).toBeInTheDocument();
    expect(readClipboardText).toHaveBeenCalledOnce();
    expect(client.inspectInvitation).toHaveBeenCalledWith('clipboard-invitation');
    expect(screen.getByLabelText('另一设备的完整邀请')).toHaveValue('clipboard-invitation');
    expect(client.joinInvitation).not.toHaveBeenCalled();
    // No confirmation layer was inserted between the click and the read.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('does not replace newer invitation text or start a probe when a clipboard read arrives late', async () => {
    const client = peers();
    const read = deferred<string>();
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()} readClipboardText={() => read.promise}/>);
    fireEvent.click(screen.getByRole('button', { name: '从剪贴板粘贴' }));
    const field = screen.getByLabelText('另一设备的完整邀请');
    fireEvent.change(field, { target: { value: 'new manual input' } });
    await act(async () => read.resolve('earlier invitation'));
    expect(field).toHaveValue('new manual input');
    expect(client.inspectInvitation).not.toHaveBeenCalled();
  });
  it('keeps clipboard read failures explicit and leaves manual paste available',async()=>{
    const client=peers();
    const readClipboardText=vi.fn(async()=>{throw new Error('platform detail must not leak');});
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} readClipboardText={readClipboardText}/>);
    fireEvent.click(screen.getByRole('button',{name:'从剪贴板粘贴'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('无法读取剪贴板文字');
    expect(screen.getByRole('alert')).not.toHaveTextContent('platform detail');
    expect(client.inspectInvitation).not.toHaveBeenCalled();
    expect(screen.getByLabelText('另一设备的完整邀请')).toHaveValue('');
    expect(screen.getByRole('button',{name:'检查邀请'})).toBeDisabled();
  });
  it('keeps pin mismatch and timeout distinct while omitting addresses and invitation text from copied diagnostics',async()=>{
    const client=peers();
    const invitation='synthetic-invitation-secret';
    const copyText=vi.fn(async()=>{});
    const reports=[
      {endpoint:'192.0.2.17:43344',disposition:'identity_mismatch' as const,elapsed_ms:20,error_code:'pin_mismatch'},
      {endpoint:'10.40.0.9:43344',disposition:'unreachable' as const,elapsed_ms:2000,error_code:'timeout'},
    ];
    client.inspectInvitation.mockResolvedValue({
      profile_id:P,profile_name:'目标档案',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),
      expires_at_ms:Date.now()+20_000,compatible:true,endpoints:reports,
    });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:invitation}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await screen.findByText('加入「目标档案」');
    const resultList=screen.getByRole('list',{name:'连接来源检查结果'});
    expect(resultList).toHaveTextContent('pin_mismatch');
    expect(resultList).toHaveTextContent('timeout');
    fireEvent.click(screen.getByRole('button',{name:'复制连接诊断'}));
    await waitFor(()=>expect(copyText).toHaveBeenCalledOnce());
    const diagnostic=copyText.mock.calls[0][0];
    expect(diagnostic).toContain('pin_mismatch');
    expect(diagnostic).toContain('timeout');
    expect(diagnostic).not.toContain('192.0.2.17');
    expect(diagnostic).not.toContain('10.40.0.9');
    expect(diagnostic).not.toContain(invitation);
  });
  it('recovers an unreachable invitation through another route while retaining the invitation identity and old profile',async()=>{
    const client=peers(),joined=vi.fn(async()=>{});
    client.joinInvitation.mockRejectedValueOnce(new Error('邀请地址暂不可达'))
      .mockResolvedValue({profile_id:P,peer_device_id:B,state:'ready'});
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={joined}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'synthetic-invitation'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await screen.findByText('加入「目标档案」');
    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));
    await screen.findByText('邀请地址暂不可达');
    expect(joined).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'更换连接地址'}));
    fireEvent.change(screen.getByLabelText('其他连接地址'),{target:{value:'192.0.2.3:43344'}});
    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));
    await waitFor(()=>expect(joined).toHaveBeenCalledWith(P));
    expect(client.joinInvitation).toHaveBeenLastCalledWith('synthetic-invitation','192.0.2.3:43344');
    expect(client.createInvitation).not.toHaveBeenCalled();
  });
  it('pauses hidden observation and a late previous read cannot overwrite the resumed status',async()=>{
    const client=peers(),old=deferred<BetaPeerStatus>();
    client.status.mockImplementationOnce(()=>old.promise).mockResolvedValue({...status(Q),network_enabled:true});
    const view=render(<BetaPeersPage {...props} peers={client} visible={false} onJoined={vi.fn(async()=>{})}/>);
    expect(client.status).not.toHaveBeenCalled();
    view.rerender(<BetaPeersPage {...props} peers={client} visible onJoined={vi.fn(async()=>{})}/>);
    await waitFor(()=>expect(client.status).toHaveBeenCalledOnce());
    view.rerender(<BetaPeersPage {...props} peers={client} visible={false} onJoined={vi.fn(async()=>{})}/>);
    view.rerender(<BetaPeersPage {...props} peers={client} visible onJoined={vi.fn(async()=>{})}/>);
    await waitFor(()=>expect(screen.getByRole('switch',{name:'设备同步'})).toBeChecked());
    await act(async()=>{old.resolve(status(Q));await old.promise;});
    expect(screen.getByRole('switch',{name:'设备同步'})).toBeChecked();
    vi.useFakeTimers();
    try{
      view.rerender(<BetaPeersPage {...props} peers={client} visible={false} onJoined={vi.fn(async()=>{})}/>);
      await act(async()=>{await vi.advanceTimersByTimeAsync(6000);});
      expect(client.status).toHaveBeenCalledTimes(2);expect(client.sync).not.toHaveBeenCalled();expect(client.setEnabled).not.toHaveBeenCalled();
    }finally{view.unmount();vi.useRealTimers();}
  });
  it('requires authoritative network confirmation and does not optimistically mark enabled',async()=>{
    const client=peers();const enabled=deferred<void>();client.setEnabled.mockImplementationOnce(()=>enabled.promise);
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const control=await screen.findByRole('switch',{name:'设备同步'});expect(control).not.toBeChecked();
    fireEvent.click(control);expect(client.setEnabled).toHaveBeenCalledWith(true);expect(control).not.toBeChecked();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    await act(async()=>{enabled.resolve();await enabled.promise;});
    await waitFor(()=>expect(control).toBeChecked());
    expect(client.sync).not.toHaveBeenCalled();
  });
  it('edits the device-global environment alias and reports the saved source',async()=>{
    const client=peers();
    render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.click(screen.getByLabelText('本机名称与地址'));
    expect(await screen.findByTestId('beta-environment-alias')).toHaveTextContent('Studio PC');
    expect(screen.getByText(/来源：系统默认名称/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'编辑名称'}));
    const input=screen.getByLabelText('本机外心实例名');
    fireEvent.change(input,{target:{value:'Travel Room PC'}});
    fireEvent.click(screen.getByRole('button',{name:'保存名称'}));
    await waitFor(()=>expect(client.setEnvironmentAlias).toHaveBeenCalledWith('Travel Room PC'));
    expect(await screen.findByText('本机外心实例名已保存。')).toBeInTheDocument();
    expect(screen.getByTestId('beta-environment-alias')).toHaveTextContent('Travel Room PC');
    expect(screen.getByText(/来源：自定义名称/)).toBeInTheDocument();
  });
  it('does not save a device name while the IME is accepting a candidate', async () => {
    const client = peers();
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    fireEvent.click(screen.getByLabelText('本机名称与地址'));
    fireEvent.click(await screen.findByRole('button', { name: '编辑名称' }));
    const input = screen.getByLabelText('本机外心实例名');
    fireEvent.change(input, { target: { value: '书房' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(client.setEnvironmentAlias).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('本机外心实例名已保存。')).toBeInTheDocument();
  });

  it('keeps a failed alias save actionable and retries the same draft',async()=>{
    const client=peers(),copyText=vi.fn(async()=>{});
    client.setEnvironmentAlias.mockRejectedValueOnce(new BetaApiError('alias_unavailable','save failed'));
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    fireEvent.click(screen.getByLabelText('本机名称与地址'));
    await screen.findByTestId('beta-environment-alias');
    fireEvent.click(screen.getByRole('button',{name:'编辑名称'}));
    fireEvent.change(screen.getByLabelText('本机外心实例名'),{target:{value:'Retry PC'}});
    fireEvent.click(screen.getByRole('button',{name:'保存名称'}));
    expect(await screen.findByText(/实例名操作失败：save failed/)).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'复制名称诊断'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'复制名称诊断'}));
    await waitFor(()=>expect(copyText).toHaveBeenCalledWith(expect.stringContaining('code: alias_unavailable')));
    fireEvent.click(screen.getByRole('button',{name:'重试保存'}));
    await waitFor(()=>expect(client.setEnvironmentAlias).toHaveBeenCalledTimes(2));
    expect(client.setEnvironmentAlias).toHaveBeenLastCalledWith('Retry PC');
    expect(await screen.findByText('本机外心实例名已保存。')).toBeInTheDocument();
  });
  it('never lets an earlier network read re-enable scanning after pause', async () => {
    const client = peers();
    const beforePause = deferred<boolean>();
    client.networkEnabled.mockReturnValueOnce(beforePause.promise).mockResolvedValue(false);
    client.status.mockResolvedValueOnce({ ...status(Q), network_enabled: true }).mockResolvedValue(status(Q));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('switch', { name: '设备同步' }));
    await waitFor(() => expect(client.networkEnabled).toHaveBeenCalledTimes(2));
    await act(async () => beforePause.resolve(true));
    expect(screen.getByRole('button', { name: '扫描当前内网' })).toBeDisabled();
  });
  it('keeps Q selected while join is pending, and only ready invokes the profile switch',async()=>{
    const client=peers();const joined=vi.fn(async()=>{});
    const ready=vi.fn(async()=>({profile_id:P,peer_device_id:B,state:'ready' as const}));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={joined}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'opaque-secret'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText('加入「目标档案」')).toBeInTheDocument();
    expect(screen.getByText(/当前「原档案Q」会保留/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));
    expect(await screen.findByText(/加入尚待确认/)).toBeInTheDocument();expect(joined).not.toHaveBeenCalled();
    client.joinInvitation.mockImplementation(ready);
    fireEvent.click(screen.getByRole('button',{name:'继续查证加入'}));
    await waitFor(()=>expect(joined).toHaveBeenCalledWith(P));
  });
  it('discards a delayed P status after selecting Q',async()=>{
    const client=peers();const old=deferred<BetaPeerStatus>();client.status.mockImplementationOnce(()=>old.promise);
    const joined=vi.fn(async()=>{});
    const {rerender}=render(<BetaPeersPage {...props} profileId={P} profileName="P" peers={client} onJoined={joined}/>);
    rerender(<BetaPeersPage {...props} peers={client} onJoined={joined}/>);
    expect(await screen.findByRole('switch',{name:'设备同步'})).not.toBeChecked();
    await act(async()=>{old.resolve({...status(P),network_enabled:true});await old.promise;});
    expect(screen.getByRole('switch',{name:'设备同步'})).not.toBeChecked();
    expect(joined).not.toHaveBeenCalled();
  });
  it('lets an empty device inspect and join without inventing an unrelated profile',async()=>{
    const client=peers();render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'opaque-secret'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText('加入「目标档案」')).toBeInTheDocument();
    expect(client.status).not.toHaveBeenCalled();expect(client.createInvitation).not.toHaveBeenCalled();
    expect(screen.queryByRole('switch',{name:'设备同步'})).not.toBeInTheDocument();
  });
  it('does not let an old join result replace a newly pasted invitation',async()=>{
    const client=peers();const flight=deferred<BetaJoinResult>();client.joinInvitation.mockReturnValueOnce(flight.promise);const joined=vi.fn(async()=>{});
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={joined}/>);
    const input=screen.getByLabelText('另一设备的完整邀请');fireEvent.change(input,{target:{value:'old-invitation'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));await screen.findByText('加入「目标档案」');
    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));await waitFor(()=>expect(client.joinInvitation).toHaveBeenCalledTimes(1));
    fireEvent.change(input,{target:{value:'new-invitation'}});
    await act(async()=>{flight.resolve({profile_id:P,peer_device_id:B,state:'ready'});await flight.promise;});
    expect(joined).not.toHaveBeenCalled();expect(input).toHaveValue('new-invitation');expect(screen.queryByText('加入「目标档案」')).not.toBeInTheDocument();
  });
  it('automatically copies a freshly generated invitation through the supplied clipboard edge',async()=>{
    const client=peers();const copyText=vi.fn(async()=>{});
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);

    fireEvent.click(await screen.findByRole('button',{name:'生成邀请'}));

    expect(await screen.findByText('邀请已生成并复制到剪贴板')).toBeInTheDocument();
    expect(copyText).toHaveBeenCalledOnce();
    expect(copyText).toHaveBeenCalledWith('opaque-secret');
    expect(screen.getByLabelText('完整邀请')).toHaveValue('opaque-secret');
  });
  it('keeps a generated invitation visible when automatic copy fails and lets the user retry',async()=>{
    const client=peers();const copyText=vi.fn(async()=>{}).mockRejectedValueOnce(new Error('clipboard denied'));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);

    fireEvent.click(await screen.findByRole('button',{name:'生成邀请'}));

    expect(await screen.findByText(/邀请已生成，但自动复制失败/)).toBeInTheDocument();
    expect(screen.getByLabelText('完整邀请')).toHaveValue('opaque-secret');
    const retry=screen.getByRole('button',{name:'复制邀请'});
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(await screen.findByText('完整邀请已复制')).toBeInTheDocument();
    expect(copyText).toHaveBeenCalledTimes(2);
  });
  it('ignores copy feedback from an invitation owned by a previous profile scope',async()=>{
    const client=peers();const pending=deferred<void>();const copyText=vi.fn(()=>pending.promise);
    const view=renderPairing(<BetaPeersPage {...props} profileId={P} profileName="档案P" peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    fireEvent.click(await screen.findByRole('button',{name:'生成邀请'}));
    await waitFor(()=>expect(copyText).toHaveBeenCalledOnce());

    view.rerender(<BetaPeersPage {...props} peers={client} profileId={Q} profileName="档案Q" onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    await act(async()=>{pending.resolve();await pending.promise;});

    expect(screen.queryByText('邀请已生成并复制到剪贴板')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('完整邀请')).not.toBeInTheDocument();
  });
});

describe('Nearby device selection',()=>{
  it('can explicitly stop discovery again before joining or creating a profile',async()=>{
    const client=peers();
    render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.click(screen.getByRole('button',{name:'开启设备同步与发现'}));
    await waitFor(()=>expect(client.setEnabled).toHaveBeenCalledWith(true));
    await screen.findByText('设备同步与附近发现已开启；这不会授权其他设备。');
    fireEvent.click(screen.getByRole('button',{name:'关闭设备同步与发现'}));
    await waitFor(()=>expect(client.setEnabled).toHaveBeenCalledWith(false));
    expect(client.status).not.toHaveBeenCalled();
    expect(client.createInvitation).not.toHaveBeenCalled();
    expect(client.joinInvitation).not.toHaveBeenCalled();
  });
  it('uses a selected address only after the full invitation is checked and confirmed',async()=>{
    const address='127.0.0.1:43344';
    const client=peers();
    client.nearbyCandidates.mockResolvedValue([{
      device_id:B,fingerprint_sha256:'a'.repeat(64),effective_alias:'Tablet signed name',alias_source:'custom',alias_verification:'signed',alias_confirmed_at_ms:null,
      addresses:[address],expires_at_ms:Date.now()+20_000,verification_state:'unverified',
    }]);
    client.joinInvitation.mockResolvedValueOnce({profile_id:P,peer_device_id:B,state:'ready'});
    const joined=vi.fn(async()=>{});
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={joined}/>);

    expect(await screen.findByText('潜在设备')).toBeInTheDocument();
    expect(screen.getByText(/名称签名有效，尚未核对配对身份/)).toBeInTheDocument();
    expect(screen.getByText(/广播地址仍未验证/)).toBeInTheDocument();
    const invitation=screen.getByLabelText('另一设备的完整邀请');
    fireEvent.click(screen.getByRole('button',{name:/选择设备/}));
    expect(await screen.findByText(/已选择设备.*候选地址.*127\.0\.0\.1:43344/)).toBeInTheDocument();
    expect(client.inspectInvitation).not.toHaveBeenCalled();
    expect(client.joinInvitation).not.toHaveBeenCalled();

    fireEvent.change(invitation,{target:{value:'opaque-secret'}});
    expect(screen.getByText(/已选择设备.*候选地址.*127\.0\.0\.1:43344/)).toBeInTheDocument();
    expect(client.inspectInvitation).not.toHaveBeenCalled();
    expect(client.joinInvitation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText('加入「目标档案」')).toBeInTheDocument();
    expect(client.inspectInvitation).toHaveBeenCalledWith('opaque-secret');
    expect(client.joinInvitation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));
    await waitFor(()=>expect(client.joinInvitation).toHaveBeenCalledWith('opaque-secret',address));
    await waitFor(()=>expect(joined).toHaveBeenCalledWith(P));
  });

  it('clears a selected address when the inspected invitation names another device',async()=>{
    const address='127.0.0.1:43344';
    const otherIssuer='66666666-6666-4666-8666-666666666666';
    const client=peers();
    client.nearbyCandidates.mockResolvedValue([{
      device_id:B,fingerprint_sha256:'a'.repeat(64),effective_alias:'外心 44444444',alias_source:'stable_id',alias_verification:'none',alias_confirmed_at_ms:null,
      addresses:[address],expires_at_ms:Date.now()+20_000,verification_state:'unverified',
    }]);
    client.inspectInvitation.mockResolvedValueOnce({
      profile_id:P,profile_name:'目标档案',issuer_device_id:otherIssuer,
      fingerprint_sha256:'a'.repeat(64),expires_at_ms:Date.now()+20_000,compatible:true,endpoints:[],
    });
    client.joinInvitation.mockResolvedValueOnce({profile_id:P,peer_device_id:otherIssuer,state:'ready'});
    const joined=vi.fn(async()=>{});
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={joined}/>);

    expect(await screen.findByText('潜在设备')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/选择设备/}));
    const invitation=screen.getByLabelText('另一设备的完整邀请');
    fireEvent.change(invitation,{target:{value:'opaque-secret'}});
    expect(screen.getByText(/已选择设备.*候选地址.*127\.0\.0\.1:43344/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText('加入「目标档案」')).toBeInTheDocument();
    expect(screen.queryByText(/已选择设备.*候选地址.*127\.0\.0\.1:43344/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));
    await waitFor(()=>expect(client.joinInvitation).toHaveBeenCalled());
    expect(client.joinInvitation.mock.calls[0]).toEqual(['opaque-secret']);
    await waitFor(()=>expect(joined).toHaveBeenCalledWith(P));
  });
});

describe('Recovery for an already paired device', () => {
  const connected = {
    device_id: B, fingerprint_sha256: 'a'.repeat(64), effective_alias: '远端设备',
    alias_source: 'stable_id', alias_verification: 'none', alias_confirmed_at_ms: null,
    member_generation: 1, member_state: 'ready', connection_state: 'idle', endpoints: ['192.0.2.30:43345'],
    last_sync_at_ms: 900, last_error_code: null, event_sync: 'complete', originals_sync: 'unknown',
    join_evidence: 'ready_receipt',
  } satisfies BetaPeerStatus['peers'][number];

  it('does not reread the repair ledger on every unchanged poll', async () => {
    const client = peers();
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [connected] });
    vi.useFakeTimers();
    const view = render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    try {
      await act(async () => vi.advanceTimersByTimeAsync(6000));
      expect(client.status).toHaveBeenCalledTimes(4);
      expect(client.pairingCheck).toHaveBeenCalledTimes(1);
      client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [] });
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(client.pairingCheck).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole('button', { name: '刷新同步状态' }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(client.pairingCheck).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('keeps the direct link paired and identifies only declined relay directions', async () => {
    const client = peers();
    const source = '66666666-6666-4666-8666-666666666666';
    const copyText = vi.fn(async (_text: string) => {});
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [{
      ...connected, event_sync: 'pending', connection_state: 'waiting',
      last_exchange: { observed_at_ms: 900, sent_facts: 1, received_facts: 2, events_complete: false,
        declined_incoming: [source], declined_outgoing: [], local_projection_complete: true,
        peer_projection_complete: true, local_missing_originals: false, peer_missing_originals: false },
    }] });
    render(<BetaPeersPage {...props} peers={client} copyText={copyText} onJoined={vi.fn()}/>);
    const row = await screen.findByTestId(`peer-lane-${B}`);
    expect(row).toHaveTextContent('已配对');
    expect(row).toHaveTextContent('部分来源受限');
    expect(row).toHaveTextContent('收到 2');
    const inspector = screen.getByRole('region', { name: '远端设备 的同步与恢复操作' });
    expect(inspector).toHaveTextContent(/本机未接收.*66666666/);
    fireEvent.click(within(inspector).getByRole('button', { name: '复制同步诊断' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
    const diagnostic = copyText.mock.calls[0][0];
    expect(JSON.parse(diagnostic).last_exchange.declined_incoming_count).toBe(1);
    expect(diagnostic).not.toContain(source);
  });

  it('correlates a declined tablet source with its own pending evidence without exporting identifiers', async () => {
    const client = peers();
    const copyText = vi.fn(async (_text: string) => {});
    const source = { ...connected, device_id: P, effective_alias: '私人平板', member_state: 'pending' as const,
      member_issue: 'member_not_ready' as const, join_evidence: 'restricted_pending' as const, member_generation: 3 };
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [{
      ...connected, source_confirmations: [
        { origin_device_id: D, held_seq: 10, confirmed_seq: 10 },
        { origin_device_id: P, held_seq: 5, confirmed_seq: 2 },
      ], last_exchange: { observed_at_ms: 900, sent_facts: 1, received_facts: 0, events_complete: false,
        declined_incoming: [], declined_outgoing: [P], local_projection_complete: true,
        peer_projection_complete: true, local_missing_originals: false, peer_missing_originals: false },
    }, source] });
    render(<BetaPeersPage {...props} peers={client} copyText={copyText} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button', { name: '查看 远端设备 的同步与恢复操作' }));
    const inspector = screen.getByRole('region', { name: '远端设备 的同步与恢复操作' });
    fireEvent.click(within(inspector).getByRole('button', { name: '复制同步诊断' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
    const raw = copyText.mock.calls[0][0];
    const report = JSON.parse(raw);
    expect(report.source_confirmations[0].source).toBe('local');
    expect(report.source_confirmations[1]).toMatchObject({ source: 'source-1', held_seq: 5, confirmed_seq: 2,
      membership: 'pending', member_generation: 3, join_evidence: 'restricted_pending' });
    expect(report.last_exchange.declined_outgoing).toEqual(['source-1']);
    for (const secret of [D, P, B, Q, R, '私人平板', '192.0.2.30']) expect(raw).not.toContain(secret);
    fireEvent.click(screen.getByRole('button', { name: '查看 私人平板 的同步与恢复操作' }));
    expect(screen.getByRole('region', { name: '私人平板 的同步与恢复操作' })).toHaveTextContent('本机暂不接收其他设备转交的此来源记录');
  });

  it('reports pending target confirmations independently of a zero history gap and a zero-count exchange', async () => {
    const client = peers();
    const source = '66666666-6666-4666-8666-666666666666';
    const member = {
      ...connected, history_gaps: [],
      source_confirmations: [
        { origin_device_id: D, held_seq: 21, confirmed_seq: 12 },
        { origin_device_id: source, held_seq: 8, confirmed_seq: null },
      ],
      last_exchange: { observed_at_ms: 900, sent_facts: 0, received_facts: 0, events_complete: true,
        local_projection_complete: true, peer_projection_complete: null, local_missing_originals: false, peer_missing_originals: true },
    };
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [member] });
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    const row = await screen.findByTestId(`peer-lane-${B}`);
    expect(row).toHaveTextContent('发出 0');
    expect(row).toHaveTextContent('9 条待确认');
    expect(row).toHaveTextContent('1 个来源未回执');
    expect(row).not.toHaveTextContent('已同步');
    const inspector = screen.getByRole('region', { name: '远端设备 的同步与恢复操作' });
    expect(inspector).toHaveTextContent('转交缺口0 项');
    const summary = within(inspector).getByText('对端确认位置');
    fireEvent.click(summary);
    const sources = within(inspector).getByRole('list', { name: '按记录来源核对确认位置' });
    expect(sources).toHaveTextContent(/本机.*21.*12/);
    expect(sources).toHaveTextContent(/66666666.*8.*尚无确认/);
    expect(inspector).not.toHaveTextContent(/已丢失|全部送达/);
  });

  it('cancels the displayed attempt only and keeps an unrelated manual request and the route probe available', async () => {
    const client = peers();
    const attempt = {
      attempt_id: P, started_at_ms: Date.now() - 2500, finished_at_ms: null, manual: false, outcome: 'running' as const,
      current_address: connected.endpoints[0], current_stage: 'tls' as const, error_code: null,
      endpoint_index: 2, endpoint_count: 3, endpoints: [],
    };
    const active = { ...connected, connection_state: 'connecting' as const, last_outbound_attempt: attempt };
    const other = { ...connected, device_id: P, effective_alias: '手机' };
    const state = { ...status(Q), network_enabled: true, supports_address_sync: true, peers: [active, other] };
    client.status.mockResolvedValue(state);
    const result = deferred<boolean>();
    const cancelSync = vi.fn(() => result.promise);
    render(<BetaPeersPage {...props} peers={{ ...client, cancelSync }} onJoined={vi.fn()}/>);
    const row = await screen.findByTestId(`peer-lane-${B}`);
    expect(row).toHaveTextContent('核验 TLS 身份');
    expect(row).toHaveTextContent(connected.endpoints[0]);
    expect(row).toHaveTextContent(/已等待 \d+ 秒/);
    expect(screen.getByText('地址 2 / 3')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '停止本次同步' }));
    expect(cancelSync).toHaveBeenCalledWith(Q, B, P);
    expect(screen.getByRole('button', { name: `探测 ${connected.endpoints[0]}` })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '立即同步 手机' }));
    expect(client.sync).toHaveBeenCalledWith(Q, P);
    const next = { ...active, last_outbound_attempt: { ...attempt, attempt_id: R, current_stage: 'probe' as const } };
    client.status.mockResolvedValue({ ...state, peers: [next, other] });
    await act(async () => result.resolve(false));
    expect(await within(row).findByText('检查档案变化')).toBeVisible();
    expect(cancelSync).toHaveBeenCalledOnce();
    expect(client.revoke).not.toHaveBeenCalled();
    expect(client.setEnabled).not.toHaveBeenCalled();
  });

  it('uses the displayed route revision and asks before removing an address', async () => {
    const client = peers();
    const route = connected.endpoints[0];
    const revision = 'c'.repeat(64);
    const fallback = '192.0.2.30:43346';
    const member = { ...connected, route_revision: revision, endpoints: [fallback, route] };
    const state = { ...status(Q), network_enabled: true, supports_address_sync: true, peers: [member] };
    client.status.mockResolvedValue(state);
    const setRoutePreference = vi.fn(async () => {});
    render(<BetaPeersPage {...props} peers={{ ...client, setRoutePreference }} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button', { name: `优先使用 ${route}` }));
    expect(setRoutePreference).toHaveBeenCalledWith(Q, B, 1, route, 'prefer', revision);
    const remove = screen.getByRole('button', { name: `移除地址 ${route}` });
    await waitFor(() => expect(remove).toBeEnabled());
    fireEvent.click(remove);
    expect(setRoutePreference).toHaveBeenCalledOnce();
    client.status.mockResolvedValue({ ...state, peers: [{ ...member, endpoints: [fallback], route_revision: 'a'.repeat(64) }] });
    fireEvent.click(screen.getByRole('button', { name: '确认移除地址' }));
    expect(setRoutePreference).toHaveBeenLastCalledWith(Q, B, 1, route, 'remove', revision);
    await waitFor(() => expect(remove).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: `移除地址 ${fallback}` })).toBeDisabled();
    expect(screen.getByText(/保留最后一个地址/)).toBeVisible();
    expect(client.status).toHaveBeenCalledTimes(3);
    expect(client.revoke).not.toHaveBeenCalled();
  });

  it('does not apply a removal confirmed against a newer route list', async () => {
    const client = peers();
    const address = connected.endpoints[0];
    const member = { ...connected, endpoints: [address, '192.0.2.99:43344'], route_revision: 'b'.repeat(64) };
    const current = { ...status(Q), network_enabled: true, peers: [member] };
    client.status.mockResolvedValue(current);
    const setRoutePreference = vi.fn(async () => {});
    render(<BetaPeersPage {...props} peers={{ ...client, setRoutePreference }} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button', { name: `移除地址 ${address}` }));
    expect(screen.getByRole('button', { name: '确认移除地址' })).toBeEnabled();
    client.status.mockResolvedValue({ ...current, peers: [{ ...member, route_revision: 'c'.repeat(64) }] });
    fireEvent.click(screen.getByRole('button', { name: '刷新同步状态' }));
    await screen.findByText(/候选地址已变化/);
    expect(screen.queryByRole('button', { name: '确认移除地址' })).not.toBeInTheDocument();
    expect(setRoutePreference).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: `移除地址 ${address}` }));
    fireEvent.click(screen.getByRole('button', { name: '确认移除地址' }));
    await waitFor(() => expect(setRoutePreference).toHaveBeenCalledWith(Q, B, 1, address, 'remove', 'c'.repeat(64)));
  });

  it('explains the interruption and waits for approval before replacing a working pairing', async () => {
    const client = peers();
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [connected] });
    render(<BetaPeersPage {...props} peers={client} copyText={vi.fn()} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByText('连接详情'));
    fireEvent.click(screen.getByRole('button', { name: '重新授权此设备' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/立即暂停.*直连/);
    expect(dialog).toHaveTextContent(/暂停接收.*转交/);
    expect(client.createInvitation).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认重新授权' }));
    await waitFor(() => expect(client.createInvitation).toHaveBeenCalledWith(Q, B));
  });

  it('requests confirmation with the current replacement once, reports delivery separately, and never issues a second grant', async () => {
    const client = peers();
    const waiting = { ...connected, member_state: 'pending' as const, member_generation: 2,
      join_evidence: 'restricted_pending' as const, pending_revision: 'e'.repeat(64) };
    const snapshot = { ...status(Q), network_enabled: true, peers: [connected] };
    client.status.mockResolvedValue(snapshot);
    client.createInvitation.mockImplementation(async () => {
      client.status.mockResolvedValue({ ...snapshot, peers: [waiting] });
      return { invitation_id: B, invitation_text: 'test-invitation', expires_at_ms: Date.now() + 60000, local_addresses: [] };
    });
    const send = deferred<void>();
    const requestConfirmation = vi.fn(() => send.promise);
    render(<BetaPeersPage {...props} peers={{ ...client, requestConfirmation }} copyText={vi.fn()} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByText('连接详情'));
    fireEvent.click(screen.getByRole('button', { name: '重新授权此设备' }));
    fireEvent.click(screen.getByRole('button', { name: '确认重新授权' }));
    const confirm = await screen.findByRole('button', { name: '请求对方确认' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(requestConfirmation).toHaveBeenCalledOnce());
    expect(requestConfirmation).toHaveBeenCalledWith(Q, B, 'e'.repeat(64), 'test-invitation', connected.endpoints[0]);
    await act(async () => send.resolve());
    expect(await screen.findByText(/请求已送达，仍需对方核对并确认/)).toBeVisible();
    expect(client.createInvitation).toHaveBeenCalledOnce();
    expect(client.joinInvitation).not.toHaveBeenCalled();
  });

  it('offers a matching known invitation in place without consuming it on later or opening an unrelated profile', async () => {
    const client = peers();
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [connected] });
    const invite = { invitation_id: P, profile_id: Q, profile_name: '原档案Q', sender_device_id: B,
      sender_fingerprint_sha256: connected.fingerprint_sha256, sender_alias: '临时名',
      expires_at_unix_ms: Date.now() + 60000, received_at_ms: Date.now() };
    const receivedInvitations = vi.fn(async () => [{ ...invite, invitation_id: R, profile_id: P }, invite]);
    const declineReceivedInvitation = vi.fn(async () => {});
    const acceptReceivedInvitation = vi.fn();
    render(<BetaPeersPage {...props} peers={{ ...client, receivedInvitations, declineReceivedInvitation, acceptReceivedInvitation }}
      onJoined={vi.fn()}/>);
    const prompt = await screen.findByRole('dialog', { name: '已配对设备发来邀请' });
    expect(prompt).toHaveTextContent('原档案Q');
    expect(prompt).toHaveTextContent(connected.fingerprint_sha256);
    fireEvent.click(within(prompt).getByRole('button', { name: '稍后处理' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(declineReceivedInvitation).not.toHaveBeenCalled();
    expect(acceptReceivedInvitation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /收到 2 份邀请/ }));
    expect(screen.getByTestId('beta-received-' + P)).toBeVisible();
  });

  it('cancels only the displayed pending claim and keeps a concurrent Ready membership intact', async () => {
    const client = peers();
    const pending = { ...connected, member_state: 'pending' as const, pending_revision: 'd'.repeat(64) };
    const current = { ...status(Q), network_enabled: true, peers: [pending] };
    client.status.mockResolvedValue(current);
    const response = deferred<void>();
    const cancelJoin = vi.fn(() => response.promise);
    const removeMember = vi.fn(async () => {});
    render(<BetaPeersPage {...props} peers={{ ...client, cancelJoin, removeMember }} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button', { name: /的同步与恢复操作/ }));
    fireEvent.click(screen.getByText('连接详情'));
    fireEvent.click(screen.getByRole('button', { name: '取消配对' }));
    expect(cancelJoin).toHaveBeenCalledWith(Q, B, 1, pending.pending_revision);
    client.status.mockResolvedValue({ ...current, peers: [{ ...connected, member_generation: 2 }] });
    fireEvent.click(screen.getByRole('button', { name: '刷新同步状态' }));
    await screen.findByText('成员资格已接受');
    await act(async () => response.reject(new Error('旧申请已失效')));
    expect(removeMember).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '取消配对' })).not.toBeInTheDocument();
    expect(screen.getByText('成员资格已接受')).toBeVisible();
  });

  it('shows the retry window as a local estimate and keeps manual sync available', async () => {
    const client = peers();
    const waiting = {
      ...connected, connection_state: 'error' as const, last_error_code: 'connection_lost',
      failure_count: 2, retry_after_ms: 8500,
    };
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [waiting] });
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    const lane = await screen.findByTestId(`peer-lane-${B}`);
    expect(lane).toHaveTextContent('约 9 秒后自动重试');
    expect(lane).not.toHaveTextContent('8500');
    expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled();
  });

  it('uses the preview revision for an existing, unopened profile and never switches work', async () => {
    const client = peers();
    const onJoined = vi.fn();
    const changed = vi.fn();
    const revision = 'a'.repeat(64);
    client.inspectInvitation.mockResolvedValue({
      profile_id: P, profile_name: '已有档案', issuer_device_id: B, fingerprint_sha256: 'a'.repeat(64),
      expires_at_ms: Date.now() + 20_000, compatible: true, endpoints: [], profile_exists: true,
      pairing_action: 'connect_device', preview_revision: revision,
    });
    client.joinInvitation.mockResolvedValue({ profile_id: P, peer_device_id: B, state: 'ready' });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={onJoined} onEventsChanged={changed}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'one-time' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    expect(await screen.findByText(/本机已有档案「已有档案」/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '确认建立直连' }));
    await waitFor(() => expect(changed).toHaveBeenCalledWith(P));
    expect(client.joinInvitation).toHaveBeenCalledWith('one-time', undefined, revision);
    expect(onJoined).not.toHaveBeenCalled();
  });

  it('rechecks the pinned membership without redeeming an already connected invitation', async () => {
    const client = peers();
    const onJoined = vi.fn();
    client.inspectInvitation.mockResolvedValue({
      profile_id: Q, profile_name: props.profileName, issuer_device_id: B, fingerprint_sha256: connected.fingerprint_sha256,
      expires_at_ms: Date.now() + 20_000, compatible: true, endpoints: [], profile_exists: true, pairing_action: 'already_connected',
    });
    client.status.mockResolvedValue({ ...status(Q), peers: [connected], network_enabled: true });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={onJoined}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'one-time' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    fireEvent.click(await screen.findByRole('button', { name: '核对已有配对' }));
    await screen.findByText(/已核对这台设备的配对/);
    expect(client.joinInvitation).not.toHaveBeenCalled();
    expect(onJoined).not.toHaveBeenCalled();
  });

  it('rechecks an interrupted versioned claim before offering to resume', async () => {
    const client = peers();
    const initial = { profile_id: Q, profile_name: props.profileName, issuer_device_id: B,
      fingerprint_sha256: connected.fingerprint_sha256, expires_at_ms: Date.now() + 30_000,
      endpoints: [], compatible: true, profile_exists: true };
    client.inspectInvitation.mockResolvedValueOnce({ ...initial, pairing_action: 'connect_device', preview_revision: 'a'.repeat(64) })
      .mockResolvedValueOnce({ ...initial, pairing_action: 'resume', preview_revision: 'b'.repeat(64) });
    client.joinInvitation.mockRejectedValueOnce(new BetaPeerJoinError('connection_lost', '确认中断', []))
      .mockResolvedValueOnce({ profile_id: Q, peer_device_id: B, state: 'ready' });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'invitation' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认建立直连' }));
    fireEvent.click(await screen.findByRole('button', { name: '重新核对申请' }));
    const resume = await screen.findByRole('button', { name: '继续确认配对' });
    expect(client.joinInvitation).toHaveBeenCalledOnce();
    fireEvent.click(resume);
    await screen.findByText(/已核对这台设备的配对/);
    expect(client.joinInvitation).toHaveBeenLastCalledWith('invitation', undefined, 'b'.repeat(64));
  });

  it('opens an interrupted versioned first join when there is no active profile to preserve', async () => {
    const client = peers();
    const onJoined = vi.fn(async () => {});
    client.inspectInvitation.mockResolvedValue({
      profile_id: P, profile_name: '已创建副本', issuer_device_id: B, fingerprint_sha256: connected.fingerprint_sha256,
      expires_at_ms: Date.now() + 30_000, endpoints: [], compatible: true, profile_exists: true,
      pairing_action: 'resume', preview_revision: 'c'.repeat(64),
    });
    client.joinInvitation.mockResolvedValue({ profile_id: P, peer_device_id: B, state: 'ready' });
    render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={onJoined}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'original invitation' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    fireEvent.click(await screen.findByRole('button', { name: '继续确认配对' }));
    await waitFor(() => expect(onJoined).toHaveBeenCalledWith(P));
  });

  it('bounds the in-memory stream, excludes private data and marks sampling gaps', () => {
    let snapshot = samplePeers(undefined, { status: null, statusReadAt: null, historical: false });
    const state = { ...status(Q), network_enabled: true, peers: [connected] };
    for (let index = 0; index < STREAM_LIMIT + 20; index++) {
      snapshot = samplePeers(snapshot, { historical: false, statusReadAt: index * 1_000,
        status: { ...state, peers: [{ ...connected, last_sync_at_ms: index }] } });
    }
    const recent = snapshot.entries.at(-1);
    expect(snapshot.entries).toHaveLength(STREAM_LIMIT);
    expect(snapshot.entries[0].observedAt).toBe(20_000);
    snapshot = samplePeers(snapshot, { status: state, statusReadAt: recent!.observedAt + 10_000, historical: false });
    expect(snapshot.entries).toHaveLength(STREAM_LIMIT);
    expect(JSON.stringify(snapshot.entries)).toContain('采样中断');
    expect(JSON.stringify(snapshot.entries)).not.toMatch(/192\.0\.2|远端设备|55555555|aaaaaaaa/);
  });

  it('distinguishes two relationships, zero transfers and missing observations across both views', async () => {
    const client = peers();
    const computer = {
      ...connected, effective_alias: '电脑', member_issue: null, connection_state: 'error' as const,
      last_error_code: 'membership_denied', event_sync: 'pending' as const, history_gaps: [],
      last_outbound_attempt: {
        started_at_ms: 1000, finished_at_ms: 1200, manual: true, outcome: 'failed' as const,
        current_address: null, current_stage: null, error_code: 'membership_denied',
        endpoints: [{ stage: 'sync' as const, address: connected.endpoints[0], authenticated: true,
          outcome: 'failed' as const, error_code: 'membership_denied', elapsed_ms: 200 }],
      },
      last_exchange: { observed_at_ms: 900, sent_facts: 0, received_facts: 0, events_complete: true,
        local_projection_complete: true, peer_projection_complete: null,
        local_missing_originals: false, peer_missing_originals: true },
    };
    const phone = {
      ...connected, device_id: P, effective_alias: '手机', member_state: 'pending' as const,
      member_issue: 'member_not_ready' as const, last_sync_at_ms: null, join_evidence: null,
      event_sync: 'pending' as const, endpoints: [],
    };
    const snapshot = { ...status(Q), network_enabled: true, supports_address_sync: true, peers: [computer, phone] };
    client.status.mockResolvedValue(snapshot);
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    const graph = await screen.findByTestId('peer-topology');
    const checkBoth = () => {
      const desktop = within(graph).getByTestId(`peer-lane-${B}`);
      const mobile = within(graph).getByTestId(`peer-lane-${P}`);
      expect(desktop).toHaveTextContent('已配对');
      expect(desktop).toHaveTextContent('交换被拒绝');
      expect(desktop).toHaveTextContent('发出 0');
      expect(desktop).toHaveTextContent('收到 0');
      expect(desktop).not.toHaveTextContent(/全部送达|已撤销/);
      expect(mobile).toHaveTextContent('待确认');
      expect(mobile).toHaveTextContent('发出 未知');
      expect(mobile).not.toHaveTextContent(/已配对|收到 0/);
    };
    checkBoth();
    fireEvent.click(screen.getByRole('button', { name: '查看 电脑 的同步与恢复操作' }));
    fireEvent.click(screen.getByRole('button', { name: '使用其他地址' }));
    const draft = '198.51.100.4:43344';
    fireEvent.change(screen.getByLabelText('电脑的同步地址'), { target: { value: draft } });
    fireEvent.click(screen.getByRole('button', { name: '矩阵' }));
    checkBoth();
    expect(screen.getByLabelText('电脑的同步地址')).toHaveValue(draft);
    fireEvent.click(screen.getByRole('button', { name: '查看 手机 的同步与恢复操作' }));
    expect(screen.getByRole('region', { name: '手机 的同步与恢复操作' })).toHaveFocus();
    client.status.mockResolvedValue({ ...snapshot, peers: [phone, computer] });
    fireEvent.click(screen.getByRole('button', { name: '刷新同步状态' }));
    await waitFor(() => expect(client.status).toHaveBeenCalledTimes(2));
    expect(within(graph).getAllByTestId(/^peer-lane-/)[0]).toHaveTextContent('电脑');
    fireEvent.click(screen.getByRole('button', { name: '通道' }));
    fireEvent.click(screen.getByRole('button', { name: '查看 电脑 的同步与恢复操作' }));
    expect(screen.getByLabelText('电脑的同步地址')).toHaveValue(draft);
  });

  it('shows the actual pairing endpoint and stage while waiting and drops a late progress event', async () => {
    const client = peers();
    const inspection = deferred<BetaInvitationPreview>();
    const progress = { endpoint: '192.0.2.20:43344', index: 2, total: 3, stage: 'tls' as const };
    let later: (() => void) | undefined;
    client.inspectInvitation.mockImplementation(async (_text, notify) => {
      notify?.(progress);
      later = () => notify?.(progress);
      return inspection.promise;
    });
    render(<BetaPeersPage {...props} peers={{...client, supportsPairingProgress: true}} onJoined={vi.fn()}/>);
    openPairing();
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'invite' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    const active = await screen.findByTestId('pairing-progress');
    expect(active).toHaveTextContent('核验 TLS 身份');
    expect(active).toHaveTextContent('2 / 3');
    expect(active).toHaveTextContent(progress.endpoint);
    expect(active).toHaveTextContent('已等待');
    await act(async () => inspection.resolve({
      profile_id: Q, profile_name: props.profileName, issuer_device_id: B, compatible: true,
      fingerprint_sha256:'a'.repeat(64), expires_at_ms: Date.now()+30_000, endpoints:[],
    }));
    act(() => later?.());
    expect(screen.queryByTestId('pairing-progress')).toBeNull();
    expect(client.joinInvitation).not.toHaveBeenCalled();
  });

  it('preserves the current profile when connecting another device, including on an older Host', async () => {
    const client = peers();
    const onJoined = vi.fn();
    const onEventsChanged = vi.fn();
    client.inspectInvitation.mockResolvedValue({
      profile_id: Q, profile_name: props.profileName, issuer_device_id: B, issuer_alias: '手机',
      fingerprint_sha256: 'a'.repeat(64), expires_at_ms: Date.now() + 20_000, compatible: true, endpoints: [],
    });
    client.joinInvitation.mockResolvedValue({ profile_id: Q, peer_device_id: B, state: 'ready' });
    render(<BetaPeersPage {...props} peers={client} onJoined={onJoined} onEventsChanged={onEventsChanged}/>);
    fireEvent.click(screen.getByRole('button', { name: '配对设备' }));
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'invitation' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    const confirm = await screen.findByRole('button', { name: '确认建立直连' });
    expect(screen.getByText(/当前档案.*原档案Q/)).toBeVisible();
    expect(client.joinInvitation).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(onEventsChanged).toHaveBeenCalledWith(Q));
    expect(onJoined).not.toHaveBeenCalled();
    expect(client.joinInvitation).toHaveBeenCalledOnce();
  });

  it('keeps paired controls usable while inspection runs and discards diagnostic samples on leaving', async () => {
    const client = peers();
    const inspection = deferred<BetaInvitationPreview>();
    client.inspectInvitation.mockReturnValueOnce(inspection.promise);
    const snapshot = { ...status(Q), network_enabled: true, peers: [connected] };
    client.status.mockResolvedValue(snapshot);
    const renderProps = { ...props, peers: client, onJoined: vi.fn() };
    const view = render(<BetaPeersPage {...renderProps}/>);
    await screen.findByTestId('peer-topology');
    const stream = () => screen.getByRole('switch', { name: '诊断流' });
    expect(stream()).not.toBeChecked();
    fireEvent.click(stream());
    try {
      fireEvent.click(screen.getByRole('button', { name: '配对设备' }));
      fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'secret-raw' } });
      fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
      fireEvent.click(screen.getByRole('button', { name: '返回设备' }));
      expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled();
      expect(screen.getByRole('button', { name: '复制同步诊断' })).toBeEnabled();
      client.status.mockResolvedValue({ ...snapshot, peers: [{ ...connected,
        connection_state: 'error', last_error_code: 'unrecognized-secret-code',
      }] });
      fireEvent.click(screen.getByRole('button', { name: '刷新同步状态' }));
      const log = await screen.findByRole('log', { name: '同步诊断流' });
      await waitFor(() => expect(log).toHaveTextContent('连接异常'));
      expect(log).not.toHaveTextContent(/secret|192\.0\.2|远端设备|原档案Q|55555555-5555/);
      view.rerender(<BetaPeersPage {...renderProps} visible={false}/>);
      expect(screen.queryByRole('log')).not.toBeInTheDocument();
      client.status.mockResolvedValue(snapshot);
      view.rerender(<BetaPeersPage {...renderProps}/>);
      expect(stream()).toBeChecked();
      expect(await screen.findByRole('log')).not.toHaveTextContent('连接异常');
      fireEvent.click(stream());
      expect(screen.queryByRole('log')).not.toBeInTheDocument();
      expect(client.setEnabled).not.toHaveBeenCalled();
      expect(client.sync).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '配对设备' }));
      expect(screen.getByLabelText('另一设备的完整邀请')).toHaveValue('secret-raw');
    } finally {
      localStorage.removeItem('exomind:beta:peer-diagnostic-stream');
    }
  });

  it('keeps a paired name visible offline without inventing a data confirmation',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true,peers:[{
      ...connected,effective_alias:'随身平板',alias_source:'custom',alias_verification:'confirmed',
      alias_confirmed_at_ms:1000,connection_state:'waiting',last_sync_at_ms:null,
      event_sync:'pending',originals_sync:'pending',
    }]});
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const card=await screen.findByRole('region',{name:'随身平板 的同步与恢复操作'});
    expect(within(card).getByText('等待设备恢复连接')).toBeVisible();
    expect(within(card).getByText(/数据同步：尚未确认/)).toBeVisible();
    expect(within(card).queryByText('记录与原件已补齐')).not.toBeInTheDocument();
    expect(client.sync).not.toHaveBeenCalled();
  });

  it('does not borrow the paired name or local remark for a different TLS key',async()=>{
    const client = peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true,peers:[connected]});
    localStorage.setItem(`exomind:beta:device-names:${D}`,JSON.stringify({[B]:'我的平板'}));
    try {
      client.greetAddress.mockResolvedValue({address:'192.0.2.1:43344',device_id:B,fingerprint_sha256:'b'.repeat(64),service_version:'v2',schema:11,effective_alias:'另一台平板'});
      render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
      expect(await screen.findByRole('heading',{name:'我的平板'})).toBeInTheDocument();
      openPairing();
      fireEvent.change(screen.getByLabelText('按地址查找设备'),{target:{value:'192.0.2.1:43344'}});
      fireEvent.click(screen.getByRole('button',{name:'查找此地址'}));
      const answer=await screen.findByTestId('beta-greeting-result');
      expect(answer).toHaveTextContent('另一台平板');
      expect(answer).not.toHaveTextContent('我的平板');
      expect(answer).not.toHaveTextContent('远端设备');
      expect(client.joinInvitation).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem(`exomind:beta:device-names:${D}`);
    }
  });

  it('takes a paired user straight to the right device and explains a TLS failure before opening details', async () => {
    const client = peers();
    const device = { ...connected, connection_state: 'error' as const, last_error_code: 'peer_timeout',
      last_outbound_attempt: { started_at_ms: 1, finished_at_ms: 300, outcome: 'failed' as const,
        manual: true, current_address: null, current_stage: null, error_code: 'peer_timeout',
        endpoints: [{ address: connected.endpoints[0], stage: 'tls' as const, authenticated: false,
          outcome: 'failed' as const, elapsed_ms: 299, error_code: 'peer_timeout' }] } };
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [device] });
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    const action = await screen.findByRole('button', { name: `查看 ${device.effective_alias} 的同步与恢复操作` });
    fireEvent.click(action);
    const card = screen.getByRole('region', { name: `${device.effective_alias} 的同步与恢复操作` });
    expect(card).toHaveFocus();
    expect(within(card).getByText('TCP 已接通，TLS 身份核验超时')).toBeVisible();
    expect(within(card).getByRole('button', { name: '立即同步' })).toBeEnabled();
    expect(client.sync).not.toHaveBeenCalled();
  });

  it('keeps two device requests independent and never exports an unrecognized code or an extra field', async () => {
    const client = peers();
    const first = deferred<void>();
    const second = deferred<void>();
    client.sync.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const copyText = vi.fn(async (_text: string) => {});
    const exchange = { observed_at_ms: 900, sent_facts: 1, received_facts: 2, events_complete: true,
      local_projection_complete: true, peer_projection_complete: null, local_missing_originals: false, peer_missing_originals: true,
      debug: 'private payload' };
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [
      { ...connected, last_error_code: 'private_detail', last_exchange: exchange },
      { ...connected, device_id: P, effective_alias: '平板' },
    ] });
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()} copyText={copyText}/>);
    const [a, b] = await screen.findAllByRole('button', { name: /^立即同步 / });
    fireEvent.click(a);
    expect(b).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(b);
    expect(screen.getAllByText('同步请求处理中')).toHaveLength(2);
    await act(async () => second.resolve());
    expect(a).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(a);
    expect(client.sync).toHaveBeenCalledTimes(2);
    expect(b).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(screen.getAllByRole('button', { name: '复制同步诊断' })[0]);
    await screen.findByText('同步诊断已复制');
    const raw = copyText.mock.calls[0][0];
    expect(raw).not.toMatch(/private|debug/);
    expect(JSON.parse(raw).manual_request.result).toEqual('pending');
    await act(async () => first.resolve());
    expect(a).toHaveAttribute('aria-disabled', 'false');
  });

  it('preserves the manual result when an automatic retry succeeds and lets the user copy manually', async () => {
    const client = peers();
    const earlier = {
      started_at_ms: 10, finished_at_ms: 200, manual: true, outcome: 'failed' as const,
      current_address: null, current_stage: null, error_code: 'connection_lost',
      endpoints: [{ address: '192.0.2.21:43345', stage: 'sync' as const, authenticated: true,
        outcome: 'failed' as const, elapsed_ms: 190, error_code: 'connection_lost' }],
    };
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, supports_address_sync: true, peers: [{
      ...connected, last_manual_attempt: earlier,
      last_outbound_attempt: { ...earlier, started_at_ms: 450, finished_at_ms: 900,
        manual: false, outcome: 'confirmed', error_code: null, endpoints: [{ ...earlier.endpoints[0],
          address: connected.endpoints[0], outcome: 'confirmed', elapsed_ms: 450, error_code: null }] },
      last_exchange: { observed_at_ms: 900, sent_facts: 2, received_facts: 3, events_complete: true,
        local_projection_complete: true, peer_projection_complete: false,
        local_missing_originals: true, peer_missing_originals: false },
    }] });
    const copyText = vi.fn(async (_text: string) => { throw new Error('private clipboard detail'); });
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()} copyText={copyText}/>);
    fireEvent.click(await screen.findByText('最近一次拨号'));
    expect(screen.getByText('上次手动拨号')).toBeInTheDocument();
    expect(screen.getByText(/发出 2 条，收到 3 条/)).toBeInTheDocument();
    expect(screen.getByText(/本机完整，对方待补齐/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '复制同步诊断' }));
    const box = await screen.findByRole('textbox', { name: '脱敏同步诊断' });
    const raw = (box as HTMLTextAreaElement).value;
    expect(JSON.parse(raw).last_manual_attempt.error_code).toBe('connection_lost');
    expect(JSON.parse(raw).last_outbound_attempt.outcome).toBe('confirmed');
    expect(raw).not.toMatch(/192\.0\.2|private|远端设备|原档案/);
    expect(raw).not.toContain(B);
    expect(screen.queryByText('同步诊断已复制')).not.toBeInTheDocument();
  });

  it('discards a late device identity after the address was edited, even when it was changed back', async () => {
    const client = peers();
    const answer = deferred<Awaited<ReturnType<typeof client.greetAddress>>>();
    client.greetAddress.mockReturnValueOnce(answer.promise);
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    const input = await screen.findByLabelText('按地址查找设备');
    const address = '192.0.2.10:43344';
    fireEvent.change(input, { target: { value: address } });
    fireEvent.click(screen.getByRole('button', { name: '查找此地址' }));
    fireEvent.change(input, { target: { value: '192.0.2.12:43344' } });
    fireEvent.change(input, { target: { value: address } });
    await act(async () => answer.resolve({ address, device_id: B, fingerprint_sha256: 'a'.repeat(64), service_version: 'v2', schema: 11 }));
    expect(screen.queryByTestId('beta-greeting-result')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查找此地址' })).toBeEnabled();
  });

  it('refreshes the timeline when facts arrive even if the current inventory still needs another round', async () => {
    const client = peers();
    const changed = vi.fn();
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, peers: [{ ...connected,
      connection_state: 'error', last_error_code: 'sync_storage_unavailable', event_sync: 'pending',
      last_exchange: { observed_at_ms: 900, sent_facts: 1, received_facts: 1, events_complete: true,
        local_projection_complete: true, peer_projection_complete: null, local_missing_originals: false, peer_missing_originals: true },
    }] });
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()} onEventsChanged={changed}/>);
    await screen.findByText('连接需要处理');
    expect(changed).toHaveBeenCalledWith(Q);
    fireEvent.click(screen.getByRole('button', { name: '刷新同步状态' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新同步状态' })).toBeEnabled());
    expect(changed).toHaveBeenCalledOnce();
  });

  it('can pause during a manual request and does not resurrect its late failure on resume', async () => {
    const client = peers();
    const base = { ...status(Q), network_enabled: true, peers: [connected] };
    client.status.mockResolvedValue(base);
    const flight = deferred<void>();
    client.sync.mockReturnValueOnce(flight.promise);
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button', { name: '立即同步' }));
    client.status.mockResolvedValue({ ...base, network_enabled: false });
    client.networkEnabled.mockResolvedValue(false);
    fireEvent.click(screen.getByRole('switch', { name: '设备同步' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: '设备同步' })).not.toBeChecked());
    expect(client.setEnabled).toHaveBeenCalledWith(false);
    await act(async () => flight.reject(new Error('旧请求失败')));
    expect(screen.queryByText('旧请求失败')).not.toBeInTheDocument();
    expect(screen.queryByText('同步请求处理中')).not.toBeInTheDocument();
    client.status.mockResolvedValue(base);
    client.networkEnabled.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('switch', { name: '设备同步' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
    expect(client.sync).toHaveBeenCalledOnce();
  });

  it('keeps the pause switch and diagnostic available during a pending manual sync', async () => {
    const client = peers();
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, supports_address_sync: true, peers: [connected] });
    const flight = deferred<void>();
    client.sync.mockReturnValueOnce(flight.promise);
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button', { name: '用 192.0.2.30:43345 同步' }));
    expect(client.sync).toHaveBeenCalledWith(Q, B, '192.0.2.30:43345');
    expect(screen.getByRole('switch', { name: '设备同步' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '复制同步诊断' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '立即同步' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '用 192.0.2.30:43345 同步' })).toBeDisabled();
    await act(async () => flight.resolve());
  });

  it('shows the attempted paths and uses a new address without restarting pairing', async () => {
    const client = peers();
    const failedAddress = '192.0.2.21:43344';
    const nextAddress = '198.51.100.7:43345';
    const flight = deferred<void>();
    const sync = vi.fn(async () => flight.promise);
    const copyText = vi.fn(async (_value: string) => {});
    const member = {
      device_id: B, fingerprint_sha256: 'a'.repeat(64), effective_alias: '测试设备',
      alias_source: 'custom', alias_verification: 'none', alias_confirmed_at_ms: null,
      member_generation: 1, member_state: 'ready', connection_state: 'error', endpoints: [],
      last_sync_at_ms: null, last_error_code: 'connection_lost', event_sync: 'pending', originals_sync: 'unknown',
      last_outbound_attempt: {
        started_at_ms: 1000, finished_at_ms: 1500, manual: true, outcome: 'failed',
        current_address: null, current_stage: null, error_code: 'connection_lost',
        endpoints: [{ address: failedAddress, stage: 'sync', authenticated: true, outcome: 'failed', elapsed_ms: 500, error_code: 'connection_lost' }],
      },
      last_exchange: null,
    } satisfies BetaPeerStatus['peers'][number];
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true, supports_address_sync: true, peers: [member] });
    render(<BetaPeersPage {...props} peers={{ ...client, sync }} onJoined={vi.fn(async () => {})} copyText={copyText}/>);
    expect(await screen.findByText('连接需要处理')).toBeInTheDocument();
    const details = screen.getByText('最近一次拨号');
    fireEvent.click(details);
    const report = screen.getByRole('list', { name: '最近一次拨号的逐地址结果' });
    expect(report).toHaveTextContent(failedAddress);
    expect(report).toHaveTextContent('同步期间连接中断');
    fireEvent.click(screen.getByRole('button', { name: '复制同步诊断' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledOnce());
    const raw = copyText.mock.calls[0][0];
    expect(JSON.parse(raw).last_outbound_attempt.endpoints[0]).toMatchObject({ stage: 'sync', error_code: 'connection_lost' });
    expect(raw).not.toContain(failedAddress);
    expect(raw).not.toContain(B);
    expect(raw).not.toContain(member.fingerprint_sha256);

    fireEvent.click(screen.getByRole('button', { name: '使用其他地址' }));
    fireEvent.change(screen.getByRole('textbox', { name: '测试设备的同步地址' }), { target: { value: nextAddress } });
    fireEvent.click(screen.getByRole('button', { name: '用此地址同步' }));
    expect(sync).toHaveBeenCalledWith(Q, B, nextAddress);
    expect(client.joinInvitation).not.toHaveBeenCalled();
    expect(screen.getByText('同步请求处理中')).toBeInTheDocument();
    await act(async () => flight.reject({ code: 'pin_mismatch', message: '这个地址应答的设备身份不同' }));
    expect(screen.getByText('这个地址应答的设备身份不同')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '测试设备的同步地址' })).toHaveValue(nextAddress);
  });
});

describe('Invitation preview connectivity and membership labels',()=>{
  it('separates structural validity from a reachable TLS identity and never labels it as connection success',async()=>{
    const client=peers();
    client.inspectInvitation.mockResolvedValueOnce({
      profile_id:P,profile_name:'目标档案',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),expires_at_ms:Date.now()+20_000,compatible:true,
      endpoints:[{endpoint:'10.0.0.2:43344',disposition:'reachable',elapsed_ms:12,error_code:null}],
    });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'opaque-secret'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText('邀请格式与签名有效。')).toBeInTheDocument();
    expect(screen.getByText('协议/schema 兼容，可继续检查来源。')).toBeInTheDocument();
    expect(screen.getByText(/10\.0\.0\.2:43344 · 安全身份可达，尚未加入/)).toBeInTheDocument();
    expect(screen.queryByText('连接成功')).not.toBeInTheDocument();
  });
  it.each([
    ['', '198.51.100.2:43344'],
    ['198.51.100.3:43345', '198.51.100.3:43345'],
  ])('uses the checked address when no override is entered (%s)', async (override, expected) => {
    const client = peers();
    client.inspectInvitation.mockResolvedValueOnce({
      profile_id: P, profile_name: '目标档案', issuer_device_id: B,
      fingerprint_sha256: 'a'.repeat(64), expires_at_ms: Date.now() + 20_000, compatible: true,
      endpoints: [
        { endpoint: '192.0.2.2:43344', disposition: 'unreachable', elapsed_ms: 2000, error_code: 'timeout' },
        { endpoint: '198.51.100.2:43344', disposition: 'reachable', elapsed_ms: 10, error_code: null },
      ],
    });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async () => {})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'opaque-secret' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    await screen.findByText('加入「目标档案」');
    if (override) {
      fireEvent.click(screen.getByRole('button', { name: '更换连接地址' }));
      fireEvent.change(screen.getByLabelText('其他连接地址'), { target: { value: override } });
    }
    fireEvent.click(screen.getByRole('button', { name: '确认加入档案' }));
    await waitFor(() => expect(client.joinInvitation).toHaveBeenCalledWith('opaque-secret', expected));
  });

  it('keeps manual address retry and a copy diagnostic path when every endpoint is unreachable',async()=>{
    const client=peers();const copyText=vi.fn(async()=>{});
    client.inspectInvitation.mockResolvedValueOnce({
      profile_id:P,profile_name:'目标档案',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),expires_at_ms:Date.now()+20_000,compatible:true,
      endpoints:[
        {endpoint:'10.0.0.2:43344',disposition:'unreachable',elapsed_ms:2000,error_code:'timeout'},
        {endpoint:'127.0.0.1:43344',disposition:'skipped',elapsed_ms:0,error_code:'loopback_not_shareable'},
      ],
    });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'opaque-secret'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText(/10\.0\.0\.2:43344 · 地址不可达（timeout）/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('所有可尝试的连接来源均不可达');
    expect(screen.getByRole('list',{name:'连接来源检查结果'})).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'更换连接地址'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'复制连接诊断'}));
    expect(await screen.findByText('连接诊断已复制')).toBeInTheDocument();
    expect(copyText).toHaveBeenCalledOnce();
    expect(copyText.mock.calls[0][0]).toContain('连接来源结果（不含地址）：地址不可达（timeout）×1');
    expect(copyText.mock.calls[0][0]).not.toContain('10.0.0.2:43344');
    expect(copyText.mock.calls[0][0]).not.toContain('127.0.0.1:43344');
    expect(copyText.mock.calls[0][0]).not.toContain('opaque-secret');
  });
  it('distinguishes membership acceptance from later data sync confirmation',async()=>{
    const client=peers();const joined=vi.fn(async()=>{});
    client.inspectInvitation.mockResolvedValueOnce({
      profile_id:P,profile_name:'目标档案',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),expires_at_ms:Date.now()+20_000,compatible:true,
      endpoints:[{endpoint:'10.0.0.2:43344',disposition:'reachable',elapsed_ms:1,error_code:null}],
    });
    client.joinInvitation.mockResolvedValueOnce({profile_id:P,peer_device_id:B,state:'pending'});
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={joined}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'opaque-secret'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await screen.findByText('加入「目标档案」');
    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));
    expect(await screen.findByText(/成员资格尚未确认；加入尚待确认/)).toBeInTheDocument();
    expect(joined).not.toHaveBeenCalled();
    client.joinInvitation.mockResolvedValue({profile_id:P,peer_device_id:B,state:'ready'});
    fireEvent.click(screen.getByRole('button',{name:'继续查证加入'}));
    await waitFor(()=>expect(joined).toHaveBeenCalledWith(P));
    expect(await screen.findByText('成员资格已确认，正在打开…')).toBeInTheDocument();
  });
  it('shows data sync confirmation only on the authorized-device card',async()=>{
    const client=peers();
    client.status.mockResolvedValue({
      runtime_id:R,device_id:D,profile_id:Q,network_enabled:true,local_addresses:[],
      peers:[{device_id:B,fingerprint_sha256:'a'.repeat(64),effective_alias:'Tablet',alias_source:'custom',alias_verification:'confirmed',alias_confirmed_at_ms:900,member_generation:2,member_state:'ready',connection_state:'idle',endpoints:['10.0.0.2:43344'],last_sync_at_ms:1000,last_error_code:null,event_sync:'complete',originals_sync:'complete'}],
    });
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    expect(await screen.findByText('记录与原件已补齐')).toBeInTheDocument();
    // The alias now appears in both the topology and the device card, so this
    // asserts presence rather than uniqueness.
    expect(screen.getAllByText('Tablet').length).toBeGreaterThan(0);
    expect(await screen.findByText('本机 · Studio PC')).toBeInTheDocument();
    expect(screen.queryByText(/未命名设备/)).not.toBeInTheDocument();
    expect(screen.getByText(/实例名来源：自定义名称/)).toBeInTheDocument();
    expect(screen.getAllByText(/名称与配对身份一致/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('连接详情'));
    expect(screen.getByText(/实例名来源：自定义名称/)).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'命名 Tablet'}));
    fireEvent.change(screen.getByRole('textbox',{name:'设备备注'}),{target:{value:'旅行平板'}});
    fireEvent.click(screen.getByRole('button',{name:'保存备注'}));
    expect(await screen.findByRole('heading',{name:'旅行平板'})).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'查看 旅行平板 的同步与恢复操作'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'命名 旅行平板'}));
    fireEvent.click(screen.getByRole('button',{name:'清除备注'}));
    expect(await screen.findByRole('heading',{name:'Tablet'})).toBeInTheDocument();
    expect(screen.queryByText('连接成功')).not.toBeInTheDocument();
  });
  it('shows the manual request until the peer status confirms an actual sync stage', async () => {
    const client = peers();
    const flight = deferred<void>();
    client.sync.mockReturnValueOnce(flight.promise);
    const peer = { device_id:B, fingerprint_sha256:'a'.repeat(64), effective_alias:'Tablet', alias_source:'custom', alias_verification:'signed', alias_confirmed_at_ms:null, member_generation:2, member_state:'ready', connection_state:'idle', endpoints:['10.0.0.2:43344'], last_sync_at_ms:null, last_error_code:null, event_sync:'pending', originals_sync:'unknown' } as const;
    const base = { ...status(Q), network_enabled: true, peers: [{ ...peer, endpoints: [...peer.endpoints] }] };
    client.status.mockResolvedValue(base);
    const copyText = vi.fn(async () => {});
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    fireEvent.click(await screen.findByRole('button', { name: '立即同步' }));
    expect(screen.getByText('同步请求处理中')).toBeInTheDocument();
    client.status.mockResolvedValue({ ...base, peers: [{ ...base.peers[0], connection_state: 'syncing' }] });
    await act(async () => flight.resolve());
    expect(await screen.findByText('正在同步记录')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '复制同步诊断' }));
    const diagnostic = await waitFor(() => { expect(copyText).toHaveBeenCalledOnce(); return copyText.mock.calls[0]; });
    expect(diagnostic).toEqual([expect.stringContaining('syncing')]);
    expect(diagnostic).not.toEqual([expect.stringContaining('10.0.0.2')]);
  });
  it('reads back the host state immediately after a rejected manual sync', async () => {
    const client = peers();
    const request = deferred<void>();
    client.sync.mockReturnValueOnce(request.promise);
    const member = {
      device_id: B, fingerprint_sha256: 'a'.repeat(64), effective_alias: 'Tablet',
      alias_source: 'custom', alias_verification: 'signed', alias_confirmed_at_ms: null,
      member_generation: 1, member_state: 'ready', connection_state: 'idle',
      endpoints: ['192.0.2.10:43344'], last_sync_at_ms: null, last_error_code: null,
      event_sync: 'pending', originals_sync: 'unknown',
    } as const;
    const view = { ...status(Q), network_enabled: true, peers: [{ ...member, endpoints: [...member.endpoints] }] };
    client.status.mockResolvedValue(view);
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async () => {})}/>);
    fireEvent.click(await screen.findByRole('button', { name: '立即同步' }));
    await waitFor(() => expect(client.sync).toHaveBeenCalledWith(Q, B));
    const reads = client.status.mock.calls.length;
    client.status.mockResolvedValue({
      ...view, peers: [{ ...view.peers[0], connection_state: 'error', last_error_code: 'connection_lost' }],
    });
    await act(async () => request.reject(new BetaApiError('connection_lost', '连接中断')));
    expect(client.status.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.getByText('连接需要处理')).toBeInTheDocument();
  });

  it('shows accepted membership and data-sync confirmation independently of a still-connecting link',async()=>{
    const client=peers();
    client.status.mockResolvedValue({
      runtime_id:R,device_id:D,profile_id:Q,network_enabled:true,local_addresses:[],
      peers:[{device_id:B,fingerprint_sha256:'a'.repeat(64),effective_alias:'Tablet',alias_source:'custom',alias_verification:'signed',alias_confirmed_at_ms:null,member_generation:2,member_state:'ready',connection_state:'connecting',endpoints:['10.0.0.2:43344'],last_sync_at_ms:1000,last_error_code:null,event_sync:'complete',originals_sync:'complete'}],
    });
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    expect(await screen.findByText('成员资格已接受')).toBeInTheDocument();
    expect(screen.getByText('名称签名有效，等待与配对设备核对')).toBeInTheDocument();
    expect(screen.getByText('正在连接')).toBeInTheDocument();
    expect(screen.getByText(/上次数据同步确认/)).toBeInTheDocument();
  });
  it('keeps local structure validity separate from protocol compatibility',async()=>{
    const client=peers();
    client.inspectInvitation.mockResolvedValueOnce({
      profile_id:P,profile_name:'目标档案',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),expires_at_ms:Date.now()+20_000,compatible:false,
      endpoints:[{endpoint:'10.0.0.2:43344',disposition:'reachable',elapsed_ms:1,error_code:null}],
    });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'opaque-secret'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText('邀请格式与签名有效。')).toBeInTheDocument();
    expect(screen.getByText('协议/schema 不兼容，不能加入此档案。')).toBeInTheDocument();
    expect(screen.queryByText(/结构或版本不兼容/)).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'确认加入档案'})).toBeDisabled();
  });
  it('marks an expired but structurally valid invitation and blocks a misleading join',async()=>{
    const client=peers();
    client.inspectInvitation.mockResolvedValueOnce({
      profile_id:P,profile_name:'目标档案',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),expires_at_ms:Date.now()-1,compatible:true,endpoints:[],
    });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'opaque-secret'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    expect(await screen.findByText('邀请结构有效，但已过期。')).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'确认加入档案'})).toBeDisabled();
  });
  it('renders endpoint reports from a failed join and keeps the manual retry path',async()=>{
    const client=peers();
    client.joinInvitation.mockRejectedValueOnce(new BetaPeerJoinError('unreachable','加入尝试未建立连接',[
      {endpoint:'10.0.0.9:43344',disposition:'unreachable',elapsed_ms:2000,error_code:'timeout'},
    ]));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'opaque-secret'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await screen.findByText('加入「目标档案」');
    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));
    expect(await screen.findByText('加入尝试未建立连接')).toBeInTheDocument();
    expect(screen.getByRole('list',{name:'上次加入尝试的连接来源'})).toHaveTextContent('10.0.0.9:43344 · 地址不可达（timeout）');
    expect(screen.getByRole('button',{name:'更换连接地址'})).toBeEnabled();
    expect(screen.getByRole('button',{name:'复制连接诊断'})).toBeEnabled();
  });
  it('explains a join disconnect after the address passed identity checks', async () => {
    const client = peers();
    const copyText = vi.fn(async (_text: string) => {});
    client.joinInvitation.mockRejectedValueOnce(new BetaPeerJoinError('connection_lost', '加入确认中断', [
      { endpoint: '198.51.100.2:43344', disposition: 'attempted', elapsed_ms: 400, error_code: 'connection_lost' },
    ]));
    renderPairing(<BetaPeersPage {...props} peers={client} copyText={copyText} onJoined={vi.fn(async () => {})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'opaque-secret' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    await screen.findByText('加入「目标档案」');
    fireEvent.click(screen.getByRole('button', { name: '确认加入档案' }));
    const report = await screen.findByRole('list', { name: '上次加入尝试的连接来源' });
    expect(report).toHaveTextContent('198.51.100.2:43344 · 已核验身份，加入期间连接中断');
    expect(screen.getByText('加入未收到最终确认，成员资格以目标档案的设备卡为准。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认加入档案' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '复制连接诊断' }));
    await screen.findByText('连接诊断已复制');
    expect(copyText.mock.calls[0][0]).toContain('connection_lost');
    expect(copyText.mock.calls[0][0]).not.toMatch(/尚未接受|198\.51\.100\.2|opaque-secret/);
  });

  it('reconciles committed Ready against the target profile instead of sending the claim twice', async () => {
    const client = peers();
    const joined = vi.fn(async (_profile: string) => {});
    const copyText = vi.fn(async (_value: string) => {});
    const address = '192.0.2.31:43344';
    client.joinInvitation.mockRejectedValueOnce(new BetaPeerJoinError('join_confirmation_lost', '本机已保存配对', [
      { endpoint: address, disposition: 'attempted', elapsed_ms: 1650, error_code: 'join_confirmation_lost' },
    ]));
    client.status.mockImplementation(async profile => profile === P ? {
      ...status(P), network_enabled: true, peers: [{
        device_id: B, fingerprint_sha256: 'a'.repeat(64), effective_alias: '已授权设备',
        alias_source: 'stable_id', alias_verification: 'none', alias_confirmed_at_ms: null,
        member_generation: 1, member_state: 'ready', connection_state: 'waiting', endpoints: [address],
        last_sync_at_ms: null, last_error_code: null, event_sync: 'pending', originals_sync: 'unknown',
        join_evidence: 'ready_receipt',
      }],
    } : status(Q));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={joined} copyText={copyText}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'opaque-secret' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认加入档案' }));
    const open = await screen.findByRole('button', { name: '打开已加入的档案' });
    expect(screen.queryByRole('button', { name: '确认加入档案' })).not.toBeInTheDocument();
    expect(joined).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '复制连接诊断' }));
    await screen.findByText('连接诊断已复制');
    expect(copyText.mock.calls[0][0]).toContain('join_confirmation_lost');
    expect(copyText.mock.calls[0][0]).not.toMatch(/192\.0\.2|opaque-secret|目标档案/);
    fireEvent.click(open);
    await waitFor(() => expect(joined).toHaveBeenCalledWith(P));
    expect(client.status).toHaveBeenCalledWith(P);
    expect(client.joinInvitation).toHaveBeenCalledOnce();
  });

  it('retries opening rather than rejoining when the profile switch failed after a Ready response', async () => {
    const client = peers();
    client.joinInvitation.mockResolvedValueOnce({ profile_id: P, peer_device_id: B, state: 'ready' });
    const open = vi.fn(async (_profile: string) => {}).mockRejectedValueOnce(new Error('草稿未暂存'));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={open}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'one-use-secret' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认加入档案' }));
    expect(await screen.findByText(/尚未切换.*草稿未暂存/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认加入档案' })).not.toBeInTheDocument();
    const retry = screen.getByRole('button', { name: '打开已加入的档案' });
    fireEvent.click(retry);
    await screen.findByText(/未能确认目标档案的现有授权/);
    expect(open).toHaveBeenCalledOnce();
    expect(client.joinInvitation).toHaveBeenCalledOnce();
  });

  it('does not let a second inspection of the same text erase an accepted membership after a failed switch', async () => {
    const client = peers();
    client.joinInvitation.mockResolvedValueOnce({ profile_id: P, peer_device_id: B, state: 'ready' });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async () => { throw new Error('cannot switch'); })}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'one-use' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认加入档案' }));
    await screen.findByText(/尚未切换/);
    expect(screen.getByRole('button', { name: '检查邀请' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '打开已加入的档案' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'new text' } });
    expect(screen.getByRole('button', { name: '检查邀请' })).toBeEnabled();
  });

  it('ignores a late failed inspection after the invitation changes',async()=>{
    const client=peers();const pending=deferred<BetaInvitationPreview>();
    client.inspectInvitation.mockReturnValueOnce(pending.promise);
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const input=screen.getByLabelText('另一设备的完整邀请');
    fireEvent.change(input,{target:{value:'old-invitation'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await waitFor(()=>expect(client.inspectInvitation).toHaveBeenCalledOnce());
    fireEvent.change(input,{target:{value:'new-invitation'}});
    await act(async()=>{pending.reject(new Error('旧邀请检查失败'));await Promise.resolve();});
    await waitFor(()=>expect(screen.getByRole('button',{name:'检查邀请'})).toBeEnabled());
    expect(screen.queryByText('旧邀请检查失败')).not.toBeInTheDocument();
  });
  it('ignores a late failed join after the invitation changes',async()=>{
    const client=peers();const pending=deferred<BetaJoinResult>();
    client.joinInvitation.mockReturnValueOnce(pending.promise);
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const input=screen.getByLabelText('另一设备的完整邀请');
    fireEvent.change(input,{target:{value:'old-invitation'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await screen.findByText('加入「目标档案」');
    fireEvent.click(screen.getByRole('button',{name:'确认加入档案'}));
    await waitFor(()=>expect(client.joinInvitation).toHaveBeenCalledOnce());
    fireEvent.change(input,{target:{value:'new-invitation'}});
    await act(async()=>{pending.reject(new Error('旧加入尝试失败'));await Promise.resolve();});
    expect(screen.queryByText('旧加入尝试失败')).not.toBeInTheDocument();
    expect(input).toHaveValue('new-invitation');
  });
});

describe('Nearby network scan',()=>{
  const completed=(overrides:Record<string,unknown>={}):BetaNetworkScan=>({scan_id:B,started_at_ms:1000,finished_at_ms:2000,stage:'complete',scopes:[],attempted:10,discovered:2,skipped:1,cancelled:false,discovered_addresses:['192.168.1.7:43344'],peer_transport_count:0,peer_transport_candidates:[],...overrides});
  it('offers a real scan action and never leaves an empty nearby list terminal',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    client.scanNearby.mockResolvedValue(completed());
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    expect(await screen.findByText('暂未发现附近设备')).toBeInTheDocument();
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(client.scanNearby).toHaveBeenCalledWith(expect.objectContaining({scopeIds:expect.any(Array)}));
    expect(await screen.findByText(/扫描结束/)).toBeInTheDocument();
    const unverifiedDisclosure=screen.getByRole('button',{name:'查看未验证开放端口（2）'});
    expect(unverifiedDisclosure).toHaveAttribute('aria-expanded','false');
    expect(screen.queryByRole('list',{name:'未验证开放端口地址'})).not.toBeInTheDocument();
    fireEvent.click(unverifiedDisclosure);
    expect(screen.getByRole('list',{name:'未验证开放端口地址'})).toHaveTextContent('TCP 开放，未识别 Beta Peer Transport');
  });
  it('shows Beta transport fingerprints before unverified open ports without calling them joined devices',async()=>{
    const client=peers();
    const sendInvitation=vi.fn(async()=>({invitation_text:'opaque-secret',invitation_id:B,expires_at_ms:2000,local_addresses:[]}));
    Object.assign(client,{sendInvitation});
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    const address='192.168.1.7:43344';
    client.scanNearby.mockResolvedValue(completed({
      discovered_addresses:[address,'192.168.1.8:43344'],
      peer_transport_count:1,
      peer_transport_candidates:[{address,fingerprint_sha256:'a'.repeat(64),service_version:'v2',device_id:B,effective_alias:'随身手机'}],
    }));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(await screen.findByLabelText('Beta 对等传输候选')).toHaveTextContent('TLS 指纹 aaaaaaaaaaaa…');
    expect(screen.getByLabelText('Beta 对等传输候选')).toHaveTextContent('随身手机');
    expect(sendInvitation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:`邀请 随身手机 ${address}`}));
    await waitFor(()=>expect(sendInvitation).toHaveBeenCalledWith(Q,B,'a'.repeat(64),address));
    const unverifiedDisclosure=screen.getByRole('button',{name:'查看未验证开放端口（1）'});
    expect(unverifiedDisclosure).toHaveAttribute('aria-expanded','false');
    expect(screen.queryByRole('list',{name:'未验证开放端口地址'})).not.toBeInTheDocument();
    fireEvent.click(unverifiedDisclosure);
    expect(screen.getByRole('list',{name:'未验证开放端口地址'})).toHaveTextContent('192.168.1.8:43344 · TCP 开放，未识别 Beta Peer Transport');
    expect(screen.getByText(/尚未核对邀请，也未加入档案/)).toBeInTheDocument();
    expect(client.joinInvitation).not.toHaveBeenCalled();
  });
  it('confirms an adopted scan address in place instead of only writing it elsewhere',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    const address='192.168.1.7:43344';
    client.scanNearby.mockResolvedValue(completed({
      discovered_addresses:[address],
      peer_transport_count:1,
      peer_transport_candidates:[{address,fingerprint_sha256:'a'.repeat(64),service_version:'v2'}],
    }));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    const adopt=await screen.findByRole('button',{name:'使用地址'});
    expect(adopt).toHaveAttribute('aria-pressed','false');
    expect(screen.queryByTestId('beta-adopted-address')).not.toBeInTheDocument();
    fireEvent.click(adopt);
    // The row itself must answer what happened; the user never had to scroll to
    // find out whether the click did anything.
    const confirmed=await screen.findByRole('button',{name:'已选为连接地址'});
    expect(confirmed).toHaveAttribute('aria-pressed','true');
    const panel=screen.getByTestId('beta-adopted-address');
    expect(panel).toHaveTextContent(`连接地址：${address}`);
    // No invitation is pasted yet, so the only honest next step is named.
    expect(panel).toHaveTextContent(/还没有可加入的邀请/);
    expect(screen.getByText(/粘贴对方生成的完整邀请并检查/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'), { target: { value: 'invitation' } });
    fireEvent.click(screen.getByRole('button', { name: '检查邀请' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认加入档案' }));
    await screen.findByRole('button', { name: '继续查证加入' });
    expect(client.joinInvitation).toHaveBeenCalledWith('invitation', address);
  });

  it('does not silently dial a scanned device whose key conflicts with the inspected invitation', async () => {
    const client = peers();
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true });
    const address = '192.0.2.5:43344';
    client.scanNearby.mockResolvedValue(completed({ discovered_addresses: [address], peer_transport_count: 1,
      peer_transport_candidates: [{ address, fingerprint_sha256: 'b'.repeat(64), service_version: 'v2' }] }));
    renderPairing(<BetaPeersPage {...props} peers={client} readClipboardText={async () => 'invitation'} onJoined={vi.fn()}/>);
    const scan = screen.getByRole('button', { name: '扫描当前内网' });
    await waitFor(() => expect(scan).toBeEnabled());
    fireEvent.click(scan);
    fireEvent.click(await screen.findByRole('button', { name: '使用地址' }));
    fireEvent.click(screen.getByRole('button', { name: '从剪贴板粘贴' }));
    await screen.findByText('加入「目标档案」');
    expect(screen.getByText(/所选地址的指纹与邀请不符/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认加入档案' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '改用邀请中的地址' }));
    fireEvent.click(screen.getByRole('button', { name: '确认加入档案' }));
    await screen.findByRole('button', { name: '继续查证加入' });
    expect(client.joinInvitation).toHaveBeenCalledWith('invitation');
  });
  it('offers identified devices while a slower scan is still cancellable',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    const pending=deferred<BetaNetworkScan>();
    const address = '192.0.2.5:43344';
    const partial = completed({scan_id:B,started_at_ms:1000,finished_at_ms:0,stage:'tcp_probe',scopes:[],attempted:3,discovered:1,skipped:2,cancelled:false,discovered_addresses:[address],peer_transport_count:1,
      peer_transport_candidates:[{address, fingerprint_sha256:'a'.repeat(64),service_version:'v2'}]});
    client.scanNearby.mockResolvedValue(partial);
    client.scanStatus.mockReturnValueOnce(pending.promise);
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(await screen.findByText(/正在扫描并识别 Beta Peer Transport · 已尝试 3 · 已跳过 2/)).toBeInTheDocument();
    expect(screen.getByText(/已识别 1 个传输地址/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'使用地址'}));
    expect(screen.getByTestId('beta-adopted-address')).toHaveTextContent(address);
    expect(screen.getByRole('button',{name:'取消扫描'})).toBeEnabled();
    await act(async()=>{pending.resolve({...partial,finished_at_ms:2000,stage:'complete'});await pending.promise;});
    await waitFor(()=>expect(screen.getByText(/^扫描结束 ·/)).toBeInTheDocument());
  });
  it('failure offers retry, scope change, manual CIDR, EasyTier guidance and copy diagnostic',async()=>{
    const client=peers();const copyText=vi.fn(async()=>{});
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    client.scanNearby.mockRejectedValueOnce(new Error('扫描失败'));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(await screen.findByRole('alert')).toHaveTextContent('扫描失败');
    expect(screen.getByText(/EasyTier 的 10\.137\.0\.0\/24/)).toBeInTheDocument();
    expect(screen.getByLabelText('手动扫描范围')).toBeEnabled();
    expect(screen.getByRole('button',{name:'扫描当前内网'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'复制扫描诊断'}));
    expect(await screen.findByText('附近扫描诊断已复制')).toBeInTheDocument();
    expect(copyText).toHaveBeenCalledOnce();
    expect(copyText.mock.calls[0][0]).toContain('扫描失败');
    expect(copyText.mock.calls[0][0]).not.toContain('eth0');
    expect(copyText.mock.calls[0][0]).not.toContain('192.168.1.0/24');
  });
  it('never exports the scan exception, even in the manual clipboard fallback', async () => {
    const client = peers();
    client.status.mockResolvedValue({ ...status(Q), network_enabled: true });
    client.scanNearby.mockRejectedValueOnce(new Error('private_input 192.0.2.3:51012'));
    const copy = vi.fn(async (_text: string) => { throw new Error('clipboard secret'); });
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn()} copyText={copy}/>);
    const scan = screen.getByRole('button', { name: '扫描当前内网' });
    await waitFor(() => expect(scan).toBeEnabled());
    fireEvent.click(scan);
    fireEvent.click(await screen.findByRole('button', { name: '复制扫描诊断' }));
    expect(copy.mock.calls[0][0]).not.toMatch(/private_input|192\.0\.2/);
    expect(await screen.findByRole('textbox', { name: '脱敏扫描诊断' })).toHaveValue(copy.mock.calls[0][0]);
    expect(screen.queryByText(/clipboard secret/)).not.toBeInTheDocument();
  });

  it('reports clipboard failure truthfully and keeps the copy action retryable',async()=>{
    const client=peers();const copyText=vi.fn(async()=>{throw new Error('clipboard denied');});
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    client.scanNearby.mockResolvedValue(completed());
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    await screen.findByText(/扫描结束/);
    const copyButton=screen.getByRole('button',{name:'复制扫描诊断'});
    fireEvent.click(copyButton);
    expect(await screen.findByText(/扫描诊断复制失败/)).toBeInTheDocument();
    expect(copyButton).toBeEnabled();
    copyText.mockResolvedValueOnce(undefined);
    fireEvent.click(copyButton);
    expect(await screen.findByText('附近扫描诊断已复制')).toBeInTheDocument();
  });
  it('lets a no-profile state scan without inventing a profile',async()=>{
    const client=peers();
    client.scanNearby.mockResolvedValue(completed({discovered_addresses:[],discovered:0}));
    render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(client.scanNearby).toHaveBeenCalled();
    expect(client.status).not.toHaveBeenCalled();
    expect(await screen.findByText(/扫描结束/)).toBeInTheDocument();
  });
  it('does not silently enable the network for a no-profile scan and shows the prerequisite',async()=>{
    const client=peers();
    client.networkEnabled.mockResolvedValue(false);
    render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await screen.findByText(/请先开启设备同步后再扫描附近设备/);
    expect(scanButton).toBeDisabled();
    expect(client.setEnabled).not.toHaveBeenCalled();
    expect(client.scanNearby).not.toHaveBeenCalled();
  });
  it('unlocks a no-profile scan immediately after explicitly enabling the network',async()=>{
    const client=peers();
    client.networkEnabled.mockResolvedValueOnce(false).mockResolvedValue(true);
    client.scanNearby.mockResolvedValue(completed({discovered_addresses:[],discovered:0}));
    render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await screen.findByText(/请先开启设备同步后再扫描附近设备/);
    expect(scanButton).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'开启设备同步与发现'}));
    await waitFor(()=>expect(client.setEnabled).toHaveBeenCalledWith(true));
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(client.scanNearby).toHaveBeenCalledWith(expect.objectContaining({scopeIds:expect.any(Array)}));
    expect(await screen.findByText(/扫描结束/)).toBeInTheDocument();
  });
  it('shows a persistent no-profile enabled state and disables the redundant action',async()=>{
    const client=peers();
    render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={vi.fn(async()=>{})}/>);
    expect(await screen.findByText('设备同步已开启；附近发现可用，扫描不会授权任何档案。')).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'开启设备同步与发现'})).toBeDisabled();
    expect(screen.getByRole('button',{name:'关闭设备同步与发现'})).toBeEnabled();
  });
  it('surfaces a network state read failure with retry and a redacted diagnostic',async()=>{
    const client=peers();const copyText=vi.fn(async()=>{});
    client.networkEnabled.mockRejectedValueOnce(new Error('读取失败')).mockResolvedValue(true);
    render(<BetaPeersPage {...props} profileId="" profileName="" peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    expect(await screen.findByText(/设备同步状态读取失败/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'复制扫描诊断'}));
    expect(await screen.findByText('附近扫描诊断已复制')).toBeInTheDocument();
    expect(copyText.mock.calls[0][0]).toContain('设备同步状态：读取失败');
    fireEvent.click(screen.getByRole('button',{name:'重新读取状态'}));
    await waitFor(()=>expect(screen.getByRole('button',{name:'扫描当前内网'})).toBeEnabled());
  });
  it('keeps the last known network truth and warns when a later read fails',async()=>{
    const client=peers();
    client.networkEnabled.mockResolvedValueOnce(true).mockRejectedValue(new Error('读取失败'));
    const view=render(<BetaPeersPage {...props} profileId="" profileName="" visible={false} peers={client} onJoined={vi.fn(async()=>{})}/>);
    vi.useFakeTimers();
    try{
      view.rerender(<BetaPeersPage {...props} profileId="" profileName="" visible peers={client} onJoined={vi.fn(async()=>{})}/>);
      await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
      const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
      expect(scanButton).toBeEnabled();
      await act(async()=>{await vi.advanceTimersByTimeAsync(2100);});
      expect(client.networkEnabled.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(scanButton).toBeEnabled();
      expect(screen.getByText(/设备同步状态读取失败；以下保留上次确认值：已开启/)).toBeInTheDocument();
    }finally{view.unmount();vi.useRealTimers();}
  });
  it('lists every unverified open-port address instead of promising ones it cannot show',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    // 70 addresses used to exceed a separate 64-entry cap in the Host, which
    // dropped the rest while still counting them, so the page could only say
    // "6 more not shown" with no way to show them. The count and the list now
    // come from the same set.
    const addresses=Array.from({length:70},(_,index)=>`192.168.1.${index+1}:43344`);
    client.scanNearby.mockResolvedValue(completed({attempted:70,discovered:70,discovered_addresses:addresses}));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    fireEvent.click(await screen.findByRole('button',{name:'查看未验证开放端口（70）'}));
    expect(await screen.findByRole('list',{name:'未验证开放端口地址'})).toBeInTheDocument();
    expect(screen.getAllByText(/TCP 开放，未识别 Beta Peer Transport/)).toHaveLength(70);
    expect(screen.queryByText(/未展示/)).not.toBeInTheDocument();
  });
  it('auto-retries a transient scan status failure and recovers',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    client.scanNearby.mockResolvedValue({scan_id:B,started_at_ms:1000,finished_at_ms:0,stage:'tcp_probe',scopes:[],attempted:0,discovered:0,skipped:0,cancelled:false,discovered_addresses:[],peer_transport_count:0,peer_transport_candidates:[]});
    client.scanStatus.mockRejectedValueOnce(new Error('读取失败')).mockResolvedValue(completed({discovered_addresses:[],discovered:0}));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(await screen.findByText(/后台扫描仍可能运行/)).toBeInTheDocument();
    expect(await screen.findByText(/^扫描结束 ·/,undefined,{timeout:3000})).toBeInTheDocument();
  });
  it('keeps a background scan actionable after persistent status failures',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    client.scanNearby.mockResolvedValue({scan_id:B,started_at_ms:1000,finished_at_ms:0,stage:'tcp_probe',scopes:[],attempted:0,discovered:0,skipped:0,cancelled:false,discovered_addresses:[],peer_transport_count:0,peer_transport_candidates:[]});
    client.scanStatus.mockRejectedValue(new Error('读取失败'));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(await screen.findByText(/扫描进度读取持续失败/,undefined,{timeout:5000})).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'继续读取'})).toBeEnabled();
    expect(screen.getByRole('button',{name:'取消扫描'})).toBeEnabled();
    expect(screen.getByRole('button',{name:'复制扫描诊断'})).toBeEnabled();
    const callsBefore=client.scanStatus.mock.calls.length;
    fireEvent.click(screen.getByRole('button',{name:'继续读取'}));
    await waitFor(()=>expect(client.scanStatus.mock.calls.length).toBeGreaterThan(callsBefore));
  });
  it('reports a no-host scope with skipped count instead of a generic no-port message',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    client.scanNearby.mockResolvedValue(completed({attempted:0,discovered:0,skipped:7,discovered_addresses:[]}));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    expect(await screen.findByText(/所选范围没有可探测的其他主机（已跳过 7）/)).toBeInTheDocument();
    expect(screen.queryByText(/没有发现开放端口/)).not.toBeInTheDocument();
  });
  it('ignores a late previous scan result after the profile scope changes',async()=>{
    const client=peers();
    client.status.mockResolvedValue({...status(Q),network_enabled:true});
    const pending=deferred<BetaNetworkScan>();
    client.scanNearby.mockReturnValueOnce(pending.promise);
    const view=renderPairing(<BetaPeersPage {...props} profileId={P} profileName="P" peers={client} onJoined={vi.fn(async()=>{})}/>);
    const scanButton=screen.getByRole('button',{name:'扫描当前内网'});
    await waitFor(()=>expect(scanButton).toBeEnabled());
    fireEvent.click(scanButton);
    await waitFor(()=>expect(client.scanNearby).toHaveBeenCalledOnce());
    view.rerender(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    await act(async()=>{pending.resolve(completed());await pending.promise;});
    expect(screen.queryByText(/扫描结束/)).not.toBeInTheDocument();
  });
});

describe('A blocked pairing must offer a way out',()=>{
  it('shows recovery controls for a membership conflict instead of only a sentence',async()=>{
    const client=peers();
    const copyText=vi.fn(async (_text: string)=>{});
    // The Host answered "there is already a connection" — historically a dead
    // end with no control on screen that could clear it.
    client.joinInvitation.mockRejectedValue(new BetaPeerJoinError('membership_conflict','已有连接需要双方明确确认后重新授权',[]));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={copyText}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'synthetic-invitation'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await screen.findByText(/加入「目标档案」/);
    fireEvent.click(screen.getByRole('button',{name:/确认加入档案|确认替换连接并加入/}));
    expect(await screen.findByRole('alert')).toHaveTextContent('已有连接');
    expect(screen.getByText(/邀请方.*重新授权此设备/)).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'重新生成邀请'})).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'复制配对诊断'})).toBeEnabled();
    fireEvent.click(screen.getByRole('button',{name:'复制配对诊断'}));
    await waitFor(()=>expect(copyText).toHaveBeenCalledWith(expect.stringContaining('membership_conflict')));
    expect(copyText.mock.calls[0]?.[0]).not.toContain('synthetic-invitation');
  });
  it('does not offer pairing recovery for an unrelated failure',async()=>{
    const client=peers();
    client.joinInvitation.mockRejectedValueOnce(new BetaPeerJoinError('unreachable','加入尝试未建立连接',[]));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'synthetic-invitation'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await screen.findByText(/加入「目标档案」/);
    fireEvent.click(screen.getByRole('button',{name:/确认加入档案|确认替换连接并加入/}));
    expect(await screen.findByRole('alert')).toHaveTextContent('未建立连接');
    expect(screen.queryByRole('button',{name:'刷新设备状态'})).not.toBeInTheDocument();
  });
  it('clears a deleted pairing left behind by an older build, where no row remains to delete',async()=>{    const client=peers();
    const forgetPairing=vi.fn(async()=>{});
    Object.assign(client,{forgetPairing});
    // `network_recovery_required` is what the Host answers when a claim from an
    // already-deleted pairing is still on disk. The page shows no device, so
    // "delete pairing" is unavailable and this button is the only way out.
    client.joinInvitation.mockRejectedValue(new BetaPeerJoinError('network_recovery_required','连接记录需要恢复，未清空原资料或授权',[]));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('另一设备的完整邀请'),{target:{value:'synthetic-invitation'}});
    fireEvent.click(screen.getByRole('button',{name:'检查邀请'}));
    await screen.findByText(/加入「目标档案」/);
    fireEvent.click(screen.getByRole('button',{name:/确认加入档案|确认替换连接并加入/}));
    expect(await screen.findByTestId('beta-pairing-recovery')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('beta-forget-pairing'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('目标档案');
    expect(dialog).toHaveTextContent(B.slice(0, 8));
    expect(forgetPairing).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(forgetPairing).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('beta-forget-pairing'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '确认清理' }));
    await waitFor(()=>expect(forgetPairing).toHaveBeenCalledWith(P, B));
  });

  it('requires confirmation before clearing the current profile pairing data', async () => {
    const client = { ...peers(), clearPairings: vi.fn(async (_profileId: string) => {}) };
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.click(screen.getByText('配对恢复'));
    fireEvent.click(await screen.findByRole('button', {name: '清空本档案配对数据'}));
    const dialog = await screen.findByRole('dialog', {name: '清空本档案配对数据？'});
    expect(dialog).toHaveTextContent('原档案Q');
    expect(dialog).toHaveTextContent('记录、时间块和附件');
    expect(client.clearPairings).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', {name: '确认清空配对数据'}));
    await waitFor(() => expect(client.clearPairings).toHaveBeenCalledWith(Q));
  });

  it('reports unavailable device status and lets the user retry the read', async () => {
    const client = peers();
    client.status.mockRejectedValueOnce(new Error('连接状态没有返回'));
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    expect(await screen.findByRole('alert')).toHaveTextContent('连接状态没有返回');
    fireEvent.click(screen.getByRole('button', {name: '重读设备状态'}));
    expect(await screen.findByText('还没有其他设备加入。')).toBeInTheDocument();
  });
});

describe('A typed address reaches devices that broadcast cannot',()=>{
  it('names the device at the address and offers to invite it',async()=>{
    const client=peers();
    const address='192.0.2.41:43344';
    client.greetAddress.mockResolvedValue({address,device_id:B,fingerprint_sha256:'b'.repeat(64),service_version:'v2',schema:11,effective_alias:'客厅电脑'});
    const sendInvitation=vi.fn(async()=>({invitation_text:'opaque-secret',invitation_id:B,expires_at_ms:2000,local_addresses:[]}));
    Object.assign(client,{sendInvitation});
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})} copyText={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('按地址查找设备'),{target:{value:address}});
    fireEvent.click(screen.getByRole('button',{name:'查找此地址'}));
    const result=await screen.findByTestId('beta-greeting-result');
    expect(client.greetAddress).toHaveBeenCalledWith(address);
    expect(result).toHaveTextContent(address);
    expect(result).toHaveTextContent('客厅电脑');
    expect(result).toHaveTextContent(B);
    // The invitation goes to the device that answered, with the key it proved.
    fireEvent.click(screen.getByRole('button',{name:'向此设备发出邀请'}));
    await waitFor(()=>expect(sendInvitation).toHaveBeenCalledWith(Q,B,'b'.repeat(64),address));
  });
  it('reports an address that does not answer instead of silently doing nothing',async()=>{
    const client=peers();
    client.greetAddress!.mockRejectedValue(new Error('连接超时'));
    renderPairing(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.change(screen.getByLabelText('按地址查找设备'),{target:{value:'10.137.0.9:43344'}});
    fireEvent.click(screen.getByRole('button',{name:'查找此地址'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('10.137.0.9:43344'.length ? '没有回答外心的设备身份' : '');
    // It says why, and what to do: the address is still editable.
    expect(screen.getByLabelText('按地址查找设备')).toHaveValue('10.137.0.9:43344');
  });
  it('hides the typed-address path when the host cannot greet',()=>{
    const client=peers();
    const legacy={...client} as Partial<BetaPeersClient>;
    delete legacy.greetAddress;
    renderPairing(<BetaPeersPage {...props} peers={legacy as BetaPeersClient} onJoined={vi.fn(async()=>{})}/>);
    expect(screen.queryByTestId('beta-greet-address')).not.toBeInTheDocument();
  });
});

describe('A pairing that is provable but incomplete',()=>{
  it('reports a failed pairing self-check instead of claiming there is nothing to repair', async () => {
    const client = peers();
    client.pairingCheck
      .mockRejectedValueOnce({ code: 'network_recovery_required', message: '配对记录自检未完成' })
      .mockResolvedValue([{ claim_id: 'c1a1a1a1-1111-4111-8111-111111111111', profile_id: Q, peer_device_id: B, can_rebuild: true }]);
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.click(await screen.findByRole('button', { name: /配对自检失败，前往恢复/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('配对记录自检未完成');
    fireEvent.click(screen.getByRole('button', { name: '重新自检配对' }));
    const card = await screen.findByTestId('beta-pairing-repairs');
    expect(within(card).getByRole('button', { name: '补回成员记录' })).toBeEnabled();
    expect(client.pairingCheck).toHaveBeenNthCalledWith(2, Q);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('offers to rebuild the member row from the receipt already on disk',async()=>{
    const client=peers();
    const claim='c1a1a1a1-1111-4111-8111-111111111111';
    client.pairingCheck!.mockResolvedValue([{claim_id:claim,profile_id:Q,peer_device_id:B,can_rebuild:true}]);
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.click(await screen.findByRole('button', { name: /条配对需要恢复/ }));
    const card=await screen.findByTestId('beta-pairing-repairs');
    // The label shortens the id on purpose; what matters is that the card names
    // the peer at all rather than showing an anonymous "a pairing".
    expect(card).toHaveTextContent('对方设备');
    expect(card).toHaveTextContent(B.slice(0,8));
    // The explanation has to say why rebuilding is safe, or the button reads as
    // an unexplained authorization grant.
    expect(card).toHaveTextContent('仍会核对身份指纹');
    fireEvent.click(within(card).getByTestId(`beta-repair-${claim}`));
    await waitFor(()=>expect(client.repairPairing).toHaveBeenCalledWith(Q,claim));
    await waitFor(()=>expect(client.status).toHaveBeenCalledTimes(2));
  });
  it('offers only the clear action when the receipt cannot rebuild the row',async()=>{
    const client=peers();
    const claim='c2a2a2a2-2222-4222-8222-222222222222';
    client.pairingCheck!.mockResolvedValue([{claim_id:claim,profile_id:Q,peer_device_id:B,can_rebuild:false}]);
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    fireEvent.click(await screen.findByRole('button', { name: /条配对需要恢复/ }));
    const card=await screen.findByTestId('beta-pairing-repairs');
    // Promising a rebuild the Host refused would strand the user on a button
    // that always fails.
    expect(within(card).queryByTestId(`beta-repair-${claim}`)).not.toBeInTheDocument();
    fireEvent.click(within(card).getByTestId(`beta-clear-${claim}`));
    expect(client.forgetPairing).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('原档案Q');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认清理' }));
    await waitFor(()=>expect(client.forgetPairing).toHaveBeenCalledWith(Q,B));
  });
  it('shows nothing when every pairing is whole',async()=>{
    const client=peers();
    render(<BetaPeersPage {...props} peers={client} onJoined={vi.fn(async()=>{})}/>);
    await waitFor(()=>expect(client.pairingCheck).toHaveBeenCalled());
    expect(screen.queryByTestId('beta-pairing-repairs')).not.toBeInTheDocument();
  });
  it('hides the section when the host cannot report repairs',async()=>{
    const client=peers();
    const legacy={...client} as Partial<BetaPeersClient>;
    delete legacy.pairingCheck;
    render(<BetaPeersPage {...props} peers={legacy as BetaPeersClient} onJoined={vi.fn(async()=>{})}/>);
    await waitFor(()=>expect(client.status).toHaveBeenCalled());
    expect(screen.queryByTestId('beta-pairing-repairs')).not.toBeInTheDocument();
  });
});
