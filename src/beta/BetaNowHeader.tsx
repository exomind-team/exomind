import { useEffect, useState } from 'react';
import { Ellipsis, Moon, Search, Settings, Sun, Waypoints } from 'lucide-react';
import { setBetaTheme, useBetaTheme, type BetaTheme } from './preferences';
import { useManagementNavigation } from './BetaManagement';
import { useWindowSession } from './window-session';

function useResolvedDark(theme: BetaTheme): boolean {
  const [systemDark, setSystemDark] = useState(() => typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    if (theme !== 'system' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const change = () => setSystemDark(query.matches);
    change();
    query.addEventListener?.('change', change);
    return () => query.removeEventListener?.('change', change);
  }, [theme]);
  return theme === 'dark' || theme === 'system' && systemDark;
}

function dateSubtitle(nowMs: number): string {
  const date = new Date(nowMs);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** Icon-led journal header. High-frequency destinations (sync, settings) stay
 * directly visible; only low-frequency entries live behind the more menu. */
export function BetaNowHeader({ profileName, now, onOpenRecords, onOpenSearch, onOpenTimer, onProfile, onSync, onSettings, onMembers, showDestinations = true }: {
  onMembers?: () => void;
  profileName: string;
  now: number;
  onOpenRecords: () => void;
  onOpenSearch: () => void;
  onOpenTimer: () => void;
  onProfile?: () => void;
  onSync?: () => void;
  onSettings: () => void;
  /** Desktop keeps sync/settings in the sidebar; phones keep them here. */
  showDestinations?: boolean;
}) {
  const theme = useBetaTheme();
  const dark = useResolvedDark(theme);
  const management = useManagementNavigation();
  const session = useWindowSession();
  const [themeError, setThemeError] = useState(false);
  const toggleTheme = () => {
    try { setBetaTheme(dark ? 'light' : 'dark'); setThemeError(false); }
    catch { setThemeError(true); }
  };
  return <><header className="beta-now-top" data-testid="beta-now-header">
    <div className="beta-now-brand">
      {management ? <button type="button" className="beta-now-mark" aria-label="打开我的身份" title="打开我的身份" onClick={management.openIdentity}>我</button>
        : <div className="beta-now-mark" aria-hidden="true">外</div>}
      <div className="beta-now-brand-copy"><b>外心 · 记录</b><small>{profileName || '未打开档案'} · {dateSubtitle(now)}</small></div>
    </div>
    <div className="beta-now-top-actions">
      <button type="button" className="beta-now-icon-btn" data-testid="beta-now-search"
        aria-label="搜索记录" title="搜索记录" onClick={onOpenSearch}><Search size={17} aria-hidden="true" /></button>
      <button type="button" className="beta-now-icon-btn" data-testid="beta-now-theme"
        aria-label={`切换到${dark ? '亮色' : '暗色'}主题`} title={`切换到${dark ? '亮色' : '暗色'}主题`} onClick={toggleTheme}>
        {dark ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
      </button>
      {showDestinations && onSync
        ? <button type="button" className="beta-now-icon-btn" data-testid="beta-now-sync"
          aria-label="同步" title="同步" onClick={onSync}><Waypoints size={17} aria-hidden="true" /></button>
        : null}
      {showDestinations
        ? <button type="button" className="beta-now-icon-btn" data-testid="beta-now-settings"
          aria-label="设置" title="设置" onClick={onSettings}><Settings size={17} aria-hidden="true" /></button>
        : null}
      <details className="beta-now-menu" onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.preventDefault();
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus({ preventScroll: true });
      }} onBlur={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }} onClickCapture={event => {
        if (!(event.target instanceof Element) || !event.target.closest('button')) return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus({ preventScroll: true });
      }}>
        <summary className="beta-now-icon-btn" data-testid="beta-now-more" aria-label="更多" title="更多">
          <Ellipsis size={17} aria-hidden="true" />
        </summary>
        <div className="beta-now-menu-body">
          {session && <button type="button" className="beta-now-ghost" onClick={() => void session.action({ kind: 'new' })}>新建登录窗口</button>}
          {onMembers && <button type="button" className="beta-now-ghost" onClick={onMembers}>提到我</button>}
          <button type="button" className="beta-now-ghost" onClick={onOpenRecords}>记录选项</button>
          <button type="button" className="beta-now-ghost" onClick={onOpenTimer}>时间块</button>
          {onProfile && <button type="button" className="beta-now-ghost" aria-label={`打开档案：${profileName || '未打开档案'}`} onClick={onProfile}>打开档案：{profileName || '未打开档案'}</button>}
        </div>
      </details>
    </div>
  </header>
    {themeError && <p className="px-4 py-1 text-xs text-destructive" role="alert">主题未能保存，请检查本机存储后再点主题按钮重试。</p>}
  </>;
}
