import { editComposer, readComposer, readComposerSelection, selectComposer } from './composer-dom';
import { memoryIntentJournal } from './timeblock-ui-fixtures';
import { asyncDraftLocks, chooseBetaProfile, deferred, expectBetaProfile, fakeClient, openBetaRecordsDrawer } from './fixtures';
import { selectField } from './select-field';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BetaApp } from '@/beta/BetaApp';
import type { BetaClient, BetaEvent, BetaQuery } from '@/beta/client';
import type { BetaTimelineItem, BetaTimelinePage } from '@/beta/timeblocks-types';
import { buildBetaMessageReferenceLine, buildBetaMessageReferenceUri } from '@/beta/message-references';
import { parseBetaCitationBody, parseBetaCitationMarker, serializeBetaCitation } from '@/beta/citation-markers';

const PROFILE = '11111111-1111-4111-8111-111111111111';
const OTHER_PROFILE = '44444444-4444-4444-8444-444444444444';
const EVENT = '22222222-2222-4222-8222-222222222222';
const TARGET = '33333333-3333-4333-8333-333333333333';
const DEVICE = '55555555-5555-4555-8555-555555555555';
const BLOCK = '66666666-6666-4666-8666-666666666666';
const DIGEST = 'a'.repeat(64);
const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

function eventRecord(profileId: string, eventId: string, text: string, localSeq = 1): BetaEvent {
  return {
    event_id: eventId,
    profile_id: profileId,
    device_id: 'device-a',
    author_id: 'device-a',
    author_kind: 'human',
    occurred_at_ms: 1234,
    text,
    tags: [],
    digest: 'a'.repeat(64),
    local_seq: localSeq,
  };
}

function typedTimelineFact(kind: 'timeblock' | 'summary/1' | 'agent_summary/1'): BetaTimelineItem {
  if (kind === 'timeblock') return {
    kind,
    record: {
      event_id: TARGET, profile_id: PROFILE, device_id: DEVICE,
      source: { kind: 'human', author_id: DEVICE, owner_generation: null }, parents: [],
      occurred_at_ms: 1234, effective_at_ms: 1234,
      clock: { epoch_id: DEVICE, elapsed_ms: 0 },
      payload: { kind: 'action', action: { kind: 'pause', block_id: BLOCK } },
      digest: DIGEST, local_seq: 1,
    },
  } as unknown as BetaTimelineItem;
  if (kind === 'summary/1') return {
    kind,
    record: {
      event_id: TARGET, profile_id: PROFILE, device_id: DEVICE, author_id: DEVICE,
      task_id: '77777777-7777-4777-8777-777777777777', run_id: '88888888-8888-4888-8888-888888888888',
      attempt_id: '99999999-9999-4999-8999-999999999999', owner_generation: 1,
      owner_control_event_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', artifact_kind: 'review',
      snapshot: {
        selection: { block_ids: [], from_ms: 0, to_ms: 1234, selected_original_ids: [] },
        sources: [], feedback_ids: [], origin_heads: [], through: 1, input_encoded_bytes: 1, materials: [],
        coverage: { page_limit: false, input_byte_limit: false, omitted_source_ids: [], read_failures: [], missing_parents: [], metadata_only: [], unread_originals: [], remote_visibility: 'unknown' },
        digest: DIGEST,
      },
      output: {
        narrative: '保存的 AI 总结正文', evidence: [], read_original_ids: [],
        model: { provider: 'fixture', model: 'fixture', role_config_digest: DIGEST, request_input_digest: DIGEST, prompt_template: 'fixture', include_suggestions: false, max_output_tokens: 64, requested_model: 'fixture' },
        usage: { input_tokens: null, output_tokens: null, provider_request_id: null },
      },
      supersedes_artifact_id: null, occurred_at_ms: 1234, digest: DIGEST, local_seq: 1,
    },
  } as unknown as BetaTimelineItem;
  return {
    kind,
    record: {
      event_id: TARGET, profile_id: PROFILE, device_id: DEVICE,
      producer_agent_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', occurred_at_ms: 1234,
      snapshot: {
        observed_through: 1, sources: [{ event_id: EVENT, kind: 'capture', digest: DIGEST }],
        input_encoded_bytes: 1, materials: [],
        coverage: { scope: 'explicit_sources', source_delivery: 'not_attested', remote_visibility: 'unknown', unread_original_ids: [] },
        digest: DIGEST,
      },
      narrative: '外部 Agent 总结正文', evidence: [EVENT], digest: DIGEST, local_seq: 1,
    },
  } as unknown as BetaTimelineItem;
}

function profileClient() {
  const client = fakeClient();
  client.profiles.mockResolvedValue([
    { profile_id: PROFILE, display_name: '当前档案' },
    { profile_id: OTHER_PROFILE, display_name: '另一档案' },
  ]);
  return client;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: asyncDraftLocks() });
});

afterEach(() => {
  cleanup();
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
  else Reflect.deleteProperty(navigator, 'locks');
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('Beta message actions in the record workspace', () => {
  it('opens and closes actions from plain text or bubble padding while preserving active selection', async () => {
    const client = profileClient();
    const body = '可选择的合成正文';
    client.eventsPage.mockResolvedValueOnce({ items: [eventRecord(PROFILE, EVENT, body)], next_before: null, highwater: 1 });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient} />);

    await screen.findByRole('textbox', { name: '记录当下' });
    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    const row = screen.getByTestId('new-mobile-user-message-row');
    const bubble = within(row).getByTestId('beta-message-bubble');
    const trigger = within(row).getByRole('button', { name: '显示消息操作' });

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger.className).not.toContain('absolute');
    expect(trigger.className).not.toContain('group-hover');
    expect(within(row).queryByRole('button', { name: '回复' })).not.toBeInTheDocument();
    fireEvent.click(bubble);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByText(body));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByText(body));
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(within(row).getByRole('button', { name: '回复' })).toBeVisible();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(screen.getByText(body));
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.click(bubble);
    fireEvent.click(screen.getByText(body));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    selection?.removeAllRanges();
    fireEvent.click(screen.getByText(body), { ctrlKey: true });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('leaves a real markdown link in charge of its click', async () => {
    const client = profileClient();
    client.eventsPage.mockResolvedValueOnce({ items: [eventRecord(PROFILE, EVENT, '[查看出处](#local-source)')], next_before: null, highwater: 1 });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient}/>);
    const link = await screen.findByRole('link', { name: '查看出处' });
    fireEvent.click(link);
    expect(screen.getByRole('button', { name: '显示消息操作' })).toHaveAttribute('aria-expanded', 'false');
  });

  it.each([
    { kind: 'timeblock' as const, body: '暂停时间块' },
    { kind: 'summary/1' as const, body: '保存的 AI 总结正文' },
    { kind: 'agent_summary/1' as const, body: '外部 Agent 总结正文' },
  ])('uses the same $kind row for history actions and the location peek', async ({ kind, body }) => {
    const target = typedTimelineFact(kind);
    const sourceText = buildBetaMessageReferenceLine({ profileId: PROFILE, eventId: TARGET, text: '定位摘要' });
    const source = { kind: 'capture' as const, record: eventRecord(PROFILE, EVENT, sourceText, 2) };
    const timelinePage = vi.fn(async (_profileId: string, _query: BetaQuery): Promise<BetaTimelinePage> => ({
      items: [source, target], next_before: null, highwater: 2,
    }));
    const timelineEvent = vi.fn(async (_profileId: string, _eventId: string): Promise<BetaTimelineItem | null> => target);
    const client = { ...profileClient(), timelinePage, timelineEvent };
    const writeText = vi.fn(async (_value: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client} />);

    const editor = await screen.findByRole('textbox', { name: '记录当下' });
    const history = screen.getByLabelText('记录历史');
    await waitFor(() => expect(history).toHaveAttribute('aria-busy', 'false'));
    await waitFor(() => expect(document.querySelector(`[data-event-id="${TARGET}"][data-timeline-kind="${kind}"]`)).not.toBeNull());
    const historyTarget = document.querySelector(`[data-event-id="${TARGET}"][data-timeline-kind="${kind}"]`) as HTMLElement;
    expect(historyTarget).toBeInTheDocument();
    const historyToggle = within(historyTarget).getByRole('button', { name: '显示消息操作' });
    fireEvent.click(within(historyTarget).getByTestId('beta-message-bubble'));
    expect(historyToggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(within(historyTarget).getByRole('button', { name: '复制消息正文' }));
    await waitFor(() => expect(writeText).toHaveBeenNthCalledWith(1, body));
    expect(within(historyTarget).queryByRole('button', { name: '引用消息' })).toBeNull();
    fireEvent.click(within(historyTarget).getByRole('button', { name: '回复' }));
    expect(parseBetaCitationMarker(readComposer(editor))).toMatchObject({ kind: 'reply', profileId: PROFILE, eventId: TARGET, text: body });

    await waitFor(() => expect(document.querySelector(`[data-event-id="${EVENT}"]`)).not.toBeNull());
    const sourceRow = document.querySelector(`[data-event-id="${EVENT}"]`) as HTMLElement;
    fireEvent.click(within(sourceRow).getByRole('button', { name: /在外心档案内回看原文：定位摘要/ }));
    const location = await screen.findByRole('region', { name: '外心档案内引用定位结果' });
    expect(location).toHaveTextContent('已在当前外心档案内找到引用原文');
    const sameFactRows = document.querySelectorAll(`[data-event-id="${TARGET}"][data-timeline-kind="${kind}"]`);
    expect(sameFactRows).toHaveLength(1);
    const locatedRow = sameFactRows[0] as HTMLElement;
    expect(history.contains(locatedRow)).toBe(true);
    expect(location).not.toContainElement(locatedRow);
    expect(locatedRow).toHaveAttribute('data-message-located', 'true');
    fireEvent.click(within(locatedRow).getByRole('button', { name: '显示消息操作' }));
    fireEvent.click(within(locatedRow).getByRole('button', { name: '复制消息正文' }));
    await waitFor(() => expect(writeText).toHaveBeenNthCalledWith(2, body));
  });

  it('renders saved message tags as accessible hollow pills below the bubble', async () => {
    const client = profileClient();
    client.eventsPage.mockResolvedValueOnce({
      items: [{ ...eventRecord(PROFILE, EVENT, '带标签的合成正文'), tags: ['focus', '跨端 同步'] }],
      next_before: null,
      highwater: 1,
    });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient} />);

    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    await waitFor(() => expect(document.querySelector(`[data-event-id="${EVENT}"]`)).not.toBeNull());
    const row = document.querySelector(`[data-event-id="${EVENT}"]`) as HTMLElement;
    const tagList = within(row).getByRole('list', { name: '消息标签' });
    const pills = within(tagList).getAllByTestId('beta-message-tag');
    expect(pills.map(pill => pill.textContent)).toEqual(['focus', '跨端 同步']);
    for (const pill of pills) {
      expect(pill.className).toContain('rounded-full');
      expect(pill.className).toContain('border');
      expect(pill.className).toContain('bg-transparent');
    }
    expect(tagList.compareDocumentPosition(within(row).getByTestId('beta-message-bubble')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('quotes an attachment-only capture by name while keeping empty body copy disabled', async () => {
    const client = profileClient();
    const attachment = {
      original_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      sha256: 'b'.repeat(64), byte_length: 12, file_name: 'receipt.pdf', media_type: 'application/pdf',
    };
    const record = { ...eventRecord(PROFILE, EVENT, ''), originals: [attachment] };
    client.eventsPage.mockResolvedValueOnce({ items: [record], next_before: null, highwater: 1 });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient} />);

    const editor = await screen.findByRole('textbox', { name: '记录当下' });
    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    const row = screen.getByTestId('new-mobile-user-message-row');
    const toggle = within(row).getByRole('button', { name: '显示消息操作' });
    expect(toggle.className).toContain('opacity-100');
    expect(toggle.className.split(/\s+/)).not.toContain('pointer-events-none');
    fireEvent.click(toggle);
    expect(within(row).getByRole('button', { name: '复制消息正文' })).toBeDisabled();
    fireEvent.click(within(row).getByRole('button', { name: '回复' }));
    expect(parseBetaCitationMarker(readComposer(editor))).toMatchObject({
      profileId: PROFILE, eventId: EVENT, kind: 'reply', text: '附件名：receipt.pdf',
    });
    expect(editor).toHaveTextContent('receipt.pdf');
    expect(readComposer(editor)).not.toContain(attachment.original_id);
  });

  it('copies the original body and scoped link, quotes into the current draft, and removes only that quote', async () => {
    const client = profileClient();
    const body = '原消息正文\n保留换行';
    client.eventsPage.mockResolvedValueOnce({ items: [eventRecord(PROFILE, EVENT, body)], next_before: null, highwater: 1 });
    const writeText = vi.fn(async (_value: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient} />);

    const editor = await screen.findByRole('textbox', { name: '记录当下' });
    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    editComposer(editor, '先写下的内容');
    selectComposer(editor, 1, 3);
    const row = screen.getByTestId('new-mobile-user-message-row');
    fireEvent.click(within(row).getByRole('button', { name: '显示消息操作' }));
    fireEvent.click(within(row).getByRole('button', { name: '复制消息正文' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(body));
    fireEvent.click(within(row).getByRole('button', { name: '复制外心档案内定位链接' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(buildBetaMessageReferenceUri({ profileId: PROFILE, eventId: EVENT })));
    expect(within(row).queryByRole('button', { name: '引用消息' })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: '回复' }));
    const marker = readComposer(editor).slice(1, -5);
    expect(parseBetaCitationMarker(marker)).toMatchObject({ kind: 'reply', profileId: PROFILE, eventId: EVENT, text: body });
    expect(readComposer(editor)).toBe('先' + marker + '写下的内容');
    await waitFor(() => expect(readComposerSelection(editor)).toEqual({ start: marker.length + 1, end: marker.length + 1 }));
    expect(document.activeElement).toBe(editor);
    fireEvent.click(within(editor).getByRole('button', { name: /移除回复/ }));
    expect(readComposer(editor)).toBe('先写下的内容');

    const referenceLine = buildBetaMessageReferenceLine({ profileId: PROFILE, eventId: EVENT, text: body });
    editComposer(editor, referenceLine + '\n\n旧草稿');
    expect(screen.getByRole('region', { name: '草稿中的外心档案内引用' })).toHaveTextContent('原消息正文');
    fireEvent.click(screen.getByRole('button', { name: '档案内引用如何保存' }));
    expect(screen.getByText(/只用于外心档案内定位/)).toBeInTheDocument();

    editComposer(editor, referenceLine + '\n期间继续输入的内容');
    fireEvent.click(screen.getByRole('button', { name: /从草稿移除引用/ }));
    expect(readComposer(editor)).toBe('期间继续输入的内容');
    expect(screen.queryByRole('region', { name: '草稿中的外心档案内引用' })).not.toBeInTheDocument();
  });

  it('replies to the immediate event without nesting encoded markers or changing a historical quote', async () => {
    const client = profileClient();
    const marker = serializeBetaCitation({ profileId: PROFILE, eventId: TARGET, kind: 'reply', text: '更早的记录',
      start: 0, end: 5, prefix: '', suffix: '' });
    const legacy = buildBetaMessageReferenceLine({ profileId: PROFILE, eventId: TARGET, text: '早期格式' });
    client.eventsPage.mockResolvedValueOnce({
      items: [eventRecord(PROFILE, EVENT, marker + '最新意见', 2), eventRecord(PROFILE, TARGET, legacy + '\n\n历史意见')],
      next_before: null, highwater: 2,
    });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient} />);
    const editor = await screen.findByRole('textbox', { name: '记录当下' });
    await screen.findByText('最新意见');
    for (const id of [EVENT, TARGET]) {
      const row = within(document.querySelector(`[data-event-id="${id}"]`) as HTMLElement);
      fireEvent.click(row.getByRole('button', { name: '显示消息操作' }));
      fireEvent.click(row.getByRole('button', { name: '回复' }));
    }
    expect(parseBetaCitationBody(readComposer(editor))).toMatchObject([
      { type: 'citation', citation: { eventId: EVENT, text: '最新意见', start: marker.length } },
      { type: 'citation', citation: { eventId: TARGET, text: '历史意见', start: legacy.length + 2 } },
    ]);
    expect(readComposer(editor)).not.toMatch(/exomind-beta|exomind-citation%3A/);
  });

  it.each([
    ['🙂正文', '正文', '引用片段与当前正文一致'],
    ['🙂别处', '正文', '原选区与当前正文不一致'],
    ['', '附件名：receipt.pdf', '该记录只有附件，引用的是附件信息'],
    ['', '另一条消息的内容', '该记录只有附件，无法核实所引文字'],
  ])('distinguishes the saved excerpt from the actual attachment source: %s', async (body, text, outcome) => {
    const client = profileClient();
    const start = body ? 2 : 0;
    const marker = serializeBetaCitation({ profileId: PROFILE, eventId: TARGET, kind: 'reply', text,
      start, end: start + text.length, prefix: '', suffix: '' });
    const attachment = { original_id: BLOCK, sha256: DIGEST, byte_length: 12, file_name: 'receipt.pdf', media_type: 'application/pdf' };
    client.eventsPage.mockResolvedValue({ items: [eventRecord(PROFILE, EVENT, marker, 3), eventRecord(PROFILE, BLOCK, '🙂正文', 2),
      { ...eventRecord(PROFILE, TARGET, body), originals: [attachment] }], next_before: null, highwater: 3 });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient}/>);
    const editor = await screen.findByRole('textbox', { name: '记录当下' });
    editComposer(editor, '未发送的原稿');
    fireEvent.click(await screen.findByRole('button', { name: /^回复 ·/ }));
    const result = await screen.findByRole('region', { name: '外心档案内引用定位结果' });
    expect(result).toHaveTextContent(outcome);
    expect(document.querySelector('[data-message-located="true"]')).toHaveAttribute('data-event-id', TARGET);
    fireEvent.click(within(result).getByRole('button', { name: '回到原阅读位置' }));
    expect(readComposer(editor)).toBe('未发送的原稿');
  });

  it('renders reference links inside the synthetic source message bubble', async () => {
    const quoted = buildBetaMessageReferenceLine({ profileId: PROFILE, eventId: TARGET, text: '合成来源摘要\n合成尾文本' });
    const client = profileClient();
    client.eventsPage.mockResolvedValueOnce({ items: [eventRecord(PROFILE, EVENT, '正文开头\n\n' + quoted)], next_before: null, highwater: 1 });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient} />);

    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    await waitFor(() => expect(document.querySelector(`[data-event-id="${EVENT}"]`)).not.toBeNull());
    const row = document.querySelector(`[data-event-id="${EVENT}"]`) as HTMLElement;
    const linkCard = within(row).getByRole('region', { name: '消息中的外心档案内引用原文' });
    expect(linkCard.closest('.bg-user-bubble')).toBeTruthy();
    expect(within(linkCard).getByText('合成来源摘要')).toBeInTheDocument();
    expect(within(linkCard).getByRole('button', { name: /档案内回看/ })).toBeEnabled();
  });

  it('keeps a synthetic long JSON row content-sized and constrained on narrow layouts', async () => {
    const body = '{"payload":"' + 'x'.repeat(12000) + '"}';
    const client = profileClient();
    client.eventsPage.mockResolvedValueOnce({ items: [eventRecord(PROFILE, EVENT, body)], next_before: null, highwater: 1 });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client as BetaClient} />);

    await screen.findByRole('textbox', { name: '记录当下' });
    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    const row = await screen.findByTestId('new-mobile-user-message-row');
    const text = row.querySelector('p');
    expect(text).toHaveTextContent(body);
    expect(text?.className).toContain('[overflow-wrap:anywhere]');
    expect(row.className).toContain('[&>div.flex-col]:w-fit');
    const contentColumn = Array.from(row.querySelectorAll<HTMLElement>('*'))
      .find(element => element.className.includes('max-w-[84%]'));
    expect(contentColumn?.className).toContain('max-w-[84%]');
  });

  it('does not read a different profile for a pasted URI and keeps the current draft and selection', async () => {
    localStorage.setItem('exomind:beta:workspace-layout', JSON.stringify({ version: 1, focus: 'expanded', records: 'collapsed', minimal: false }));
    const timelineEvent = vi.fn(async (_profileId: string, _eventId: string): Promise<BetaTimelineItem | null> => null);
    const client = { ...profileClient(), timelineEvent };
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client} />);
    const editor = await screen.findByRole('textbox', { name: '记录当下' });
    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    const readsBefore = client.eventsPage.mock.calls.length;
    const uri = buildBetaMessageReferenceUri({ profileId: OTHER_PROFILE, eventId: TARGET });
    editComposer(editor, 'keep this draft\n' + uri);
    fireEvent.click(screen.getByRole('button', { name: /在外心档案内回看原文/ }));

    expect(await screen.findByText(/此引用属于另一个外心档案/)).toBeInTheDocument();
    openBetaRecordsDrawer();
    expect(screen.getByRole('combobox', { name: '当前档案' })).toHaveValue(PROFILE);
    expect(readComposer(editor)).toBe('keep this draft\n' + uri);
    expect(timelineEvent).not.toHaveBeenCalled();
    expect(client.eventsPage).toHaveBeenCalledTimes(readsBefore);
    expect(screen.getByLabelText('记录历史')).toBeVisible();
    expect(JSON.parse(localStorage.getItem('exomind:beta:workspace-layout') ?? '{}')).toMatchObject({ records: 'collapsed', minimal: false });
  });

  it('discards a late exact-read result after a profile switch without changing the new draft', async () => {
    const exactRead = deferred<BetaTimelineItem | null>();
    const timelineEvent = vi.fn(() => exactRead.promise);
    const client = { ...profileClient(), timelineEvent };
    const referenceLine = buildBetaMessageReferenceLine({ profileId: PROFILE, eventId: TARGET, text: '目标记录摘要' });
    client.eventsPage.mockResolvedValueOnce({ items: [eventRecord(PROFILE, EVENT, referenceLine)], next_before: null, highwater: 2 });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client} />);

    await screen.findByRole('textbox', { name: '记录当下' });
    await waitFor(() => expect(screen.getByLabelText('记录历史')).toHaveAttribute('aria-busy', 'false'));
    fireEvent.click(screen.getByRole('button', { name: /在外心档案内回看原文：目标记录摘要/ }));
    expect(await screen.findByText('正在定位引用原文…')).toBeInTheDocument();
    expect(timelineEvent).toHaveBeenCalledWith(PROFILE, TARGET);

    openBetaRecordsDrawer();
    const profileSelect = screen.getByRole('combobox', { name: '当前档案' });
    await selectField(profileSelect, OTHER_PROFILE);
    await waitFor(() => expect(screen.queryByRole('combobox', { name: '当前档案' })).not.toBeInTheDocument());
    const newEditor = await screen.findByRole('textbox', { name: '记录当下' });
    editComposer(newEditor, '新档案的输入');
    await act(async () => {
      exactRead.resolve({ kind: 'capture', record: eventRecord(PROFILE, TARGET, '迟到的旧档案原文', 1) });
      await exactRead.promise;
    });

    expect(readComposer(newEditor)).toBe('新档案的输入');
    await expectBetaProfile(OTHER_PROFILE);
    expect(screen.queryByText('已在当前外心档案内找到引用原文')).not.toBeInTheDocument();
    expect(screen.queryByText('迟到的旧档案原文')).not.toBeInTheDocument();
  });

  it('shows an exact located record beside the current history and restores the original scroll offset', async () => {
    const target = { kind: 'capture' as const, record: eventRecord(PROFILE, TARGET, '定位到的原文', 1) };
    const timelineEvent = vi.fn(async () => target);
    const client = { ...profileClient(), timelineEvent };
    const referenceLine = buildBetaMessageReferenceLine({ profileId: PROFILE, eventId: TARGET, text: '可定位摘要' });
    client.eventsPage.mockResolvedValueOnce({ items: [eventRecord(PROFILE, EVENT, referenceLine, 2)], next_before: null, highwater: 2 });
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client} />);

    await screen.findByRole('textbox', { name: '记录当下' });
    const history = screen.getByLabelText('记录历史');
    await waitFor(() => expect(history).toHaveAttribute('aria-busy', 'false'));
    Object.defineProperties(history, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
    history.scrollTop = 260;
    fireEvent.scroll(history);
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    fireEvent.click(screen.getByRole('button', { name: /在外心档案内回看原文：可定位摘要/ }));

    const location = await screen.findByRole('region', { name: '外心档案内引用定位结果' });
    expect(location).toHaveTextContent('已在当前外心档案内找到引用原文');
    expect(screen.getByRole('button', { name: '查看查找范围' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('定位到的原文')).toBeInTheDocument();
    const locatedRow = history.querySelector<HTMLElement>(`[data-event-id="${TARGET}"]`);
    expect(locatedRow).toHaveAttribute('data-message-located', 'true');
    expect(location).not.toContainElement(locatedRow);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'nearest', behavior: 'auto' });
    expect(scrollIntoView.mock.instances.at(-1)).toBe(locatedRow);
    fireEvent.click(screen.getByRole('button', { name: '回到原阅读位置' }));
    await waitFor(() => expect(screen.queryByTestId('beta-message-location-boundary')).not.toBeInTheDocument());
    expect(history.scrollTop).toBe(260);
    expect(screen.getByText('可定位摘要')).toBeInTheDocument();
  });

  it.each([
    {mode:'collapsed',records:'collapsed',minimal:false},
    {mode:'hidden',records:'hidden',minimal:false},
    {mode:'minimal',records:'hidden',minimal:true},
  ] as const)('opens a reference with legacy $mode layout preference and preserves that preference', async ({records,minimal}) => {
    localStorage.setItem('exomind:beta:workspace-layout', JSON.stringify({ version: 1, focus: 'expanded', records, minimal }));
    const target = { kind: 'capture' as const, record: eventRecord(PROFILE, TARGET, '折叠视图中的原文', 1) };
    const timelineEvent = vi.fn(async () => target);
    const client = { ...profileClient(), timelineEvent };
    render(<BetaApp intentJournal={memoryIntentJournal()} client={client} />);

    const editor = await screen.findByRole('textbox', { name: '记录当下' });
    const history = screen.getByLabelText('记录历史');
    expect(history).toBeVisible();
    editComposer(editor, buildBetaMessageReferenceUri({ profileId: PROFILE, eventId: TARGET }));
    fireEvent.click(screen.getByRole('button', { name: /在外心档案内回看原文/ }));

    await waitFor(() => expect(screen.getByText('折叠视图中的原文')).toBeVisible());
    expect(history).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '回到原阅读位置' }));
    await waitFor(() => expect(screen.queryByTestId('beta-message-location-boundary')).not.toBeInTheDocument());
    expect(history).toBeVisible();
    expect(JSON.parse(localStorage.getItem('exomind:beta:workspace-layout') ?? '{}')).toMatchObject({ records, minimal });
  });
});
