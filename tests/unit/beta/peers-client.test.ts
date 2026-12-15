import { describe, expect, it, vi } from 'vitest';
import { nativeBetaPeersClient } from '@/beta/peers-client';

const P='11111111-1111-4111-8111-111111111111';
const D='22222222-2222-4222-8222-222222222222';
const R='33333333-3333-4333-8333-333333333333';
const B='44444444-4444-4444-8444-444444444444';
const I='55555555-5555-4555-8555-555555555555';
const peer=()=>({device_id:B,fingerprint_sha256:'a'.repeat(64),effective_alias:'外心 44444444',alias_source:'stable_id',alias_verification:'none',alias_confirmed_at_ms:null,member_generation:2,member_state:'ready',connection_state:'idle',endpoints:['127.0.0.1:4310'],last_sync_at_ms:null,last_error_code:null,event_sync:'pending',originals_sync:'unknown'});
const status=()=>({runtime_id:R,device_id:D,profile_id:P,network_enabled:true,local_addresses:['127.0.0.1:4310'],peers:[peer()]});

describe('Native peer management boundary',()=>{
  it('sends an IPC channel for each observed command and discards malformed progress', async () => {
    const handlers: Array<(message: unknown) => void> = [];
    const unregisterCallback = vi.fn();
    vi.stubGlobal('__TAURI_INTERNALS__', {
      transformCallback: (handler: (message: unknown) => void) => handlers.push(handler),
      unregisterCallback,
    });
    try {
      const received = vi.fn();
      const client = nativeBetaPeersClient(async (name, args) => {
        const id = handlers.length;
        const inspect = name === 'beta_peer_inspect_invitation';
        expect(JSON.parse(JSON.stringify(args)).onProgress).toBe(`__CHANNEL__:${id}`);
        const deliver = handlers[id - 1];
        const message = { endpoint: '192.0.2.4:43344', index: 1, total: 2, stage: inspect ? 'tls' : 'saving' };
        deliver({ index: 0, message: { ...message, index: 3 } });
        deliver({ index: 1, message: { ...message, extra: 'invitation' } });
        deliver({ index: 2, message });
        deliver({ index: 3, end: true });
        return inspect ? { profile_id: P, profile_name: 'Shared', issuer_device_id: B, fingerprint_sha256: 'b'.repeat(64),
          expires_at_ms: 2000, compatible: true, endpoints: [], preview_revision: 'c'.repeat(64) }
          : { profile_id: P, peer_device_id: B, state: 'ready' };
      });
      const preview = await client.inspectInvitation('test', received);
      await client.joinInvitation('test', undefined, preview.preview_revision, received);
      expect(received.mock.calls.map(([event]) => event.stage)).toEqual(['tls', 'saving']);
      expect(unregisterCallback.mock.calls).toEqual([[1], [2]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never cancels an invitation by deleting a newly observed member', async () => {
    const call = vi.fn(async (name: string) => name === 'beta_peer_status' ? status() : null);
    const client = nativeBetaPeersClient(call);
    await expect(client.cancelJoin!(P, B)).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
    await client.cancelJoin!(P, B, 1, 'f'.repeat(64));
    expect(call).toHaveBeenCalledWith('beta_peer_cancel_pending', {
      profileId:P, peerDeviceId:B, expectedGeneration:1, pendingRevision:'f'.repeat(64),
    });
  });
  it('distinguishes same-profile links, binds cancellation to one attempt and rejects stale route input',async()=>{
    const revision = 'b'.repeat(64);
    const attempt = {
      attempt_id:I, manual:false, started_at_ms:123, finished_at_ms:null, outcome:'running',
      error_code:null, current_address:'192.0.2.12:43344', current_stage:'tls',
      endpoint_count:3, endpoint_index:2, endpoints:[],
    };
    const metadata = { ...peer(), last_outbound_attempt:attempt, retry_after_ms:null, failure_count:1, route_revision:revision };
    const preview = {
      profile_id:P, profile_name:'Shared', issuer_device_id:B, fingerprint_sha256:'a'.repeat(64),
      expires_at_ms:100, compatible:true, endpoints:[], profile_exists:true,
      pairing_action:'connect_device', requires_replacement:false,
    };
    const call=vi.fn(async(name:string)=>name==='beta_peer_status'?{...status(),peers:[metadata]}:
      name==='beta_peer_inspect_invitation'?preview:name==='beta_peer_sync_cancel');
    const client=nativeBetaPeersClient(call);
    expect(await client.inspectInvitation('signed')).toMatchObject(preview);
    expect((await client.status(P)).peers[0]).toMatchObject(metadata);
    expect(await client.cancelSync!(P,B,I)).toBe(true);
    expect(call).toHaveBeenCalledWith('beta_peer_sync_cancel',{profileId:P,peerDeviceId:B,attemptId:I});
    await client.setRoutePreference!(P,B,2,'192.0.2.12:43344','prefer',revision);
    expect(call).toHaveBeenCalledWith('beta_peer_set_route_preference',{
      profileId:P,peerDeviceId:B,memberGeneration:2,address:'192.0.2.12:43344',action:'prefer',routeRevision:revision,
    });
    await expect(client.setRoutePreference!(P,B,2,'192.0.2.12:43344','remove','bad')).rejects.toThrow();
    attempt.endpoint_index=4;
    await expect(client.status(P)).rejects.toThrow();
  });
  it('uses the explicit main-window command arguments without URL or storage credentials',async()=>{
    const call=vi.fn(async(name:string)=>name==='beta_peer_status'?status():name==='beta_peer_create_invitation'?{invitation_text:'opaque-secret',invitation_id:I,expires_at_ms:2000,local_addresses:[]}:name==='beta_peer_inspect_invitation'?{profile_id:P,profile_name:'P',issuer_device_id:B,fingerprint_sha256:'a'.repeat(64),expires_at_ms:2000,compatible:true,requires_replacement:true,endpoints:[{endpoint:'10.0.0.2:43344',disposition:'unreachable',elapsed_ms:1000,error_code:'timeout'}]}:name==='beta_peer_join_invitation'?{profile_id:P,peer_device_id:B,state:'ready'}:null);
    const client=nativeBetaPeersClient(call);
    await client.status(P);await client.setEnabled(false);await client.createInvitation(P,B);
    expect(await client.inspectInvitation('opaque-secret')).toMatchObject({requires_replacement:true});
    await client.joinInvitation('opaque-secret');await client.sync(P,B);await client.revoke(P,B,2);
    await client.joinInvitation('opaque-secret','192.0.2.3:43344');
    expect(call).toHaveBeenCalledWith('beta_peer_status',{profileId:P});
    expect(call).toHaveBeenCalledWith('beta_peer_set_enabled',{enabled:false});
    expect(call).toHaveBeenCalledWith('beta_peer_create_invitation',{profileId:P,peerDeviceId:B});
    expect(call).toHaveBeenCalledWith('beta_peer_inspect_invitation',{invitationText:'opaque-secret'});
    expect(call).toHaveBeenCalledWith('beta_peer_join_invitation',{invitationText:'opaque-secret'});
    expect(call).toHaveBeenCalledWith('beta_peer_join_invitation',{invitationText:'opaque-secret',dialAddress:'192.0.2.3:43344'});
    expect(call).toHaveBeenCalledWith('beta_peer_revoke',{profileId:P,peerDeviceId:B,expectedGeneration:2});
  });
  it('does not silently turn a bad explicit dial address into a generic retry', async () => {
    const call = vi.fn(async () => null);
    const client = nativeBetaPeersClient(call);
    for (const address of ['', '192.0.2.1', '192.0.2.1:0', '192.0.2.1:65536', 'https://private.invalid/']) {
      await expect(client.sync(P, B, address)).rejects.toMatchObject({ code: 'invalid_address' });
    }
    expect(call).not.toHaveBeenCalled();
  });

  it('rejects wrong profile, duplicate devices, unknown states and malformed identities',async()=>{
    let reply:unknown={...status(),profile_id:B};const client=nativeBetaPeersClient(vi.fn(async()=>reply));
    await expect(client.status(P)).rejects.toMatchObject({code:'invalid_peer_response'});
    reply={...status(),peers:[peer(),peer()]};await expect(client.status(P)).rejects.toMatchObject({code:'invalid_peer_response'});
    reply={...status(),peers:[{...peer(),event_sync:'healthy'}]};await expect(client.status(P)).rejects.toMatchObject({code:'invalid_peer_response'});
    reply={...status(),device_id:'00000000-0000-0000-0000-000000000000'};await expect(client.status(P)).rejects.toMatchObject({code:'invalid_peer_response'});
  });
});

describe('Paired sync evidence', () => {
  it('validates the new Host response, preserves earlier manual evidence and sends only the chosen address', async () => {
    const endpoint = { address: '192.0.2.2:43344', stage: 'sync', authenticated: true, outcome: 'failed', elapsed_ms: 820, error_code: 'connection_lost' };
    const attempt = { started_at_ms: 10, finished_at_ms: 830, manual: true, outcome: 'failed', error_code: 'connection_lost', current_address: null, current_stage: null, endpoints: [endpoint] };
    const exchange = { observed_at_ms: 900, sent_facts: 0, received_facts: 1, events_complete: true, local_projection_complete: true, peer_projection_complete: null, local_missing_originals: false, peer_missing_originals: true };
    const row = { ...peer(), join_evidence: 'ready_receipt', temporary_endpoint: '192.0.2.31:43363', last_manual_attempt: attempt, last_outbound_attempt: null, last_exchange: exchange };
    const view = { ...status(), supports_address_sync: true, peers: [row] };
    let reply: unknown = view;
    const call = vi.fn(async () => reply);
    const client = nativeBetaPeersClient(call);
    expect(await client.status(P)).toMatchObject(view);
    const partial = { ...exchange, events_complete: false, declined_incoming: [I], declined_outgoing: [] };
    reply = { ...view, peers: [{ ...row, last_exchange: partial }] };
    expect((await client.status(P)).peers[0].last_exchange).toEqual(partial);
    for (const evidence of ['initial_pending', 'restricted_pending']) {
      reply = { ...view, peers: [{ ...row, member_state: 'pending', join_evidence: evidence }] };
      expect((await client.status(P)).peers[0].join_evidence).toBe(evidence);
    }
    const tls = { ...endpoint, stage: 'tls', authenticated: false, error_code: 'peer_timeout' };
    const timedOut = { ...attempt, error_code: 'peer_timeout', endpoints: [tls] };
    reply = { ...view, peers: [{ ...row, last_manual_attempt: timedOut }] };
    expect((await client.status(P)).peers[0].last_manual_attempt).toEqual(timedOut);
    await client.sync(P, B, endpoint.address);
    expect(call).toHaveBeenCalledWith('beta_peer_sync', { profileId: P, peerDeviceId: B, address: endpoint.address });
    for (const invalid of [
      { ...row, join_evidence: 'made_up' },
      { ...row, last_manual_attempt: { ...attempt, endpoints: [{ ...endpoint, stage: 'save_route', outcome: 'confirmed' }] } },
      { ...row, last_manual_attempt: { ...timedOut, endpoints: [{ ...tls, authenticated: true }] } },
      { ...row, last_manual_attempt: { ...timedOut, endpoints: [{ ...tls, outcome: 'confirmed', error_code: null }] } },
      { ...row, last_manual_attempt: { ...attempt, manual: false } },
      { ...row, last_manual_attempt: { ...attempt, endpoints: [endpoint, endpoint] } },
      { ...row, last_manual_attempt: { ...attempt, endpoints: [{ ...endpoint, authenticated: 'no' }] } },
      { ...row, last_manual_attempt: { ...attempt, endpoints: [{ ...endpoint, stage: 'dial', outcome: 'confirmed' }] } },
      { ...row, last_manual_attempt: { ...attempt, error_code: 'token private:123' } },
      { ...row, last_manual_attempt: { ...attempt, outcome: 'running' } },
      { ...row, last_exchange: { ...exchange, received_facts: -1 } },
      { ...row, last_exchange: { ...partial, events_complete: true } },
      { ...row, last_exchange: { ...partial, declined_incoming: [I, I] } },
      { ...row, last_exchange: { ...partial, declined_outgoing: ['sensitive'] } },
      { ...row, last_exchange: { ...exchange, debug: 'private' } },
    ]) {
      reply = { ...view, peers: [invalid] };
      await expect(client.status(P)).rejects.toMatchObject({ code: 'invalid_peer_response' });
    }
  });
});

describe('Nearby device discovery boundary',()=> {
  it('reads only short-lived unverified candidates without a profile argument',async()=>{
    const candidate={device_id:B,fingerprint_sha256:'a'.repeat(64),effective_alias:'外心 44444444',alias_source:'stable_id',alias_verification:'none',alias_confirmed_at_ms:null,addresses:['127.0.0.1:4310'],expires_at_ms:Date.now()+20_000,verification_state:'unverified'};
    let reply:unknown=[candidate];
    const call=vi.fn(async(name:string)=>name==='beta_peer_nearby_candidates'?reply:null);
    const client=nativeBetaPeersClient(call);

    expect(await client.nearbyCandidates()).toEqual([candidate]);
    expect(call).toHaveBeenCalledWith('beta_peer_nearby_candidates');

    reply=[{...candidate,profile_name:'private profile name'}];
    await expect(client.nearbyCandidates()).rejects.toMatchObject({code:'invalid_peer_response'});
    for (const invalid of [
      [candidate,candidate],
      [{...candidate,addresses:[candidate.addresses[0],candidate.addresses[0]]}],
      [{...candidate,addresses:Array.from({length:5},(_,index)=>`127.0.0.1:${4310+index}`)}],
      [{...candidate,verification_state:'verified'}],
      [{...candidate,expires_at_ms:0}],
      Array.from({length:65},()=>candidate),
    ]) {
      reply=invalid;
      await expect(client.nearbyCandidates()).rejects.toMatchObject({code:'invalid_peer_response'});
    }
  });
});

describe('Environment alias boundary',()=>{
  it('reads and writes the device-global alias through explicit commands',async()=>{
    const initial={device_id:D,effective_alias:'Travel Room PC',source:'os_default',custom_alias:null,max_chars:64};
    const saved={...initial,source:'custom',custom_alias:'Travel Room PC'};
    const call=vi.fn(async(name:string)=>name==='beta_peer_get_environment_alias'?initial:saved);
    const client=nativeBetaPeersClient(call);
    expect(await client.environmentAlias()).toEqual(initial);
    expect(await client.setEnvironmentAlias(' Travel Room PC ')).toEqual(saved);
    expect(await client.setEnvironmentAlias(null)).toEqual(saved);
    expect(call).toHaveBeenCalledWith('beta_peer_get_environment_alias');
    expect(call).toHaveBeenCalledWith('beta_peer_set_environment_alias',{alias:' Travel Room PC '});
    expect(call).toHaveBeenCalledWith('beta_peer_set_environment_alias',{alias:null});
  });
  it('rejects malformed aliases and confirmation combinations',async()=>{
    const alias={device_id:D,effective_alias:'Travel Room PC',source:'os_default',custom_alias:null,max_chars:64};
    let reply:unknown=alias;
    const client=nativeBetaPeersClient(vi.fn(async()=>reply));
    await expect(client.environmentAlias()).resolves.toEqual(alias);
    for(const invalid of [
      {...alias,extra:true},
      {...alias,source:'custom'},
      {...alias,custom_alias:'Other'},
      {...alias,effective_alias:' Travel Room PC '},
      {...alias,effective_alias:'bad\u0000name'},
      {...alias,max_chars:256},
    ]){
      reply=invalid;
      await expect(client.environmentAlias()).rejects.toMatchObject({code:'invalid_peer_response'});
    }
    reply={...status(),peers:[{...peer(),alias_verification:'signed',alias_confirmed_at_ms:1000}]};
    await expect(client.status(P)).rejects.toMatchObject({code:'invalid_peer_response'});
  });
});

describe('Invitation preview endpoint reports',()=> {
  it('accepts bounded endpoint reports and preserves per-route failure',async()=>{
    const reply={
      profile_id:P,profile_name:'P',issuer_device_id:D,fingerprint_sha256:'a'.repeat(64),
      expires_at_ms:10,compatible:true,
      endpoints:[
        {endpoint:'127.0.0.1:43344',disposition:'skipped',elapsed_ms:0,error_code:'loopback_not_shareable'},
        {endpoint:'10.0.0.2:43344',disposition:'unreachable',elapsed_ms:2000,error_code:'timeout'},
      ],
    };
    const client=nativeBetaPeersClient(vi.fn(async()=>reply));
    await expect(client.inspectInvitation('invite')).resolves.toMatchObject({endpoints:expect.any(Array)});
  });
  it('reads public names on compatible Hosts and rejects malformed names',async()=>{
    const greeting={address:'192.0.2.1:43344',device_id:D,fingerprint_sha256:'a'.repeat(64),service_version:'v2',schema:11};
    const preview={profile_id:P,profile_name:'P',issuer_device_id:D,fingerprint_sha256:greeting.fingerprint_sha256,expires_at_ms:10,compatible:true,endpoints:[]};
    const call=vi.fn().mockResolvedValueOnce({...greeting,effective_alias:'客厅电脑'})
      .mockResolvedValueOnce({...preview,issuer_alias:'客厅电脑'})
      .mockResolvedValueOnce(greeting)
      .mockResolvedValueOnce({...preview,issuer_alias:'坏\n名称'});
    const client=nativeBetaPeersClient(call);
    await expect(client.greetAddress!(greeting.address)).resolves.toMatchObject({effective_alias:'客厅电脑'});
    await expect(client.inspectInvitation('invite')).resolves.toMatchObject({issuer_alias:'客厅电脑'});
    await expect(client.greetAddress!(greeting.address)).resolves.toEqual(greeting);
    await expect(client.inspectInvitation('invite')).rejects.toMatchObject({code:'invalid_peer_response'});
  });
  it('accepts an empty endpoint report list when no shareable route exists',async()=>{
    const reply={profile_id:P,profile_name:'P',issuer_device_id:D,fingerprint_sha256:'a'.repeat(64),expires_at_ms:10,compatible:true,endpoints:[]};
    const client=nativeBetaPeersClient(vi.fn(async()=>reply));
    await expect(client.inspectInvitation('invite')).resolves.toMatchObject({endpoints:[]});
  });
  it('rejects unknown fields, duplicates, too many endpoints and malformed report values',async()=>{
    const endpoint=(overrides:Record<string,unknown>={})=>({endpoint:'10.0.0.2:43344',disposition:'unreachable',elapsed_ms:1,error_code:'timeout',...overrides});
    const base={profile_id:P,profile_name:'P',issuer_device_id:D,fingerprint_sha256:'a'.repeat(64),expires_at_ms:10,compatible:true,endpoints:[endpoint()]};
    const cases:unknown[]=[
      {...base,endpoints:[endpoint({extra:true})]},
      {...base,endpoints:[endpoint(),endpoint({disposition:'reachable',error_code:null})]},
      {...base,endpoints:Array.from({length:9},(_,index)=>endpoint({endpoint:`10.0.0.${index}:43344`}))},
      {...base,endpoints:[endpoint({disposition:'mystery'})]},
      {...base,endpoints:[endpoint({elapsed_ms:-1})]},
      {...base,endpoints:[endpoint({elapsed_ms:1.5})]},
      {...base,endpoints:[endpoint({error_code:''})]},
      {...base,endpoints:[endpoint({endpoint:'not-a-socket-address'})]},
      {...base,endpoints:[endpoint({disposition:'reachable',error_code:'timeout'})]},
    ];
    let reply:unknown=base;
    const client=nativeBetaPeersClient(vi.fn(async()=>reply));
    for(const value of cases){
      reply=value;
      await expect(client.inspectInvitation('invite')).rejects.toMatchObject({code:'invalid_peer_response'});
    }
  });
  it('validates join failure details instead of passing malformed endpoint reports through',async()=>{
    const endpoint={endpoint:'10.0.0.2:43344',disposition:'unreachable',elapsed_ms:1,error_code:'timeout'};
    const failure={code:'unreachable',message:'没有可用的连接来源',endpoints:[endpoint]};
    const client=nativeBetaPeersClient(vi.fn(async()=>Promise.reject(failure)));
    await expect(client.joinInvitation('invite')).rejects.toMatchObject({
      code:'unreachable',
      message:'没有可用的连接来源',
      endpoints:[endpoint],
    });

    const malformed=nativeBetaPeersClient(vi.fn(async()=>Promise.reject({
      ...failure,
      endpoints:[endpoint,{...endpoint,disposition:'reachable'}],
    })));
    await expect(malformed.joinInvitation('invite')).rejects.toMatchObject({code:'invalid_peer_response'});
  });
});

describe('Nearby scan boundary',()=> {
  const S='66666666-6666-4666-8666-666666666666';
  const scope=()=>({scope_id:'eth0:192.168.1.0/24',interface_name:'eth0',kind:'physical_lan',prefix:24,eligible:true,network:'192.168.1.0/24',reason:null});
  const scan=(overrides:Record<string,unknown>={})=>({
    scan_id:S,started_at_ms:1000,finished_at_ms:2000,stage:'complete',scopes:[scope()],
    attempted:10,discovered:2,skipped:1,cancelled:false,discovered_addresses:['192.168.1.7:43344'],peer_transport_count:0,peer_transport_candidates:[],...overrides,
  });
  it('reads network enabled without a profile argument',async()=>{
    let reply:unknown=true;
    const call=vi.fn(async(name:string)=>name==='beta_peer_network_enabled'?reply:null);
    const client=nativeBetaPeersClient(call);
    expect(await client.networkEnabled()).toBe(true);
    expect(call).toHaveBeenCalledWith('beta_peer_network_enabled');
    reply='yes';
    await expect(client.networkEnabled()).rejects.toMatchObject({code:'invalid_peer_response'});
  });
  it('reads selectable scopes and normalizes manual CIDR arguments',async()=>{
    let reply:unknown=[scope(),{scope_id:'et_4_tcod:10.137.0.0/24',interface_name:'et_4_tcod',kind:'overlay',prefix:24,eligible:true,network:'10.137.0.0/24',reason:null}];
    const call=vi.fn(async(name:string,args?:Record<string,unknown>)=>{
      if(name==='beta_peer_scan_scopes')return reply;
      if(name==='beta_peer_scan_start')return scan({finished_at_ms:0,stage:'tcp_probe',discovered_addresses:[],attempted:0,discovered:0});
      return null;
    });
    const client=nativeBetaPeersClient(call);
    expect(await client.scanScopes()).toEqual(reply);
    await client.scanNearby({scopeIds:['eth0:192.168.1.0/24','et_4_tcod:10.137.0.0/24'],manualCidrs:['10.137.0.2/24']});
    expect(call).toHaveBeenCalledWith('beta_peer_scan_start',{scopeIds:['eth0:192.168.1.0/24','et_4_tcod:10.137.0.0/24'],manualCidrs:['10.137.0.2/24']});
  });
  it('accepts multiple scopes from the same interface name with distinct scope ids',async()=>{
    const reply=[
      scope(),
      {scope_id:'eth0:10.0.0.0/24',interface_name:'eth0',kind:'physical_lan',prefix:24,eligible:true,network:'10.0.0.0/24',reason:null},
    ];
    const client=nativeBetaPeersClient(vi.fn(async()=>reply));
    expect(await client.scanScopes()).toHaveLength(2);
  });
  it('returns Beta transport fingerprints as protocol candidates, separate from open-port counts',async()=>{
    const candidate={address:'192.168.1.7:43344',fingerprint_sha256:'a'.repeat(64),service_version:'v2'};
    const reply=scan({peer_transport_count:2,peer_transport_candidates:[candidate]});
    const client=nativeBetaPeersClient(vi.fn(async(name:string)=>name==='beta_peer_scan_status'?reply:null));
    const result=await client.scanStatus(S);
    expect(result.discovered).toBe(2);
    expect(result.peer_transport_count).toBe(2);
    expect(result.peer_transport_candidates).toEqual([candidate]);
  });
  it('accepts the full bounded set of open ports returned by the Host', async () => {
    const addresses = Array.from({length: 208}, (_, i) => `192.168.1.${i + 1}:43344`);
    const reply = scan({attempted: 208, discovered: 208, discovered_addresses: addresses});
    const client = nativeBetaPeersClient(vi.fn(async () => reply));
    expect((await client.scanStatus(S)).discovered_addresses).toEqual(addresses);
  });
  it('rejects malformed scopes, stages, counts and duplicate endpoints',async()=>{
    const cases:unknown[]=[
      [{...scope(),kind:'mystery'}],
      [{...scope(),eligible:true,network:''}],
      [{...scope(),reason:'Bad Reason'}],
      [{...scope()},{...scope()}],
    ];
    let reply:unknown=[scope()];
    const client=nativeBetaPeersClient(vi.fn(async()=>reply));
    for(const value of cases){
      reply=value;
      await expect(client.scanScopes()).rejects.toMatchObject({code:'invalid_peer_response'});
    }
    const scanCases:unknown[]=[
      scan({stage:'tcp_probe',finished_at_ms:2000}),
      scan({stage:'complete',finished_at_ms:0}),
      scan({attempted:2,discovered:3}),
      scan({discovered_addresses:['192.168.1.7:43344','192.168.1.7:43344']}),
      scan({discovered_addresses:Array.from({length:1025},(_,i)=>`192.168.${Math.floor(i / 254)}.${i % 254 + 1}:43344`)}),
      scan({peer_transport_count:1,peer_transport_candidates:[{address:'192.168.1.8:43344',fingerprint_sha256:'a'.repeat(64),service_version:'v2'}]}),
      scan({peer_transport_count:0,peer_transport_candidates:[{address:'192.168.1.7:43344',fingerprint_sha256:'a'.repeat(64),service_version:'v2'}]}),
      scan({peer_transport_count:1,peer_transport_candidates:[{address:'192.168.1.7:43344',fingerprint_sha256:'A'.repeat(64),service_version:'v2'}]}),
      scan({cancelled:true,stage:'complete'}),
      scan({scopes:[scope(),scope()]}),
    ];
    reply=scan();
    const scanClient=nativeBetaPeersClient(vi.fn(async()=>reply));
    for(const value of scanCases){
      reply=value;
      await expect(scanClient.scanStatus(S)).rejects.toMatchObject({code:'invalid_peer_response'});
    }
  });
  it('passes scan ids through scan status and cancel commands',async()=>{
    let mode='status';
    const call=vi.fn(async(name:string,args?:Record<string,unknown>)=>{
      if(name==='beta_peer_scan_status'||name==='beta_peer_scan_cancel')return scan({stage:mode==='cancel'?'cancelled':'complete',cancelled:mode==='cancel',finished_at_ms:3000});
      return null;
    });
    const client=nativeBetaPeersClient(call);
    await client.scanStatus(S);
    expect(call).toHaveBeenCalledWith('beta_peer_scan_status',{scanId:S});
    mode='cancel';
    const cancelled=await client.cancelScan(S);
    expect(cancelled.cancelled).toBe(true);
    expect(call).toHaveBeenCalledWith('beta_peer_scan_cancel',{scanId:S});
  });
});
