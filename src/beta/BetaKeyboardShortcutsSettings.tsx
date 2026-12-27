import { useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { SettingsSection } from '@/ui/app/components/settings/settings-section';
import { captureBetaKeyChord, formatBetaKeyChord, setBetaComposerEnterFocus, setBetaKeyboardShortcut, useBetaKeyboardShortcuts, type BetaKeyboardShortcutAction, type BetaKeyChord } from './keyboard-shortcuts';

const actions: { id: BetaKeyboardShortcutAction; label: string }[] = [
  { id: 'pasteQuote', label: '粘贴为引用' },
  { id: 'pasteCode', label: '粘贴为代码块' },
  { id: 'quickTimer', label: '快速打开时间块' },
  { id: 'pauseTimer', label: '暂停/继续当前时间块' },
  { id: 'endTimer', label: '结束时间块并填写反馈' },
  { id: 'voiceDictation', label: '开始/结束语音转写' },
];

export function BetaKeyboardShortcutsSettings() {
  const shortcuts = useBetaKeyboardShortcuts();
  const [capturing, setCapturing] = useState<BetaKeyboardShortcutAction | null>(null);
  const [error, setError] = useState('');
  function record(event: KeyboardEvent<HTMLButtonElement>, action: BetaKeyboardShortcutAction) {
    if (event.key === 'Escape') {
      event.preventDefault();
      setCapturing(null);
      setError('');
      return;
    }
    const chord: BetaKeyChord | null = captureBetaKeyChord(event.nativeEvent);
    if (!chord) return;
    event.preventDefault();
    try {
      setBetaKeyboardShortcut(action, chord);
      setCapturing(null);
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '快捷键未能保存');
    }
  }
  return <SettingsSection title="输入快捷键" testId="beta-keyboard-shortcuts-settings">
    <div className="space-y-3 px-4 py-3">
      <p className="text-xs text-secondary">这些快捷键在外心窗口获得焦点时可用；支持 Ctrl、Alt、Shift 或 Command 加主键。输入法组合、对话框和菜单打开时不接管。普通粘贴仍使用系统原有快捷键。时间块启动先打开配置，填写名称后可用 Ctrl/Cmd+Enter 开始。</p>
      {actions.map(({ id, label }) => <div key={id} className="flex flex-wrap items-center justify-between gap-2 border-t border-border-page pt-3">
        <span className="text-sm">{label}</span>
        <Button type="button" size="sm" variant={capturing === id ? 'secondary' : 'outline'}
          aria-label={`设置快捷键：${label}`} data-shortcut-capture={capturing === id || undefined}
          onClick={() => { setCapturing(id); setError(''); }}
          onBlur={() => { if (capturing === id) setCapturing(null); }}
          onKeyDown={event => { if (capturing === id) record(event, id); }}>
          {capturing === id ? '按下组合键；Esc 取消' : formatBetaKeyChord(shortcuts[id])}
        </Button>
      </div>)}
      <div className="flex items-center justify-between gap-3 border-t border-border-page pt-3">
        <div><p className="text-sm">空闲时按 Enter 聚焦输入框</p><p className="text-xs text-muted">不会发送；输入法组合或其他控件聚焦时不接管。</p></div>
        <Switch aria-label="空闲时按 Enter 聚焦输入框" checked={shortcuts.focusComposerWithEnter}
          onCheckedChange={value => { try { setBetaComposerEnterFocus(value); setError(''); } catch { setError('Enter 偏好未能保存'); } }}/>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  </SettingsSection>;
}
