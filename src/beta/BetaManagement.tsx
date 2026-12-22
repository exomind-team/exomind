import { createContext, useContext, useEffect, useState } from 'react';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { ChevronRight, ContactRound, FolderOpen, KeyRound, Signature, Waypoints } from 'lucide-react';
import { PageShell } from '@/ui/app/components/PageShell';
import { createAgentGrantsClient } from './agent-grants-client';
import { BetaAgentGrantsEntry } from './BetaAgentGrantsPanel';
import { BetaMembers } from './BetaMembers';
import type { BetaClient, BetaStatus } from './client';
import { groupMembers, ownCard } from './members';
import { useMembers } from './use-members';

export type MemberTab = '成员' | '提到我' | '署名' | '登录';
export interface ManagementLaunch { profile: string; tab: MemberTab; subject?: string }
export const ManagementNavigation = createContext<{
  open: () => void;
  openIdentity: () => void;
  openMember: (subject?: string) => void;
  launch?: ManagementLaunch;
  consume: () => void;
  draftBusy: boolean;
  setDraftBusy: (busy: boolean) => void;
} | null>(null);
export const useManagementNavigation = () => useContext(ManagementNavigation);

export function BetaManagement({ client, status, profile, name, openSync, openProfiles }: {
  client: BetaClient; status: BetaStatus; profile: string; name: string;
  openSync: () => void; openProfiles: () => void;
}) {
  const navigation = useManagementNavigation();
  const { directory, error, refresh } = useMembers(client, profile, null, !!profile);
  const [grants] = useState(() => isTauri() ? createAgentGrantsClient(invoke) : null);
  const [memberPage, setMemberPage] = useState<{ tab: MemberTab; subject?: string } | null>(null);
  useEffect(() => {
    const launch = navigation?.launch;
    if (!launch || launch.profile !== profile) return;
    if (launch.tab !== '提到我') setMemberPage({ tab: launch.tab, subject: launch.subject });
    navigation.consume();
  }, [navigation, profile]);
  const own = ownCard(directory, status.device_id);
  const canManage = !!client.members?.manage;
  const groups = groupMembers(directory?.members ?? []);
  const sources = own ? groups.find(group => group.cards.includes(own))?.cards ?? [] : [];
  const waiting = directory?.members.filter(card => !card.trusted).length ?? 0;
  const entries = [
    { label: '成员与来源', icon: ContactRound, hint: waiting ? `${waiting} 个来源待核对` : '核对署名、公钥和设备', action: () => setMemberPage({ tab: '成员' }) },
    ...(canManage ? [
      { label: '身份与署名', icon: Signature, hint: own ? '修改名字和本档案称呼' : '确认并发布本机名片', action: () => setMemberPage({ tab: '署名' }) },
      { label: '跨端登录', icon: KeyRound, hint: '只在自己的可信设备上共享身份', action: () => setMemberPage({ tab: '登录' }) },
    ] : []),
    { label: '管理档案', icon: FolderOpen, hint: name, action: openProfiles },
    { label: '设备同步', icon: Waypoints, hint: '核对连接、回执和原件', action: openSync },
  ];
  if (memberPage && client.members) return <PageShell title={memberPage.subject ? '身份' : '身份管理'} contentClassName="overflow-y-auto">
    <BetaMembers presentation="page" showMentions={false} initialTab={memberPage.tab} api={client.members}
      profile={profile} profileName={name} device={status.device_id} directory={directory} error={error}
      selected={memberPage.subject} deviceLabel={deviceId => deviceId === status.device_id ? '本机' : deviceId.slice(0, 8)}
      onClose={() => setMemberPage(null)} onRefresh={refresh} onLocate={() => {}}
      busyDraft={navigation?.draftBusy ?? false}/>
  </PageShell>;
  return <PageShell title="管理" contentClassName="overflow-y-auto">
    <section aria-label="当前身份与档案" className="mx-auto max-w-2xl space-y-5 px-4 py-5">
      <header className="flex items-center gap-3">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-secondary text-xl" aria-hidden="true">
          {Array.from(own?.name ?? '我')[0]}
        </span>
        <div className="min-w-0">
          <h2 className="break-words text-lg font-semibold">{own?.name || (directory ? '尚未署名' : '我的身份')}</h2>
          <p className="break-words text-sm text-secondary">{name || '未选择档案'}{own && own.alias !== own.name ? ` · 称呼 ${own.alias}` : ''}</p>
        </div>
      </header>
      {error && <div role="alert">{error} <button type="button" onClick={refresh}>重新核对</button></div>}
      {profile && !error && !directory && <p role="status">正在核对身份…</p>}
      {directory && !sources.some(card => card.trusted && card.device_id === status.device_id) &&
        <p className="text-sm">{own ? '已登录，尚未发布本机名片。其他设备仍需核对本机来源。' : '可以先核对另一台设备上的本人名片，或在本机署名。'}</p>}
      <nav aria-label="管理操作" className="divide-y divide-border-page rounded-xl border border-border-page">
        {entries.map(({ label, icon: Icon, hint, action }) => <button key={label} type="button" aria-label={label}
          disabled={!profile && label !== '管理档案' && label !== '设备同步'} onClick={action}
          className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left hover:bg-secondary/40 focus-visible:ring-2 focus-visible:ring-ring">
          <Icon size={18} aria-hidden="true"/><span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{label}</span><span className="block truncate text-xs text-secondary">{hint}</span>
          </span><ChevronRight size={16} aria-hidden="true"/>
        </button>)}
      </nav>
      {canManage && grants && profile && <BetaAgentGrantsEntry client={grants} profileId={profile} profileName={name} visible/>}
      <details className="text-sm">
        <summary className="cursor-pointer py-2">当前接入 · 身份、实例与本次运行</summary>
        <dl className="space-y-2">{[
          ['身份', directory?.subject], ['档案', profile], ['持久实例', directory?.instance_id ?? status.instance_id],
          ['设备', status.device_id], ['本次运行', status.runtime_id],
        ].map(([label, value]) => <div key={label}><dt className="text-secondary">{label}</dt>
          <dd className="select-text break-all font-mono text-xs">{value || '尚未确认'}</dd></div>)}</dl>
        <p className="mt-3 text-xs">运行编号随服务重启变化。名片已知不代表设备在线或程序已接收。</p>
      </details>
    </section>
  </PageShell>;
}
