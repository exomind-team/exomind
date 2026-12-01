export type PreviewLanguage = 'JSON' | 'Markdown' | 'Rust' | 'Python' | 'CSV' | 'Log' | '纯文本';
const languages: Record<string, PreviewLanguage> = {
  json: 'JSON', jsonl: 'JSON', jsonc: 'JSON', ndjson: 'JSON',
  md: 'Markdown', markdown: 'Markdown', mdx: 'Markdown',
  rs: 'Rust', py: 'Python', csv: 'CSV', tsv: 'CSV', log: 'Log',
};

export function previewLanguage(name: string, type: string): PreviewLanguage {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (Object.prototype.hasOwnProperty.call(languages, ext)) return languages[ext];
  const mime = type.split(';', 1)[0].trim().toLowerCase();
  if (mime.endsWith('/json') || mime.endsWith('+json')) return 'JSON';
  if (mime === 'text/markdown') return 'Markdown';
  if (mime === 'text/csv' || mime === 'text/tab-separated-values') return 'CSV';
  return '纯文本';
}

const patterns: Record<Exclude<PreviewLanguage,'纯文本'>, RegExp> = {
  JSON: /("(?:\\.|[^"\\\r\n])*"\s*(?=:))|("(?:\\.|[^"\\\r\n])*")|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b)/g,
  Markdown: /(^ {0,3}#{1,6}(?=\s)|^ {0,3}(?:>|\* |- |\d+\. ))|(\*\*|__|~{2}|\x60+)|(\[[^\]\n]*\]\([^)\n]*\))/gm,
  Rust: /(\/\/[^\r\n]*)|("(?:\\.|[^"\\\r\n])*")|(\b(?:fn|pub|mod|impl|let|mut|use|enum|struct|trait|match|return|if|else|for|while|async|await|true|false|self|Self)\b)/g,
  Python: /(#[^\r\n]*)|("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')|(\b(?:def|class|import|from|as|return|if|elif|else|for|while|in|try|except|with|async|await|None|True|False|yield|pass)\b)/g,
  CSV: /(,|\t)|("(?:[^"]|"")*")|(\b[-+]?\d+(?:\.\d+)?\b)/g,
  Log: /(\b(?:ERROR|WARN|WARNING|FATAL)\b)|(\b(?:INFO|DEBUG|TRACE)\b)|(\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2})?)/gi,
};

/** All tokens are displayed as React text nodes; paging limits the input size. */
type HighlightToken = { text: string; style?: 'accent' | 'string' | 'keyword' };
export function highlightPreviewPage(text: string, language: PreviewLanguage): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  if (language === '纯文本') return [{ text }];
  let start = 0;
  for (const match of text.matchAll(patterns[language])) {
    const index = match.index!;
    if (start < index) tokens.push({ text: text.slice(start, index) });
    tokens.push({ text: match[0], style: match[1] ? 'accent' : match[2] ? 'string' : 'keyword' });
    start = index + match[0].length;
  }
  if (start < text.length) tokens.push({ text: text.slice(start) });
  return tokens;
}
