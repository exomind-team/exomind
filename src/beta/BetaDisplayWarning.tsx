/** Display-preference failure banner. The Android Activity owns the system
 * bars and keeps its own state, so a failed startup JNI call is not evidence
 * that the current fullscreen state is wrong. The banner therefore reports
 * the failed write, offers a retry, and stays dismissible. */
export function BetaDisplayWarning({ error, retrying, onRetry, onDismiss }: {
  error: string;
  retrying: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  return <div role="alert" data-testid="beta-display-warning"
    className="flex shrink-0 flex-wrap items-center gap-2 bg-page px-5 py-2 text-sm text-destructive dark:bg-page-dark">
    <p className="min-w-0 flex-1">系统栏显示设置未能应用：{error}</p>
    <button type="button" data-testid="beta-display-retry" disabled={retrying}
      className="rounded-md border border-border-page px-2 py-1 text-xs disabled:opacity-60"
      onClick={onRetry}>{retrying ? '正在重试…' : '重试'}</button>
    <button type="button" data-testid="beta-display-dismiss"
      className="rounded-md border border-border-page px-2 py-1 text-xs" onClick={onDismiss}>忽略</button>
  </div>;
}
