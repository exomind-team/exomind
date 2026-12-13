import { useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { BetaDiagnosticCopy } from './BetaDiagnosticCopy';
import { useBetaDeviceNames } from './device-names';
import { errorMessage } from './drafts';
import { diagnosticErrorCode } from './peer-diagnostics';
import { invitationDiagnostic, type JoinFailureView } from './PeerInvitationPreview';
import type { BetaInvitationPreview } from './peers-client';
import type { PeerController } from './usePeerController';

type RecoveryAction = { kind: 'clear' } | { kind: 'forget'; profileId: string; profileName: string; deviceId: string };

export function PeerPairingRecovery({ controller, preview, failure, errorCode, busy, onClear }: {
  controller: PeerController;
  preview: BetaInvitationPreview | null;
  failure: JoinFailureView | null;
  errorCode: string | null;
  busy: boolean;
  onClear: (action: RecoveryAction) => void;
}) {
  const { peers, deviceId, profileId, profileName, status, repairs, repairsError, lifecycle, isCurrent, copyText } = controller;
  const names = useBetaDeviceNames(deviceId);
  const [dialog, setDialog] = useState<RecoveryAction | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const blocked = busy || working;
  const recorded = preview && preview.profile_id === status?.profile_id
    ? status.peers.find(peer => peer.device_id === preview.issuer_device_id
      && peer.fingerprint_sha256 === preview.fingerprint_sha256)?.member_state : undefined;
  const recover = errorCode === 'membership_conflict' || errorCode === 'network_recovery_required';
  const canClear = profileId && peers.clearPairings;
  const canForget = errorCode === 'network_recovery_required' && peers.forgetPairing && preview && !recorded;

  async function run(action: () => Promise<void>, result: string) {
    const owner = lifecycle.current;
    if (!owner || blocked) return;
    setWorking(true);
    setError('');
    setNotice('');
    try {
      await action();
      if (!isCurrent(owner)) return;
      if (dialog) {
        onClear(dialog);
        setDialog(null);
        if (dialog.kind === 'clear') void controller.refreshReceived(owner);
      }
      setNotice(result);
      await controller.refresh(owner);
    } catch (failure) {
      if (isCurrent(owner)) setError(errorMessage(failure));
    } finally {
      if (isCurrent(owner)) setWorking(false);
    }
  }
  const open = (action: RecoveryAction) => { setError(''); setDialog(action); };
  if (!recover && !canClear && !repairsError && !repairs.length && !dialog && !notice && !error) return null;
  return <section className="peer-recovery" aria-label="配对自检与恢复" tabIndex={-1}>
    {recover && <div className="peer-evidence" data-testid="beta-pairing-recovery">
      {errorCode === 'membership_conflict'
        ? <p>本次配对遇到成员或历史记录冲突。请邀请方打开对应设备的「连接详情 → 重新授权此设备」，将这次签发的邀请交给加入方确认。保留其他设备的配对。</p>
        : <p>本机连接记录需要核对。先查看目标档案的已授权设备和配对自检。有有效收据时优先补回成员。仅在没有该成员且准备重新配对时清理遗留记录。</p>}
      <div className="peer-actions">
        {canForget && preview && <Button variant="outline" size="sm" data-testid="beta-forget-pairing" disabled={blocked}
          onClick={() => open({ kind: 'forget', profileId: preview.profile_id, profileName: preview.profile_name, deviceId: preview.issuer_device_id })}>
          <Trash2/>清理这台设备的配对记录
        </Button>}
        {canClear && preview?.profile_id === profileId && <Button variant="outline" size="sm" disabled={blocked}
          onClick={() => open({ kind: 'clear' })}>打开配对恢复</Button>}
        <BetaDiagnosticCopy label="配对" copyText={copyText} snapshot={() => JSON.stringify({
          stage: 'pairing', code: diagnosticErrorCode(errorCode), observed_at_ms: failure?.observedAt ?? null,
          recorded_membership: recorded ?? 'unknown',
          connection_results: preview ? invitationDiagnostic(preview, failure) : '尚未获取',
        }, null, 2)}/>
      </div>
    </div>}
    {repairsError && <div className="peer-evidence">
      <p role="alert" className="text-destructive">配对自检失败：{repairsError}</p>
      <Button variant="outline" size="sm" disabled={controller.refreshing} onClick={controller.refreshStatus}>重新自检配对</Button>
    </div>}
    {repairs.length > 0 && <div className="peer-evidence" data-testid="beta-pairing-repairs">
      <h3>有配对需要恢复</h3>
      <p>以下配对缺少成员记录。收据与现存授权一致时可补回记录，恢复后的连接仍会核对身份指纹。</p>
      <ul>{repairs.map(repair => <li key={repair.claim_id} data-testid={`beta-pairing-repair-${repair.claim_id}`}>
        <strong>对方设备 {names.label(repair.peer_device_id)}</strong>
        <p>{repair.can_rebuild ? '收据与现存授权一致，可以在不联系对方的情况补回成员记录。'
          : '现有证据无法确定有效授权，可清除这条配对后重新配对。'}</p>
        <div className="peer-actions">
          {repair.can_rebuild && peers.repairPairing && <Button variant="outline" size="sm" data-testid={`beta-repair-${repair.claim_id}`}
            disabled={blocked} onClick={() => void run(() => peers.repairPairing!(profileId, repair.claim_id), '已用收据补回这台设备的成员记录。')}>
            <RefreshCw/>补回成员记录
          </Button>}
          {peers.forgetPairing && !status?.peers.some(peer => peer.device_id === repair.peer_device_id) &&
            <Button variant="outline" size="sm" data-testid={`beta-clear-${repair.claim_id}`} disabled={blocked}
              onClick={() => open({ kind: 'forget', profileId, profileName, deviceId: repair.peer_device_id })}>
              <Trash2/>清除这条配对
            </Button>}
        </div>
      </li>)}</ul>
    </div>}
    {canClear && <details>
      <summary>配对恢复</summary>
      <p>旧邀请反复冲突，且列表里找不到可删除的配对时，可以清空本机在这个档案上的配对数据。</p>
      <Button variant="outline" size="sm" disabled={blocked} onClick={() => open({ kind: 'clear' })}>清空本档案配对数据</Button>
    </details>}
    {working && <p role="status">正在处理配对记录…</p>}
    {!dialog && error && <p role="alert" className="text-destructive">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <Dialog open={!!dialog && controller.observing} onOpenChange={open => { if (!open && !working) setDialog(null); }}>
      {dialog && <DialogContent>
        <DialogHeader>
          <DialogTitle>{dialog.kind === 'clear' ? '清空本档案配对数据？' : '清理这台设备的遗留配对？'}</DialogTitle>
          <DialogDescription>{dialog.kind === 'clear'
            ? `清空本机在「${profileName}」的成员、邀请和配对历史。记录、时间块和附件会保留。对端仍保有各自的授权和资料。此操作不可撤销，之后需要重新配对。`
            : `仅清理本机「${dialog.profileName}」与设备 ${dialog.deviceId.slice(0, 8)} 的遗留配对记录。此操作不可撤销，需用新邀请重新配对。已有记录、时间块和附件保留，对方设备不受影响。`}</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={working} onClick={() => setDialog(null)}>取消</Button>
          {dialog.kind === 'clear'
            ? <Button variant="destructive" disabled={blocked || !peers.clearPairings}
              onClick={() => void run(() => peers.clearPairings!(profileId), '本机在此档案的配对数据已清空。可以用新邀请重新配对。')}>确认清空配对数据</Button>
            : <Button variant="destructive" disabled={blocked || !peers.forgetPairing}
              onClick={() => void run(() => peers.forgetPairing!(dialog.profileId, dialog.deviceId), '已清理这台设备的配对记录，请使用新邀请重新配对。')}>确认清理</Button>}
        </DialogFooter>
      </DialogContent>}
    </Dialog>
  </section>;
}
