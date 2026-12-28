import { Tooltip } from '@/components/ui/tooltip';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Settings, Target, UsersRound, Waypoints } from 'lucide-react';
import { AlphaDesktopShellView, AlphaDesktopSidebarView, AlphaMobileShellView } from '@/ui/app/components/AlphaAppShellView';
import { useIsDesktop } from '@/ui/app/hooks/useIsDesktop';
import { observeBetaCompactEditing } from './compact-editing';
import { useBetaDesktopAdaptiveEnabled } from './preferences';
import { betaBrandLabel } from './app-identity';
import { useWindowSession } from './window-session';

export type BetaSection = 'now' | 'sync' | 'manage' | 'settings';

// The journal needs to know whether the shell already supplies navigation.
// It must not independently subscribe to the breakpoint or layout preference.
const DesktopNavigation = createContext(false);
export function useDesktopNavigation() {
  return useContext(DesktopNavigation);
}
const NAVIGATION = [
  { key: 'now' as const, title: '当下', icon: Target },
  { key: 'sync' as const, title: '同步', icon: Waypoints },
  { key: 'manage' as const, title: '管理', icon: UsersRound },
  { key: 'settings' as const, title: '设置', icon: Settings },
];
const SIDEBAR_KEY = 'exomind:beta:sidebar-collapsed';

// Reparenting a contenteditable collapses a *live* DOM Range in Chromium.
// Snapshot its two ends, not its text, and never apply it to a replacement editor.
function workspaceFocus(host: HTMLElement) {
  const active = host.ownerDocument.activeElement;
  if (!(active instanceof HTMLElement) || !host.contains(active)) return null;
  const selection = active.isContentEditable ? active.ownerDocument.getSelection() : null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection ?? {};
  return () => {
    if (!host.contains(active) || active.closest('[hidden], [inert]')) return;
    active.focus({ preventScroll: true });
    if (selection && anchorNode && focusNode && anchorOffset !== undefined && focusOffset !== undefined
      && active.ownerDocument.activeElement === active && active.contains(anchorNode) && active.contains(focusNode)) {
      const length = (node: Node) => node.nodeType === Node.TEXT_NODE ? node.nodeValue?.length ?? 0 : node.childNodes.length;
      if (anchorOffset <= length(anchorNode) && focusOffset <= length(focusNode)) {
        selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      }
    }
  };
}
export function BetaAppShell({ section, onSectionChange, profileName, onProfileClick, now, sync, settings, management }: {
  section: BetaSection;
  onSectionChange: (section: BetaSection) => void;
  profileName: string;
  onProfileClick: () => void;
  now: ReactNode;
  sync: ReactNode;
  settings: ReactNode;
  management?: ReactNode;
}) {
  const independent = useWindowSession()?.active.primary === false;
  const wide = useIsDesktop(1024);
  const desktop = useBetaDesktopAdaptiveEnabled() && wide;
  const [compactEditing, setCompactEditing] = useState(false);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem(SIDEBAR_KEY) === 'true'; } catch { return false; } });
  const [preferenceError, setPreferenceError] = useState('');
  const [workspaceHost] = useState(() => {
    const host = document.createElement('div'); host.className = 'h-full min-h-0 overflow-hidden'; return host;
  });
  const mountPoint = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef<(() => void) | null>(null);
  const attachWorkspace = useCallback((node: HTMLDivElement | null) => {
    mountPoint.current = node;
    if (!node) {
      restoreFocus.current = workspaceFocus(workspaceHost);
      return;
    }
    node.append(workspaceHost);
    restoreFocus.current?.();
    restoreFocus.current = null;
  }, [workspaceHost]);
  // A breakpoint changes only the shell's placement. The sole writer/Chat
  // portal keeps its identity and Web Lock while moving between shell mains.
  useEffect(() => { mountPoint.current?.append(workspaceHost); return () => workspaceHost.remove(); }, [workspaceHost]);
  useEffect(() => {
    if (desktop) { setCompactEditing(false); return; }
    return observeBetaCompactEditing(workspaceHost, setCompactEditing);
  }, [desktop, workspaceHost]);
  const items = NAVIGATION.filter(item => item.key !== 'manage' || management).map(item => ({ ...item, active: section === item.key }));
  const select = (next: BetaSection) => {
    if (next === section) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('[data-beta-view]')) active.blur();
    onSectionChange(next);
  };
  if (independent) return <section data-beta-view="now" className="h-full min-h-0 overflow-hidden">{now}</section>;
  const content = <>
    {preferenceError && <p role="alert" className="px-5 py-2 text-xs text-destructive">{preferenceError}</p>}
    {/* Navigation changes visibility, not the sole draft writer's lifecycle. */}
    <section data-beta-view="now" hidden={section !== 'now'} className={section === 'now' ? 'h-full min-h-0 overflow-hidden' : 'hidden'}>{now}</section>
    <section data-beta-view="sync" hidden={section !== 'sync'} className={section === 'sync' ? 'h-full min-h-0 overflow-hidden' : 'hidden'}>{sync}</section>
    {section === 'manage' && <section data-beta-view="manage" className="h-full min-h-0 overflow-hidden">{management}</section>}
    <section data-beta-view="settings" hidden={section !== 'settings'} className={section === 'settings' ? 'h-full min-h-0 overflow-hidden' : 'hidden'}>{settings}</section>
  </>;
  const renderNavigationItem = (item: typeof items[number], view: { className: string; children: ReactNode; testId?: string }) =>
    <Tooltip content={item.title}><button type="button" data-testid={view.testId} aria-label={item.title} aria-current={item.active ? 'page' : undefined}  className={view.className} onClick={() => select(item.key)}>{view.children}</button></Tooltip>;
  const slot=<div ref={attachWorkspace} data-beta-now-desktop={section==='now'&&desktop?'true':undefined} className="h-full min-h-0 overflow-hidden"/>;
  // The now page is a full-height journal. Phones keep the immersive column;
  // desktop keeps the β27 collapsible sidebar so navigation and the journal
  // share one persistent workspace.
  const immersive = section === 'now' && !desktop;
  const shell=immersive
    ? <div data-beta-now-shell className="h-full min-h-0 bg-[#FAF7F5] dark:bg-[#0C0A09]">{slot}</div>
    : !desktop?<AlphaMobileShellView items={items} fillContainer fullscreen={compactEditing} renderNavigationItem={renderNavigationItem}>{slot}</AlphaMobileShellView>
    :<AlphaDesktopShellView fillContainer sidebar={<AlphaDesktopSidebarView items={items} collapsed={collapsed}
    subtitle={betaBrandLabel} brand={<img src="/icons/32x32.png" width={28} height={28} alt="外心" draggable={false}/>} renderNavigationItem={renderNavigationItem}
    onToggleCollapsed={() => {
      setCollapsed(!collapsed);
      try { localStorage.setItem(SIDEBAR_KEY, String(!collapsed)); setPreferenceError(''); }
      catch { setPreferenceError('侧边栏已切换，但显示设置未能保存；本窗口仍可继续使用'); }
    }}
    footer={<button type="button" aria-label={`当前档案：${profileName || '未打开档案'}`} onClick={onProfileClick} className={collapsed ? 'flex w-full justify-center rounded-md px-2 py-2 transition-colors hover:bg-[hsl(var(--sidebar-accent))]' : 'flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-[hsl(var(--sidebar-accent))]'}>
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--sidebar-accent))] text-xs font-semibold text-[hsl(var(--sidebar-accent-foreground))]" aria-hidden="true">{profileName.trim().charAt(0) || '?'}</div>
      {!collapsed && <div className="min-w-0"><p className="truncate text-sm font-medium">{profileName || '未打开档案'}</p><p className="truncate text-xs text-[hsl(var(--sidebar-muted))]">本机档案</p></div>}
    </button>}/>}>{slot}</AlphaDesktopShellView>;
  return <>{shell}<DesktopNavigation.Provider value={desktop}>
    {createPortal(content, workspaceHost, 'beta-workspace')}
  </DesktopNavigation.Provider></>;
}
