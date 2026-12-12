import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, ChevronDown, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FieldSelect } from '@/components/ui/field-select';
import { Input } from '@/components/ui/input';
import { isComposingKey } from '@/ui/app/components/dialog-submit-shortcuts';
import {
  BUILTIN_RULE_IDS, PRESET_IDS, cloneRule, defaultReminderRules, describeConditions, describeSound, describeTrigger,
  nextTrialMoment, readReminderRules, runReminderTrial, validateRule, writeReminderRules, isDeadlineRule, isIdleRule,
  type IdleReminderRule, type ReminderPresetId, type ReminderRule, type ReminderSound, type TrialInput,
} from './reminder-rules';

type ViewMode = 'list' | 'timeline' | 'group';
const DEFAULTS_KEY = 'exomind:timerReminderDefaults:v1';
type Defaults = {
  mode: 'soft' | 'hard';
  minutes: number;
  enabled: boolean;
  offsetSeconds: number;
  soundKind: 'timer_preference' | 'default' | 'silent' | 'preset';
  presetId: ReminderPresetId;
  idleAt: string;
  minIdleSeconds: number;
};

function readDefaults(): Defaults {
  try {
    const value = JSON.parse(localStorage.getItem(DEFAULTS_KEY) ?? 'null') as Partial<Defaults> | null;
    const soundKind = value?.soundKind;
    return {
      mode: value?.mode === 'hard' ? 'hard' : 'soft',
      minutes: Number.isSafeInteger(value?.minutes) ? Math.min(720, Math.max(1, value!.minutes!)) : 25,
      enabled: value?.enabled !== false,
      offsetSeconds: Number.isSafeInteger(value?.offsetSeconds) ? Math.min(86400, Math.max(-86400, value!.offsetSeconds!)) : -300,
      soundKind: soundKind === 'default' || soundKind === 'silent' || soundKind === 'preset' ? soundKind : 'timer_preference',
      presetId: PRESET_IDS.includes(value?.presetId as ReminderPresetId) ? value!.presetId as ReminderPresetId : 'ring-10',
      idleAt: /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value?.idleAt ?? '') ? value!.idleAt! : '10:00',
      minIdleSeconds: Number.isSafeInteger(value?.minIdleSeconds) ? Math.min(86400, Math.max(0, value!.minIdleSeconds!)) : 0,
    };
  } catch {
    return { mode: 'soft', minutes: 25, enabled: true, offsetSeconds: -300, soundKind: 'timer_preference', presetId: 'ring-10', idleAt: '10:00', minIdleSeconds: 0 };
  }
}

function defaultSound(defaults: Defaults): ReminderSound {
  return defaults.soundKind === 'preset' ? { kind: 'preset', presetId: defaults.presetId } : { kind: defaults.soundKind };
}

function newRule(profileId: string, deviceId: string, defaults: Defaults): ReminderRule {
  return {
    version: 2,
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: defaults.enabled,
    scope: { level: 'device', profileId, deviceId },
    trigger: { kind: 'deadline', offsetSeconds: defaults.offsetSeconds },
    conditions: { blockMode: defaults.mode },
    action: { kind: 'notify', sound: defaultSound(defaults) },
    blockEffect: 'preserve',
  };
}

export function BetaReminderRulesSettings({ profileId, deviceId }: { profileId: string; deviceId: string }) {
  const initial = useMemo(() => readReminderRules(profileId, deviceId), [profileId, deviceId]);
  const [rules, setRules] = useState<ReminderRule[]>(initial.rules);
  const [revision, setRevision] = useState(initial.revision);
  const [view, setView] = useState<ViewMode>('list');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ReminderRule | null>(null);
  const [editingNew, setEditingNew] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [defaults, setDefaults] = useState<Defaults>(() => readDefaults());
  const [trial, setTrial] = useState<TrialInput>({ startLocalTime: '09:30', durationMinutes: 30, mode: 'soft', nowLocalTime: '10:05', idleHistory: 'none' });
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const search = searchRef.current;
      if (!search || search.closest('[hidden], [inert], [aria-hidden="true"]') || event.defaultPrevented
        || event.repeat || isComposingKey(event) || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      const typing = !!target?.closest('input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])');
      if (event.key === '/' && !typing) { event.preventDefault(); searchRef.current?.focus(); }
      if (event.key === 'Escape' && document.activeElement === searchRef.current) { setSearch(''); searchRef.current?.blur(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const next = readReminderRules(profileId, deviceId);
    setRules(next.rules); setRevision(next.revision); setEditing(null); setError(''); setNotice('');
  }, [profileId, deviceId]);

  const save = (next: ReminderRule[], message: string) => {
    const ids = new Set<string>();
    for (const rule of next) {
      if (ids.has(rule.id)) { setError(`规则 ID 重复：${rule.id}`); return; }
      ids.add(rule.id);
    }
    const invalid = next.map(rule => ({ rule, reason: validateRule(rule) })).find(item => item.reason);
    if (invalid) { setError(`${invalid.rule.id}：${invalid.reason}`); return; }
    try {
      const nextRevision = writeReminderRules(profileId, deviceId, next, revision);
      setRules(next); setRevision(nextRevision); setEditing(null); setError(''); setNotice(message);
    } catch { setError('规则未能保存；本机存储不可用，请重试。'); }
  };
  const update = (id: string, patch: (rule: ReminderRule) => ReminderRule) => {
    save(rules.map(rule => rule.id === id ? patch(cloneRule(rule)) : rule), '已保存');
  };
  const remove = (id: string) => { save(rules.filter(rule => rule.id !== id), '已删除'); setDeleteId(null); };
  const reset = (id: string) => {
    const source = defaultReminderRules(profileId, deviceId).find(rule => rule.id === id);
    if (!source) return;
    save(rules.map(rule => rule.id === id ? source : rule), '已恢复内建默认');
  };
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return rules;
    return rules.filter(rule => [rule.id, describeTrigger(rule), describeConditions(rule), describeSound(rule), rule.trigger.kind].join(' ').toLowerCase().includes(term));
  }, [rules, search]);
  const startEdit = (rule: ReminderRule) => { setEditing(cloneRule(rule)); setEditingNew(false); setError(''); };
  const saveDefaults = (patch: Partial<Defaults>) => {
    const next = { ...defaults, ...patch };
    setDefaults(next);
    try { localStorage.setItem(DEFAULTS_KEY, JSON.stringify(next)); } catch { setError('默认值未能保存'); }
  };
  const trialResults = useMemo(() => runReminderTrial(rules, trial), [rules, trial]);
  const nextMoment = useMemo(() => nextTrialMoment(rules, trial), [rules, trial]);

  if (!profileId || !deviceId) return <section className="p-4 text-sm text-secondary">请先加载本机档案，再配置提醒规则。</section>;

  return <section data-testid="beta-reminder-rules" className="space-y-3 p-4" aria-label="提醒规则">
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-semibold">提醒规则</h2>
        <p className="text-xs text-muted">设备级规则，按档案隔离。当前保存与试跑在本机完成；尚未接入 Host 调度，试跑不会创建真实时间块。</p>
      </div>
      <Button size="sm" onClick={() => { setEditing(newRule(profileId, deviceId, defaults)); setEditingNew(true); setNotice(''); setError(''); }}><Plus size={14} aria-hidden="true"/>新建规则</Button>
    </div>

    <div className="flex flex-wrap items-center gap-1">
      {([['list', '列表 + 预览'], ['timeline', '时间轴'], ['group', '按事件分组']] as const).map(([value, label]) =>
        <Button key={value} size="sm" variant={view === value ? 'secondary' : 'ghost'} aria-pressed={view === value} onClick={() => setView(value)}>{label}</Button>)}
      <div className="relative ml-auto min-w-40 flex-1 sm:max-w-64">
        <Search size={14} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true"/>
        <Input ref={searchRef} aria-label="搜索提醒规则" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索规则名、触发、声音、条件" className="pl-7"/>
      </div>
    </div>

    <details className="rounded-xl border border-border-page px-3 py-2">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium"><ChevronDown size={14} aria-hidden="true"/>新块默认值与本机声音</summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-secondary">默认结束模式
          <FieldSelect label="默认结束模式" value={defaults.mode} onValueChange={value => saveDefaults({ mode: value === 'hard' ? 'hard' : 'soft' })} options={[{ value: 'soft', label: 'soft · 到点继续' }, { value: 'hard', label: 'hard · 到点结束' }]} className="mt-1 w-full"/>
        </label>
        <label className="text-xs text-secondary">默认时长（分钟）
          <Input type="number" min={1} max={720} value={defaults.minutes} onChange={event => saveDefaults({ minutes: Math.min(720, Math.max(1, Number(event.target.value) || 1)) })}/>
        </label>
        <label className="text-xs text-secondary">新规则默认启用
          <FieldSelect label="新规则默认启用" value={defaults.enabled ? 'yes' : 'no'} onValueChange={value => saveDefaults({ enabled: value === 'yes' })} options={[{ value: 'yes', label: '启用' }, { value: 'no', label: '停用' }]} className="mt-1 w-full"/>
        </label>
        <label className="text-xs text-secondary">默认偏移秒数（负数为提前）
          <Input type="number" min={-86400} max={86400} value={defaults.offsetSeconds} onChange={event => saveDefaults({ offsetSeconds: Math.min(86400, Math.max(-86400, Number(event.target.value) || 0)) })}/>
        </label>
        <label className="text-xs text-secondary">默认声音
          <FieldSelect label="默认声音" value={defaults.soundKind} onValueChange={value => saveDefaults({ soundKind: value as Defaults['soundKind'] })} options={[{ value: 'timer_preference', label: '跟随计时偏好' }, { value: 'default', label: '系统默认' }, { value: 'silent', label: '静音' }, { value: 'preset', label: '固定预设' }]} className="mt-1 w-full"/>
        </label>
        {defaults.soundKind === 'preset' && <label className="text-xs text-secondary">默认预设
          <FieldSelect label="默认预设" value={defaults.presetId} onValueChange={value => saveDefaults({ presetId: value as ReminderPresetId })} options={PRESET_IDS.map(id => ({ value: id, label: id }))} className="mt-1 w-full"/>
        </label>}
        <label className="text-xs text-secondary">默认空闲时刻
          <input type="time" className="mt-1 h-9 w-full rounded-md border border-border-page bg-card px-2 text-sm" value={defaults.idleAt} onChange={event => saveDefaults({ idleAt: event.target.value || '10:00' })}/>
        </label>
        <label className="text-xs text-secondary">默认最短空闲（秒）
          <Input type="number" min={0} max={86400} value={defaults.minIdleSeconds} onChange={event => saveDefaults({ minIdleSeconds: Math.min(86400, Math.max(0, Number(event.target.value) || 0)) })}/>
        </label>
      </div>
      <p className="mt-2 text-xs text-muted">默认模式与时长用于新建试跑样例；跟随偏好的规则读取本机计时提示音。</p>
    </details>

    {editing && <RuleEditor rule={editing} isNew={editingNew} defaults={defaults} onChange={setEditing} onCancel={() => setEditing(null)} onSave={() => save(editingNew ? [...rules, editing] : rules.map(rule => rule.id === editing.id ? editing : rule), editingNew ? '已新增规则' : '已保存')}
      onReset={!editingNew && BUILTIN_RULE_IDS.has(editing.id) ? () => reset(editing.id) : undefined}
      onDelete={!editingNew && !BUILTIN_RULE_IDS.has(editing.id) ? () => { remove(editing.id); setEditing(null); } : undefined}
      error={error}/>}
    {notice && <p role="status" className="text-xs text-muted">{notice}</p>}
    {error && !editing && <p role="alert" className="text-xs text-destructive">{error}</p>}

    {view === 'list' && <div className="space-y-2">{filtered.map(rule => <RuleRow key={rule.id} rule={rule} deletePending={deleteId === rule.id}
      onToggle={() => update(rule.id, value => ({ ...value, enabled: !value.enabled }))}
      onEdit={() => { setEditing(cloneRule(rule)); setEditingNew(false); setError(''); }}
      onReset={BUILTIN_RULE_IDS.has(rule.id) ? () => reset(rule.id) : undefined}
      onDelete={BUILTIN_RULE_IDS.has(rule.id) ? undefined : () => setDeleteId(rule.id)}
      onConfirmDelete={() => remove(rule.id)} onCancelDelete={() => setDeleteId(null)}/>)}
      {!filtered.length && <p className="rounded-xl border border-dashed border-border-page px-3 py-6 text-center text-xs text-muted">没有匹配的设置或规则。可换一个词，或清除搜索。</p>}
    </div>}

    {view === 'timeline' && <TimelineView rules={filtered} onEdit={startEdit}/>}
    {view === 'group' && <GroupView rules={filtered} onEdit={startEdit}/>}

    <div className="rounded-xl border border-border-page bg-card p-3">
      <div className="flex flex-wrap items-center gap-2"><Bell size={14} className="text-muted" aria-hidden="true"/><h3 className="text-sm font-semibold">固定时钟试跑</h3><span className="text-[11px] text-muted">不创建真实时间块</span></div>
      <div className="mt-2 grid gap-2 sm:grid-cols-4">
        <label className="text-xs text-secondary">示例开始<input type="time" className="mt-1 h-9 w-full rounded-md border border-border-page bg-card px-2 text-sm" value={trial.startLocalTime} onChange={event => setTrial({ ...trial, startLocalTime: event.target.value || '09:30' })}/></label>
        <label className="text-xs text-secondary">时长（分钟）<Input type="number" min={1} max={720} value={trial.durationMinutes} onChange={event => setTrial({ ...trial, durationMinutes: Math.min(720, Math.max(1, Number(event.target.value) || 1)) })}/></label>
        <label className="text-xs text-secondary">示例模式
          <FieldSelect label="示例模式" value={trial.mode} onValueChange={value => setTrial({ ...trial, mode: value as TrialInput['mode'] })} options={[{ value: 'soft', label: 'soft' }, { value: 'hard', label: 'hard' }, { value: 'count_up', label: 'count_up' }]} className="mt-1 w-full"/>
        </label>
        <label className="text-xs text-secondary">当前时刻<input type="time" className="mt-1 h-9 w-full rounded-md border border-border-page bg-card px-2 text-sm" value={trial.nowLocalTime ?? '10:05'} onChange={event => setTrial({ ...trial, nowLocalTime: event.target.value || '10:05' })}/></label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => {
          const [hour, minute] = (trial.nowLocalTime ?? '10:05').split(':').map(Number);
          const next = Math.min(23 * 60 + 59, hour * 60 + minute + 5);
          setTrial({ ...trial, nowLocalTime: `${String(Math.floor(next / 60)).padStart(2, '0')}:${String(next % 60).padStart(2, '0')}` });
        }}>快进 5 分钟</Button>
        <Button size="sm" variant="outline" disabled={!nextMoment} onClick={() => { if (nextMoment) setTrial({ ...trial, nowLocalTime: nextMoment.replace('+1 天 ', '') }); }}>跳到下一时刻{nextMoment ? ` · ${nextMoment}` : ''}</Button>
        <label className="ml-auto flex items-center gap-2 text-xs text-secondary">空闲历史
          <FieldSelect label="空闲历史" value={trial.idleHistory ?? 'none'} onValueChange={value => setTrial({ ...trial, idleHistory: value as TrialInput['idleHistory'] })} options={[{ value: 'none', label: '当天无活动' }, { value: 'active', label: '有活动块' }, { value: 'unknown', label: '历史不可用' }]} className="w-32"/>
        </label>
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[34rem] text-left text-xs">
          <thead><tr className="border-b border-border-page text-muted"><th className="py-1 pr-2">规则</th><th className="py-1 pr-2">触发</th><th className="py-1 pr-2">结果</th><th className="py-1">原因</th></tr></thead>
          <tbody>{trialResults.map(result => <tr key={result.id} className="border-b border-border-page/60"><td className="py-1 pr-2 font-medium">{result.id}</td><td className="py-1 pr-2 tabular-nums">{result.fireAt ?? '—'}</td><td className="py-1 pr-2"><span className={result.status === 'fire' ? 'text-emerald-600 dark:text-emerald-400' : result.status === 'wait' ? 'text-sky-600 dark:text-sky-400' : result.status === 'check' ? 'text-amber-600 dark:text-amber-400' : 'text-muted'}>{result.status === 'fire' ? '已触发' : result.status === 'wait' ? '待触发' : result.status === 'check' ? '待判断' : '跳过'}</span></td><td className="py-1 text-muted">{result.reason}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] text-muted">CountUp 无截止；soft/hard 由示例选择；hard 的零/正偏移由原路径处理，仅负偏移新增通知。同刻规则合并为一次普通通知。这里只计算通知意图，真实送达仍受系统渠道、权限与后台策略影响。</p>
    </div>
  </section>;
}

function RuleRow({ rule, deletePending, onToggle, onEdit, onReset, onDelete, onConfirmDelete, onCancelDelete }: { rule: ReminderRule; deletePending: boolean; onToggle: () => void; onEdit: () => void; onReset?: () => void; onDelete?: () => void; onConfirmDelete: () => void; onCancelDelete: () => void }) {
  return <article className="rounded-xl border border-border-page bg-card px-3 py-2">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" role="switch" aria-label={`${rule.enabled ? '停用' : '启用'} ${rule.id}`} aria-checked={rule.enabled} onClick={onToggle} className={`h-5 w-9 rounded-full p-0.5 transition-colors ${rule.enabled ? 'bg-brand-accent' : 'bg-muted/40'}`}><span className={`block h-4 w-4 rounded-full bg-white transition-transform ${rule.enabled ? 'translate-x-4' : ''}`}/></button>
      <strong className="min-w-0 truncate text-sm">{rule.id}</strong>
      {BUILTIN_RULE_IDS.has(rule.id) && <span className="rounded-full bg-muted/10 px-2 py-0.5 text-[10px] text-muted">内建</span>}
      <span className="ml-auto flex items-center gap-1">
        <Button size="sm" variant="ghost" onClick={onEdit}>编辑</Button>
        {onReset && <Button size="sm" variant="ghost" onClick={onReset}><RotateCcw size={13} aria-hidden="true"/>恢复默认</Button>}
        {onDelete && !deletePending && <Button size="sm" variant="ghost" aria-label={`删除 ${rule.id}`} onClick={onDelete}><Trash2 size={13} aria-hidden="true"/></Button>}
        {deletePending && <><Button size="sm" variant="destructive" onClick={onConfirmDelete}>确认删除</Button><Button size="sm" variant="ghost" onClick={onCancelDelete}>取消</Button></>}
      </span>
    </div>
    <p className="mt-1 text-xs text-secondary">{describeTrigger(rule)} · {describeConditions(rule)} · {describeSound(rule)}</p>
    <p className="text-[11px] text-muted">{rule.enabled ? '已启用' : '已停用'}{rule.action.kind === 'none' ? ' · 覆盖同 ID 提醒' : ''}</p>
  </article>;
}

function TimelineView({ rules, onEdit }: { rules: ReminderRule[]; onEdit: (rule: ReminderRule) => void }) {
  const sorted = [...rules].sort((left, right) => sortKey(left) - sortKey(right));
  return <div className="relative ml-3 border-l border-border-page pl-4">{sorted.map(rule => <div key={rule.id} className="relative pb-3">
    <span className={`absolute -left-[1.32rem] top-1 h-2.5 w-2.5 rounded-full border-2 border-page ${rule.enabled ? 'bg-brand-accent' : 'bg-muted/40'}`}/>
    <button type="button" className="text-left text-xs font-medium hover:text-brand-accent" onClick={() => onEdit(rule)}>{rule.id} · {describeTrigger(rule)}</button>
    <p className="text-[11px] text-muted">{describeConditions(rule)} · {describeSound(rule)}{!rule.enabled ? ' · 已停用' : ''}</p>
  </div>)}{!sorted.length && <p className="pb-2 text-xs text-muted">没有匹配的规则。</p>}</div>;
}

function GroupView({ rules, onEdit }: { rules: ReminderRule[]; onEdit: (rule: ReminderRule) => void }) {
  const groups = new Map<string, ReminderRule[]>();
  for (const rule of rules) {
    const key = isIdleRule(rule) ? '空闲' : rule.trigger.offsetSeconds === 0 ? '到点' : '提前 / 延后';
    groups.set(key, [...(groups.get(key) ?? []), rule]);
  }
  const order = ['到点', '提前 / 延后', '空闲'];
  const entries = [...groups.entries()].sort((left, right) => order.indexOf(left[0]) - order.indexOf(right[0]));
  return <div className="space-y-3">{entries.map(([key, items]) => <section key={key} className="rounded-xl border border-border-page bg-card px-3 py-2">
    <h3 className="text-xs font-semibold text-secondary">{key} · {items.length} 条</h3>
    <ul className="mt-1 space-y-1">{items.map(rule => <li key={rule.id} className="flex flex-wrap items-center gap-2 text-xs">
      <button type="button" className={rule.enabled ? 'text-left hover:text-brand-accent' : 'text-left text-muted hover:text-brand-accent'} onClick={() => onEdit(rule)}>{rule.id}</button>
      <span className="text-muted">{describeTrigger(rule)} · {describeSound(rule)}</span>
    </li>)}</ul>
  </section>)}{!groups.size && <p className="text-xs text-muted">没有匹配的规则。</p>}</div>;
}

function sortKey(rule: ReminderRule): number {
  if (rule.trigger.kind === 'idle_day') { const [h, m] = rule.trigger.atLocalTime.split(':').map(Number); return h * 60 + m; }
  return 12 * 60 + rule.trigger.offsetSeconds / 60;
}

function RuleEditor({ rule, isNew, defaults, onChange, onCancel, onSave, onReset, onDelete, error }: { rule: ReminderRule; isNew: boolean; defaults: Defaults; onChange: (rule: ReminderRule) => void; onCancel: () => void; onSave: () => void; onReset?: () => void; onDelete?: () => void; error: string }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (patch: Record<string, unknown>) => onChange({ ...rule, ...patch } as ReminderRule);
  const sound = rule.action.kind === 'notify' ? rule.action.sound : null;
  const deadline = isDeadlineRule(rule) ? rule : null;
  const idle = isIdleRule(rule) ? rule : null;
  return <form className="space-y-3 rounded-xl border border-brand-accent/40 bg-brand-accent/5 p-3" onSubmit={event => { event.preventDefault(); onSave(); }}>
    <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">{isNew ? '新建提醒规则' : `编辑 ${rule.id}`}</h3><Button type="button" size="sm" variant="ghost" onClick={onCancel}>取消</Button></div>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="text-xs text-secondary">规则 ID<Input value={rule.id} disabled={!isNew} onChange={event => set({ id: event.target.value })}/></label>
      <label className="text-xs text-secondary">启用
        <FieldSelect label="启用" value={rule.enabled ? 'yes' : 'no'} onValueChange={value => set({ enabled: value === 'yes' })} options={[{ value: 'yes', label: '启用' }, { value: 'no', label: '停用' }]} className="mt-1 w-full"/>
      </label>
      <label className="text-xs text-secondary">触发类型
        <FieldSelect label="触发类型" value={rule.trigger.kind} onValueChange={value => {
          if (value === 'idle_day') onChange({ ...rule, trigger: { kind: 'idle_day', atLocalTime: defaults.idleAt }, conditions: { minIdleSeconds: defaults.minIdleSeconds } } as IdleReminderRule);
          else onChange({ ...rule, trigger: { kind: 'deadline', offsetSeconds: defaults.offsetSeconds }, conditions: { blockMode: defaults.mode } } as ReminderRule);
        }} options={[{ value: 'deadline', label: '截止提醒' }, { value: 'idle_day', label: '每日空闲检查' }]} className="mt-1 w-full"/>
      </label>
      {deadline ? <>
        <label className="text-xs text-secondary">偏移秒数（负数为提前）<Input type="number" min={-86400} max={86400} value={deadline.trigger.offsetSeconds} onChange={event => set({ trigger: { kind: 'deadline', offsetSeconds: Number(event.target.value) || 0 } })}/></label>
        <label className="text-xs text-secondary">块模式
          <FieldSelect label="块模式" value={deadline.conditions.blockMode} onValueChange={value => set({ conditions: { ...deadline.conditions, blockMode: value as 'soft' | 'hard' | 'any' } })} options={[{ value: 'soft', label: 'soft' }, { value: 'hard', label: 'hard' }, { value: 'any', label: 'any' }]} className="mt-1 w-full"/>
        </label>
        <label className="text-xs text-secondary">最短计划秒数（可选）<Input type="number" min={0} max={604800} value={deadline.conditions.minPlannedSeconds ?? ''} onChange={event => set({ conditions: { ...deadline.conditions, minPlannedSeconds: event.target.value === '' ? undefined : Number(event.target.value) || 0 } })}/></label>
      </> : idle ? <>
        <label className="text-xs text-secondary">每日时刻<input type="time" className="mt-1 h-9 w-full rounded-md border border-border-page bg-card px-2 text-sm" value={idle.trigger.atLocalTime} onChange={event => set({ trigger: { kind: 'idle_day', atLocalTime: event.target.value || '10:00' } })}/></label>
        <label className="text-xs text-secondary">最短空闲秒数<Input type="number" min={0} max={86400} value={idle.conditions.minIdleSeconds} onChange={event => set({ conditions: { minIdleSeconds: Number(event.target.value) || 0 } })}/></label>
      </> : null}
      <label className="text-xs text-secondary">动作
        <FieldSelect label="动作" value={rule.action.kind} onValueChange={value => set({ action: value === 'none' ? { kind: 'none' } : { kind: 'notify', sound: { kind: 'timer_preference' } } })} options={[{ value: 'notify', label: '普通通知' }, { value: 'none', label: '停用同 ID 提醒' }]} className="mt-1 w-full"/>
      </label>
      {sound && <label className="text-xs text-secondary">声音
        <FieldSelect label="声音" value={sound.kind} onValueChange={value => {
          const kind = value as ReminderSound['kind'];
          set({ action: { kind: 'notify', sound: kind === 'preset' ? { kind: 'preset', presetId: 'ring-10' } : { kind } as ReminderSound } });
        }} options={[{ value: 'timer_preference', label: '跟随计时偏好' }, { value: 'default', label: '系统默认' }, { value: 'silent', label: '静音' }, { value: 'preset', label: '固定预设' }]} className="mt-1 w-full"/>
      </label>}
      {sound?.kind === 'preset' && <label className="text-xs text-secondary">预设
        <FieldSelect label="预设" value={sound.presetId} onValueChange={value => set({ action: { kind: 'notify', sound: { kind: 'preset', presetId: value as ReminderPresetId } } })} options={PRESET_IDS.map(id => ({ value: id, label: id }))} className="mt-1 w-full"/>
      </label>}
    </div>
    <p className="text-[11px] text-muted">规则只表达普通通知意图；不会改变 soft/hard 生命周期。设备级保存：{rule.scope.profileId.slice(0, 8)} · {rule.scope.deviceId.slice(0, 8)}</p>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2"><Button type="submit" size="sm">保存</Button><Button type="button" size="sm" variant="ghost" onClick={onCancel}>取消</Button>
      {onReset && <Button type="button" size="sm" variant="outline" onClick={onReset}><RotateCcw size={13} aria-hidden="true"/>恢复内建默认</Button>}
      {onDelete && !confirmDelete && <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}><Trash2 size={13} aria-hidden="true"/>删除规则</Button>}
      {onDelete && confirmDelete && <><Button type="button" size="sm" variant="destructive" onClick={onDelete}>确认删除</Button><Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>保留</Button></>}
    </div>
  </form>;
}
