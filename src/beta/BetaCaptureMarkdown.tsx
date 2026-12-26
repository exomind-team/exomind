import { createContext, useContext, useEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, Reply } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { parseBetaCitationBody, type BetaCitation, type BetaCitationSegment } from './citation-markers';
import type { BetaMessageReferenceIdentity } from './message-references';
import type { Root } from 'mdast';
import type { ObjectReference } from './members';
import type { Plugin } from 'unified';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

type AstNode = {
  type: string;
  url?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  value?: string;
  children?: AstNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, string>;
  };
};

const highlightObsidianSyntax: Plugin<[], Root> = () => (root) => {
  const appendText = (nodes: AstNode[], value: string) => {
    if (!value) return;
    const previous = nodes[nodes.length - 1];
    if (previous?.type === 'text' && typeof previous.value === 'string') {
      previous.value += value;
      return;
    }
    nodes.push({ type: 'text', value });
  };

  const visit = (node: AstNode) => {
    if (!node.children) return;

    const transformed: AstNode[] = [];
    let open: AstNode | null = null;
    let pending: AstNode[] = [];
    for (const child of node.children) {
      if (child.type !== 'text' || typeof child.value !== 'string') {
        if (open) {
          open.children!.push(child);
          pending.push(child);
        } else {
          transformed.push(child);
        }
        continue;
      }

      let offset = 0;
      while (offset < child.value.length) {
        const marker = child.value.indexOf('==', offset);
        if (marker < 0) {
          const tail = child.value.slice(offset);
          if (open) {
            appendText(open.children!, tail);
            appendText(pending, tail);
          } else {
            appendText(transformed, tail);
          }
          offset = child.value.length;
          break;
        }

        const before = child.value.slice(offset, marker);
        if (open) {
          appendText(open.children!, before);
          appendText(pending, before);
          if (open.children!.length > 0) {
            transformed.push(open);
            open = null;
            pending = [];
          } else {
            appendText(transformed, '====');
            open = null;
            pending = [];
          }
        } else {
          appendText(transformed, before);
          open = { type: 'emphasis', data: { hName: 'mark' }, children: [] };
          pending = [{ type: 'text', value: '==' }];
        }
        offset = marker + 2;
      }
    }
    if (open) transformed.push(...pending);

    node.children = transformed;
    for (const child of node.children) visit(child);
  };

  visit(root as unknown as AstNode);
};

const CALLOUT_KINDS = new Set([
  'note', 'abstract', 'summary', 'info', 'todo', 'tip', 'success', 'question',
  'warning', 'failure', 'danger', 'bug', 'example', 'quote',
]);
const CALLOUT_LABELS: Record<string, string> = {
  note: '说明', abstract: '摘要', summary: '总结', info: '信息', todo: '待办', tip: '提示',
  success: '成功', question: '问题', warning: '警告', failure: '失败', danger: '危险',
  bug: '缺陷', example: '示例', quote: '引用',
};

const obsidianCallouts: Plugin<[], Root> = () => (root) => {
  const visit = (node: AstNode) => {
    if (!node.children) return;

    for (const child of node.children) {
      if (child.type === 'blockquote') {
        const firstParagraph = child.children?.find((item) => item.type === 'paragraph');
        const firstText = firstParagraph?.children?.[0];
        if (firstText?.type === 'text' && typeof firstText.value === 'string') {
          const match = /^\[!([A-Z]+)\](?:[+-])?\s*/i.exec(firstText.value);
          const kind = match?.[1].toLowerCase();
          if (match && kind && CALLOUT_KINDS.has(kind)) {
            firstText.value = firstText.value.slice(match[0].length);
            child.data = {
              ...child.data,
              hName: 'aside',
              hProperties: {
                ...child.data?.hProperties,
                'data-callout': kind,
                'aria-label': `${CALLOUT_LABELS[kind] ?? '提示'}提示`,
              },
            };
          }
        }
      }
      visit(child);
    }
  };

  visit(root as unknown as AstNode);
};

function splitLeadingFrontmatter(content: string): { frontmatter: string | null; body: string } {
  const normalized = content.replace(/^\uFEFF/, '');
  const match = /^---[\t ]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[\t ]*(?:\r?\n|$)/.exec(normalized);
  if (!match) return { frontmatter: null, body: normalized };
  return { frontmatter: match[1], body: normalized.slice(match[0].length) };
}

export type BetaCitationMode = 'inline' | 'below' | 'compact';

interface BetaCaptureMarkdownProps {
  content: string;
  objectReferences?: ObjectReference[];
  onObjectReference?: (reference: ObjectReference) => void;
  citationMode?: BetaCitationMode;
  onLocateCitation?: (source: BetaCitation) => void;
  citationSourceLabel?: (source: BetaMessageReferenceIdentity) => string | undefined;
  belowTarget?: HTMLElement | null;
}

type CitationOccurrence = Extract<BetaCitationSegment, { type: 'citation' }>;
interface Projection {
  targets: ObjectReference[];
  body: string;
  mode: BetaCitationMode;
  occurrences: Map<number, CitationOccurrence>;
}

// Let remark determine the actual document structure. Replace only a link whose
// exact source span was recognized by the same scanner as the composer. Lists,
// tables, paragraph breaks, math and code therefore keep their normal grammar.
const projectCitations: Plugin<[Projection], Root> = (projection) => (root) => {
  const detached: AstNode[] = [];
  function visit(node: AstNode) {
    if (!node.children) return;
    const children: AstNode[] = [];
    for (const child of node.children) {
      if (child.type === 'text' && child.value && child.position?.start.offset !== undefined && node.type !== 'link') {
        const offset = child.position.start.offset;
        const end = offset + child.value.length;
        const hits = projection.targets.filter(ref => ref.start >= offset && ref.start + ref.length <= end);
        if (hits.length && projection.body.slice(offset, end) === child.value) {
          let cursor = offset;
          for (const ref of hits) {
            if (ref.start < cursor) continue;
            if (cursor < ref.start) children.push({ type: 'text', value: projection.body.slice(cursor, ref.start) });
            cursor = ref.start + ref.length;
            children.push({ type: 'emphasis', children: [{ type: 'text', value: projection.body.slice(ref.start, cursor) }],
              data: { hName: 'span', hProperties: { 'data-member-offset': String(ref.start) } } });
          }
          if (cursor < end) children.push({ type: 'text', value: projection.body.slice(cursor, end) });
          continue;
        }
      }
      if (child.type === 'link' && child.url?.toLowerCase().startsWith('exomind-citation://')) {
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        const match = start === undefined ? undefined : projection.occurrences.get(start);
        if (match && match.end === end) {
          const token: AstNode = {
            type: 'emphasis', children: [],
            data: { hName: 'span', hProperties: { 'data-beta-citation': String(start) } },
          };
          (projection.mode === 'inline' ? children : detached).push(token);
        } else if (start !== undefined && end !== undefined) {
          children.push({ type: 'text', value: projection.body.slice(start, end) });
        }
      } else {
        visit(child);
        children.push(child);
      }
    }
    node.children = children;
  }
  const tree = root as unknown as AstNode;
  visit(tree);
  if (detached.length > 0 && tree.children) {
    const group: AstNode = {
      type: 'paragraph', children: detached,
      data: { hName: 'div', hProperties: { 'data-beta-citation-group': projection.mode } },
    };
    if (projection.mode === 'below') tree.children.push(group);
    else tree.children.unshift(group);
  }
};

interface CitationView extends BetaCaptureMarkdownProps {
  projection: Projection;
  showOriginal: (citations: BetaCitation[]) => void;
}
const CitationContext = createContext<CitationView | null>(null);

function CitationCard({ citation, view }: { citation: BetaCitation; view: CitationView }) {
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const consumed = useRef(false);
  const clearTimer = () => clearTimeout(timer.current);
  useEffect(() => clearTimer, []);
  const label = citation.kind === 'annotation' ? '批注' : '回复';
  const Icon = citation.kind === 'annotation' ? Pencil : Reply;
  const source = view.citationSourceLabel?.(citation) || citation.eventId;
  const compact = view.projection.mode === 'compact';
  // Compact cards belong to the same group. Read only the sibling card offsets
  // emitted by remark (never derive a source identity from user-visible labels).
  function openOriginal(element: HTMLElement) {
    clearTimer();
    consumed.current = true;
    const siblings = element.closest('[data-beta-citation-group]')?.querySelectorAll('[data-citation-offset]');
    const entries = Array.from(siblings ?? []).flatMap(node => {
      const occurrence = view.projection.occurrences.get(Number(node.getAttribute('data-citation-offset')));
      return occurrence ? [occurrence.citation] : [];
    });
    view.showOriginal(entries.length ? entries : [citation]);
  }
  return (
    <button type="button" aria-label={label + ' · ' + source}
      className={'my-0.5 inline-flex min-w-0 flex-col items-start rounded-lg border border-stone-200 bg-stone-50 px-2 py-1 text-left align-middle text-xs text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200 ' + (compact ? 'max-w-[min(16rem,100%)]' : 'max-w-full')}
      onClick={event => {
        event.stopPropagation();
        if (consumed.current) { consumed.current = false; return; }
        if (view.onLocateCitation) view.onLocateCitation(citation);
        else openOriginal(event.currentTarget);
      }}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); openOriginal(event.currentTarget); }}
      onPointerDown={event => {
        clearTimer();
        consumed.current = false;
        if (event.pointerType === 'touch' || event.pointerType === 'pen') {
          const element = event.currentTarget;
          timer.current = setTimeout(() => openOriginal(element), 550);
        }
      }}
      onPointerCancel={clearTimer} onPointerUp={clearTimer} onPointerLeave={clearTimer}
      onKeyDown={event => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault(); openOriginal(event.currentTarget);
        } else if (event.key === 'Enter' || event.key === ' ') consumed.current = false;
      }}
    >
      <span className="flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap font-medium">
        <Icon className="shrink-0" size={13} aria-hidden="true" />{label}<span className="min-w-0 truncate font-normal text-muted">{source}</span>
      </span>
      <span className={'max-w-full [overflow-wrap:anywhere] ' + (compact ? 'line-clamp-1' : 'line-clamp-3 whitespace-pre-wrap')}>{citation.text}</span>
      {citation.kind === 'annotation' && <span className={'mt-0.5 max-w-full border-l-2 border-[#C75B3A] pl-1.5 [overflow-wrap:anywhere] ' + (compact ? 'line-clamp-1' : 'whitespace-pre-wrap')}>{citation.comment}</span>}
    </button>
  );
}

const markdownComponents = {
  span: ({ node: _node, children, ...props }: HTMLAttributes<HTMLSpanElement> & { node?: unknown; 'data-beta-citation'?: string; 'data-member-offset'?: string }) => {
    const view = useContext(CitationContext);
    const target = view?.projection.targets.find(ref => ref.start === Number(props['data-member-offset']));
    if (target && view?.onObjectReference) return <button type="button" className="font-medium text-brand-accent underline decoration-dotted underline-offset-2"
      onClick={event => { event.stopPropagation(); view.onObjectReference?.(target); }}>{children}</button>;
    const offset = props['data-beta-citation'];
    const occurrence = offset === undefined ? undefined : view?.projection.occurrences.get(Number(offset));
    return view && occurrence
      ? <span data-citation-offset={offset} className="min-w-0 max-w-full"><CitationCard citation={occurrence.citation} view={view} /></span>
      : <span {...props}>{children}</span>;
  },
  div: ({ node: _node, children, ...props }: HTMLAttributes<HTMLDivElement> & { node?: unknown; 'data-beta-citation-group'?: string }) => {
    const view = useContext(CitationContext);
    const mode = props['data-beta-citation-group'];
    if (!mode) return <div {...props}>{children}</div>;
    const group = <div data-beta-citation-group={mode} className="my-1 flex flex-wrap items-start gap-1">{children}</div>;
    return mode === 'below' && view?.belowTarget ? createPortal(group, view.belowTarget) : group;
  },
  h1: ({ children }: { children?: ReactNode }) => <h1 className="my-1 text-base font-semibold leading-snug text-strong">{children}</h1>,
  h2: ({ children }: { children?: ReactNode }) => <h2 className="my-1 text-sm font-semibold leading-snug text-strong">{children}</h2>,
  h3: ({ children }: { children?: ReactNode }) => <h3 className="my-1 text-sm font-semibold leading-snug text-strong">{children}</h3>,
  h4: ({ children }: { children?: ReactNode }) => <h4 className="my-1 text-sm font-semibold text-strong">{children}</h4>,
  h5: ({ children }: { children?: ReactNode }) => <h5 className="my-1 text-xs font-semibold text-strong">{children}</h5>,
  h6: ({ children }: { children?: ReactNode }) => <h6 className="my-1 text-xs font-semibold text-strong">{children}</h6>,
  p: ({ children }: { children?: ReactNode }) => <p className="my-1 break-words [overflow-wrap:anywhere]">{children}</p>,
  ul: ({ children }: { children?: ReactNode }) => <ul className="my-1 list-disc space-y-1 pl-5 marker:text-muted">{children}</ul>,
  ol: ({ children, start }: { children?: ReactNode; start?: number }) => <ol start={start} className="my-1 list-decimal space-y-1 pl-5 marker:text-muted">{children}</ol>,
  li: ({ children }: { children?: ReactNode }) => <li className="pl-0.5">{children}</li>,
  strong: ({ children }: { children?: ReactNode }) => <strong className="font-semibold text-strong">{children}</strong>,
  em: ({ children }: { children?: ReactNode }) => <em className="italic">{children}</em>,
  a: ({ children, href }: { children?: ReactNode; href?: string }) => (
    <a href={href} className="break-all text-primary underline underline-offset-2">{children}</a>
  ),
  blockquote: ({ children }: { children?: ReactNode }) => (
    <blockquote className="my-1 border-l-2 border-input pl-3 text-secondary">{children}</blockquote>
  ),
  aside: ({ children, node: _node, ...props }: HTMLAttributes<HTMLElement> & { node?: unknown }) => (
    <aside {...props} className="my-2 rounded-r-md border-l-4 border-primary bg-surface p-2 text-secondary">
      {children}
    </aside>
  ),
  pre: ({ children }: { children?: ReactNode }) => (
    <pre className="my-2 min-w-0 max-w-full overflow-x-auto rounded-lg bg-surface p-3 text-xs leading-relaxed">
      {children}
    </pre>
  ),
  code: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <code className={`rounded bg-surface px-1 py-0.5 font-mono text-xs ${className ?? ''}`}>
      {children}
    </code>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <div className="my-2 min-w-0 max-w-full overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs leading-relaxed">{children}</table>
    </div>
  ),
  th: ({ children }: { children?: ReactNode }) => <th className="border-b border-input bg-surface px-2 py-1 font-semibold">{children}</th>,
  td: ({ children }: { children?: ReactNode }) => <td className="border-b border-input px-2 py-1 align-top">{children}</td>,
  mark: ({ children }: { children?: ReactNode }) => <mark className="rounded bg-yellow-200 px-0.5 text-gray-900 dark:bg-yellow-600/50 dark:text-yellow-100">{children}</mark>,
  hr: () => <hr className="my-2 border-input" />,
};

/**
 * Safe Markdown rendering for user-authored Beta captures.
 * Raw HTML stays disabled. Obsidian wikilinks are intentionally left as text
 * until Beta has an explicit profile-scoped note/event resolver.
 */
export function BetaCaptureMarkdown(props: BetaCaptureMarkdownProps) {
  const { content, citationMode = 'inline' } = props;
  const { frontmatter, body } = splitLeadingFrontmatter(content);
  const occurrences = useMemo(() => {
    const lookup = new Map<number, CitationOccurrence>();
    for (const segment of parseBetaCitationBody(body)) {
      if (segment.type === 'citation') lookup.set(segment.start, segment);
    }
    return lookup;
  }, [body]);
  const targets = (props.objectReferences ?? []).map(ref => ({ ...ref, start: ref.start - (content.length - body.length) }));
  const projection = { body, mode: citationMode, occurrences, targets };
  const [originals, setOriginals] = useState<BetaCitation[]>([]);

  return (
    <CitationContext.Provider value={{ ...props, projection, showOriginal: setOriginals }}>
    <div className="beta-capture-markdown exomind-selectable min-w-0 max-w-full break-words text-[13px] leading-relaxed [overflow-wrap:anywhere] [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden">
      {frontmatter !== null && (
        <details className="mb-2 text-xs text-muted">
          <summary className="cursor-pointer select-none">文档属性</summary>
          <pre className="my-1 min-w-0 max-w-full overflow-x-auto rounded bg-surface p-2 font-mono">
            {frontmatter}
          </pre>
        </details>
      )}
      {body ? (
        <ReactMarkdown
          skipHtml
          remarkPlugins={[
            [remarkGfm, { singleTilde: false }],
            remarkBreaks,
            remarkMath,
            [projectCitations, projection],
            highlightObsidianSyntax,
            obsidianCallouts,
          ]}
          rehypePlugins={[rehypeKatex]}
          components={markdownComponents}
        >
          {body}
        </ReactMarkdown>
      ) : null}
    </div>
    {originals.length > 0 && <Dialog open onOpenChange={open => { if (!open) setOriginals([]); }}>
      <DialogContent className="max-h-[80dvh] overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <DialogTitle>引用原文</DialogTitle>
        <DialogDescription>引用时保存的文本与批注</DialogDescription>
        {originals.map((c, index) => <div key={index} className="min-w-0 border-l-2 border-stone-300 pl-3">
          <p className="text-xs text-muted">{c.kind === 'reply' ? '回复' : '批注'} · {props.citationSourceLabel?.(c) || c.eventId}</p>
          <p className="whitespace-pre-wrap break-words">{c.text}</p>
          {c.kind === 'annotation' && <p className="mt-1 whitespace-pre-wrap break-words text-secondary">{c.comment}</p>}
        </div>)}
      </DialogContent>
    </Dialog>}
    </CitationContext.Provider>
  );
}
