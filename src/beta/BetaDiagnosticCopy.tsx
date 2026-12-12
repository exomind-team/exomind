import { useState } from 'react';
import { Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { writeBetaMessageClipboard } from './beta-message-clipboard';

/** The caller owns the allowlist and keys this control to the inspected object.
 * A failed write keeps the exact submitted snapshot, even as polling continues. */
export function BetaDiagnosticCopy({ label, snapshot, copyText = writeBetaMessageClipboard, success }: {
  label: string;
  snapshot: () => string;
  copyText?: (text: string) => Promise<void>;
  success?: string;
}) {
  const [result, setResult] = useState<'idle' | 'writing' | 'copied' | { fallback: string }>('idle');
  async function copy() {
    if (result === 'writing') return;
    const text = snapshot();
    setResult('writing');
    try {
      await copyText(text);
      setResult('copied');
    } catch {
      setResult({ fallback: text });
    }
  }
  return <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
    <Button type="button" variant="ghost" size="sm" className="min-h-9" disabled={result === 'writing'}
      aria-busy={result === 'writing'} onClick={() => void copy()}>
      <Copy size={14} aria-hidden="true"/>复制{label}诊断
    </Button>
    {result === 'writing' && <span role="status" className="text-secondary">正在复制…</span>}
    {result === 'copied' && <span role="status" className="text-secondary">{success ?? `${label}诊断已复制`}</span>}
    {typeof result === 'object' && <div className="min-w-0 basis-full space-y-1">
      <p role="alert" className="text-destructive">{label}诊断复制失败，可手动复制下方内容或重试。</p>
      <Textarea aria-label={`脱敏${label}诊断`} readOnly value={result.fallback} className="min-h-28 select-text text-xs"
        onFocus={event => event.currentTarget.select()}/>
      <Button type="button" variant="ghost" size="sm" onClick={() => setResult('idle')}>收起诊断</Button>
    </div>}
  </div>;
}
