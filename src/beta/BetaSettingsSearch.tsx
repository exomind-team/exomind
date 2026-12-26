import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { SettingsItem } from '@/ui/app/config/settings/settings-types';

const aliases: Record<string, string> = {
  'beta-shortcut-hide-to-tray': '主窗口 显示 隐藏 最小化 任务栏 Alt+Tab hide',
  'beta-composer-shortcut': '输入 图片 照片 文件',
  'beta-member-labels': '档案 署名 作者 身份 人员 共享',
  'beta-dictation-mode': '听写 语音转文字 听写语言 ASR 识别 麦克风 离线 系统服务 火山引擎 停顿 时长 时限 授权 快捷键',
  'beta-citation-display': '输入 引用 消息',
  'beta-runtime-diagnostics': 'CPU 内存 存储 性能',
  'beta-runtime-location': '服务 连接 地址',
  'beta-reminder-rules': '自定义提醒 时间块 到点 提前5分钟 提前 5 分钟 延后 每日 空闲 闹钟 定时 重复 星期',
  'beta-agent-grants': '权限',
};

export function BetaSettingsSearch({ items, root, desktopSound }: {
  items: SettingsItem[];
  root: RefObject<HTMLDivElement>;
  desktopSound: boolean;
}) {
  const [query, setQuery] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<string>();
  const term = query.trim().toLowerCase();
  const entries = items.map(item => ({
    id: item.id,
    label: item.label,
    options: item.type === 'enum' ? item.options.map(option => option.label) : [],
  }));
  if (desktopSound) entries.push({ id: 'beta-end-sound', label: '时间块结束时播放应用内提示音', options: ['声音'] });
  const matches = term ? entries.filter(({ id, label, options }) => {
    const keywords = [label, ...options, aliases[id]].join(' ').toLowerCase();
    return term.split(/\s+/).every(word => keywords.includes(word));
  }) : [];

  function update(value: string) {
    setUnavailable(false);
    setQuery(value);
  }
  function locate(id: string) {
    pending.current = id;
    update('');
  }
  useLayoutEffect(() => {
    if (!pending.current) return;
    const id = pending.current;
    pending.current = undefined;
    const target = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-setting-id]') ?? [])
      .find(element => element.dataset.settingId === id);
    if (!target) {
      setUnavailable(true);
      input.current?.focus();
      return;
    }
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'center' });
  }, [query, root]);

  return <div role="search" aria-label="查找设置" className="space-y-2">
    <div className="relative">
      <Search aria-hidden="true" size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"/>
      <Input ref={input} type="search" aria-label="搜索设置" placeholder="搜索设置，如相册、回复、提醒"
        value={query} onChange={event => update(event.target.value)} autoComplete="off"
        className="h-11 rounded-2xl pl-10 pr-11 [&::-webkit-search-cancel-button]:hidden"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            event.stopPropagation();
            update('');
          } else if (event.key === 'Enter' && matches.length && !event.repeat) {
            event.preventDefault();
            locate(matches[0].id);
          }
        }} />
      {query && <Button type="button" variant="ghost" size="icon" aria-label="清空设置搜索"
        className="absolute right-0 top-0 h-11 w-11 rounded-full" onClick={() => { update(''); input.current?.focus(); }}>
        <X aria-hidden="true" size={16}/>
      </Button>}
    </div>
    {term && <div className="max-h-[35dvh] overflow-y-auto overscroll-contain rounded-2xl border border-border-card bg-card p-1">
      <p role="status" className="px-3 py-2 text-xs text-muted">{matches.length
        ? `找到 ${matches.length} 项，选择后定位到原处` : '没有匹配的设置，换个关键词或浏览下方设置。'}</p>
      {matches.map(({ id, label }) => <Button key={id} type="button" variant="ghost"
        className="min-h-11 w-full justify-between rounded-xl text-left" aria-label={'定位到' + label} onClick={() => locate(id)}>
        <span className="truncate">{label}</span><ChevronRight aria-hidden="true" size={16}/>
      </Button>)}
    </div>}
    {unavailable && <p role="status" className="text-sm text-secondary">这项设置已不可用，请重新搜索。</p>}
  </div>;
}
