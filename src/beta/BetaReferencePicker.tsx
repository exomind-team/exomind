import { useEffect, useRef, useState } from 'react';
import { AtSign, Hash, UserRound, Bot, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { BetaClient } from './client';
import { memberChoices, type MemberDirectory, type ObjectReference } from './members';
import { isComposingKey } from '@/ui/app/components/dialog-submit-shortcuts';

interface Choice { id: string; label: string; detail: string; agent?: boolean }
export interface Trigger { prefix: string; start: number; query: string }
interface Props {
  trigger: Trigger;
  profile: string;
  device: string;
  editor: HTMLElement | null;
  directory?: MemberDirectory;
  client: BetaClient;
  error: string;
  onManage(): void;
  onDismiss(): void;
  onPick(ref: ObjectReference, display: string): void;
}

export function BetaReferencePicker({ trigger, profile, device, editor, directory, client, error, onManage, onDismiss, onPick }: Props) {
  const people = trigger.prefix === '@';
  const [blocks, setBlocks] = useState<Choice[]>([]);
  const [message, setMessage] = useState('正在读取最近的时间块…');
  const [index, setIndex] = useState(-1);
  const origin = directory?.members.find(card => card.subject === directory.subject && card.device_id === device && card.active);
  const options = people ? memberChoices(directory?.members ?? []).map(card => ({
    id: card.subject, label: card.alias, agent: card.kind !== 'human',
    detail: [card.program ? '程序' : card.kind === 'human' ? '成员' : 'Agent', card.name, card.subject.slice(0, 8)].join(' · '),
  })) : blocks;
  const query = trigger.query.toLocaleLowerCase();
  const choices = options.filter(option => [option.label, option.detail].some(value => value.toLocaleLowerCase().includes(query))).slice(0, 20);
  const list = useRef<HTMLDivElement>(null);
  const blocked = people && !origin;
  useEffect(() => {
    if (people || !client.timeblocks) return;
    let current = true;
    const timeout = setTimeout(() => { current = false; setMessage('读取超时，请重新输入 #。'); }, 10000);
    void client.timeblocks.nodes(profile, { limit: 100 }).then(page => {
      if (!current) return;
      const choices: Choice[] = [];
      for (const node of page.items) {
        if (node.profile_id !== profile || node.payload.kind !== 'action') continue;
        const action = node.payload.action;
        const block = action.kind === 'start' ? action : action.kind === 'rotate' ? action.next : null;
        if (block) choices.push({ id: node.event_id, label: block.name.replace(/[\r\n]/g, ' ').trim().slice(0, 90) || '未命名时间块',
          detail: new Date(node.effective_at_ms).toLocaleString() + ' · ' + block.block_id.slice(0, 8) });
      }
      setBlocks(choices);
      setMessage('最近 100 条时间块动作中没有匹配项。');
    }, () => { if (current) setMessage('暂时无法读取时间块，请重新输入 #。'); }).finally(() => clearTimeout(timeout));
    return () => { current = false; clearTimeout(timeout); };
  }, [client, profile, people]);
  useEffect(() => setIndex(-1), [trigger.query, trigger.prefix]);
  function choose(option: Choice) {
    const text = trigger.prefix + option.label;
    onPick({ target: option.id, kind: people ? 'member' : 'timeblock', start: trigger.start, length: text.length }, text);
  }
  useEffect(() => {
    if (!editor) return;
    function navigate(event: KeyboardEvent) {
      if (isComposingKey(event)) return;
      const move = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (event.key === 'Escape') onDismiss();
      else if (blocked || !choices.length) return;
      else if (move) {
        const next = (index < 0 ? move > 0 ? 0 : choices.length - 1 : (index + move + choices.length) % choices.length);
        setIndex(next);
        list.current?.children[next]?.scrollIntoView?.({ block: 'nearest' });
      } else if (event.key === 'Enter' && choices[index]) choose(choices[index]);
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    editor.addEventListener('keydown', navigate, true);
    return () => editor.removeEventListener('keydown', navigate, true);
  });
  return <section aria-label={people ? '选择提及成员' : '选择引用时间块'} className="mb-1 rounded-xl border border-border-card bg-card px-2 py-1">
    <div className="flex items-center gap-1 text-xs text-secondary">
      {people ? <AtSign size={15}/> : <Hash size={15}/>}
      <span className="flex-1">{people ? '选中才会提及 · 档案内可见' : '引用最近的时间块'}</span>
      {people && <Button variant="ghost" size="sm" onClick={onManage}>成员管理</Button>}
      <Button variant="ghost" size="icon" aria-label="关闭候选" onClick={onDismiss}><X size={16}/></Button>
    </div>
    {blocked ? <p role="status" className="p-2 text-sm">{error || (directory ? '请先在成员管理中确认并发布自己的署名。' : '正在核对本档案成员…')}</p>
      : !choices.length ? <p role="status" className="p-2 text-sm">{people ? '没有匹配的已确认成员，请核对名片。' : client.timeblocks ? message : '当前服务不支持时间块。'}</p>
      : <div ref={list} className="max-h-[24dvh] overflow-auto">
        {choices.map((option, position) => <button type="button" key={option.id} aria-pressed={index === position}
          className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-surface aria-pressed:bg-surface"
          onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>
          {!people ? <Hash size={16}/> : option.agent ? <Bot size={16}/> : <UserRound size={16}/>}
          <span className="min-w-0 flex-1 break-words text-sm">{option.label}<span className="block text-xs text-secondary">{option.detail}</span></span>
        </button>)}
      </div>}
  </section>;
}
