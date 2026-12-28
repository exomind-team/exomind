import { Tooltip } from '@/components/ui/tooltip';
import { independentClient, useWindowRelease, useWindowSession, windowAction } from './window-session';
import { BetaTimelineItemRow } from './BetaTimelineItemRow';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type MutableRefObject, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { PanelsTopLeft, X } from 'lucide-react';
import { PageShell } from '@/ui/app/components/PageShell';
import { isComposingKey } from '@/ui/app/components/dialog-submit-shortcuts';
import { BetaComposerRow } from './BetaComposerRow';
import { formatClipboardBlock } from './composer-commands';
import { betaShortcutBlocked, matchesBetaKeyChord, useBetaKeyboardShortcuts } from './keyboard-shortcuts';
import { readBetaMessageClipboard } from './beta-message-clipboard';
import { BetaMembers } from './BetaMembers';
import { BetaReferencePicker, type Trigger } from './BetaReferencePicker';
import { useMembers } from './use-members';
import { activeTrigger, readReferences, reservedTag, type ObjectReference } from './members';
import { BetaDictation, type BetaDictationHandle } from './BetaDictation';
import { BetaHandoffPanel, type HandoffEntry } from './BetaHandoffPanel';
import { BetaCitationEditor, type BetaCitationEditorHandle } from './BetaCitationEditor';
import { BetaCitationAnnotation, type AnnotationTarget } from './BetaCitationAnnotation';
import { attachmentCitationMetadata, citationFromSource, currentCitationSelection, replyCitation, selectionOffsets, type CitationSelection, type CitationSource } from './citation-selection';
import { serializeBetaCitation, type BetaCitation } from './citation-markers';
import { useCitationMode } from './citation-display';
import { BetaDeliveryFeedback, BetaFeedbackAdapters, type BetaCaptureFeedbackAdapters } from './BetaCaptureFeedback';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { EventDateDisplayMode } from '@/lib/eventlog/format-event-timestamp';
import { nativeBetaClient, webBetaClient, type BetaClient, type BetaEvent, type BetaProfile, type BetaStatus, type BetaQuery } from './client';
import { BetaDraftController, errorMessage, type PendingCapture } from './drafts';
import { betaUuid } from './initialization';
import { useBetaNow } from './date-clock';
import { formatBetaPeriodWindow, resolveBetaPeriodWindow, shiftBetaPeriodAnchor, type BetaPeriodWindow, type BetaTimelinePeriod } from './period-window';
import type { FileSourceStore } from './file-source-store';
import type { LocalIntentJournal,IntentPredecessor } from './local-intent-journal';
import type { BetaTimelineItem, BetaTimelinePage, BetaTimelinePeriodQuery } from './timeblocks-types';
import type { SummaryArtifactRecord,SummarySourceRef } from './summary-types';
import { BetaSummaryTasksPanel } from './BetaSummaryTasksPanel';
import { BetaSummarySourceDialog } from './BetaSummarySourceDialog';
import type { SummaryTasksController } from './summary-tasks-controller';
import { BetaTimeblockController } from './timeblocks-controller';
import { BetaFocusTimer } from './BetaFocusTimer';
import { BetaNowHeader } from './BetaNowHeader';
import { BetaNowStatusBar } from './BetaNowStatusBar';
import { BetaNowTimerDock } from './BetaNowTimerDock';
import { BetaNowQuickStart } from './BetaNowQuickStart';
import { BetaNowTimerFeedback } from './BetaNowTimerFeedback';
import { useBetaWorkspacePresentation, type BetaWorkspaceLayout, type BetaWorkspacePresentation } from './workspace-layout';
import { useBetaViewActive } from './view-activity';
import { MainOverlayBridge } from './overlay/MainOverlayBridge';
import { keepBetaEditableInViewport } from './editable-viewport';
import { BetaAppShell, useDesktopNavigation, type BetaSection } from './BetaAppShell';
import { useBetaHomeMode, type BetaHomeMode } from './home-view';
import { BetaSettingsPage } from './BetaSettingsPage';
import { BetaPeersPage } from './BetaPeersPage';
import { useSyncActivity } from './use-sync-activity';
import { DeliveryDetails, useEventDelivery } from './EventDelivery';
import { BetaManagement, ManagementNavigation, useManagementNavigation, type ManagementLaunch, type MemberTab } from './BetaManagement';
import { nativeBetaPeersClient, type BetaPeersClient } from './peers-client';
import { getBetaPasteBlockSpacing, openBetaOverlayForProfile, setBetaDateDisplayMode, useBetaDateDisplayMode, useBetaThemePresentation, useBetaTimerStripClick, useBetaTimerStripPosition } from './preferences';
import { mergeTimelineItems, refreshTimelineWindow } from './timeline-refresh';
import { BetaProfileDialog } from './BetaProfileDialog';
import { NativeIntentJournal, nativeIntentStorage } from './native-intent-journal';
import { BetaProfileArchiveEntry } from './BetaProfileArchives';
import { rememberLastBetaProfile, restoreLastBetaProfile } from './last-profile';
import { BetaApiError } from './api-error';
import { ProfileSwitchGuardGate } from './profile-switch-guard';
import { nativeBetaDeadlineHandoffsClient, type BetaDeadlineHandoff, type BetaDeadlineHandoffsClient } from './deadline-handoff-client';
import { describeDeadlineHandoff, useBetaDeadlineHandoff } from './deadline-handoff';
import { clipboardImageFiles, readBetaClipboard } from './clipboard-images';
import { BetaDraftAttachment } from './BetaDraftAttachment';
import { BetaRuntimeLocation } from './BetaRuntimeLocation';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { toast } from '@/components/ui/toast-hook';
import { betaDesktopPreferences } from './desktop-preferences';
import { observeBetaTimeblockEnd, playBetaTimeblockEndSound } from './timeblock-end-sound';
import { ForegroundReminderProvider, useForegroundReminders } from './foreground-reminders';
import { inputSendShortcutLabel, useBetaInputSendMode } from './input-preferences';
import { BetaCaptureStatus } from './BetaCaptureStatus';
import { BetaOriginalExportCenter } from './BetaOriginalExportCenter';
import { BetaUserRangeExportControls } from './BetaUserRangeExportControls';
import { useUserRangeExportState } from './user-range-export-state';
import type { UserRangeSelection } from './user-range-export-client';
import { BetaAttachmentProgress } from './BetaAttachmentProgress';
import { FieldSelect } from '@/components/ui/field-select';
import { pickNativeFiles, pickNativeImages } from './native-attachments';
import { useNativeAttachmentDrop } from './native-attachment-drop';
import type { AttachmentSelection } from './native-attachment-types';
import { BetaAudioRecordingController } from './beta-audio-recording';
import { BetaAudioRecorder } from './BetaAudioRecorder';
import { BetaCaptureTagsEditor, BetaRecordCorrectionDialog, BetaRecordTagFilter } from './BetaRecordOrganization';
import { BetaRecordCorrectionOwner } from './record-correction-owner';
import { DeviceAliases, DeviceNameSource, useBetaDeviceNames, useCollaborationNames, useWorkspaceDeviceAliases } from './device-names';
import { BetaMessageLocationBoundary, BetaMessageReferenceDraft, type BetaMessageLocationNotice } from './BetaMessageActions';
import { locateBetaMessageReference } from './beta-message-locator';
import { buildBetaMessageReferenceUri, removeBetaMessageReference } from './message-references';
import type { BetaMessageReference, BetaMessageReferenceIdentity } from './message-references';
import { betaProfileLabels } from './profile-display';
import { BetaShareHandoffInbox } from './BetaShareHandoffInbox';
import { nativeBetaShareHandoffsClient, type BetaShareHandoffsClient } from './share-handoff-client';
import { countPendingBetaShareHandoffs, useBetaShareHandoffQueue, type BetaShareHandoffQueueSnapshot } from './share-handoff-queue';

const SESSION_KEY = 'exomind:beta:connection';

// Capture errors can originate outside this process. Only publish local wording
// for recognized codes; raw provider messages may contain draft text or paths.
function captureFailureReason(code: string | undefined): string | undefined {
  switch (code) {
    case 'storage_failed': return '存储操作失败';
    case 'draft_cache_unavailable': return '本机草稿暂存不可用';
    case 'source_missing': return '附件本机源缺失';
    case 'network_unavailable':
    case 'network_error':
    case 'offline': return '服务连接中断';
    case 'timeout': return '等待服务响应超时';
    default: return undefined;
  }
}

function pendingCaptureMessage(item: PendingCapture): string {
  if (item.state === 'pending') {
    if (item.capture_attempted !== false) return '正在发送事件记录并等待回执确认';
    return item.files?.some(file => file.state !== 'verified')
      ? '已在本机排队；等待附件暂存完成，事件记录尚未提交' : '已在本机排队；事件记录尚未提交';
  }
  let status = '结果待确认，保留原命令以便查证';
  if (item.state === 'failed') {
    status = item.capture_attempted === false
      ? (item.error_code === 'draft_cache_unavailable' ? '本机命令暂存未确认，记录尚未发送' : '附件尚未全部就绪，记录未提交')
      : '记录提交结果待查证';
  }
  const reason = captureFailureReason(item.error_code);
  return reason ? status + ' · ' + reason : status;
}

/** A separate entry: no legacy runtime/profile/event-store bootstrap. */
export function BetaApp({ client: injected, sourceStore, intentJournal, intentPredecessor, peers: injectedPeers, handoffs: injectedHandoffs, shareHandoffs: injectedShareHandoffs, feedbackAdapters }: { feedbackAdapters?: BetaCaptureFeedbackAdapters; client?: BetaClient; sourceStore?: FileSourceStore; intentJournal?: LocalIntentJournal; intentPredecessor?:IntentPredecessor; peers?:BetaPeersClient|null; handoffs?:BetaDeadlineHandoffsClient|null; shareHandoffs?:BetaShareHandoffsClient|null }) {
  useEffect(() => keepBetaEditableInViewport(), []);
  useBetaThemePresentation();
  const [native] = useState(() => isTauri());
  const session = useWindowSession();
  const [initialProfileId] = useState(() => session?.active.login?.profile);
  const independent = session?.active.primary === false;
  const [nativePeers] = useState(() => native ? nativeBetaPeersClient() : null);
  const [nativeHandoffs] = useState(() => native ? nativeBetaDeadlineHandoffsClient() : null);
  const [nativeShareHandoffs] = useState(() => native ? nativeBetaShareHandoffsClient() : null);
  const peers = injectedPeers === undefined ? injected ? null : nativePeers : injectedPeers;
  const handoffs = injectedHandoffs === undefined ? injected ? null : nativeHandoffs : injectedHandoffs;
  const shareHandoffs = injectedShareHandoffs === undefined ? injected ? null : nativeShareHandoffs : injectedShareHandoffs;
  const binding = session?.active.binding;
  const call = useMemo(() => binding ? <T,>(command: string, args?: Record<string, unknown>) =>
    invoke<T>(command, { ...args, windowBinding: binding }) : undefined, [binding]);
  const journal = useMemo(() => intentJournal ?? (call ? new NativeIntentJournal(call) : undefined), [call, intentJournal]);
  const predecessor = !independent && call && !intentJournal ? nativeIntentStorage().predecessor : intentPredecessor;
  const [client, setClient] = useState<BetaClient | null>(() => {
    if (injected || !native) return injected ?? null;
    const api = nativeBetaClient(call);
    if (!independent) return api;
    if (!session.active.login) throw new Error('本窗口尚未确认身份');
    return independentClient(api, session.active.login);
  });
  const [endpoint, setEndpoint] = useState(() => {
    try { return (JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? '{}') as { endpoint?: string }).endpoint ?? window.location.origin; }
    catch { return window.location.origin; }
  });
  const [token, setToken] = useState(() => {
    try { return (JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? '{}') as { token?: string }).token ?? ''; }
    catch { return ''; }
  });
  const [error, setError] = useState('');
  useEffect(() => { if (injected) setClient(injected); }, [injected]);
  function connect(event: FormEvent) {
    event.preventDefault();
    try {
      const next = webBetaClient(endpoint, token);
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ endpoint, token }));
      setError(''); setClient(next);
    } catch (failure) { setError(errorMessage(failure)); }
  }
  if (client) return <BetaFeedbackAdapters.Provider value={feedbackAdapters ?? {}}><ConnectedBeta key={native ? 'native' : undefined} endpoint={!native && !injected ? endpoint : undefined} client={client} initialProfileId={initialProfileId} peers={independent ? null : peers} handoffs={independent ? null : handoffs} shareHandoffs={independent ? null : shareHandoffs} sourceStore={sourceStore} intentJournal={journal} intentPredecessor={predecessor}
    onDisconnect={!native && !injected ? () => { setClient(null); setToken(''); sessionStorage.removeItem(SESSION_KEY); } : undefined} /></BetaFeedbackAdapters.Provider>;
  return <PageShell title="外心" subtitle="Beta · 连接本机服务" contentClassName="overflow-y-auto">
    <form onSubmit={connect} className="mx-auto flex max-w-lg flex-col gap-4 px-5 py-8">
      <label className="space-y-2 text-sm">服务地址<Input aria-label="服务地址" value={endpoint} onChange={event => setEndpoint(event.target.value)} placeholder="http://127.0.0.1:4310" required /></label>
      <label className="space-y-2 text-sm">管理凭据<Input type="password" autoComplete="off" aria-label="管理凭据" value={token} onChange={event => setToken(event.target.value)} required /></label>
      <p className="text-xs text-muted">凭据仅保留在当前浏览器会话。跨地址连接需在本机服务中允许此页面的来源。</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit">连接</Button>
    </form>
  </PageShell>;
}

type DeadlineLocation={handoffId:string;profileId:string;blockId:string;attempt:number};
type MessageReadingPosition={top:number;followTail:boolean;layout:BetaWorkspaceLayout};
type MessageLocationRestore={kind:'reading';position:MessageReadingPosition}|{kind:'latest'};
type MessageTarget = BetaMessageReferenceIdentity | BetaCitation;
type MessageLocationView={reference:MessageTarget;state:BetaMessageLocationNotice;item?:BetaTimelinePage['items'][number]};

function citationMatch(reference: MessageTarget, item: BetaTimelineItem) {
  if (!('kind' in reference) || item.kind !== 'capture') return undefined;
  const { text, originals } = item.record;
  if (!text.trim() && originals?.length) {
    const metadata = attachmentCitationMetadata(originals);
    const expected = replyCitation({ ...reference, text: '', metadata });
    return reference.kind === 'reply' && expected.text === reference.text
      ? '该记录只有附件，引用的是附件信息，不能核对正文选区。' : '该记录只有附件，无法核实所引文字。';
  }
  return reference.end <= text.length && text.slice(reference.start, reference.end) === reference.text
    ? '引用片段与当前正文一致。' : '原选区与当前正文不一致，请对照来源记录核实。';
}
type MessageLocationFlight={sequence:number;profileId:string;eventId:string;client:BetaClient;abort:AbortController};
type BetaTimelineMode = 'all' | BetaTimelinePeriod;
type BetaTimelinePageOwner = {client:BetaClient;profileId:string;query:string;tag:string;mode:BetaTimelineMode;from_ms:number|null;to_ms:number|null};
type TagReturnView={client:BetaClient;profileId:string;query:string;search:string;tagSearch:string;tag:string;mode:BetaTimelineMode;from_ms:number|null;to_ms:number|null;page:BetaTimelinePage|null;top:number;followTail:boolean};
type PreparingPreSend={profileId:string;revision:number;clipboardAttempt?:object};
type QueuedClipboardPreSend={flight:object;profileId:string;revision:number};
function ConnectedBeta({ client, initialProfileId, peers, handoffs, shareHandoffs, onDisconnect, sourceStore, intentJournal, intentPredecessor, endpoint }: { client: BetaClient; initialProfileId?: string; peers:BetaPeersClient|null; handoffs:BetaDeadlineHandoffsClient|null; shareHandoffs:BetaShareHandoffsClient|null; onDisconnect?: () => void; sourceStore?: FileSourceStore; intentJournal?: LocalIntentJournal; intentPredecessor?:IntentPredecessor; endpoint?: string }) {
  const session = useWindowSession();
  const independent = session?.active.primary === false;
  const primary = session?.active.primary;
  const [status, setStatus] = useState<BetaStatus | null>(null);
  const [profiles, setProfiles] = useState<BetaProfile[]>([]);
  const [profileId, setProfileId] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [reload, setReload] = useState(0);
  const [persistenceBusy,setPersistenceBusy]=useState(false);
  const [switching,setSwitching]=useState(false);
  const [section,setSection]=useState<BetaSection>('now');
  const [launch, setLaunch] = useState<ManagementLaunch>();
  const [managementDraftBusy, setManagementDraftBusy] = useState(true);
  const management = useMemo(() => client.members && !independent ? {
    open: () => setSection('manage'),
    openIdentity: () => {
      setLaunch(client.members?.manage ? { profile: profileId, tab: '署名' } : undefined);
      setSection('manage');
    },
    openMember: (subject?: string) => { setLaunch({ profile: profileId, tab: '成员', subject }); setSection('manage'); },
    launch, consume: () => setLaunch(undefined), draftBusy: managementDraftBusy, setDraftBusy: setManagementDraftBusy,
  } : null, [client.members, launch, profileId, managementDraftBusy, independent]);
  const activityFailed = useSyncActivity(peers);
  const [inputFocusRequest, setInputFocusRequest] = useState(0);
  const workspace = useBetaWorkspacePresentation();
  const openIncomingShare=useCallback(()=>setSection('now'),[]);
  const shareQueue=useBetaShareHandoffQueue(shareHandoffs,profileId,openIncomingShare);
  const pendingShareCount=countPendingBetaShareHandoffs(shareQueue.state.handoffs);
  useEffect(() => {
    if (independent || !isTauri() || /Android|iPhone|iPad/i.test(navigator.userAgent)) return;
    let active = true; let unlisten: (() => void) | undefined;
    const request = () => { if (active) { setSection('now'); setInputFocusRequest(value => value + 1); } };
    void listen<{quick_focus:boolean}>('beta-main-window-shortcut', event => {
      void invoke('beta_take_desktop_activation').catch(() => {});
      if (event.payload?.quick_focus === true) request();
    }).then(async cleanup => {
      if (!active) { cleanup(); return; } unlisten = cleanup;
      const pending = await invoke<boolean>('beta_take_desktop_activation');
      if (!active || !pending) return;
      const preferences = await betaDesktopPreferences.refresh();
      if (active && preferences.quick_focus) request();
    }).catch(failure => { if (active) setError(`快捷唤起状态暂未确认：${errorMessage(failure)}`); });
    return () => { active = false; unlisten?.(); };
  }, []);
  // Returning to Sync is a new visit. A claim may finish while the user is
  // away, but its old callback must never take over the new page or profile.
  const visit = useMemo(() => ({ section, profileId }), [section, profileId]);
  const currentVisit = useRef(visit);
  useLayoutEffect(() => { currentVisit.current = visit; }, [visit]);
  useEffect(() => {
    if (!inputFocusRequest || section !== 'now') return;
    const focus = () => {
      const element = document.querySelector<HTMLElement>('[data-beta-view="now"] [data-testid="new-now-input-textarea"]');
      if (!element) return;
      // Preserve an active feedback/settings dialog and its unfinished input.
      if (!document.querySelector('[role="dialog"][data-state="open"]')) element.focus({ preventScroll: true });
      setInputFocusRequest(0);
    };
    window.addEventListener('beta:capture-input-ready', focus); focus();
    return () => window.removeEventListener('beta:capture-input-ready', focus);
  }, [inputFocusRequest, section]);
  const [eventRevision,setEventRevision]=useState(0);
  const [profileDialog,setProfileDialog]=useState(false);
  const prepareSwitch=useMemo(()=>new ProfileSwitchGuardGate(),[]);
  const switchGuardReady=useSyncExternalStore(prepareSwitch.subscribe,prepareSwitch.snapshot,prepareSwitch.snapshot)!==null;
  useWindowRelease(prepareSwitch, switching || creating || section !== 'now' || profileDialog);
  const switchFlight=useRef(false);
  const creation = useRef<{ name: string; id: string; client: BetaClient } | null>(null);
  const generation = useRef(0);
  const selectionScope=useRef<{generation:number;deviceId:string;profiles:BetaProfile[]}|null>(null);
  const [deadlineLocation,setDeadlineLocation]=useState<DeadlineLocation|null>(null);
  const locationWaiter=useRef<{id:string;attempt:number;finish(error?:Error,hint?:string):void}|null>(null);
  const locationSequence=useRef(0);
  useEffect(()=>()=>{locationWaiter.current?.finish(new BetaApiError('handoff_location_pending','来源档案已变化'));},[client]);
  useEffect(() => {
    const current = ++generation.current;
    selectionScope.current=null;
    setStatus(null); setLoading(true); setError(''); setProfiles([]); setProfileId('');
    switchFlight.current=false;setSwitching(false);setCreating(false);
    void (async () => {
      try {
        const hello = await client.status(); const list = await client.profiles();
        if (current !== generation.current) return;
        selectionScope.current={generation:current,deviceId:hello.device_id,profiles:list};
        const selected = initialProfileId ?? restoreLastBetaProfile(hello.device_id, list);
        if (selected && !list.some(p => p.profile_id === selected)) throw new Error('当前登录的档案不可用，未打开其他档案。');
        if (primary && selected) await windowAction({ kind: 'announce', profile: selected });
        if (current !== generation.current) return;
        setStatus(hello); setProfiles(list); setProfileId(selected);
      } catch (failure) { if (current === generation.current) setError(errorMessage(failure)); }
      finally { if (current === generation.current) setLoading(false); }
    })();
    return () => { ++generation.current; };
  }, [client, reload, initialProfileId, primary]);
  async function changeProfile(next:string,stillWanted:()=>boolean=()=>true){
    const scope=selectionScope.current;
    if(!scope||scope.generation!==generation.current||!scope.profiles.some(profile=>profile.profile_id===next)||!stillWanted())return false;
    if(next===profileId){rememberLastBetaProfile(scope.deviceId,next,scope.profiles);return true;}
    if(switchFlight.current||!prepareSwitch.current)return false;
    const current=generation.current;const guard=prepareSwitch.current;
    switchFlight.current=true;setSwitching(true);setError('');
    try {
      await guard();
      if (current !== generation.current || guard !== prepareSwitch.current || selectionScope.current !== scope || !stillWanted()) return false;
      if (primary) await windowAction({ kind: 'announce', profile: next });
      if (current !== generation.current || guard !== prepareSwitch.current || selectionScope.current !== scope) return false;
      setProfileId(next);
      rememberLastBetaProfile(scope.deviceId, next, scope.profiles);
      return true;
    }
    catch (failure) {
      if (current === generation.current && guard === prepareSwitch.current) {
        const occupied = failure && typeof failure === 'object' && 'code' in failure && failure.code === 'already_open';
        setError(occupied ? '该档案的默认身份正在另一窗口使用。请先在另一窗口退出登录，再切换档案。'
          : `未切换档案，请保留窗口并重试：${errorMessage(failure)}`);
      }
      return false;
    }
    finally{if(current===generation.current){switchFlight.current=false;setSwitching(false);}}
  }
  async function create(event: FormEvent) {
    event.preventDefault(); if (!name.trim() || creating || persistenceBusy) return;
    const current = generation.current;
    const scope=selectionScope.current;if(!scope||scope.generation!==current)return;
    const guard=prepareSwitch.current;if(!guard)return;
    try { if (creation.current?.name !== name.trim() || creation.current?.client!==client) creation.current = { name: name.trim(), id: betaUuid(), client }; }
    catch (failure) { setError(errorMessage(failure)); return; }
    const request = creation.current;
    if (!request) return;
    setCreating(true); setError('');
    try {
      await guard();
      if(current!==generation.current||guard!==prepareSwitch.current||selectionScope.current!==scope)return;
      const result = await client.provisionProfile(request.id, request.name);
      if (current !== generation.current || guard!==prepareSwitch.current || selectionScope.current!==scope) return;
      await guard();
      if(current!==generation.current||guard!==prepareSwitch.current||selectionScope.current!==scope)return;
      const nextProfiles=[...scope.profiles.filter(item=>item.profile_id!==result.profile_id),result];scope.profiles=nextProfiles;
      if (primary) await windowAction({ kind: 'announce', profile: result.profile_id });
      if (current !== generation.current || guard !== prepareSwitch.current) return;
      setProfiles(nextProfiles);
      rememberLastBetaProfile(scope.deviceId,result.profile_id,nextProfiles);
      setProfileId(result.profile_id); setName(''); creation.current = null;
    } catch (failure) { if (current === generation.current) setError(errorMessage(failure)); }
    finally { if (current === generation.current) setCreating(false); }
  }
  const profileLabels=useMemo(()=>betaProfileLabels(profiles),[profiles]);
  const profileName=profileId?profileLabels.get(profileId)?.text??profileId:'';
  function refreshArchiveProfiles() {
    const current = generation.current, scope = selectionScope.current;
    if (!scope || scope.generation !== current) return;
    void client.profiles().then(list => {
      if (generation.current !== current || selectionScope.current !== scope) return;
      // Profiles are append-only. A late list cannot erase a newer local admission.
      const merged = [...new Map([...list, ...scope.profiles].map(profile => [profile.profile_id, profile])).values()];
      scope.profiles = merged;
      setProfiles(merged);
    }).catch(failure => {
      if (generation.current === current && selectionScope.current === scope) setError(`档案列表暂未刷新：${errorMessage(failure)}`);
    });
  }
  async function joined(nextProfile:string){
    const current=generation.current;
    const scope=selectionScope.current;if(!scope||scope.generation!==current)throw new Error('本机档案列表尚未就绪，请稍后重试');
    const list=await client.profiles();
    if(current!==generation.current||selectionScope.current!==scope)throw new Error('本机服务已变化，请重新打开已加入的档案');
    if(!list.some(profile=>profile.profile_id===nextProfile))throw new Error('已加入档案尚未出现在本机列表，请刷新后打开');
    const stillWanted = () => visit.section === 'sync' && currentVisit.current === visit;
    const merged = [...new Map([...list, ...scope.profiles].map(profile => [profile.profile_id, profile])).values()];
    scope.profiles = merged;
    setProfiles(merged);
    if (!stillWanted()) throw new Error('当前页面已切换，请从档案菜单打开已加入的档案');
    if (!(await changeProfile(nextProfile, stillWanted))) throw new Error('当前切换未完成，请核对草稿状态后打开已加入的档案');
    if (current === generation.current) setSection('now');
  }
  async function openDeadlineHandoff(target:BetaDeadlineHandoff,stillCurrent:()=>boolean,signal:AbortSignal):Promise<string>{
    const scope=selectionScope.current;const current=generation.current;const guard=prepareSwitch.current;
    const wanted=()=>stillCurrent()&&!signal.aborted&&current===generation.current&&selectionScope.current===scope;
    if(!scope||scope.generation!==current||!guard||!client.timeblocks)throw new BetaApiError('handoff_location_pending','来源档案尚未就绪');
    const list=await client.profiles();if(!wanted())throw new BetaApiError('handoff_location_pending','通知入口已变化');
    if(!list.some(profile=>profile.profile_id===target.profile_id))throw new BetaApiError('handoff_missing_profile','来源档案不在本机');
    const message=await describeDeadlineHandoff(client.timeblocks,target,wanted);if(!wanted()||guard!==prepareSwitch.current)throw new BetaApiError('handoff_location_pending','当前档案已变化');
    try{await guard();}catch{throw new BetaApiError('handoff_draft_pending','当前草稿尚未暂存');}
    if(!wanted()||guard!==prepareSwitch.current)throw new BetaApiError('handoff_location_pending','当前档案已变化');
    scope.profiles=list;setProfiles(list);
    if(!(await changeProfile(target.profile_id,()=>wanted()&&guard===prepareSwitch.current)))throw new BetaApiError('handoff_draft_pending','当前草稿尚未暂存');
    if(!wanted())throw new BetaApiError('handoff_location_pending','通知入口已变化');
    const active=document.activeElement;if(active instanceof HTMLElement&&active.closest('[data-beta-view]'))active.blur();
    setSection('now');
    try{
      const hint=await new Promise<string>((resolve,reject)=>{
        locationWaiter.current?.finish(new BetaApiError('handoff_location_pending','通知入口已变化'));
        let timer:ReturnType<typeof setTimeout>|undefined;
        const abort=()=>owned.finish(new BetaApiError('handoff_location_pending','通知入口已变化'));
        const attempt=++locationSequence.current;
        const owned={id:target.handoff_id,attempt,finish(error?:Error,hint?:string){clearTimeout(timer);signal.removeEventListener('abort',abort);if(locationWaiter.current===owned)locationWaiter.current=null;if(error)reject(error);else resolve(hint??'');}};
        locationWaiter.current=owned;timer=setTimeout(()=>owned.finish(new BetaApiError('handoff_location_pending','来源档案尚未完成定位')),8000);
        signal.addEventListener('abort',abort,{once:true});if(signal.aborted){abort();return;}
        setDeadlineLocation({handoffId:target.handoff_id,profileId:target.profile_id,blockId:target.block_id,attempt});
      });
      if(!wanted())throw new BetaApiError('handoff_location_pending','通知入口已变化');
      return hint||message;
    }finally{if(current===generation.current&&selectionScope.current===scope)setDeadlineLocation(previous=>previous?.handoffId===target.handoff_id?null:previous);}
  }
  const handoff=useBetaDeadlineHandoff(handoffs,status?`${status.device_id}:${status.runtime_id??''}:${generation.current}`:'',!!status&&switchGuardReady&&!switching&&!creating,openDeadlineHandoff);
  useEffect(()=>{if(handoff.pending||handoff.failed)setSection('now');},[handoff.pending?.handoff_id,handoff.failed]);
  const profileControl = <FieldSelect id="beta-profile" label="当前档案" title="当前档案" className="max-w-36" value={profileId} disabled={!switchGuardReady||switching||creating} onValueChange={value=>{void changeProfile(value);}} options={profiles.map(profile=>({value:profile.profile_id,label:profileLabels.get(profile.profile_id)?.text??profile.display_name}))}/>;
  const workspaceTools = <>{client.originalExports&&<BetaOriginalExportCenter client={client} profileId={profileId} visible={section==='now'}/>}<BetaRuntimeLocation endpoint={endpoint} compact/>
    {isTauri()&&!/Android|iPhone|iPad/i.test(navigator.userAgent)&&<Tooltip content="在浮窗打开当前档案"><Button size="icon" variant="ghost" aria-label="专注浮窗"  onClick={()=>{void openBetaOverlayForProfile(profileId).catch(failure=>setError(errorMessage(failure)));}}><PanelsTopLeft size={16}/></Button></Tooltip>}
    {onDisconnect&&<Button variant="ghost" size="sm" disabled={persistenceBusy} onClick={onDisconnect}>断开</Button>}</>;
  return <>{activityFailed && <p role="alert">本机未确认同步调度偏好，请回到前台或重新调整后台低功耗。</p>}
  <ManagementNavigation.Provider value={management}>
  <ForegroundReminderProvider>
  <BetaAppShell section={section} onSectionChange={setSection} profileName={profileName} onProfileClick={()=>setProfileDialog(true)}
    management={management && status && <BetaManagement key={profileId} client={client} status={status} profile={profileId}
      name={profileName}
      openSync={() => setSection('sync')} openProfiles={() => setProfileDialog(true)}/>}
    sync={<BetaPeersPage peers={peers} visible={section==='sync'} profileId={profileId} profileName={profileName} runtimeId={status?.runtime_id??''} deviceId={status?.device_id??''} onJoined={joined} onEventsChanged={changed=>{if(changed===profileId)setEventRevision(value=>value+1);}}/>}
    settings={<BetaSettingsPage profileName={profileName} profileId={profileId} deviceId={status?.device_id??''} endpoint={endpoint} onManageProfile={()=>setProfileDialog(true)} summaryModel={client.summaryModel} onDisconnect={persistenceBusy?undefined:onDisconnect} visible={section==='settings'}/>}
    now={<DeviceNameSource.Provider value={peers}><PageShell title="当下" hideHeader={!!status&&!!profileId} className="min-h-0 overflow-hidden" headerClassName="shrink-0" contentClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
    headerAction={<div className="flex max-w-[15rem] items-center gap-1">{status&&profileId&&<>
      <label className="sr-only" htmlFor="beta-profile">当前档案</label>
      <FieldSelect id="beta-profile" label="当前档案" className="max-w-36" value={profileId} disabled={!switchGuardReady||switching||creating} onValueChange={value=>{void changeProfile(value);}} options={profiles.map(profile=>({value:profile.profile_id,label:profileLabels.get(profile.profile_id)?.text??profile.display_name}))}/>
      </>}
      {!profileId && <Button variant="ghost" size="sm" aria-label="打开档案：未打开档案" onClick={()=>setProfileDialog(true)}>打开档案</Button>}
      <Button variant="ghost" size="sm" aria-label="管理档案" onClick={()=>setProfileDialog(true)}>档案</Button>
      {onDisconnect&&<Button variant="ghost" size="sm" disabled={persistenceBusy} onClick={onDisconnect}>断开</Button>}
    </div>}
     headerBottom={status&&!profileId&&<div className="space-y-2"><p className="text-xs text-muted">先创建本机档案，或从同步页加入已授权档案。</p>
       {shareQueue.state.loading&&!shareQueue.state.handoffs.length&&<p role="status" className="text-xs text-muted">正在查证待处理的系统分享…</p>}
       {pendingShareCount>0&&<div className="flex flex-wrap items-center gap-2 rounded-xl border border-border-page px-3 py-2">
         <p role="status" className="min-w-0 flex-1 text-xs text-secondary">有 {pendingShareCount} 条系统分享待处理；选择档案后查看内容并继续处理。此处不会显示分享内容。</p>
         <Button type="button" size="sm" variant="outline" onClick={()=>setProfileDialog(true)}>选择或创建档案</Button>
       </div>}
       {shareQueue.state.error&&<div className="flex flex-wrap items-center gap-2"><p role="alert" className="min-w-0 flex-1 text-xs text-destructive">系统分享状态未知；暂不能确认是否已在本机暂存。请保留来源应用中的原始内容。</p><Button type="button" size="sm" variant="outline" onClick={()=>{void shareQueue.refresh();}}>重新读取</Button></div>}
      <form onSubmit={create} className="flex min-w-0 flex-[1_1_16rem] gap-2">
        <Input aria-label="新档案名称" className="min-w-0 max-w-48" placeholder="新档案名称" value={name} onChange={event => setName(event.target.value)} maxLength={200} disabled={creating} />
        <Button type="submit" variant="outline" disabled={creating || persistenceBusy || !name.trim()}>{creating ? '创建中…' : '创建档案'}</Button>
      </form>
    </div>}>
    {workspace.error && <p role="alert" className="shrink-0 px-5 py-2 text-xs text-destructive">{workspace.error}</p>}
    {handoff.message&&<div data-testid="beta-deadline-handoff" className="shrink-0 space-y-2 border-b border-border-page px-5 py-3"><p role={handoff.failed?'alert':'status'} className={handoff.failed?'text-xs text-destructive':'text-xs text-secondary'}>{handoff.message}</p>{(handoff.pending||handoff.failed)&&<span className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={handoff.busy} onClick={handoff.retry}>重试打开提醒</Button>{handoff.dismissible&&<Button variant="ghost" size="sm" disabled={handoff.busy} onClick={handoff.dismiss}>本次忽略</Button>}</span>}</div>}
    {loading && <p role="status" className="p-5 text-sm text-muted">正在连接…</p>}
    {error && <div role="alert" className="flex items-center gap-2 px-5 py-3 text-sm text-destructive">{error}
      {!status && <Button variant="outline" onClick={() => setReload(value => value + 1)}>重新连接</Button>}</div>}
     {status && <DeviceWorkspace key={`${status.device_id}`} workspace={workspace} tools={independent ? null : workspaceTools} profileControl={independent ? null : profileControl} active={section==='now'} eventRevision={eventRevision} client={client} shareHandoffs={shareHandoffs} shareQueue={shareQueue.state} refreshShareHandoffs={shareQueue.refresh} deviceId={status.device_id} profileId={profileId} profiles={profiles} status={status} sourceStore={sourceStore} intentJournal={intentJournal} intentPredecessor={intentPredecessor} onPersistenceBusy={setPersistenceBusy} prepareSwitch={prepareSwitch} deadlineLocation={deadlineLocation} onDeadlineLocated={(id,hint,attempt)=>{const waiter=locationWaiter.current;if(waiter?.id===id&&waiter.attempt===attempt)waiter.finish(undefined,hint);}} onConfigureSummary={()=>setSection('settings')} onOpenSettings={()=>setSection('settings')} onOpenProfileDialog={()=>setProfileDialog(true)} onOpenSync={()=>setSection('sync')} onReturnToProfile={target=>{void changeProfile(target);}} />}
  </PageShell></DeviceNameSource.Provider>}/>
  </ForegroundReminderProvider></ManagementNavigation.Provider><BetaProfileDialog open={profileDialog} onOpenChange={setProfileDialog} profiles={profiles} profileId={profileId} loading={loading} disabled={persistenceBusy||switching||!switchGuardReady} creating={creating} name={name} onNameChange={setName} onCreate={create} onSelect={changeProfile} error={error} archiveActions={<BetaProfileArchiveEntry client={client.profileArchives} profileId={profileId} profileName={profileName} onProfilesChanged={refreshArchiveProfiles} />}/></>;
}

function DeviceWorkspace({ workspace, tools, profileControl, client, deviceId, profileId, profiles, status, sourceStore, intentJournal, intentPredecessor, onPersistenceBusy, prepareSwitch, active, eventRevision, deadlineLocation, onDeadlineLocated,onConfigureSummary,onOpenSync,onOpenSettings,onOpenProfileDialog,onReturnToProfile,shareHandoffs,shareQueue,refreshShareHandoffs }: { workspace: BetaWorkspacePresentation; tools?: ReactNode; profileControl?: ReactNode; client: BetaClient; deviceId: string; profileId: string; profiles:BetaProfile[]; status:BetaStatus; sourceStore?: FileSourceStore; intentJournal?:LocalIntentJournal; intentPredecessor?:IntentPredecessor; onPersistenceBusy:(busy:boolean)=>void; prepareSwitch:ProfileSwitchGuardGate; active:boolean;eventRevision:number;deadlineLocation:DeadlineLocation|null;onDeadlineLocated:(id:string,hint:string,attempt:number)=>void;onConfigureSummary:()=>void;onOpenSync:()=>void;onOpenSettings:()=>void;onOpenProfileDialog:()=>void;onReturnToProfile:(profileId:string)=>void;shareHandoffs:BetaShareHandoffsClient|null;shareQueue:BetaShareHandoffQueueSnapshot;refreshShareHandoffs:()=>Promise<void> }) {
  const session = useWindowSession();
  const independent = session?.active.primary === false;
  const scope = independent ? ':' + profileId + ':' + session.active.login?.subject : '';
  const summaryOwner=useRef<SummaryTasksController|null>(null);
  const profileNames=useMemo(()=>new Map([...betaProfileLabels(profiles)].map(([profileId,label])=>[profileId,label.text])),[profiles]);
  const profileNameFor=useCallback((id:string)=>profileNames.get(id)??id,[profileNames]);
  const profileName=profileNameFor(profileId);
  type Owners={capture:BetaDraftController;focus:BetaTimeblockController|null;profileId:string};
  const [owners, setOwners] = useState<Owners | null>(null);
  useForegroundReminders(!independent && owners?.profileId === profileId ? owners.focus : null, profileId, deviceId);
  const [correctionOwner, setCorrectionOwner] = useState<BetaRecordCorrectionOwner | null>(null);
  const [correctionOwnerError, setCorrectionOwnerError] = useState('');
  const [audioRecorder] = useState(() => new BetaAudioRecordingController());
  const activeOwners = useRef<Owners | null>(null); activeOwners.current = owners;
  const activeProfile = useRef(profileId); activeProfile.current = profileId;
  const correctionServiceScope = client.serviceScope ?? 'injected-beta-service';
  useEffect(() => {
    let active = true;
    let opened: BetaRecordCorrectionOwner | undefined;
    setCorrectionOwner(null);
    setCorrectionOwnerError('');
    void BetaRecordCorrectionOwner.open({ deviceId, serviceScope: correctionServiceScope, journal: intentJournal })
      .then(owner => {
        opened = owner;
        if (!active) { owner.close(); return; }
        setCorrectionOwner(owner);
      })
      .catch(failure => {
        if (active) setCorrectionOwnerError(errorMessage(failure));
      });
    return () => { active = false; opened?.close(); setCorrectionOwner(null); };
  }, [deviceId, correctionServiceScope, intentJournal]);
  const addRecordedFile = useCallback(async (targetProfileId: string, file: File, sourceId: string): Promise<void> => {
    const current = activeOwners.current;
    if (activeProfile.current !== targetProfileId || !current || current.profileId !== targetProfileId) {
      throw new Error(`这段原声属于档案 ${targetProfileId}；请返回该档案后重试，录音仍保留。`);
    }
    const attachmentIds = await current.capture.addFiles(targetProfileId, [file], { sourceIds: [sourceId] });
    const attachmentId = attachmentIds[0];
    if (!attachmentId) throw new Error('草稿没有返回这段原声的附件身份；原声仍保留，可以重试。');
    const entry = current.capture.snapshot().drafts[targetProfileId]?.files?.find(item => item.id === attachmentId);
    if (!entry || entry.source_id !== sourceId) throw new Error('草稿与录音来源没有建立关联；原声仍保留，可以重试。');
    const source = await current.capture.previewSource(targetProfileId, attachmentId);
    if (!source || source.size !== file.size) throw new Error('草稿尚未确认保存这段原声；原声仍保留，可以重试。');
  }, []);
  useLayoutEffect(() => { audioRecorder.setAttachmentSink(addRecordedFile); return () => audioRecorder.setAttachmentSink(null); }, [audioRecorder, addRecordedFile]);
  useEffect(() => () => audioRecorder.dispose(), [audioRecorder]);
  const [error, setError] = useState('');
  const [recoveryRequired,setRecoveryRequired]=useState(false);
  const [legacyConsent,setLegacyConsent]=useState<{client:BetaClient;deviceId:string;profileId:string}|null>(null);
  const allowLegacyImport=legacyConsent?.client===client&&legacyConsent.deviceId===deviceId&&legacyConsent.profileId===profileId;
  const [lockAttempt, setLockAttempt] = useState(0);
  const lockRequest = useRef<Promise<void> | null>(null);
  useEffect(() => {
    let capture:BetaDraftController|undefined;let focus:BetaTimeblockController|undefined;
    let cancelled=false;let release:(()=>void)|undefined;let releaseSwitchGuard:(()=>void)|undefined;const unsubscribers:Array<()=>void>=[];
    onPersistenceBusy(true);setOwners(null);setRecoveryRequired(false);
    // Web Locks prevent two tabs overwriting this device's durable draft cache.
    const locks = navigator.locks;
    if (typeof locks?.request === 'function') {
      const previous = lockRequest.current;
      const operation = (async () => {
        // StrictMode replays effects before a previously requested lock may have
        // finished releasing. Wait only for this workspace's own lifecycle;
        // another window is still rejected with ifAvailable, never queued for.
        if (previous) await previous.catch(() => {});
        if (cancelled) return;
        const lockName = `exomind-beta-drafts:${deviceId}${scope}`;
        // On transfer the previous WebView still drains its own lock callback.
        const policy: LockOptions = session ? { signal: AbortSignal.timeout(5000) } : { ifAvailable: true };
        await locks.request(lockName, policy, async lock => {
          if (cancelled) return;
          if (!lock) { setError('另一窗口正在编辑此设备的草稿，请先关闭该窗口，再重试草稿锁');onPersistenceBusy(false); return; }
          try {
            const legacy = independent ? { getItem: () => null } : undefined;
            capture=await BetaDraftController.open(client,deviceId,{journal:intentJournal,predecessor:intentPredecessor,allowLegacyImport,legacy,sources:sourceStore});
            if(cancelled)return;
            if(profileId&&client.timeblocks)focus=await BetaTimeblockController.open(client,deviceId,profileId,{journal:intentJournal,predecessor:intentPredecessor,allowLegacyImport,legacy});
            if(cancelled)return;
            if(!independent&&focus&&isTauri()&&!/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)){
              unsubscribers.push(observeBetaTimeblockEnd(focus, cue=>{
                void playBetaTimeblockEndSound().catch(()=>{
                  if(!cancelled)toast({title:'时间块结束提示音未能播放',description:`“${cue.name}”已结束；检查本机声音输出或应用提示音设置。`,variant:'destructive'});
                });
              }));
            }
            const switchGuard=async()=>{
              summaryOwner.current?.fenceDispatch();
              for(let attempt=0;attempt<8;attempt++){
                if(cancelled)throw new Error('当前草稿窗口已关闭');
                await Promise.all([capture!.flush(),focus?.flush(),summaryOwner.current?.flush()]);
                if(cancelled)throw new Error('当前草稿窗口已关闭');
                if(capture!.snapshot().persistenceState==='idle'&&(!focus||focus.snapshot().persistenceState==='idle'))return;
              }
              throw new Error('草稿仍在变化，请停止输入后重试');
            };
            releaseSwitchGuard=prepareSwitch.bind(switchGuard);
            const update=()=>{if(!cancelled)onPersistenceBusy(capture!.snapshot().persistenceState!=='idle'||!!focus&&focus.snapshot().persistenceState!=='idle');};
            unsubscribers.push(capture.subscribe(update));if(focus)unsubscribers.push(focus.subscribe(update));
            setOwners({capture,focus:focus??null,profileId});setError('');update();
            await new Promise<void>(resolve=>{release=resolve;});
          } finally {
            releaseSwitchGuard?.();for(const unsubscribe of unsubscribers)unsubscribe();capture?.dispose();focus?.dispose();const summary=summaryOwner.current;summary?.dispose();
            // The Web Lock callback does not settle while an accepted local
            // transaction is still draining, including StrictMode late opens.
            await Promise.all([capture?.close(),focus?.close(),summary?.close()]);
          }
        });
      })();
      lockRequest.current = operation;
      void operation.catch(failure => { if (!cancelled) {setError(errorMessage(failure));setRecoveryRequired(!!failure&&typeof failure==='object'&&'code'in failure&&failure.code==='intent_recovery_required');onPersistenceBusy(false);} });
    }
    else {setError('当前浏览器不支持安全的草稿窗口锁，请使用支持 Web Locks 的浏览器');onPersistenceBusy(false);}
    return () => { cancelled = true;releaseSwitchGuard?.();capture?.dispose();focus?.dispose();summaryOwner.current?.dispose();release?.();setOwners(null); };
  }, [client, deviceId, profileId, lockAttempt, sourceStore, intentJournal, intentPredecessor, allowLegacyImport, onPersistenceBusy, prepareSwitch, scope, independent]);
  if (error) return <div className="space-y-3 p-5">
    <p role="alert" className="text-sm text-destructive">{error}</p>
    {recoveryRequired&&<div className="space-y-2"><p className="text-xs text-secondary">旧缓存可能缺少最近输入或原件源，恢复不代表完整找回新稿。原缓存会保留；缺少的原文件需要重新选择。</p><Button variant="outline" onClick={()=>{setLegacyConsent({client,deviceId,profileId});setError('');setLockAttempt(value=>value+1);}}>恢复旧缓存（保留原缓存）</Button></div>}
    {typeof navigator.locks?.request === 'function' && <Button variant="outline" onClick={() => {
      owners?.capture.dispose();owners?.focus?.dispose();setOwners(null);setError('');setLockAttempt(value=>value+1);
    }}>重试草稿锁</Button>}
  </div>;
  if(!owners||owners.profileId!==profileId)return <p role="status" className="p-5 text-xs text-muted">正在恢复本机草稿…</p>;
  if(!profileId)return null;
  return <ProfileWorkspace workspace={workspace} tools={tools} profileControl={profileControl} key={profileId} visible={active} externalRevision={eventRevision} client={client} shareHandoffs={shareHandoffs} shareQueue={shareQueue} refreshShareHandoffs={refreshShareHandoffs} status={status} controller={owners.capture} focus={owners.focus} deviceId={deviceId} profileId={profileId} profileName={profileName} profileNameFor={profileNameFor} deadlineLocation={deadlineLocation} onDeadlineLocated={onDeadlineLocated} onConfigureSummary={onConfigureSummary} onOpenSync={onOpenSync} onOpenSettings={onOpenSettings} onOpenProfileDialog={onOpenProfileDialog} onReturnToProfile={onReturnToProfile} audioRecorder={audioRecorder} correctionOwner={correctionOwner} correctionOwnerError={correctionOwnerError} addRecordedFile={addRecordedFile} intentJournal={intentJournal} summaryOwner={summaryOwner}/>;
}

function isTimelinePeriodBudgetError(failure:unknown): boolean {
  if (failure instanceof BetaApiError) return failure.code === 'timeline_period_budget_exceeded';
  return !!failure && typeof failure === 'object' && 'code' in failure && failure.code === 'timeline_period_budget_exceeded';
}
function betaPeriodQuery(window:BetaPeriodWindow,query:BetaQuery,tag:string):BetaTimelinePeriodQuery {
  return {from_ms:window.from_ms,to_ms:window.to_ms,...query,...(tag?{tag}:{})};
}
async function readTimeline(client:BetaClient,profileId:string,query:BetaQuery,tag:string|undefined,typedTimelineAvailable:boolean):Promise<BetaTimelinePage>{
  if (tag) {
    if (!client.recordOrganization) throw new BetaApiError('unsupported_record_tags', '当前连接尚不支持标签筛选，请更新 Beta 服务');
    const page = await client.recordOrganization.eventsPageWithTag(profileId, query, tag);
    return { ...page, items: page.items.map(record => ({ kind: 'capture' as const, record })) };
  }
  if(client.timelinePage&&typedTimelineAvailable)return client.timelinePage(profileId,query);
  const page=await client.eventsPage(profileId,query);return{...page,items:page.items.map(record=>({kind:'capture' as const,record}))};
}
function ProfileWorkspace({ workspace, tools, profileControl, client, shareHandoffs, shareQueue, refreshShareHandoffs, status, controller, focus, deviceId,profileId,profileName,profileNameFor, visible, externalRevision, deadlineLocation, onDeadlineLocated,onConfigureSummary,onOpenSync,onOpenSettings,onOpenProfileDialog,onReturnToProfile,audioRecorder,correctionOwner,correctionOwnerError,addRecordedFile,intentJournal,summaryOwner }: { workspace: BetaWorkspacePresentation; tools?: ReactNode; profileControl?: ReactNode; client: BetaClient; shareHandoffs:BetaShareHandoffsClient|null; shareQueue:BetaShareHandoffQueueSnapshot; refreshShareHandoffs:()=>Promise<void>; status:BetaStatus; controller: BetaDraftController; focus:BetaTimeblockController|null; deviceId:string;profileId: string;profileName:string;profileNameFor:(profileId:string)=>string;visible:boolean;externalRevision:number;deadlineLocation:DeadlineLocation|null;onDeadlineLocated:(id:string,hint:string,attempt:number)=>void;onConfigureSummary:()=>void;onOpenSync:()=>void;onOpenSettings:()=>void;onOpenProfileDialog:()=>void;onReturnToProfile:(profileId:string)=>void;audioRecorder:BetaAudioRecordingController;correctionOwner:BetaRecordCorrectionOwner|null;correctionOwnerError:string;addRecordedFile:(profileId:string,file:File,sourceId:string)=>Promise<void>;intentJournal?:LocalIntentJournal;summaryOwner:MutableRefObject<SummaryTasksController|null> }) {
  const drafts = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const { layout, change: changeLayout } = workspace;
  const [homeMode, setHomeMode] = useBetaHomeMode();
  const [nowDrawer, setNowDrawer] = useState<null | 'records' | 'timer'>(null);
  const [quickStart, setQuickStart] = useState(false);
  const [timerExpanded, setTimerExpanded] = useState(false);
  const [focusFeedbackRequest, setFocusFeedbackRequest] = useState<{blockId:string;attempt:number}|null>(null);
  const timerStripPosition = useBetaTimerStripPosition();
  const timerStripClick = useBetaTimerStripClick();
  useEffect(() => { if (timerStripClick === 'ignore') { setTimerExpanded(false); setQuickStart(false); } }, [timerStripClick]);
  useEffect(() => { if (!focus) setTimerExpanded(false); }, [focus]);
  useEffect(() => {
    if (deadlineLocation?.profileId === profileId) setNowDrawer('timer');
  }, [deadlineLocation?.handoffId, deadlineLocation?.profileId, profileId]);
  const selectHomeMode = (next: BetaHomeMode) => {
    setHomeMode(next);
    changeLayout(next === 'workbench' ? { focus: 'expanded', records: 'expanded', minimal: false }
      : next === 'activity' ? { focus: 'collapsed', records: 'expanded', minimal: false }
        : { focus: 'expanded', records: 'collapsed', minimal: false });
  };
  const drawerOpener = useRef<HTMLElement | null>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  function openDrawer(kind: 'timer' | 'records') {
    const active = document.activeElement;
    drawerOpener.current = active instanceof HTMLElement && active.closest('[data-beta-workspace]')
      ? active : dropRoot.current?.querySelector<HTMLElement>('[data-testid="beta-now-more"]') ?? null;
    setNowDrawer(kind);
  }
  function closeDrawer() {
    setNowDrawer(null);
    const opener = drawerOpener.current;
    drawerOpener.current = null;
    if (opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true });
  }
  const openTimer = () => openDrawer('timer');
  const workspaceActive = useBetaViewActive(visible);
  const recordsActive = workspaceActive;
  const rangeExportViewActive = visible && nowDrawer === 'records';
  const rangeExportSession = useUserRangeExportState(client.userRangeExports, {
    deviceId, runtimeId: status.runtime_id ?? '', profileId,
  }, rangeExportViewActive);
  const rangeExportOwner = rangeExportSession.owner;
  const rangeExportSnapshot = rangeExportSession.state;
  const rangeExportActions = rangeExportOwner && rangeExportSnapshot.supported && rangeExportSnapshot.storageReady
    ? {
      selections: rangeExportSnapshot.selections,
      onToggle: (selection: UserRangeSelection) => { void rangeExportOwner.toggleSelection(selection); },
    }
    : undefined;
  const deferredRefresh = useRef(false);
  const inputSendMode = useBetaInputSendMode();
  const session = useWindowSession();
  const independent = session?.active.primary === false;
  const desktopShell = useDesktopNavigation();
  const [page, setPage] = useState<BetaTimelinePage | null>(null);
  const deviceAliases = useWorkspaceDeviceAliases(deviceId, status.runtime_id ?? '', profileId, recordsActive, page?.highwater);
  const deviceNames = useBetaDeviceNames(deviceId, deviceAliases);
  const distinguishMembers = useCollaborationNames(deviceId, profileId);
  const membership = useMembers(client, profileId, page, visible);
  const [memberPanel, setMemberPanel] = useState<string | null>(null);
  const [memberTab, setMemberTab] = useState<MemberTab>('提到我');
  const navigation = useManagementNavigation();
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const inserting = useRef<ObjectReference>();
  useEffect(() => {
    if (!visible) { setMemberPanel(null); setTrigger(null); }
  }, [visible]);
  function showMember(subject = '', tab: MemberTab = '成员') {
    setTrigger(null);
    setMemberTab(tab);
    setMemberPanel(subject);
    membership.refresh();
  }
  const [timelineMode, setTimelineMode] = useState<'browse' | 'select-export'>('browse');  const pageRef=useRef(page);pageRef.current=page;
  const pageOwner=useRef<BetaTimelinePageOwner>({client,profileId,query:'',tag:'',mode:'all',from_ms:null,to_ms:null});
  const tagReturnView=useRef<TagReturnView|null>(null);
  const [search, setSearch] = useState(''); const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingSearchFocus = useRef(false);
  const openSearch = () => { pendingSearchFocus.current = true; openDrawer('records'); };
  useLayoutEffect(() => {
    if (!nowDrawer || !visible) return;
    const target = pendingSearchFocus.current && nowDrawer === 'records' ? searchInputRef : drawerClose;
    pendingSearchFocus.current = false;
    target.current?.focus({ preventScroll: true });
  }, [nowDrawer, visible]);
  const [tagSearch, setTagSearch] = useState(''); const [tagFilter, setTagFilter] = useState('');
  const [timelinePeriod, setTimelinePeriod] = useState<BetaTimelineMode>('all');
  const [periodAnchor, setPeriodAnchor] = useState(() => Date.now());
  const periodType:BetaTimelinePeriod=timelinePeriod==='all'?'day':timelinePeriod;
  const periodWindow = useMemo(() => resolveBetaPeriodWindow(periodAnchor, periodType), [periodAnchor, periodType]);
  const periodAvailable = typeof client.timelinePeriodPage === 'function'
    && status.capabilities?.timeline_period !== false
    && (client.serviceScope === undefined || status.capabilities?.timeline_period === true);
  const periodUnavailable = client.serviceScope !== undefined && !periodAvailable;
  const typedTimelineAvailable = typeof client.timelinePage === 'function'
    && status.capabilities?.typed_timeline !== false
    && (client.serviceScope === undefined || status.capabilities?.typed_timeline === true);
  const activePeriod:BetaTimelineMode=periodAvailable?timelinePeriod:'all';
  const periodViewActive=activePeriod!=='all';
  const [revision, setRevision] = useState(0); const [loading, setLoading] = useState(false);
  const [error, setError] = useState(''); const generation = useRef(0);
  const [historyError, setHistoryError] = useState('');
  const [periodBudgetExceeded, setPeriodBudgetExceeded] = useState(false);
  const scroll = useRef<HTMLDivElement>(null); const olderHeight = useRef<number | null>(null);
  const periodPositionRestore = useRef<{top:number;followTail:boolean}|null>(null);
  const historyContent = useRef<HTMLDivElement>(null);
  const alive = useRef(true); const now = useBetaNow(recordsActive);
  const mode=useBetaDateDisplayMode();
  const readingTop=useRef(0);const followTail=useRef(true);
  const [messageLocation,setMessageLocation]=useState<MessageLocationView|null>(null);
  const messageLocationSequence=useRef(0);
  const messageLocationFlight=useRef<MessageLocationFlight|null>(null);
  const messageLocationOrigin=useRef<MessageReadingPosition|null>(null);
  const pendingMessageLocationRestore=useRef<MessageLocationRestore|null>(null);
  const [messageLocationRestoreRevision,setMessageLocationRestoreRevision]=useState(0);
  const [messageDraftNotice,setMessageDraftNotice]=useState('');
  const [preparingPreSend,setPreparingPreSend]=useState<PreparingPreSend|null>(null);
  const completingPreSend=useRef<PreparingPreSend|null>(null);
  const [correctionTarget,setCorrectionTarget]=useState<BetaEvent|null>(null);
  const messageScope=useRef({client,profileId});messageScope.current={client,profileId};
  const [reviewsOpen,setReviewsOpen]=useState(false),[reviewTarget,setReviewTarget]=useState<SummaryArtifactRecord|null>(null),[summarySource,setSummarySource]=useState<{profileId:string;source:SummarySourceRef}|null>(null);
  const sourceReader=useMemo(()=>client.timelineEvent?(profile:string,event:string)=>client.timelineEvent!(profile,event):undefined,[client,client.timelineEvent]);
  const correctionSourceReader=useMemo(()=>client.correctionSource?(profile:string,event:string,digest:string)=>client.correctionSource!(profile,event,digest):undefined,[client,client.correctionSource]);
  useEffect(()=>{setSummarySource(null);},[profileId]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(()=>()=>{
    ++messageLocationSequence.current;
    messageLocationFlight.current?.abort.abort();
    messageLocationFlight.current=null;
  },[]);
  useLayoutEffect(()=>{
    const restore=pendingMessageLocationRestore.current;
    const element=scroll.current;
    if(!restore||!element)return;
    if(restore.kind==='latest'){
      followTail.current=true;
      element.scrollTop=element.scrollHeight;
    }else{
      followTail.current=restore.position.followTail;
      element.scrollTop=restore.position.top;
    }
    readingTop.current=element.scrollTop;
    pendingMessageLocationRestore.current=null;
  },[messageLocationRestoreRevision]);
  useLayoutEffect(()=>{
    const item=messageLocation?.state.kind==='found'?messageLocation.item:undefined;
    if(!item||!historyContent.current)return;
    const kind=item.kind;
    const target=Array.from(historyContent.current.querySelectorAll<HTMLElement>('[data-event-id][data-timeline-kind]'))
      .find(row=>row.dataset.eventId===item.record.event_id&&row.dataset.timelineKind===kind);
    if(!target)return;
    followTail.current=false;
    target.scrollIntoView?.({block:'center',inline:'nearest',behavior:'auto'});
    readingTop.current=scroll.current?.scrollTop??readingTop.current;
  },[messageLocation]);
  useEffect(() => {
    if (visible && deadlineLocation?.profileId === profileId) changeLayout({ focus: 'expanded', minimal: false });
  }, [visible, profileId, deadlineLocation?.handoffId, deadlineLocation?.attempt]);
  useEffect(() => {
    if (recordsActive && deferredRefresh.current) { deferredRefresh.current = false; setRevision(value => value + 1); }
  }, [recordsActive]);
  useEffect(() => {
    // Visibility does not itself invalidate a retained reading window. Changed
    // facts/queries while hidden are reconciled once when the pane returns.
    if (!recordsActive) { deferredRefresh.current = true; return; }
    const mode=activePeriod;
    const from_ms=periodViewActive?periodWindow.from_ms:null;
    const to_ms=periodViewActive?periodWindow.to_ms:null;
    const same=pageOwner.current.client===client&&pageOwner.current.profileId===profileId&&pageOwner.current.query===query&&pageOwner.current.tag===tagFilter
      &&pageOwner.current.mode===mode&&pageOwner.current.from_ms===from_ms&&pageOwner.current.to_ms===to_ms;
    const previous=same&&!periodViewActive?pageRef.current:null;
    if(!same){
      // A second period can be selected while the first page is still pending.
      // Its current reading position supersedes the earlier window's snapshot.
      if(periodViewActive)periodPositionRestore.current={top:scroll.current?.scrollTop??readingTop.current,followTail:followTail.current};
      setPage(null);pageRef.current=null;
    }
    pageOwner.current={client,profileId,query,tag:tagFilter,mode,from_ms,to_ms};
    const current = ++generation.current;
    setLoading(true);
    if (!same) { setHistoryError(''); setPeriodBudgetExceeded(false); }
    const request = periodViewActive
      ? client.timelinePeriodPage!(profileId,betaPeriodQuery(periodWindow,{limit:100,...(query?{search:query}:{})},tagFilter))
      : refreshTimelineWindow(next=>readTimeline(client,profileId,next,tagFilter,typedTimelineAvailable),previous,query);
    void request.then(result => {
      if (current === generation.current) { olderHeight.current = null; setPage(result); setHistoryError('');setPeriodBudgetExceeded(false); }
    }).catch(failure => { if (current === generation.current) {setHistoryError(errorMessage(failure));setPeriodBudgetExceeded(isTimelinePeriodBudgetError(failure));} })
      .finally(() => { if (current === generation.current) setLoading(false); });
    return () => { ++generation.current; };
  }, [client, profileId, query, tagFilter, revision,externalRevision,periodAvailable,activePeriod,periodViewActive,typedTimelineAvailable,periodWindow.from_ms,periodWindow.to_ms]);
  useEffect(()=>{
    if(!recordsActive||!client.summaries||loading||tagFilter)return;
    // Read-only foreground refresh, serialized by the existing timeline load.
    // Each reconciliation remains bounded to the existing 16-page window.
    const refresh=()=>{if(!document.hidden&&alive.current)setRevision(value=>value+1);};
    const timer=setTimeout(refresh,3000);document.addEventListener('visibilitychange',refresh);
    return()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',refresh);};
  },[recordsActive,client,client.summaries,profileId,loading,query,tagFilter]);
  useLayoutEffect(() => {
    const element = scroll.current; if (!element) return;
    if(!recordsActive)return;
    const restore=periodPositionRestore.current;
    if(restore&&!page)return;
    if(restore&&page){
      followTail.current=restore.followTail;
      const maximum=Math.max(0,element.scrollHeight-element.clientHeight);
      element.scrollTop=restore.followTail?element.scrollHeight:Math.min(restore.top,maximum);
      readingTop.current=restore.followTail?element.scrollTop:restore.top;
      periodPositionRestore.current=null;
      olderHeight.current=null;
      return;
    }
    if (olderHeight.current !== null) element.scrollTop += element.scrollHeight - olderHeight.current;
    else if(followTail.current)element.scrollTop = element.scrollHeight;
    else element.scrollTop=readingTop.current;
    readingTop.current=element.scrollTop;
    olderHeight.current = null;
  }, [page,recordsActive]);
  useLayoutEffect(() => {
    if (!recordsActive || !historyContent.current || typeof ResizeObserver === 'undefined') return;
    // Image decoding can change height after the timeline commit. Follow only
    // readers already at the tail; native scroll anchoring handles older text.
    const observer = new ResizeObserver(() => {
      if (followTail.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    });
    observer.observe(historyContent.current);
    if (scroll.current) observer.observe(scroll.current);
    return () => observer.disconnect();
  }, [recordsActive]);
  async function older():Promise<BetaTimelinePage|null> {
    if (!page || page.next_before === null || loading) return null;
    const current = generation.current; setLoading(true);
    try {
      const olderQuery = { before: page.next_before, through: page.highwater, limit: 100, ...(query ? { search: query } : {}) };
      const result = periodViewActive && client.timelinePeriodPage
        ? await client.timelinePeriodPage(profileId,betaPeriodQuery(periodWindow,olderQuery,tagFilter))
        : await readTimeline(client,profileId,olderQuery,tagFilter,typedTimelineAvailable);
      if (current !== generation.current) return null;
      olderHeight.current = scroll.current?.scrollHeight ?? null;
      const merged={...result,items:mergeTimelineItems(page.items,result.items)};
      pageRef.current=merged;
      setPage(merged);
      setHistoryError('');setPeriodBudgetExceeded(false);
      return merged;
    } catch (failure) { if (current === generation.current) {setHistoryError(errorMessage(failure));setPeriodBudgetExceeded(isTimelinePeriodBudgetError(failure));}return null; }
    finally { if (current === generation.current) setLoading(false); }
  }
  function tagReturnMatchesCurrentView(restore:TagReturnView):boolean {
    return restore.mode===activePeriod
      &&restore.from_ms===(periodViewActive?periodWindow.from_ms:null)
      &&restore.to_ms===(periodViewActive?periodWindow.to_ms:null);
  }
  function applyTagFilter(tag: string): void {
    if (!tagFilter && !tagReturnView.current) {
      tagReturnView.current = {
        client, profileId, query, search, tagSearch, tag: tagFilter, mode:activePeriod,
        from_ms:periodViewActive?periodWindow.from_ms:null,to_ms:periodViewActive?periodWindow.to_ms:null,
        page: pageRef.current, top: scroll.current?.scrollTop ?? readingTop.current,
        followTail: followTail.current,
      };
    }
    setTagFilter(tag);
  }
  function clearTagFilter(): void {
    const restore = tagReturnView.current;
    tagReturnView.current = null;
    setTagFilter(restore?.tag ?? '');
    setTagSearch(restore?.tagSearch ?? '');
    if (restore && restore.client === client && restore.profileId === profileId && tagReturnMatchesCurrentView(restore)) {
      setSearch(restore.search); setQuery(restore.query);
      pageRef.current = restore.page; setPage(restore.page);
      pageOwner.current = { client, profileId, query: restore.query, tag: restore.tag, mode:restore.mode, from_ms:restore.from_ms, to_ms:restore.to_ms };
      readingTop.current = restore.top; followTail.current = restore.followTail;
    }
  }
  function clearAllFilters(): void {
    const restore = tagReturnView.current;
    tagReturnView.current = null;
    setSearch(''); setQuery(''); setTagSearch(''); setTagFilter('');
    if (restore && restore.client === client && restore.profileId === profileId && !restore.query && !restore.tag && tagReturnMatchesCurrentView(restore)) {
      pageRef.current = restore.page; setPage(restore.page);
      pageOwner.current = { client, profileId, query: '', tag: '', mode:restore.mode, from_ms:restore.from_ms, to_ms:restore.to_ms };
      readingTop.current = restore.top; followTail.current = restore.followTail;
    }
  }
  async function submit(commandId?: string, fromQueuedPreSend=false) {
    if (!commandId && preparingPreSendCurrent && !fromQueuedPreSend) return;
    setError(''); setMessageDraftNotice('');
    const clipboardAttempt=!commandId?clipboardFlight.current:null;
    if(clipboardAttempt){
      const current=controller.snapshot().drafts[profileId];
      clipboardPreSendFlight.current={flight:clipboardAttempt,profileId,revision:current?.revision??0};
      setPreparingPreSend({profileId,revision:current?.revision??0,clipboardAttempt});
      return;
    }
    if (!commandId && preparing) {
      const current = controller.snapshot().drafts[profileId];
      if (!current) return;
      setPreparingPreSend({ profileId, revision: current.revision });
      return;
    }
    try {
      const receipt = commandId ? await controller.retry(commandId) : await controller.submit(profileId);
      if (receipt && alive.current) { setUndoFile(null); setRevision(value => value + 1); }
    } catch { if (alive.current) setError('提交结果未确认，请查看本地状态并重试。'); }
  }
  const draft = drafts.drafts[profileId];
  const editorRef = useRef<BetaCitationEditorHandle>(null);
  const pasteSelection = useRef<{ start: number; end: number } | null>(null);
  const captureEditorSelection = () => { pasteSelection.current = editorRef.current?.getSelection() ?? null; };
  const [dictating, setDictating] = useState(false);
  const dictationRef = useRef<BetaDictationHandle>(null);
  const keyboardShortcuts = useBetaKeyboardShortcuts();
  const [handoffEntry, setHandoffEntry] = useState<HandoffEntry | null>(null);
  useEffect(() => { if (!visible) setDictating(false); }, [visible]);
  const citationMode = useCitationMode();
  const [annotation, setAnnotation] = useState<AnnotationTarget | null>(null);
  const [selection, setSelection] = useState<CitationSelection | null>(null);
  const [undoFile, setUndoFile] = useState<{ name: string; restore: () => Promise<void> } | null>(null);
  const confirmations = drafts.confirmed.filter(entry => entry.receipt.profile_id === profileId);
  const latestConfirmation = confirmations[confirmations.length - 1];
  function appendCitation(citation: BetaCitation) {
    if (!editorRef.current || citation.profileId !== profileId) return false;
    try {
      const marker = serializeBetaCitation(citation);
      if (!editorRef.current.insertCitation(marker)) {
        setError('未加入草稿。请完成输入法选字，将光标移到代码或文档属性之外的正文后重试。');
        return false;
      }
      setMessageDraftNotice(citation.kind === 'reply' ? '回复已加入待发送正文' : '批注已加入待发送正文');
      if (citation.kind === 'annotation') requestAnimationFrame(() => { if (alive.current) editorRef.current?.focus({preventScroll:true}); });
      return true;
    } catch {
      setError('引用未加入。请检查来源和选区，文字及批注上限均为 8000 个字符，片段内不能嵌套引用。');
      return false;
    }
  }
  function requestAnnotation(source: CitationSource, selected?: CitationSelection) {
    setAnnotation({ source, offsets: selected ? selectionOffsets(source.body, selected) : [0, source.body.length],
      selectedText: selected?.text });
  }
  function citationLabel(identity: BetaMessageReferenceIdentity) {
    const item = pageRef.current?.items.find(entry => entry.record.profile_id === identity.profileId && entry.record.event_id === identity.eventId)
      ?? (messageLocation?.item?.record.event_id === identity.eventId && messageLocation.item.record.profile_id === identity.profileId ? messageLocation.item : undefined);
    if (!item) return undefined;
    if (client.members && item.kind === 'capture') {
      const member = membership.author(item.record);
      const name = member?.alias ?? (item.record.author_kind === 'human' ? '作者未核验' : 'Agent 未核验');
      return name + ' · ' + deviceNames.label(item.record.device_id) + ' · ' + new Date(item.record.occurred_at_ms).toLocaleString();
    }
    const humanName = item.kind === 'capture' && distinguishMembers && item.record.device_id !== deviceId
      ? `成员 · ${deviceNames.label(item.record.device_id)} · ${item.record.author_id.slice(0, 8)}` : '我';
    const name = item.kind === 'capture' ? (item.record.author_kind === 'human' ? humanName : 'Agent 记录') :
      item.kind === 'timeblock' ? '时间块' : '回顾';
    return name + ' · ' + new Date(item.record.occurred_at_ms).toLocaleString();
  }
  useLayoutEffect(() => { if (visible && editorRef.current) window.dispatchEvent(new Event('beta:capture-input-ready')); }, [visible]);
  async function openMessageReference(reference:MessageTarget){
    messageLocationFlight.current?.abort.abort();
    const sequence=++messageLocationSequence.current;
    if(!messageLocationOrigin.current){
      messageLocationOrigin.current={top:scroll.current?.scrollTop??readingTop.current,followTail:followTail.current,layout:{...layout}};
    }
    try{buildBetaMessageReferenceUri(reference);}catch{
      messageLocationFlight.current=null;
      setMessageLocation({reference,state:{kind:'failed',message:'引用身份无效，未读取任何档案数据。'}});
      return;
    }
    if(reference.profileId!==profileId){
      messageLocationFlight.current=null;
      setMessageLocation({reference,state:{kind:'profile-mismatch'}});
      return;
    }
    if(!layout.minimal&&layout.records!=='expanded')changeLayout({records:'expanded'});
    const abort=new AbortController();
    const flight:MessageLocationFlight={sequence,profileId,eventId:reference.eventId,client,abort};
    messageLocationFlight.current=flight;
    setMessageLocation({reference,state:{kind:'loading'}});
    const isCurrent=()=>alive.current
      &&messageLocationSequence.current===sequence
      &&messageLocationFlight.current===flight
      &&messageScope.current.profileId===flight.profileId
      &&messageScope.current.client===flight.client
      &&reference.profileId===flight.profileId
      &&reference.eventId===flight.eventId;
    try{
      const currentPage=pageRef.current;
      const result=await locateBetaMessageReference({
        client,
        currentProfileId:profileId,
        reference:{profileId:reference.profileId,eventId:reference.eventId},
        ...(currentPage?{highwater:currentPage.highwater,loadedItems:currentPage.items}:{}),
        signal:abort.signal,
        isCurrent,
      });
      if(!isCurrent())return;
      messageLocationFlight.current=null;
      if(result.kind==='found'){
        setMessageLocation({reference,state:{kind:'found',pagesRead:result.pagesRead,source:result.source,highwater:result.highwater,
          excerpt:citationMatch(reference,result.item)},item:result.item});
      }else if(result.kind==='profile-mismatch'){
        setMessageLocation({reference,state:{kind:'profile-mismatch'}});
      }else if(result.kind==='not-found'){
        setMessageLocation({reference,state:{kind:'not-found',pagesRead:result.pagesRead,highwater:result.highwater,limitReached:result.limitReached}});
      }else if(result.kind==='failed'){
        setMessageLocation({reference,state:{kind:'failed',message:result.message}});
      }else{
        setMessageLocation({reference,state:{kind:'cancelled'}});
      }
    }catch(failure){
      if(isCurrent()){
        messageLocationFlight.current=null;
        setMessageLocation({reference,state:{kind:'failed',message:errorMessage(failure)}});
      }
    }
  }
  function cancelMessageLocation(){
    const flight=messageLocationFlight.current;
    if(!flight)return;
    ++messageLocationSequence.current;
    flight.abort.abort();
    messageLocationFlight.current=null;
    setMessageLocation(current=>current&&current.reference.profileId===flight.profileId&&current.reference.eventId===flight.eventId
      ?{...current,state:{kind:'cancelled'}}:current);
  }
  async function loadOlderAndRetryMessageReference(reference:BetaMessageReferenceIdentity){
    const sequence=messageLocationSequence.current;
    const requestedClient=client;
    const requestedProfile=profileId;
    const loaded=await older();
    if(!loaded||!alive.current||messageLocationSequence.current!==sequence
      ||messageScope.current.client!==requestedClient||messageScope.current.profileId!==requestedProfile
      ||reference.profileId!==requestedProfile||reference.eventId!==messageLocation?.reference.eventId)return;
    void openMessageReference(reference);
  }
  function closeMessageLocation(destination:'reading'|'latest'){
    ++messageLocationSequence.current;
    messageLocationFlight.current?.abort.abort();
    messageLocationFlight.current=null;
    const position=messageLocationOrigin.current??{top:scroll.current?.scrollTop??readingTop.current,followTail:followTail.current,layout:{...layout}};
    const restoredLayout=destination==='latest'?{...position.layout,minimal:false,records:'expanded' as const}:position.layout;
    if(restoredLayout.focus!==layout.focus||restoredLayout.records!==layout.records||restoredLayout.minimal!==layout.minimal)changeLayout(restoredLayout);
    pendingMessageLocationRestore.current=destination==='latest'?{kind:'latest'}:{kind:'reading',position};
    messageLocationOrigin.current=null;
    setMessageLocation(null);
    setMessageLocationRestoreRevision(value=>value+1);
  }
  function removeDraftReference(reference:BetaMessageReferenceIdentity){
    const currentText=controller.snapshot().drafts[profileId]?.text??'';
    try{
      const next=removeBetaMessageReference(currentText,reference);
      if(next!==currentText)controller.setDraft(profileId,next);
      setMessageDraftNotice('已从当前草稿移除引用');
    }catch(failure){setError(errorMessage(failure));}
  }
  function messageReferenceSourceLabel(reference:BetaMessageReference):string|undefined{
    if(reference.profileId!==profileId)return undefined;
    const matches=(item:BetaTimelineItem)=>item.record.profile_id===reference.profileId&&item.record.event_id===reference.eventId;
    const source=pageRef.current?.items.find(matches)??(messageLocation?.item&&matches(messageLocation.item)?messageLocation.item:undefined);
    if(!source)return undefined;
    if(source.kind==='capture')return deviceNames.label(source.record.device_id);
    if(source.kind==='timeblock')return '外心档案内系统时间块';
    if(source.kind==='summary/1')return '外心档案内 AI 总结';
    return '外心档案内外部 Agent 回顾';
  }
  const fileInput = useRef<HTMLInputElement>(null);
  const reselectTarget = useRef<string | null>(null);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const clipboardFlight = useRef<object | null>(null);
  const applyingClipboard = useRef(false);
  const clipboardPreSendFlight = useRef<QueuedClipboardPreSend|null>(null);
  const [pasteFeedback, setPasteFeedback] = useState<'idle' | 'success' | 'error'>('idle');
  const [pasteFeedbackLabel, setPasteFeedbackLabel] = useState('');
  const pasteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clipboardFlight.current = null; clearTimeout(pasteTimer.current); }, []);
  function reportPaste(result: 'success' | 'error', label = '') {
    setPasteFeedback(result); setPasteFeedbackLabel(label); clearTimeout(pasteTimer.current);
    pasteTimer.current = setTimeout(() => { if (alive.current) { setPasteFeedback('idle'); setPasteFeedbackLabel(''); } }, result === 'error' ? 6000 : 1500);
  }
  function insertComposerText(text: string) {
    if (!text) return;
    if (!editorRef.current?.insertText(text)) throw new Error('当前输入尚未就绪，请完成组合输入后重试。');
  }
  async function pasteClipboard(read: () => Promise<{ files: AttachmentSelection[]; text: string }>, selection = pasteSelection.current) {
    if (clipboardFlight.current) return;
    const flight = {}; clipboardFlight.current = flight; setClipboardBusy(true); setError('');
    const revision = controller.snapshot().drafts[profileId]?.revision ?? 0;
    try {
      const result = await read();
      if (!alive.current || clipboardFlight.current !== flight) return;
      if (!result.files.length && !result.text) throw new Error('剪贴板没有可粘贴的文件或文字');
      // A system permission dialog can outlive edits or a profile switch. Never
      // replace newer input with text captured for the earlier draft.
      if (result.text && revision !== (controller.snapshot().drafts[profileId]?.revision ?? 0)) throw new Error('草稿已变化，请再次粘贴；现有输入已保留');
      if (result.files.length && !client.originals) throw new Error('当前服务尚不支持附件原件');
      applyingClipboard.current = true;
      try {
        if (selection) editorRef.current?.setSelectionRange(selection.start, selection.end);
        insertComposerText(result.text);
        if (result.files.length) await controller.addFiles(profileId, result.files);
        // Let the editor/controller publish any synchronous draft updates while
        // the transaction is still protected from the pre-send cancellation
        // handler. The temporary guard is released only after attachment
        // staging and its final draft revision are observable.
        await Promise.resolve();
      } finally { applyingClipboard.current = false; }
      if (alive.current && clipboardFlight.current === flight) {
        reportPaste('success');
        const queued=clipboardPreSendFlight.current;
        if(queued?.flight===flight){
          clipboardPreSendFlight.current=null;
          const latest=controller.snapshot().drafts[queued.profileId];
          if(queued.profileId!==profileId||!latest){
            setPreparingPreSend(current=>current?.profileId===queued.profileId&&current.clipboardAttempt===flight?null:current);
            setMessageDraftNotice('预发送已取消：草稿在剪贴板读取期间变化，本次内容尚未提交。');
          }else{
            setPreparingPreSend(current=>current?.profileId===profileId&&current.clipboardAttempt===flight
              ?{profileId,revision:latest.revision}:current);
          }
        }
      }
    } catch (failure) {
      if (alive.current && clipboardFlight.current === flight) {
        const detail = errorMessage(failure);
        setError(detail); reportPaste('error', detail);
        if(clipboardPreSendFlight.current?.flight===flight){
          clipboardPreSendFlight.current=null;
          setPreparingPreSend(current=>current?.clipboardAttempt===flight?null:current);
          setMessageDraftNotice('预发送已取消：剪贴板读取未完成，本次内容尚未提交；当前草稿保留。');
        }
      }
    } finally {
      if (clipboardFlight.current === flight) { clipboardFlight.current = null; if (alive.current) setClipboardBusy(false); }
    }
  }
  useEffect(() => { void controller.resumeFiles(profileId); }, [controller, profileId]);
  const pending = drafts.pending.filter(item => item.command.profile_id === profileId && item.state !== 'committed');
  const busy = pending.some(item => item.state === 'pending' && item.draft_revision === draft?.revision);
  const preparing = draft?.files?.some(file => !file.original || file.state === 'preparing') ?? false;
  const preparingPreSendCurrent = preparingPreSend?.profileId === profileId ? preparingPreSend : null;
  const attachmentReadiness = draft?.files?.map(file => `${file.id}:${Boolean(file.original)}:${file.state}`).join('|') ?? '';
  useEffect(() => {
    if (!preparingPreSendCurrent) { completingPreSend.current=null; return; }
    if(completingPreSend.current===preparingPreSendCurrent)return;
    if(preparingPreSendCurrent.clipboardAttempt)return;
    const currentDraft=controller.snapshot().drafts[profileId];
    if (!currentDraft || currentDraft.revision !== preparingPreSendCurrent.revision) {
      if(clipboardPreSendFlight.current?.flight===preparingPreSendCurrent.clipboardAttempt)clipboardPreSendFlight.current=null;
      setPreparingPreSend(null);
      setMessageDraftNotice('预发送已取消：当前草稿内容或附件已变化，当前输入未发送。');
      return;
    }
    const files = currentDraft.files ?? [];
    if (files.some(file => file.state === 'failed' || file.state === 'source_missing')) {
      if(clipboardPreSendFlight.current?.flight===preparingPreSendCurrent.clipboardAttempt)clipboardPreSendFlight.current=null;
      setPreparingPreSend(null);
      setMessageDraftNotice('预发送已取消：附件尚未就绪，当前输入未发送；请重试或移除附件后再发送。');
      return;
    }
    if (files.some(file => !file.original || file.state === 'preparing')) return;
    if(clipboardPreSendFlight.current?.flight===preparingPreSendCurrent.clipboardAttempt)clipboardPreSendFlight.current=null;
    completingPreSend.current=preparingPreSendCurrent;
    setPreparingPreSend(null);
    void submit(undefined,true);
  }, [controller, profileId, preparingPreSendCurrent, draft?.revision, attachmentReadiness]);
  useEffect(()=>{
    if(!preparingPreSend||preparingPreSend.profileId===profileId)return;
    if(clipboardPreSendFlight.current?.flight===preparingPreSend.clipboardAttempt)clipboardPreSendFlight.current=null;
    setPreparingPreSend(null);
    setMessageDraftNotice('预发送已取消：已切换档案，本次内容尚未提交。');
  },[profileId,preparingPreSend]);
  const attachmentsBusy=workspaceActive&&(
    !!draft?.files?.some(file=>file.state==='preparing'||file.state==='uploading')
    ||pending.some(item=>item.files?.some(file=>file.state==='preparing'||file.state==='uploading'))
  );
  const [attachmentNow,setAttachmentNow]=useState(Date.now);
  useEffect(()=>{if(!attachmentsBusy)return;setAttachmentNow(Date.now());const timer=setInterval(()=>setAttachmentNow(Date.now()),1000);return()=>clearInterval(timer);},[attachmentsBusy]);
  function restoreComposerFocus(){
    requestAnimationFrame(()=>{
      if(!alive.current||!workspaceActive||!visible)return;
      const element=editorRef.current?.element;
      if(!element?.isConnected)return;
      const active=document.activeElement as HTMLElement|null;
      const composer=element.closest('[data-testid="new-now-input-row"]');
      if(active&&active!==document.body&&active!==element&&!composer?.contains(active))return;
      element.focus({preventScroll:true});
      const end=controller.snapshot().drafts[profileId]?.text.length ?? 0;
      editorRef.current?.setSelectionRange(end,end);
    });
  }
  function submitAndRestoreComposerFocus(){
    if (dictating) return;
    setTrigger(null);
    const blocked=clipboardFlight.current||(!draft?.text.trim()&&!draft?.files?.length)||busy||clipboardBusy||!!preparingPreSendCurrent||!!drafts.persistenceError;
    void submit();
    if(!blocked)restoreComposerFocus();
  }
  const currentCommitted = draft?.text === '' && drafts.confirmed.some(item => item.receipt.profile_id === profileId && item.draft_revision + 1 === draft.revision);
  const hasDraftContent = !!draft?.text.trim() || !!draft?.files?.length || !!draft?.tags?.length;
  const identitySwitchBlocked = hasDraftContent || busy || !!pending.length || !!preparingPreSendCurrent || dictating || clipboardBusy;
  const editing = session?.editing;
  useLayoutEffect(() => {
    if (!editing) return;
    const update = () => {
      const phase = audioRecorder.snapshot().phase;
      editing.current = !!(dictating || clipboardBusy || preparingPreSendCurrent || pending.some(p => p.state === 'pending')
        || attachmentsBusy || (phase !== 'idle' && phase !== 'failed') || nowDrawer || memberPanel !== null
        || quickStart || correctionTarget || reviewsOpen || annotation || handoffEntry || rangeExportViewActive);
    };
    update();
    const unsubscribe = audioRecorder.subscribe(update);
    return () => { unsubscribe(); editing.current = false; };
  }, [editing, audioRecorder, dictating, clipboardBusy, preparingPreSendCurrent, pending, attachmentsBusy, nowDrawer,
    memberPanel, quickStart, correctionTarget, reviewsOpen, annotation, handoffEntry, rangeExportViewActive]);
  const setDraftBusy = navigation?.setDraftBusy;
  useLayoutEffect(() => {
    setDraftBusy?.(identitySwitchBlocked);
    return () => setDraftBusy?.(true);
  }, [setDraftBusy, identitySwitchBlocked]);
  const canQueueClipboardPreSend=!!clipboardFlight.current&&!busy&&!preparingPreSendCurrent&&!drafts.persistenceError;
  // Keep the current dictating state in this callback: the mic button is also the
  // stop control, and a stale false closure would leave the recognizer running.
  const toggleDictation = useCallback(() => {
    setTrigger(null);
    if (dictating) { dictationRef.current?.stop(); return; }
    if (preparingPreSendCurrent || clipboardBusy || busy) {
      setError('请先处理预发送或正在导入的内容，再启动听写。');
      return;
    }
    const phase = audioRecorder.snapshot().phase;
    if (phase !== 'idle' && phase !== 'failed') {
      setError('请先处理当前原声录音，再启动听写。');
      return;
    }
    setDictating(true);
  }, [audioRecorder, busy, clipboardBusy, dictating, preparingPreSendCurrent]);
  useEffect(() => {
    if (!visible || !workspaceActive || nowDrawer || memberPanel !== null || timelineMode !== 'browse') return;
    function shortcut(event: KeyboardEvent) {
      if (event.repeat || isComposingKey(event)) return;
      const editor = editorRef.current;
      if (!editor || editor.element?.getAttribute('aria-disabled') === 'true') return;
      const targetIsComposer = event.target === document || event.target === document.body || event.target === window
        || event.target === editor.element;
      if (targetIsComposer && matchesBetaKeyChord(event, keyboardShortcuts.voiceDictation)) {
        if (betaShortcutBlocked(event, { ignoreDefaultPrevented: true })) return;
        event.preventDefault();
        event.stopPropagation();
        toggleDictation();
        return;
      }
      if (dictating || betaShortcutBlocked(event)) return;
      if (event.key === 'Escape' && quickStart && event.target instanceof Element
          && event.target.closest('[aria-label="快速启动时间块"]')) {
        event.preventDefault();
        setQuickStart(false);
        editor.focus({ preventScroll: true });
        return;
      }
      const idle = (event.target === document || event.target === document.body || event.target === window)
        && (!document.activeElement || document.activeElement === document.body);
      if ((idle || event.target === editor.element) && matchesBetaKeyChord(event, keyboardShortcuts.quickTimer) && focus) {
        event.preventDefault();
        const snapshot = focus.snapshot();
        if (snapshot.error || !snapshot.remote || snapshot.remote.active) openTimer();
        else setQuickStart(true);
        return;
      }
      if (quickStart || event.altKey || event.metaKey) return;
      if (keyboardShortcuts.focusComposerWithEnter && idle && event.key === 'Enter' && !event.ctrlKey && !event.shiftKey) {
        event.preventDefault();
        editor.focus({ preventScroll: true });
      } else if (idle && !event.ctrlKey && !event.getModifierState('AltGraph')
          && /^[^\s\p{Cc}\p{Cs}]$/u.test(event.key) && document.getSelection()?.isCollapsed !== false) {
        if (editor.insertAtCaret(event.key)) event.preventDefault();
      }
    }
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, [visible, workspaceActive, nowDrawer, memberPanel, dictating, timelineMode, quickStart, focus, keyboardShortcuts, toggleDictation]);
  const captureStatus = drafts.persistenceState === 'failed' || pending.some(item => item.state !== 'pending') ? 'error' : clipboardBusy || drafts.persistenceState === 'pending' || pending.length || preparingPreSendCurrent ? 'pending' : currentCommitted ? 'committed' : hasDraftContent ? 'draft' : 'idle';
  const journalIdleHint = captureStatus === 'idle' && !latestConfirmation && !pending.length
    && !preparingPreSendCurrent && !clipboardBusy && drafts.persistenceState !== 'failed' && !hasDraftContent;
  const timerStrip = focus
    ? <BetaNowStatusBar controller={focus} onActivate={timerStripClick === 'expand' ? () => {
      const current = focus.snapshot();
      if (!current.remote || current.error || focus.displayClock()?.stale) openTimer();
      else if (current.remote.active) { setQuickStart(false); setTimerExpanded(true); }
      else setQuickStart(open => !open);
    } : undefined}/>
    : <button type="button" className="beta-now-status idle" data-testid="beta-now-status" onClick={openTimer}>
      <span className="dot" aria-hidden="true"/><b>暂无进行中的时间块</b><span className="spacer"/><span className="beta-now-status-text">打开</span>
    </button>;
  const dropRoot=useRef<HTMLDivElement>(null);
  useEffect(() => {
    const region = dropRoot.current;
    if (!region || !workspaceActive) return;
    const update = () => setSelection(currentCitationSelection(region));
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  }, [workspaceActive]);

  const mountDroppedFiles=useCallback(async(files:AttachmentSelection[])=>{if(!client.originals)throw new Error('当前服务尚不支持附件原件');await controller.addFiles(profileId,files);},[client,controller,profileId]);
  const dropError=useCallback((failure:unknown)=>{if(alive.current)setError(errorMessage(failure));},[]);
  const nativeDropOver=useNativeAttachmentDrop({root:dropRoot,active:workspaceActive&&!independent,onFiles:mountDroppedFiles,onError:dropError});
  async function chooseFiles(target:string|null=null){
    reselectTarget.current=target;
    if(isTauri()&&!/Android|iPhone|iPad/i.test(navigator.userAgent)){
      try{const files=await pickNativeFiles(target===null);if(!alive.current||!files.length)return;reselectTarget.current=null;if(target)await controller.reselectFile(profileId,target,files[0]);else await controller.addFiles(profileId,files);}
      catch(failure){if(alive.current)setError(errorMessage(failure));}
    }else if(fileInput.current){fileInput.current.multiple=target===null;fileInput.current.click();}
  }
  function renderTimelineItem(item: BetaTimelineItem, revision: number, located=false) {
    return <BetaTimelineItemRow key={item.record.event_id} item={item} client={client}
      deviceId={deviceId} revision={revision} now={now} dateMode={mode} recordsActive={recordsActive}
      selection={selection} citationMode={citationMode} citationSourceLabel={citationLabel}
      onReply={source => appendCitation(replyCitation(source))} onAnnotate={requestAnnotation}
      onHandoff={client.handoffs ? setHandoffEntry : undefined}
      author={item.kind === 'capture' ? membership.author(item.record) : undefined}
      delivery={item.kind === 'capture' ? delivery.button(item.record) : undefined}
      authenticated={membership.verified.has(item.record.event_id)}
      viewerSubject={session?.active.login?.subject ?? membership.directory?.subject ?? undefined}
      onMember={client.members ? subject => navigation ? navigation.openMember(subject) : showMember(subject) : undefined}
      onOpenIdentity={client.members ? subject => navigation ? navigation.openMember(subject) : showMember(subject) : undefined}
      distinguishMembers={distinguishMembers}
      deviceLabel={deviceNames.label} onOpenReference={openMessageReference} rangeExport={rangeExportActions}
      exportMode={timelineMode === 'select-export'}
      located={located}
      journal
      onCorrect={client.recordOrganization?record=>setCorrectionTarget(record):undefined}
      sourceLabel={messageReferenceSourceLabel} onInspectSummary={record=>{setReviewTarget(record);setReviewsOpen(true);}}
      onOpenSource={sourceReader||correctionSourceReader?source=>setSummarySource({profileId,source}):undefined} />;
  }
  const locatedTimelineItem=messageLocation?.state.kind==='found'?messageLocation.item:null;
  const timelineItems=page?[...page.items]:[];
  if(locatedTimelineItem&&!timelineItems.some(item=>item.record.event_id===locatedTimelineItem.record.event_id&&item.kind===locatedTimelineItem.kind)){
    timelineItems.push(locatedTimelineItem);
  }
  timelineItems.sort((left,right)=>right.record.local_seq-left.record.local_seq);
  const delivery = useEventDelivery(client, profileId, deviceId, status.runtime_id ?? '', timelineItems, recordsActive);
  const timelineRevision=page?.highwater??(messageLocation?.state.kind==='found'?messageLocation.state.highwater??0:0);
  const messageLocationBoundary=messageLocation?<BetaMessageLocationBoundary
    state={messageLocation.state}
    onCancel={messageLocation.state.kind==='loading'?cancelMessageLocation:undefined}
    onRetry={()=>{void openMessageReference(messageLocation.reference);}}
    onLoadOlderAndRetry={messageLocation.state.kind==='not-found'&&messageLocation.state.limitReached&&page!==null&&page.next_before!==null&&!loading
      ?()=>{void loadOlderAndRetryMessageReference(messageLocation.reference);}:undefined}
    onReturnToReadingPosition={()=>closeMessageLocation('reading')}
    onReturnToLatest={()=>closeMessageLocation('latest')}
  />:null;
  return <DeviceAliases.Provider value={deviceAliases}><div ref={dropRoot} data-beta-workspace className="beta-now-app relative"
    onDragOver={event=>{if(workspaceActive&&Array.from(event.dataTransfer.types).includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=client.originals?'copy':'none';}}}
    onDrop={event=>{
      const files=clipboardImageFiles(event.dataTransfer);if(!files.length)return;
      event.preventDefault();event.stopPropagation();
      if(!workspaceActive)return;
      if(!client.originals){setError('当前服务尚不支持附件原件');return;}
      void controller.addFiles(profileId,files).catch(failure=>{if(alive.current)setError(errorMessage(failure));});
    }}>
    {nativeDropOver&&<div className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-brand-accent bg-page/90 text-sm font-medium text-brand-accent dark:bg-page-dark/90" role="status">松开以挂载附件 · 不会自动发送</div>}
    <BetaNowHeader profileName={profileName} now={now}
      onMembers={client.members ? () => showMember('', '提到我') : undefined}
      onOpenRecords={()=>openDrawer('records')} onOpenSearch={openSearch} onOpenTimer={openTimer}
      onProfile={independent ? undefined : onOpenProfileDialog} onSync={onOpenSync} onSettings={onOpenSettings}
      showDestinations={!desktopShell && !independent}/>
    {timerExpanded && focus && <BetaNowTimerDock controller={focus} onCollapse={()=>setTimerExpanded(false)}
      onRequestFeedback={blockId=>{
        // The feedback form opens on the card itself. Routing through the
        // record drawer used to hide the form behind the drawer and move the
        // user away from the log they were reading.
        if(blockId){setFocusFeedbackRequest(current=>({blockId,attempt:(current?.attempt??0)+1}));}
        setTimerExpanded(false);
      }}/>}
    {focus && <BetaNowTimerFeedback controller={focus} client={client} profileId={profileId}
      request={focusFeedbackRequest??undefined} onCommitted={()=>setRevision(value=>value+1)}/>}
    {timerStripPosition === 'top' && !timerExpanded && timerStrip}
    {(query || tagFilter) && !nowDrawer && <div className="beta-now-filter" role="group" aria-label="当前记录筛选">
      <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={openSearch}>
        {query && `搜索：${query}`}{query && tagFilter && ' · '}{tagFilter && `标签：${tagFilter}`}
      </button>
      <button type="button" className="beta-now-ghost inline-flex shrink-0 items-center gap-1" aria-label="清除记录筛选" onClick={clearAllFilters}>
        <X size={14} aria-hidden="true"/>清除
      </button>
    </div>}
    <div ref={scroll} className="beta-now-scroll" aria-label="记录历史" aria-busy={loading}
      onScroll={event=>{if(!recordsActive)return;const element=event.currentTarget;readingTop.current=element.scrollTop;followTail.current=element.scrollHeight-element.clientHeight-element.scrollTop<64;}}>
      <MainOverlayBridge profileId={profileId} observeOnly={independent} onCommitted={() => {
        setRevision(value => value + 1);
        void focus?.refresh();
      }}/>
      {messageLocation?.state.kind==='profile-mismatch'&&messageLocationBoundary}
      {historyError && <div className="flex flex-wrap items-center gap-2 px-2 py-2 text-sm">
        <p role="alert" className="min-w-0 break-words text-destructive">{historyError}</p>
        {page && <span className="text-xs text-secondary">仅保留上次读回的结果</span>}
        {!periodBudgetExceeded && <Button variant="outline" size="sm" disabled={loading}
          onClick={() => setRevision(value => value + 1)}>重试读取记录</Button>}
      </div>}
      {loading && !page && <p role="status" className="py-4 text-center text-sm text-muted">正在读取…</p>}
      {error && <p role="alert" className="px-2 py-2 text-sm text-destructive">{error}</p>}
      {periodBudgetExceeded&&periodViewActive&&<div className="flex flex-wrap items-center gap-2 px-2 pb-2 text-xs text-muted">
        {activePeriod==='month'&&<Button size="sm" variant="outline" onClick={()=>setTimelinePeriod('week')}>缩小到周范围</Button>}
        {activePeriod==='week'&&<Button size="sm" variant="outline" onClick={()=>setTimelinePeriod('day')}>缩小到日范围</Button>}
        <Button size="sm" variant="outline" onClick={()=>setTimelinePeriod('all')}>返回全部历史</Button>
      </div>}
      {messageLocation&&messageLocation.state.kind!=='profile-mismatch'&&messageLocationBoundary}
      <div ref={historyContent} className="beta-now-history" data-testid="beta-now-timeline">
        <div className="beta-now-date">{formatJournalDate(now)}</div>
        {page?.next_before !== null && page && <div className="text-center"><Button variant="ghost" disabled={loading} onClick={() => void older()}>加载更早记录</Button></div>}
        {!historyError && !loading && page?.items.length === 0 && <p className="py-8 text-center text-sm text-muted">{periodViewActive?(query||tagFilter?'此时间范围没有匹配记录':'此时间范围没有记录'):(query||tagFilter?'没有匹配记录':'还没有记录')}</p>}
        {periodViewActive&&!!tagFilter&&<p className="pb-3 text-center text-[11px] text-muted">标签仅筛选记录；时间块与回顾仍按时间范围显示</p>}
        {timelineItems.reverse().map(item=>
          renderTimelineItem(item,timelineRevision,locatedTimelineItem?.record.event_id===item.record.event_id&&locatedTimelineItem.kind===item.kind)
        )}
      </div>
    </div>
    {timerStripPosition === 'bottom' && !timerExpanded && timerStrip}
    {quickStart && focus && !nowDrawer && <BetaNowQuickStart controller={focus}
      onClose={()=>setQuickStart(false)} onDetails={()=>{setQuickStart(false);openTimer();}}/>}
    <div className="beta-now-drawer-backdrop" hidden={!nowDrawer} aria-hidden={!nowDrawer}
      onClick={closeDrawer} role="presentation">
      <aside className="beta-now-drawer" role="dialog" aria-modal="true" aria-label={nowDrawer==='timer'?'时间块':'记录选项'}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event.nativeEvent)
            || !(event.target instanceof Element) || event.target.closest('[role="dialog"]') !== event.currentTarget) return;
          event.preventDefault();
          event.stopPropagation();
          closeDrawer();
        }}
        onClick={event=>event.stopPropagation()}>
        <div className="beta-now-drawer-head">
          <b>{nowDrawer==='timer'?'时间块':'记录选项'}</b>
          <div className="flex min-w-0 items-center gap-2">{profileControl}</div>
          <button ref={drawerClose} type="button" className="beta-now-ghost" onClick={closeDrawer}>关闭</button>
        </div>
        <div className="beta-now-drawer-body">
          {nowDrawer==='records' && <>
            <section className="beta-now-drawer-section">
              <h3>视图模式</h3>
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="视图模式">
                <Button type="button" size="sm" variant={homeMode==='workbench'?'secondary':'ghost'} aria-pressed={homeMode==='workbench'} onClick={()=>selectHomeMode('workbench')}>工作台</Button>
                <Button type="button" size="sm" variant={homeMode==='activity'?'secondary':'ghost'} aria-pressed={homeMode==='activity'} onClick={()=>selectHomeMode('activity')}>活动流</Button>
                <Button type="button" size="sm" variant={homeMode==='focus'?'secondary':'ghost'} aria-pressed={homeMode==='focus'} onClick={()=>selectHomeMode('focus')}>专注</Button>
              </div>
            </section>
            <section className="beta-now-drawer-section">
              <h3>检索与范围</h3>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={()=>searchInputRef.current?.focus()}>检索记录</Button>
                <form className="flex min-w-0 flex-1 basis-full gap-2 sm:basis-0" onSubmit={event => { event.preventDefault(); setQuery(search); }}>
                  <Input ref={searchInputRef} aria-label="搜索记录" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索文字" />
                  <Button variant="outline" type="submit">搜索</Button>
                </form>
                <Button size="sm" variant="ghost" onClick={()=>setRevision(value=>value+1)}>刷新记录</Button>
                {!independent && <Button size="sm" variant="ghost" onClick={()=>{setReviewTarget(null);setReviewsOpen(true);}}>回顾</Button>}
                {(query||tagFilter)&&<Button size="sm" variant="ghost" onClick={clearAllFilters}>清除筛选</Button>}
                <FieldSelect label="日期显示" value={mode} onValueChange={next => {
                  const value = next as EventDateDisplayMode;
                  try { setBetaDateDisplayMode(value); } catch { setError('日期偏好暂时无法保存'); }
                }} options={[{value:'compact',label:'简略日期'},{value:'full',label:'完整日期'},{value:'weekday',label:'星期日期'}]}/>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <BetaRecordTagFilter value={tagSearch} activeTag={tagFilter} onValueChange={setTagSearch}
                  onApply={tag=>{applyTagFilter(tag);}} onClear={clearTagFilter} />
              </div>
              {periodAvailable&&<div className="mt-3 flex flex-wrap items-center gap-2">
                <div role="group" aria-label="浏览周期" className="flex items-center gap-1">
                  <Button type="button" size="sm" variant={activePeriod==='all'?'secondary':'ghost'} aria-pressed={activePeriod==='all'} className="focus-visible:ring-1" onClick={()=>setTimelinePeriod('all')}>全部</Button>
                  <Button type="button" size="sm" variant={activePeriod==='day'?'secondary':'ghost'} aria-pressed={activePeriod==='day'} className="focus-visible:ring-1" onClick={()=>setTimelinePeriod('day')}>日</Button>
                  <Button type="button" size="sm" variant={activePeriod==='week'?'secondary':'ghost'} aria-pressed={activePeriod==='week'} className="focus-visible:ring-1" onClick={()=>setTimelinePeriod('week')}>周</Button>
                  <Button type="button" size="sm" variant={activePeriod==='month'?'secondary':'ghost'} aria-pressed={activePeriod==='month'} className="focus-visible:ring-1" onClick={()=>setTimelinePeriod('month')}>月</Button>
                </div>
                {periodViewActive&&<>
                  <Button type="button" size="sm" variant="ghost" aria-label="上一个周期" onClick={()=>setPeriodAnchor(anchor=>shiftBetaPeriodAnchor(anchor,periodType,-1))}><span aria-hidden="true">‹</span></Button>
                  <Button type="button" size="sm" variant="ghost" aria-label="下一个周期" onClick={()=>setPeriodAnchor(anchor=>shiftBetaPeriodAnchor(anchor,periodType,1))}><span aria-hidden="true">›</span></Button>
                  <span aria-live="polite" className="text-xs text-secondary">{formatBetaPeriodWindow(periodWindow,periodType)}</span>
                </>}
              </div>}
              {periodViewActive&&<p className="mt-2 text-[11px] text-muted">时间块按生效时间归入范围，列表日期仍显示其记录时间。</p>}
              {!periodViewActive&&!typedTimelineAvailable&&<p className="mt-2 text-[11px] text-muted">此连接仅提供兼容记录历史，尚未提供完整时间线</p>}
              {periodUnavailable&&<p role="status" className="mt-2 text-[11px] text-muted">{client.serviceScope==='tauri-native-beta-v1'?'此本机 Beta 版本尚不支持日／周／月范围浏览；现有历史仍可阅读。更新应用后可用。':'当前 Beta 服务尚不支持日／周／月范围浏览；现有历史仍可阅读。请更新服务后重试。'}</p>}
            </section>
            <section className="beta-now-drawer-section">
              <h3>导出</h3>
              {rangeExportOwner
                ? <BetaUserRangeExportControls owner={rangeExportOwner} state={rangeExportSnapshot}
                  mode={timelineMode} onModeChange={setTimelineMode} profileNameFor={profileNameFor} />
                : <p className="text-xs text-muted">此连接尚未提供范围导出。</p>}
            </section>
            {tools && <section className="beta-now-drawer-section">
              <h3>工作区</h3>
              <div className="flex flex-wrap items-center gap-2">{tools}</div>
            </section>}
          </>}
          <section hidden={nowDrawer!=='timer'} aria-label="时间块面板">
            {focus
              ? <BetaFocusTimer controller={focus} client={client} profileId={profileId} visible={visible} shortcutActive
                onCommitted={()=>setRevision(value=>value+1)} onOpenSync={independent ? undefined : onOpenSync}
                handoffTarget={visible && nowDrawer==='timer' && deadlineLocation?.profileId===profileId?deadlineLocation:undefined}
                onHandoffReady={(id,hint,attempt)=>{
                  const region=dropRoot.current?.querySelector<HTMLElement>('section[aria-label="时间块"]');
                  region?.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
                  onDeadlineLocated(id,hint,attempt);
                }}/>
              : <p className="text-sm text-muted">此连接尚未提供时间块。</p>}
          </section>
        </div>
      </aside>
    </div>
    <BetaRecordCorrectionDialog open={!!correctionTarget} target={correctionTarget} profileId={profileId} client={client}
      highwater={page?.highwater} now={now} dateMode={mode} owner={correctionOwner} ownerError={correctionOwnerError} onOpenChange={open=>{if(!open)setCorrectionTarget(null);}}
      onChanged={()=>{if(alive.current)setRevision(value=>value+1);}} />
    <BetaSummaryTasksPanel open={reviewsOpen} onOpenChange={setReviewsOpen} client={client} deviceId={deviceId} profileId={profileId} target={reviewTarget} revision={page?.highwater??0} now={now} dateMode={mode} onConfigure={onConfigureSummary} onChanged={()=>{if(alive.current)setRevision(value=>value+1);}} onOpenSource={sourceReader||correctionSourceReader?source=>setSummarySource({profileId,source}):undefined} intentJournal={intentJournal} onOwner={owner=>{summaryOwner.current=owner;}}/>
    <BetaSummarySourceDialog profileId={profileId} sourceProfileId={summarySource?.profileId??null} source={summarySource?.source??null} reader={sourceReader} correctionReader={correctionSourceReader} onClose={()=>setSummarySource(null)} now={now} dateMode={mode}/>
    {annotation && <BetaCitationAnnotation target={annotation} onClose={() => { setAnnotation(null);
      requestAnimationFrame(() => { if (alive.current) editorRef.current?.focus({preventScroll:true}); }); }}
      onInsert={(range, comment) => appendCitation(citationFromSource(annotation.source, ...range, comment))} />}
    {delivery.selected && recordsActive && <DeliveryDetails {...delivery} record={delivery.selected} deviceLabel={deviceNames.label} openSync={onOpenSync}/>}
    {memberPanel !== null && visible && client.members && <BetaMembers profile={profileId} profileName={profileName} initialTab={memberTab}
      showMentions={memberTab === '提到我'}
      api={client.members} device={deviceId} directory={membership.directory} error={membership.error}
      selected={memberPanel || undefined} deviceLabel={deviceNames.label} onClose={() => setMemberPanel(null)}
      onDismissFocus={memberTab === '提到我' ? () => {
        const editor = editorRef.current;
        const element = editor?.element;
        if (!alive.current || !editor || !element?.isConnected || document.hidden || element.closest('[hidden], [inert]')) return;
        const active = element.ownerDocument.activeElement;
        if (active && active !== element.ownerDocument.body && !active.closest('.beta-now-menu')) return;
        editor.focus({ preventScroll: true });
      } : undefined}
      busyDraft={identitySwitchBlocked}
      onRefresh={() => { membership.refresh(); setRevision(value => value + 1); }}
      onLocate={eventId => { setMemberPanel(null); void openMessageReference({ profileId, eventId }); }}/>}
    {handoffEntry && visible && <BetaHandoffPanel client={client} profile={profileId} entry={handoffEntry}
      onClose={() => setHandoffEntry(null)} onLocate={eventId => { void openMessageReference({ profileId, eventId }); }}/>}
    {dictating && visible && <BetaDictation ref={dictationRef} key={profileId} profileName={profileName}
      onPreview={text => editorRef.current?.previewDictation(text)}
      onClose={() => setDictating(false)} onInsert={text => {
        if (!alive.current || !editorRef.current?.insertAtCaret(text)) throw new Error('草稿暂不可编辑');
        requestAnimationFrame(() => { if (alive.current) editorRef.current?.focus({ preventScroll: true }); });
      }}/>}
    <BetaComposerRow
      variant="journal"
      editor={<BetaCitationEditor ref={editorRef} value={draft?.text ?? ''} sendMode={inputSendMode}
        onEditPosition={(text, offset) => {
          if (!client.members || inserting.current || dictating) return;
          setTrigger(activeTrigger(text, offset));
        }}
        onSubmit={submitAndRestoreComposerFocus} sourceLabel={citationLabel}
        onResumeWriting={() => {
          const history = scroll.current;
          if (!history || !recordsActive || messageLocation || periodViewActive || query || tagFilter || timelineMode === 'select-export') return;
          followTail.current = true;
          history.scrollTop = history.scrollHeight;
          readingTop.current = history.scrollTop;
        }}
        onEscape={() => { if (messageLocation) closeMessageLocation('reading'); }}
        onChange={next => { try {
        const cancelledPreparingPreSend=applyingClipboard.current ? null : preparingPreSendCurrent;
        if(cancelledPreparingPreSend){
          if(completingPreSend.current===cancelledPreparingPreSend)completingPreSend.current=null;
          if(clipboardPreSendFlight.current?.flight===cancelledPreparingPreSend.clipboardAttempt)clipboardPreSendFlight.current=null;
          setPreparingPreSend(null);
        }
        const cancelledPreSend = controller.setDraft(profileId, next, inserting.current);
        const notice = '上一条预发送已取消；原文与附件已恢复到当前草稿，尚未提交。';
        setMessageDraftNotice(cancelledPreSend?notice:cancelledPreparingPreSend?'预发送已取消：当前输入未发送；可以继续编辑当前草稿。':'');
      } catch { setError('草稿暂存失败，输入未确认。请保留窗口并重试。'); return false; } }}
      onPaste={event => {
        const files = clipboardImageFiles(event.clipboardData);
        if (independent) return;
        if (!files.length) {if(isTauri()){event.preventDefault();captureEditorSelection();void pasteClipboard(readBetaClipboard);}return;}
        event.preventDefault();
        if (clipboardFlight.current) { setError('正在读取剪贴板，请稍候再试'); return; }
        captureEditorSelection();
        const text = event.clipboardData.getData('text/plain');
        void pasteClipboard(async () => ({ files, text }));
      }}
      />}
      hasContent={hasDraftContent || !!preparingPreSendCurrent || !!pending.length}
      tags={<BetaCaptureTagsEditor tags={draft?.tags?.filter(tag => !reservedTag(tag)) ?? []} onChange={tags=>controller.setTags(profileId,tags)}/>}
      showTags={!!draft?.tags?.some(tag => !reservedTag(tag))}
      voiceControl={client.originals ? <BetaAudioRecorder controller={audioRecorder} profileId={profileId} profileName={profileName}
        profileNameFor={profileNameFor} onAddFile={addRecordedFile} onInsertTranscript={insertComposerText}
        onReturnToProfile={onReturnToProfile} showRecordControl={false}/> : false}
      sendLabel={preparingPreSendCurrent ? '预发送已排队' : clipboardBusy ? '预发送' : '发送'}
      onPasteClick={command => {
        captureEditorSelection();
        const selection = pasteSelection.current;
        const draftText = controller.snapshot().drafts[profileId]?.text ?? '';
        const caretAtEnd = !!selection && selection.start === selection.end && selection.end === draftText.length;
        void pasteClipboard(command === 'plain' ? readBetaClipboard : async () => ({
          files: [], text: formatClipboardBlock(command, await readBetaMessageClipboard(), {
            previousChar: selection ? draftText[selection.start - 1] : undefined,
            caretAtEnd, spacing: getBetaPasteBlockSpacing(),
          }),
        }), selection);
      }}
      pasteFeedback={pasteFeedback} pasteFeedbackLabel={pasteFeedbackLabel}
      onSend={submitAndRestoreComposerFocus}
      onAttachmentClick={client.originals ? () => {void chooseFiles();} : undefined}
      onAlbumClick={client.originals && isTauri() ? () => { void pickNativeImages().then(files => { if (files.length) return controller.addFiles(profileId, files); }).catch(failure => setError(errorMessage(failure))); } : undefined}
      onImages={client.originals ? images => { void controller.addFiles(profileId, images).catch(dropError); } : undefined}
      dictating={dictating}
      audioController={audioRecorder}
      onStartAudio={!client.originals ? undefined : () => {
        const phase = audioRecorder.snapshot().phase;
        if (phase === 'recording') { void audioRecorder.stop().catch(failure => setError(errorMessage(failure))); return; }
        if (phase === 'idle' || phase === 'failed') {
          void audioRecorder.start(profileId).catch(failure => setError(errorMessage(failure)));
        }
      }}
      onCaptureEditorSelection={captureEditorSelection}
      onDictate={toggleDictation}
      sendDisabled={((!draft?.text.trim() && !draft?.files?.length) && !canQueueClipboardPreSend) || busy || (clipboardBusy&&!canQueueClipboardPreSend) || !!preparingPreSendCurrent || !!drafts.persistenceError}
      beforeControls={<>
      {trigger && visible && !dictating && <BetaReferencePicker profile={profileId} device={deviceId} client={client}
        directory={membership.directory} editor={editorRef.current?.element ?? null} error={membership.error}
        trigger={trigger} onDismiss={() => setTrigger(null)} onManage={() => navigation ? navigation.openMember(membership.directory?.subject ?? undefined) : showMember()}
        onPick={(ref, label) => {
          const editor = editorRef.current;
          const end = trigger.start + trigger.query.length + 1;
          if (!editor || draft?.text.slice(trigger.start, end) !== trigger.prefix + trigger.query) {
            setTrigger(null);
            return;
          }
          inserting.current = ref;
          try {
            editor.focus({ preventScroll: true });
            editor.setSelectionRange(trigger.start, end);
            if (!editor.insertText(label + ' ')) setError('未能插入引用，请检查草稿后重试。');
          } finally {
            inserting.current = undefined;
            setTrigger(null);
          }
        }}/>}
      {!trigger && draft && readReferences(draft.text, draft.tags ?? []).length > 0 && <div className="flex flex-wrap items-center gap-2 pb-1 text-xs text-secondary">
        <span>本档案内可见</span>
        {readReferences(draft.text, draft.tags ?? []).map(ref => <span key={ref.start} className="inline-flex max-w-full items-center rounded-md bg-surface">
          <button type="button" className="break-all px-2 py-1 text-brand-accent"
            onClick={() => { if (ref.kind === 'member') showMember(ref.target); else void openMessageReference({ profileId, eventId: ref.target }); }}>
            {draft.text.slice(ref.start, ref.start + ref.length)} · {ref.target.slice(0, 8)}</button>
          <Button type="button" variant="ghost" size="icon" aria-label="保留文字，取消引用" onClick={() => controller.detachReference(profileId, ref)}><X size={14}/></Button>
        </span>)}
      </div>}
       {shareHandoffs&&(shareQueue.handoffs.length>0||shareQueue.loading||shareQueue.error)&&<BetaShareHandoffInbox
         client={shareHandoffs} queue={{...shareQueue,refresh:refreshShareHandoffs}} controller={controller} profileId={profileId} profileName={profileName} profileNameFor={profileNameFor} onSwitchProfile={onReturnToProfile}/>
       }
      <input ref={fileInput} type="file" multiple hidden aria-label="选择原件" onChange={event => {
        const selected = Array.from(event.target.files ?? []); event.target.value = '';
        const target = reselectTarget.current; reselectTarget.current = null;
        if (!selected.length) return;
        const operation = target ? controller.reselectFile(profileId, target, selected[0]) : controller.addFiles(profileId, selected);
        void operation.catch(failure => { if (alive.current) setError(errorMessage(failure)); });
      }} />
      <BetaMessageReferenceDraft value={draft?.text??''} onOpen={reference=>{void openMessageReference(reference);}} onRemove={removeDraftReference} sourceLabel={messageReferenceSourceLabel}/>
      {preparingPreSendCurrent&&<div role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-border-card px-3 py-2 text-xs text-secondary">
        <span className="min-w-0 flex-1">预发送已排队；等待{preparingPreSendCurrent.clipboardAttempt?'剪贴板读取和附件校验':'附件本机校验'}完成。继续输入会取消这次预发送，当前内容尚未进入发送。</span>
        <Button type="button" size="sm" variant="outline" onClick={() => {if(completingPreSend.current===preparingPreSendCurrent)completingPreSend.current=null;if(clipboardPreSendFlight.current?.flight===preparingPreSendCurrent.clipboardAttempt)clipboardPreSendFlight.current=null;setPreparingPreSend(null);setMessageDraftNotice('预发送已取消；当前输入和附件保留，尚未发送。');}}>取消预发送</Button>
      </div>}
      {messageDraftNotice&&<p role="status" className="mb-2 text-xs text-secondary">{messageDraftNotice}</p>}
      {!!draft?.files?.length && <div className="mb-2 flex max-h-[26dvh] flex-col gap-2 overflow-y-auto overscroll-contain [&>*]:shrink-0" aria-label="原件队列">
        {draft.files.length>1&&<p role="status" className="text-[11px] text-secondary">附件 {draft.files.filter(file=>file.state==='verified').length}/{draft.files.length} 件已校验；任何附件未就绪时，记录都不会提交。</p>}
        {draft.files.map(file => <BetaDraftAttachment key={file.id}
          className="flex items-center gap-2 rounded-2xl border border-border-card bg-card px-3 py-2 shadow-sm"
          identity={JSON.stringify([deviceId,profileId,file.id,file.original?.sha256])} sourceScope={client}
          visible={workspaceActive} ready={!!file.original} fileName={file.file_name} mediaType={file.media_type}
          byteLength={file.byte_length} load={() => controller.previewSource(profileId, file.id)}>
          <div className="min-w-0 flex-1">
            <p data-beta-attachment-name className="truncate text-xs font-medium text-stone-700 dark:text-stone-100">{file.file_name}</p>
            <p className="text-[10px] text-stone-500 dark:text-[#A8A29E]">{formatBytes(file.byte_length)} · {file.state === 'verified' ? '附件已校验就绪 · 记录尚未提交' : file.state === 'preparing' ? '正在复制并校验本机源…' : file.state === 'uploading' ? `正在暂存 ${formatBytes(file.next_offset)}` : file.state === 'source_missing' ? '本机源缺失，请重选' : '暂存未完成'}</p>
            {file.message && <p role={file.state==='preparing'||file.state==='uploading'?'status':'alert'} className={file.state==='preparing'||file.state==='uploading'?'text-xs text-secondary':'text-xs text-destructive'}>{file.state==='preparing'||file.state==='uploading'?file.message:'当前步骤未完成，可重试或重新选择原件。'}</p>}
            <BetaAttachmentProgress name={file.file_name} progress={drafts.fileProgress[file.id]} now={attachmentNow} active={workspaceActive&&(file.state==='preparing'||file.state==='uploading')}/>
          </div>
          {(file.state === 'failed' || file.state === 'source_missing') && <>
            {(file.original||controller.hasRetainedFileSource(profileId,file.id)) && <Button size="sm" variant="ghost" onClick={() => {
              void controller.resumeFile(profileId, file.id).catch(failure => { if (alive.current) setError(errorMessage(failure)); });
            }}>重试上传</Button>}
            <Button size="sm" variant="ghost" onClick={() => {void chooseFiles(file.id);}}>重新选择</Button>
          </>}
          <Tooltip content={pending.some(item=>item.files?.some(selected=>selected.id===file.id))?'仅从下一份草稿移除；已提交的固定整组不受影响':file.state==='preparing'||file.state==='uploading'?'取消准备并移除附件（当前步骤完成后停止）':'移除附件'}><Button type="button" size="icon" variant="ghost" className="h-9 w-9 shrink-0 rounded-full text-muted [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
            aria-label={`移除原件：${file.file_name}`}  onClick={() => { try { setUndoFile({ name: file.file_name, restore: controller.removeFileWithUndo(profileId, file.id) }); } catch (failure) { setError(errorMessage(failure)); } }}><X size={14} /></Button></Tooltip>
        </BetaDraftAttachment>)}
      </div>}
      {undoFile && <div role="status" className="flex items-center gap-2 text-xs"><span>已移除 {undoFile.name}</span>
        <Button size="sm" variant="ghost" onClick={() => { const restore = undoFile.restore; setUndoFile(null);
          void restore().catch(() => { if (alive.current) setError('无法自动恢复，请重新选择该附件。'); }); }}>撤销移除</Button></div>}
      {drafts.persistenceError && <p role="alert" className="mb-2 text-xs text-destructive">{drafts.persistenceError}</p>}
      {drafts.persistenceState==='failed'&&<Button variant="outline" size="sm" className="mb-2" onClick={()=>{void controller.flush().catch(failure=>setError(errorMessage(failure)));}}>重试记录草稿暂存</Button>}
      {pending.map(item => <div key={item.command.command_id} className="mb-2 flex items-start gap-2 text-xs text-secondary">
        <div className="min-w-0 flex-1"><p role={item.state==='pending'?'status':'alert'}>{pendingCaptureMessage(item)}</p>{item.state === 'pending' && <p className="truncate">{item.command.text}</p>}
        {item.files?.length ? <div className="mt-1 space-y-1" role="group" aria-label="待发送附件进度">{item.files.map(file=><div key={file.id} className="min-w-0">
          <p className="truncate text-[10px]">{file.file_name} · {file.state==='verified'?'附件已暂存，等待事件提交':file.state==='preparing'?'正在准备本机副本':file.state==='uploading'?`正在暂存 ${formatBytes(file.next_offset)} / ${formatBytes(file.byte_length)}`:file.state==='source_missing'?'本机源缺失':'暂存未完成，可重试'}</p>
          <BetaAttachmentProgress name={file.file_name} progress={drafts.fileProgress[file.id]} now={attachmentNow} active={workspaceActive&&(file.state==='preparing'||file.state==='uploading')}/>
        </div>)}</div> : !!item.command.originals?.length && <p className="truncate">{item.command.originals.map(file => file.file_name).join('、')}</p>}
        <p className="text-[10px] text-muted">{item.capture_attempted === false
          ? '尚未提交；继续输入会取消这次预发送，并把原文和附件恢复到当前草稿。'
          : '已进入发送或回执查证；继续输入会形成下一条草稿，不会改写原命令。'}</p></div>
        {item.capture_attempted === false && (item.state === 'pending' || item.state === 'failed') && <Button size="sm" variant="ghost"
          onClick={() => { try { controller.setDraft(profileId,controller.snapshot().drafts[profileId]?.text ?? ''); editorRef.current?.focus(); }
            catch { setError('未能恢复未提交的草稿，请查证当前状态。'); } }}>取消预发送并重新编辑</Button>}
        {item.state !== 'pending' && <Button variant="outline" size="sm" onClick={() => void submit(item.command.command_id)}>查证并重试</Button>}
      </div>)}
      </>}
      inputStatus={journalIdleHint
        ? null
        : <><BetaCaptureStatus state={captureStatus} confirmedAt={latestConfirmation?.confirmed_at_ms} message={preparingPreSendCurrent?.clipboardAttempt?'预发送排队 · 剪贴板读取中':clipboardBusy?'剪贴板读取中 · 可预发送':drafts.persistenceState==='pending'?'正在暂存记录草稿…':drafts.persistenceState==='failed'?'暂存失败，请保留窗口并重试':preparingPreSendCurrent?'预发送排队中；附件校验完成后提交，继续输入会取消':pending.some(item=>item.state==='pending'&&item.capture_attempted===false)?'上一条尚未提交；继续输入会取消预发送并恢复原文与附件':pending.some(item=>item.state==='pending')?'上一条已进入发送和回执确认；当前输入属于下一条记录':pending.length?'上一条提交仍待查证；当前输入不会改写原命令':currentCommitted ? '本机已保存' : hasDraftContent?'记录草稿已暂存 · 尚未提交':`${inputSendShortcutLabel(inputSendMode)} · 支持粘贴图片`}/>{latestConfirmation && <BetaDeliveryFeedback key={latestConfirmation.receipt.command_id} receipt={latestConfirmation.receipt}/>}</>}
    />
  </div></DeviceAliases.Provider>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatJournalDate(ms: number): string {
  const date = new Date(ms);
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 · ${weekdays[date.getDay()]}`;
}
