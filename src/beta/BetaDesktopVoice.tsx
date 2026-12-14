import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Button } from '@/components/ui/button';
import { BetaDictation, type BetaDictationHandle } from './BetaDictation';
import { useBetaThemePresentation } from './preferences';

const key = 'exomind:beta:voice-shortcut';
const command = 'beta_voice_shortcut';
const desktop = () => isTauri() && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const canInsert = () => /Windows/i.test(navigator.userAgent);
let mutations = Promise.resolve('');
function bind(shortcut: string, save: boolean) {
  const operation = mutations.then(async () => {
    const actual = await invoke<string>(command, { shortcut });
    if (save) {
      try {
        if (!actual) localStorage.removeItem(key);
        else localStorage.setItem(key, actual);
      } catch { throw new Error('storage'); }
    }
    window.dispatchEvent(new Event(key));
    return actual;
  });
  mutations = operation.catch(() => '');
  return operation;
}

export function BetaVoiceLauncher() {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!desktop()) return;
    let active = true;
    const status = listen('beta-voice-open-failed', () => {
      if (active) setNotice('听写悬浮窗未能打开，请重试或使用输入框旁的麦克风。');
    }).catch(() => undefined);
    void Promise.resolve().then(() => {
      if (!active) return;
      const saved = localStorage.getItem(key);
      if (saved) return bind(saved, false);
    }).catch(() => { if (active) setNotice('听写快捷键未能恢复，请在快捷语音输入设置中检查。'); });
    return () => { active = false; void status.then(release => release?.()); };
  }, []);
  if (!notice) return null;
  return <div role="alert" className="flex items-center justify-between gap-2 px-3 py-1 text-sm text-destructive">
    {notice}<Button type="button" size="sm" variant="ghost" onClick={() => setNotice('')}>知道了</Button>
  </div>;
}

export function DesktopVoiceSettings() {
  const [draft, setDraft] = useState('');
  const [actual, setActual] = useState<string>();
  const [problem, setProblem] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!desktop()) return;
    let current = true;
    const read = () => {
      void invoke<string>(command).then(value => {
        if (!current) return;
        setActual(value);
        setDraft(value || localStorage.getItem(key) || '');
      }).catch(() => { if (current) setProblem('快捷键读取失败'); });
    };
    read();
    window.addEventListener(key, read);
    return () => { current = false; window.removeEventListener(key, read); };
  }, []);
  if (!desktop()) return null;
  async function update(shortcut: string) {
    setProblem('');
    setPending(true);
    try {
      const result = await bind(shortcut, true);
      setDraft(result);
      setActual(result);
    } catch (failure) {
      setProblem(failure instanceof Error && failure.message === 'storage'
        ? '本次已应用，未能保存到本机。重启后请核对。' : '快捷键格式无效或已占用，请更换组合。');
      void invoke<string>(command).then(setActual).catch(() => setActual(undefined));
    } finally { setPending(false); }
  }
  return <fieldset className="voice-field">
    <legend className="voice-caption">桌面听写快捷键</legend>
    <small>默认不注册，避免占用其他应用的组合键。按一次打开悬浮窗，再按一次停止。
      {canInsert() ? '定稿后可核对目标再插入，或单独复制。' : '在此平台定稿后可复制文字。'}</small>
    <input aria-label="桌面听写快捷键" value={draft} onChange={event => setDraft(event.target.value)}
      maxLength={128} placeholder="例如 Ctrl+Alt+V" disabled={pending}/>
    <div className="voice-row">
      <span>实际绑定 · {actual === undefined ? '未确认' : actual || '无'}</span>
      <Button type="button" size="sm" variant="outline" disabled={pending || !draft.trim()} onClick={() => void update(draft)}>应用</Button>
      <Button type="button" size="sm" variant="ghost" disabled={pending || (!actual && !draft)} onClick={() => void update('')}>恢复默认</Button>
    </div>
    {problem && <p role="alert">{problem}</p>}
  </fieldset>;
}

export function BetaDesktopVoice() {
  useBetaThemePresentation();
  const controller = useRef<BetaDictationHandle>(null);
  const [closed, setClosed] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const ready = listen('beta-voice-stop', () => controller.current?.stop()).catch(() => undefined);
    return () => { void ready.then(release => release?.()); };
  }, []);
  function close() {
    setClosed(true);
    void invoke('beta_voice_overlay', { action: 'close' }).catch(() => setFailed(true));
  }
  return <main className="beta-now-app beta-voice-standalone overflow-auto p-1">
    <div className="flex items-center justify-between gap-2 px-2 text-xs">
      <strong data-tauri-drag-region className="flex-1 cursor-move py-2">快捷听写 · 停止后再决定是否插入</strong>
      <Button type="button" size="sm" variant="ghost" onClick={close}>关闭</Button>
    </div>
    {!closed && <BetaDictation ref={controller} desktop profileName="桌面听写" onClose={close}
      onCopy={text => invoke('beta_voice_overlay', { action: 'copy', text })}
      onInsert={text => invoke('beta_voice_overlay', { action: canInsert() ? 'insert' : 'copy', text })}
      copyOnly={!canInsert()}/>}
    {failed && <p role="alert">听写已停止，关闭失败，请再点一次关闭。</p>}
  </main>;
}
