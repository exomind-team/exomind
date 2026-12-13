import { Check, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BetaDiagnosticCopy } from './BetaDiagnosticCopy';
import { diagnosticErrorCode } from './peer-diagnostics';
import type { BetaInvitationEndpointReport, BetaInvitationPreview } from './peers-client';

export type JoinFailureView = {
  endpoints: BetaInvitationEndpointReport[];
  code: string | null;
  observedAt: number;
};

const DISPOSITION_LABEL: Record<BetaInvitationEndpointReport['disposition'], string> = {
  attempted: '已尝试', skipped: '已跳过', reachable: '安全身份可达，尚未加入',
  identity_mismatch: '身份指纹不符，未加入', unreachable: '地址不可达', protocol_mismatch: '协议不兼容',
};

function endpointSummary(report: BetaInvitationEndpointReport, existing = false) {
  if (report.disposition === 'attempted') {
    if (report.error_code === 'join_confirmation_lost') return '本机已保存授权，最后确认中断（join_confirmation_lost）';
    if (report.error_code === 'peer_timeout') return '已核验身份，加入期间等待超时（peer_timeout）';
    if (report.error_code === 'connection_lost') return '已核验身份，加入期间连接中断（connection_lost）';
    if (report.error_code === 'unreachable') return '加入未完成，旧版未区分原因（unreachable）';
  }
  const label = report.disposition === 'protocol_mismatch' && report.error_code === 'tls_handshake_failed'
    ? '安全身份验证失败'
    : existing && report.disposition === 'reachable' ? '安全身份可达，授权另行核对'
    : existing && report.disposition === 'identity_mismatch' ? '身份指纹不符，保留原配对'
    : DISPOSITION_LABEL[report.disposition];
  return report.error_code ? `${label}（${report.error_code}）` : label;
}

export function invitationDiagnostic(preview: BetaInvitationPreview, failure: JoinFailureView | null, accepted = false) {
  const endpoints = (failure?.endpoints ?? preview.endpoints).map(({ disposition, error_code, elapsed_ms }) => ({
    endpoint: '', disposition, elapsed_ms, error_code: error_code ? diagnosticErrorCode(error_code) ?? 'unknown' : null,
  }));
  const counts = new Map<string, number>();
  for (const report of endpoints) {
    const description = endpointSummary(report, preview.profile_exists);
    counts.set(description, (counts.get(description) ?? 0) + 1);
  }
  return [
    '邀请检查结果',
    '结构：邀请格式与签名有效',
    `协议/schema：${preview.compatible ? '兼容' : '不兼容'}`,
    `本机已有档案：${preview.profile_exists ?? '未知'} · 动作：${preview.pairing_action ?? '未知'}`,
    accepted ? '本机成员资格已确认，打开档案与数据交换另行核对' : failure
      ? `上次加入尝试：${failure.observedAt} · ${failure.code ?? 'unknown'} · ${failure.code === 'join_confirmation_lost' ? '本机已保存授权，最后确认中断' : '成员资格需读回'}` : '检查阶段尚未提交加入',
    `连接来源结果（不含地址）：${[...counts.entries()].map(([summary, count]) => `${summary}×${count}`).join('、') || '暂无结果'}`,
    ...endpoints.map((row, index) => `路径 ${index + 1}：${row.disposition} · ${row.error_code ?? '无错误码'} · ${row.elapsed_ms} ms`),
  ].join('\n');
}

export function pairingIntent(preview: BetaInvitationPreview, profileId: string) {
  const current = preview.profile_id === profileId;
  const replace = preview.requires_replacement || preview.pairing_action === 'replace';
  const existing = current || preview.profile_exists === true || preview.pairing_action === 'connect_device'
    || preview.pairing_action === 'already_connected';
  const connected = !replace && preview.pairing_action === 'already_connected';
  const resume = preview.pairing_action === 'resume';
  const title = replace ? '替换连接授权' : connected ? '核对已有配对' : resume ? '继续确认配对'
    : existing ? '建立直连' : '加入';
  const action = replace ? existing ? '确认替换连接授权' : '确认替换连接并加入'
    : connected ? '核对已有配对' : resume ? '继续确认配对' : existing ? '确认建立直连' : '确认加入档案';
  return { current, replace, existing, connected, resume, title, action };
}

export function PeerInvitationPreview({
  preview, profileId, profileName, issuer, accepted, pending, failure, expired, busy, conflict,
  showAddress, dialAddress, onToggleAddress, onAddress, onConfirm, onVerify, onRecheck, copyText,
}: {
  preview: BetaInvitationPreview;
  profileId: string;
  profileName: string;
  issuer: string;
  accepted: boolean;
  pending: boolean;
  failure: JoinFailureView | null;
  expired: boolean;
  busy: boolean;
  conflict: boolean;
  showAddress: boolean;
  dialAddress: string;
  onToggleAddress: () => void;
  onAddress: (address: string) => void;
  onConfirm: () => void;
  onVerify: () => void;
  onRecheck: () => void;
  copyText: (text: string) => Promise<void>;
}) {
  const intent = pairingIntent(preview, profileId);
  const lost = failure?.code === 'join_confirmation_lost';
  const applied = lost || accepted || intent.connected;
  const recheck = !!preview.preview_revision && (!!failure || pending);
  const reports = failure?.endpoints ?? preview.endpoints;
  const listLabel = failure ? '上次加入尝试的连接来源' : '连接来源检查结果';
  const unreachable = reports.some(report => report.disposition === 'unreachable')
    && reports.every(report => report.disposition === 'unreachable' || report.disposition === 'skipped');
  const requiresAddress = !failure && reports.length > 0
    && !reports.some(item => item.disposition === 'reachable') && !dialAddress.trim();
  return <div className="peer-preview">
    <h3>{intent.title}「{preview.profile_name}」</h3>
    <p>来自 {issuer}</p>
    <details>
      <summary>TLS 指纹 {preview.fingerprint_sha256.slice(0, 16)}…</summary>
      <p>设备身份 {preview.issuer_device_id}</p><p>{preview.fingerprint_sha256}</p>
      <p>档案身份 {preview.profile_id}</p>
    </details>
    {intent.existing
      ? <p>{intent.current ? `当前档案「${profileName}」` : `本机已有档案「${preview.profile_name}」`}。{profileId
        ? '保留本机记录、其他设备关系和当前工作档案。' : '确认后打开已有副本，保留本机记录和其他设备关系。'}</p>
      : <p>{preview.profile_exists === false ? '本机会创建这份档案的副本，同名档案不会合并。' : '本机是否已有这份档案尚未确认。'}
        {profileId ? `当前「${profileName}」会保留，加入确认后才切换档案。` : '确认后可打开档案。'}</p>}
    {intent.replace && <p>这次确认会替换原连接授权，保留档案和已保存记录。旧连接的请求将不再继续。</p>}
    <p>有效期至 {new Date(preview.expires_at_ms).toLocaleString()}</p>
    <dl aria-label="邀请检查状态">
      <div><dt>邀请结构</dt><dd>邀请格式与签名有效。</dd></div>
      <div><dt>协议/schema</dt><dd>{preview.compatible ? '协议/schema 兼容，可继续检查来源。' : '协议/schema 不兼容，不能加入此档案。'}</dd></div>
      <div><dt>档案成员资格</dt><dd>{accepted
        ? '本机已保存配对。打开档案只核对现有授权，不会再次加入。'
        : lost ? '本机已保存配对，最后确认中断。无需重新授权，可打开档案核对同步结果。'
        : failure ? '加入未收到最终确认，成员资格以目标档案的设备卡为准。'
        : intent.connected ? '这两台设备已有直连。只核对授权，不重复提交申请。'
        : intent.resume ? '继续原申请，核对双方的确认结果。'
        : intent.existing ? '确认后允许这台设备直接交换此档案的记录。'
        : '确认加入后才会建立或替换档案授权。'}</dd></div>
      <div><dt>共享范围</dt><dd>按本次授权交换该档案的历史与原件。本机其他档案、Agent 凭据和个人身份不会随邀请转交。</dd></div>
    </dl>
    {expired && !applied && <p role="alert" className="text-destructive">邀请结构有效，但已过期。</p>}
    {reports.length ? <div>
      <strong>{listLabel}</strong>
      <ul aria-label={listLabel}>{reports.map(report => <li key={report.endpoint}>
        {report.endpoint} · {endpointSummary(report, intent.existing)}{report.disposition !== 'skipped' && ` · ${report.elapsed_ms} ms`}
      </li>)}</ul>
    </div> : <p>{failure ? '本次加入未返回逐地址结果。' : '暂无可检查的连接来源，可手动填写其他连接地址。'}</p>}
    {unreachable && <p role="alert" className="text-destructive">所有可尝试的连接来源均不可达。请填写 EasyTier 或其他网络地址后重试，仍会核对原邀请的设备身份。</p>}
    {requiresAddress && !unreachable && <p>没有地址通过身份核验。请先更换连接地址或核对邀请。</p>}
    {pending && <p role="status">档案成员资格尚未接受。当前档案保持不变，请保留完整邀请后继续查证。</p>}
    <div className="peer-actions">
      {!applied && <Button variant="ghost" size="sm" aria-expanded={showAddress} onClick={onToggleAddress}>更换连接地址</Button>}
      <BetaDiagnosticCopy key={failure?.observedAt ?? 'preview'} label="连接" copyText={copyText}
        snapshot={() => invitationDiagnostic(preview, failure, accepted)}/>
    </div>
    {showAddress && !applied && <label className="peer-form-label">
      <span>其他连接地址</span>
      <Input value={dialAddress} maxLength={256} placeholder="设备 IP:端口" onChange={event => onAddress(event.target.value)}/>
    </label>}
    {showAddress && !applied && <p>留空会优先尝试刚通过身份检查的地址。使用其他地址仍须核对设备身份。</p>}
    {applied
      ? <Button disabled={busy} onClick={onVerify}><ShieldCheck/>{profileId && intent.existing ? '核对已有配对' : '打开已加入的档案'}</Button>
      : recheck ? <Button disabled={busy} onClick={onRecheck}><ShieldCheck/>重新核对申请</Button>
      : <Button disabled={busy || !preview.compatible || expired || conflict || requiresAddress} onClick={onConfirm}>
        <Check/>{busy ? '正在确认…' : pending ? '继续查证加入' : intent.action}
      </Button>}
  </div>;
}
