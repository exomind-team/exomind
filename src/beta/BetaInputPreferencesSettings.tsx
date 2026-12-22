import { useState, useSyncExternalStore } from 'react';
import { SettingsSection } from '@/ui/app/components/settings/settings-section';
import { FieldSelect } from '@/components/ui/field-select';
import { getBetaPasteBlockSpacing, getBetaVoicePrimaryAction, setBetaPasteBlockSpacing, setBetaVoicePrimaryAction, subscribeBetaDisplayPreference, type BetaPasteBlockSpacing, type BetaVoicePrimaryAction } from './preferences';

export function BetaInputPreferencesSettings() {
  useSyncExternalStore(subscribeBetaDisplayPreference, () => `${getBetaPasteBlockSpacing()}:${getBetaVoicePrimaryAction()}`, () => 'cursor:transcription');
  const [error, setError] = useState('');
  return <SettingsSection title="粘贴与语音输入" testId="beta-input-preferences-settings">
    <div className="space-y-3 px-4 py-3">
      <label className="block space-y-1 text-sm">
        <span>格式块末尾空行</span>
        <FieldSelect label="格式块末尾空行" value={getBetaPasteBlockSpacing()}
          onValueChange={value => {
            try { setBetaPasteBlockSpacing(value as BetaPasteBlockSpacing); setError(''); }
            catch { setError('格式块空行策略未能保存'); }
          }}
          options={[
            { value: 'cursor', label: '根据光标位置自动选择' },
            { value: 'none', label: '始终不插入双空行' },
            { value: 'always', label: '始终插入末尾双空行' },
          ]}/>
        <span className="block text-xs text-muted">块前不插空行；中段只保留块结构所需的换行，不额外插入空白行。末尾策略决定是否追加双换行。</span>
      </label>
      <label className="block space-y-1 text-sm">
        <span>默认语音操作</span>
        <FieldSelect label="默认语音操作" value={getBetaVoicePrimaryAction()}
          onValueChange={value => {
            try { setBetaVoicePrimaryAction(value as BetaVoicePrimaryAction); setError(''); }
            catch { setError('默认语音操作未能保存'); }
          }}
          options={[{ value: 'transcription', label: '语音转写' }, { value: 'recording', label: '原声录音' }]}/>
        <span className="block text-xs text-muted">短按执行默认操作，长按可选另一种。录音停止后仍需明确保存到草稿。</span>
      </label>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  </SettingsSection>;
}
