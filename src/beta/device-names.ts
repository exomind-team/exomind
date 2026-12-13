import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { BetaPeersClient } from './peers-client';

const PREFIX='exomind:beta:device-names:';
const CHANGE='exomind:beta:device-name-changed';
type Names=Readonly<Record<string,string>>;
const emptyAliases: ReadonlyMap<string, string> = new Map();
export function collaborationNames(device: string, profile: string) {
  const key = `exomind:beta:member-labels:${JSON.stringify([device, profile])}`;
  const get = () => {
    try { return localStorage.getItem(key) === 'members'; }
    catch { return false; }
  };
  return {
    get,
    set(enabled: boolean) {
      if (!profile || !device) throw new Error('请先打开档案');
      localStorage.setItem(key, enabled ? 'members' : 'personal');
      window.dispatchEvent(new Event(key));
    },
    subscribe(listener: (enabled: boolean) => void) {
      const changed = () => listener(get());
      const storage = (event: StorageEvent) => { if (event.key === key || !event.key) changed(); };
      window.addEventListener(key, changed);
      window.addEventListener('storage', storage);
      return () => { window.removeEventListener(key, changed); window.removeEventListener('storage', storage); };
    },
  };
}
export function useCollaborationNames(device: string, profile: string) {
  const option = useMemo(() => collaborationNames(device, profile), [device, profile]);
  return useSyncExternalStore(option.subscribe, option.get, () => false);
}
export const DeviceNameSource = createContext<BetaPeersClient | null>(null);
export const DeviceAliases = createContext(emptyAliases);

export function useWorkspaceDeviceAliases(
  deviceId: string,
  runtimeId: string,
  profileId: string,
  visible: boolean,
  highwater: number | undefined,
) {
  const peers = useContext(DeviceNameSource);
  const scope = useMemo(() => ({ peers, deviceId, runtimeId, profileId }), [peers, deviceId, runtimeId, profileId]);
  const [snapshot, setSnapshot] = useState<{scope: typeof scope; aliases: ReadonlyMap<string, string>}>();
  useEffect(() => {
    if (!visible || !peers || !deviceId || !runtimeId || !profileId || highwater === undefined) return;
    let current = true;
    void peers.status(profileId).then(status => {
      if (!current) return;
      if (status.device_id !== deviceId || status.runtime_id !== runtimeId || status.profile_id !== profileId) {
        setSnapshot(undefined);
        return;
      }
      const aliases = new Map<string, string>();
      for (const peer of status.peers) {
        if (peer.member_state === 'ready' && !peer.member_issue && peer.alias_verification !== 'none') {
          aliases.set(peer.device_id, peer.effective_alias);
        }
      }
      setSnapshot({ scope, aliases });
    }).catch(() => {
      if (current) setSnapshot(undefined);
    });
    return () => { current = false; };
  }, [scope, visible, highwater]);
  return snapshot?.scope === scope ? snapshot.aliases : emptyAliases;
}
function raw(local:string):string {return localStorage.getItem(PREFIX+local)??'{}';}
function parse(value:string):Names {
  const names:unknown=JSON.parse(value);
  if(!names||typeof names!=='object'||Array.isArray(names)||Object.entries(names).some(([id,name])=>!id||typeof name!=='string'||!name.trim()||name.length>80))throw new Error('设备备注无法读取，原缓存已保留；身份和授权不受影响');
  return names as Names;
}
export function deviceName(local:string,target:string,names:Names,alias?:string):string {
  return names[target] ?? alias ?? (local===target?'本机':`未命名设备 ${target.slice(0,8)}`);
}
export function saveDeviceName(local:string,target:string,name:string|null):void {
  const names={...parse(raw(local))};
  if(name===null)delete names[target];else{const label=name.trim();if(!label||label.length>80||/[\u0000-\u001f]/.test(label))throw new Error('请输入 1–80 字的设备备注');names[target]=label;}
  localStorage.setItem(PREFIX+local,JSON.stringify(names));window.dispatchEvent(new Event(CHANGE));
}
function subscribe(changed:()=>void){const storage=(event:StorageEvent)=>{if(event.key===null||event.key.startsWith(PREFIX))changed();};window.addEventListener(CHANGE,changed);window.addEventListener('storage',storage);return()=>{window.removeEventListener(CHANGE,changed);window.removeEventListener('storage',storage);};}
export function useBetaDeviceNames(local:string, workspaceAliases?: ReadonlyMap<string,string>){
  const inheritedAliases=useContext(DeviceAliases);
  const aliases=workspaceAliases??inheritedAliases;
  const snapshot=useSyncExternalStore(subscribe,()=>{try{return raw(local);}catch{return '!unavailable';}},()=> '{}');
  return useMemo(()=>{
    let names:Names={},error='';
    try{names=parse(snapshot);}catch{error='设备备注暂时不可读，原缓存已保留';}
    return {
      label:(target:string,alias?:string)=>deviceName(local,target,names,alias??aliases.get(target)),
      remark:(target:string)=>names[target],
      error,
    };
  },[local,snapshot,aliases]);
}
