import { useEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { BetaProfile } from './client';
import { betaProfileLabels } from './profile-display';

export function BetaProfileDialog({ open, onOpenChange, profiles, profileId, loading, disabled, creating, name, onNameChange, onCreate, onSelect, error, archiveActions }: {
  open:boolean;onOpenChange:(open:boolean)=>void;profiles:BetaProfile[];profileId:string;loading:boolean;disabled:boolean;creating:boolean;
  name:string;onNameChange:(name:string)=>void;onCreate:(event:FormEvent)=>Promise<void>;onSelect:(profileId:string)=>Promise<boolean>;
  error?:string;
  archiveActions?: ReactNode;
}) {
  const openedProfile=useRef(profileId);
  const labels=betaProfileLabels(profiles);
  useEffect(()=>{if(!open)openedProfile.current=profileId;else if(profileId!==openedProfile.current)onOpenChange(false);},[open,profileId,onOpenChange]);
  return <Dialog open={open} onOpenChange={next=>{if(!creating)onOpenChange(next);}}>
    <DialogContent><DialogHeader><DialogTitle>打开档案</DialogTitle><DialogDescription>切换前会确认当前草稿已在本机暂存。同名档案名前的编号用于区分，各自的记录仍分别保存。</DialogDescription></DialogHeader>
      {loading?<p role="status" className="text-sm text-muted">正在读取档案…</p>:<div className="space-y-2">{profiles.length===0?<p className="text-sm text-secondary">还没有本机档案。</p>:profiles.map(profile=>{const label=labels.get(profile.profile_id)?.text??profile.profile_id;return <Button key={profile.profile_id} variant="ghost" className="h-auto w-full justify-between py-3 text-left" aria-label={label} aria-pressed={profile.profile_id===profileId} disabled={disabled||creating} onClick={()=>{void onSelect(profile.profile_id).then(selected=>{if(selected)onOpenChange(false);});}}><span className="min-w-0 truncate">{label}</span>{profile.profile_id===profileId&&<Check size={16} aria-label="当前档案"/>}</Button>;})}</div>}
      <form onSubmit={event=>{void onCreate(event);}} className="space-y-3 border-t border-border-card pt-4">
        <label htmlFor="beta-dialog-profile-name" className="text-sm font-medium text-foreground">创建本机档案</label>
        <p className="text-xs text-secondary">与他人协作可新建空档案，个人历史和草稿不会复制过去。打开新档案后，从同步页发出邀请。</p>
        <Input id="beta-dialog-profile-name" aria-label="新档案名称" value={name} maxLength={200} onChange={event=>onNameChange(event.target.value)} placeholder="档案名称" disabled={creating}/>
        <Button type="submit" disabled={disabled||creating||!name.trim()}>{creating?'创建中…':'创建档案'}</Button>
      </form>
      {archiveActions && <div className="border-t border-border-card pt-4">{archiveActions}</div>}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    </DialogContent>
  </Dialog>;
}
