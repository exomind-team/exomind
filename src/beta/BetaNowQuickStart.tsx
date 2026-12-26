import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Play, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { isComposingKey, runActionOnPrimaryModifierEnter } from '@/ui/app/components/dialog-submit-shortcuts';
import { errorMessage } from './drafts';
import { timeblockControlsBlocked, type BetaTimeblockController } from './timeblocks-controller';

/** In-place quick start. Opening it must leave the user able to act at once:
 * the name field takes focus, and Ctrl/Cmd+Enter starts the block the same way
 * the confirm button does. Both are one gesture from "opened" to "running",
 * which is the whole point of a quick start. */
export function BetaNowQuickStart({ controller, onClose, onDetails }: {
  controller: BetaTimeblockController;
  onClose: () => void;
  onDetails: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const blocked = timeblockControlsBlocked(state) || !!state.remote?.active;
  const { draft } = state;
  const nameInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  // Focus on mount so the panel opens ready to type. `preventScroll` keeps the
  // page from jumping when the panel sits below a long timeline.
  useEffect(() => { nameInput.current?.focus({ preventScroll: true }); }, []);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const current = controller.snapshot();
    if (busy || timeblockControlsBlocked(current) || current.remote?.active) return;
    if (!current.draft.name.trim()) { setError('请填写时间块名称'); return; }
    setBusy(true);
    setError('');
    try {
      const receipt = await controller.start();
      if (!receipt) setError('启动结果尚未确认，请在时间块详情中查证。');
      else if (!controller.snapshot().draft.name) onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  // Details, quick start and retries must use the same revision. Incomplete
  // numeric input stays in the field until it is a usable duration.
  function edit(patch: Partial<Pick<typeof draft, 'name' | 'minutes' | 'mode'>>) {
    try { controller.setStartDraft(patch); setError(''); }
    catch (failure) { setError(errorMessage(failure)); }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Enter' || isComposingKey(event.nativeEvent)) return;
    if (event.target instanceof HTMLInputElement) {
      runActionOnPrimaryModifierEnter(event, () => {
        if (!blocked && !busy) form.current?.requestSubmit();
      });
      // Browser implicit submit must not turn an ordinary Enter into Start.
      event.preventDefault();
    }
  }

  return <form ref={form} role="group" aria-label="快速启动时间块" onSubmit={start} onKeyDown={onKeyDown}
    className="mx-3 mb-2 grid shrink-0 gap-2 rounded-xl border border-border-page bg-card p-3">
    <div className="flex items-center justify-between gap-2">
      <strong className="text-sm">快速启动时间块</strong>
      <Button type="button" variant="ghost" size="icon" aria-label="关闭快速启动" onClick={onClose}><X size={16}/></Button>
    </div>
    <Input ref={nameInput} name="name" aria-label="时间块名称" placeholder="时间块名称" value={draft.name}
      onChange={event => edit({ name: event.target.value })} required maxLength={200} />
    <div role="group" aria-label="计时模式" className="grid grid-cols-2 gap-1 rounded-lg bg-secondary/40 p-1">
      {([['countdown', '固定时长'], ['countup', '正计时']] as const).map(([mode, label]) =>
        <Button key={mode} type="button" size="sm" className="min-h-10" aria-pressed={draft.mode === mode}
          variant={draft.mode === mode ? 'default' : 'ghost'} onClick={() => { if (mode !== draft.mode) edit({ mode }); }}>{label}</Button>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {draft.mode === 'countdown' && <label className="flex items-center gap-1 text-xs text-secondary">
        <Input name="minutes" type="number" aria-label="倒计时分钟" min={1} max={720} step={1} required defaultValue={draft.minutes}
          onChange={event => { if (event.target.validity.valid) edit({ minutes: event.target.valueAsNumber }); }} className="w-20" /> 分钟
        <span>· {draft.endMode === 'soft' ? '到点继续' : '到点结束'}</span>
      </label>}
      <Button type="button" size="sm" variant="ghost" onClick={onDetails}>时间块详情</Button>
      <Button size="sm" className="ml-auto min-h-10" disabled={blocked || busy}><Play size={14} aria-hidden="true"/>{busy ? '正在确认…' : '开始计时'}</Button>
    </div>
    {(error || state.error || state.cacheError) && <p role="alert" className="text-xs text-destructive">{error || state.error || state.cacheError}</p>}
    {blocked && !error && !state.error && !state.cacheError && <p role="status" className="text-xs text-secondary">暂不能启动，请在时间块详情中核对当前状态。</p>}
    <p className="hidden text-[11px] text-muted [@media(pointer:fine)]:block">Ctrl/Cmd+Enter 开始</p>
  </form>;
}
