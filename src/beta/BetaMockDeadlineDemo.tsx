import { useEffect, useRef, useState } from 'react';
import { getTimerEndSoundPresetById } from '@/lib/media/timer-end-sounds';
import { getTimerPreferences } from '@/config/timer-preferences';
import { Button } from '@/components/ui/button';
import type { BetaMockProfile } from './dev-mock-profile';
import { readReminderRules, runReminderTrial, writeReminderRules, type DeadlineReminderRule } from './reminder-rules';
import { playBetaTimeblockEndSound } from './timeblock-end-sound';

export const MOCK_DEADLINE_DURATION_MS = 15_000;
const RULE_ID = 'demo-advance';
const START_MINUTE = 9 * 60 + 30;

export function BetaMockDeadlineDemo({ profile, startClock }: { profile: BetaMockProfile; startClock: () => void }) {
  const { profileId, deviceId } = profile;
  const [started, setStarted] = useState(false);
  const [notice, setNotice] = useState('');
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; timers.current.forEach(clearTimeout); };
  }, []);

  function configure() {
    const { rules, revision } = readReminderRules(profileId, deviceId);
    const rule: DeadlineReminderRule = {
      version: 2, id: RULE_ID, enabled: true, scope: { level: 'device', profileId, deviceId },
      trigger: { kind: 'deadline', offsetSeconds: -10 }, conditions: { blockMode: 'soft' },
      action: { kind: 'notify', sound: { kind: 'preset', presetId: 'space-center-alert' } }, blockEffect: 'preserve',
    };
    try {
      writeReminderRules(profileId, deviceId, [...rules.filter(item => item.id !== RULE_ID), rule], revision);
      setNotice('已保存 demo-advance · −10 秒 · space-center-alert');
    } catch { setNotice('本机存储不可用，规则未保存。'); }
  }

  async function start() {
    if (started) return;
    setStarted(true);
    const client = profile.client.timeblocks;
    const initial = await client?.snapshot(profileId);
    if (!alive.current) return;
    if (!initial?.active || initial.active.phase !== 'running') {
      setStarted(false);
      setNotice('示例时间块不在运行，刷新页面可重试。');
      return;
    }
    const blockId = initial.active.block_id;
    const { rules } = readReminderRules(profileId, deviceId);
    const rule = rules.find(item => item.id === RULE_ID);
    const trial = rule && runReminderTrial([rule], { startLocalTime: '09:30', durationMinutes: MOCK_DEADLINE_DURATION_MS / 60_000, mode: 'soft' })[0];
    function schedule(delay: number, cue: () => Promise<string>) {
      timers.current.push(setTimeout(async () => {
        try {
          const current = (await client?.snapshot(profileId))?.active;
          if (!alive.current || current?.block_id !== blockId || current.phase !== 'running') return;
          const result = await cue();
          if (alive.current) setNotice(result);
        } catch {
          if (alive.current) setNotice('声音未能播放，请检查浏览器音频权限及输出。');
        }
      }, delay));
    }
    startClock();
    setNotice('倒计时进行中');
    if (rule?.action.kind === 'notify' && trial && trial.status !== 'skip' && trial.fireAtMinutes !== null) {
      const delay = Math.round((trial.fireAtMinutes - START_MINUTE) * 60_000);
      const sound = rule.action.sound;
      if (delay >= 0 && delay < MOCK_DEADLINE_DURATION_MS) schedule(delay, async () => {
        if (sound.kind === 'silent') return '提前提醒 · 静音';
        if (sound.kind === 'timer_preference' && !getTimerPreferences().countdownEndSoundEnabled) return '提前提醒 · 应用提示音已关闭';
        const preset = getTimerEndSoundPresetById(sound.kind === 'preset' ? sound.presetId
          : sound.kind === 'timer_preference' ? getTimerPreferences().countdownEndSoundPresetId : undefined);
        await new Audio(preset.url).play();
        return `提前提醒 · ${preset.id}`;
      });
    }
    schedule(MOCK_DEADLINE_DURATION_MS, async () => await playBetaTimeblockEndSound() === 'played'
      ? '到点继续 · 已请求播放应用提示音' : '到点继续 · 应用提示音已关闭');
  }

  return <section aria-label="Web 提醒演示" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-page bg-page px-4 py-2 text-xs text-secondary">
    <strong>Web 演示 · 不连接 Host</strong>
    <Button size="sm" variant="outline" disabled={started} onClick={configure}>配置提前 10 秒提醒</Button>
    <Button size="sm" disabled={started} onClick={() => void start()}>开始 15 秒有声演示</Button>
    {notice && <span role="status">{notice}</span>}
  </section>;
}
