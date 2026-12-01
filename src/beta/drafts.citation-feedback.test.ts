import { describe, expect, it, vi } from 'vitest';
import { BetaDraftController, type DraftFile, type PendingCapture } from './drafts';
import { type BetaClient, type BetaCommand, type BetaReceipt } from './client';
import { sourceKey, type FileSourceStore } from './file-source-store';
import { serializeBetaCitation } from './citation-markers';

const profile = 'profile-a';
const device = 'device';
const body = '早上 ' + serializeBetaCitation({
  kind: 'annotation', profileId: profile, eventId: 'source', text: '复核',
  start: 3, end: 5, prefix: '请先', suffix: '', comment: '🙂\r\n进度 & 原件',
});
const attachment: DraftFile = {
  id: 'file-a', stage_id: 'stage-a', source_key: sourceKey(device, profile, 'file-a'),
  byte_length: 1, file_name: 'synthetic.txt', media_type: 'text/plain', state: 'verified', next_offset: 1,
  original: { original_id: 'file-a', byte_length: 1, file_name: 'synthetic.txt', media_type: 'text/plain', sha256: 'a'.repeat(64) },
};
const command: BetaCommand = { command_id: 'commit-A', event_id: 'event-A', profile_id: profile, occurred_at_ms: 100, text: body, tags: [], originals: [{ ...attachment.original! }] };
function receipt(c: BetaCommand): BetaReceipt {
  return { command_id: c.command_id, event_id: c.event_id, profile_id: c.profile_id,
    local_seq: 1, event_digest: 'c'.repeat(64), durability: 'local_committed', replayed: false };
}
function setup(options: { pending?: PendingCapture; file?: DraftFile; oldConfirmation?: boolean } = {}) {
  const initial = { version: 1, drafts: {
    [profile]: { text: body, files: [options.file ?? attachment], tags: [], revision: 3,
      ...(options.pending ? { restored_command_id: command.command_id } : {}) },
    'other-profile': { text: '不变', revision: 1, tags: [], files: [] },
  }, pending: options.pending ? [options.pending] : [],
  confirmed: options.oldConfirmation ? [{ receipt: receipt(command), draft_revision: 1 }] : [] };
  let raw = JSON.stringify(initial);
  const storage = { getItem: () => raw, setItem: (_key: string, value: string) => { raw = value; } };
  const sources: FileSourceStore = { get: vi.fn(async () => null), put: vi.fn(), remove: vi.fn() };
  const unused = async (): Promise<never> => { throw new Error('Unexpected request in draft regression'); };
  const client: BetaClient = {
    status: unused, profiles: unused, provisionProfile: unused, eventsPage: unused,
    capture: async c => receipt(c), receipt: async () => receipt(command),
  };
  let id = 0;
  const open = () => new BetaDraftController(client, device, storage, () => 'generated-' + ++id, () => 201, sources);
  return { controller: open(), open, sources };
}

describe('capture drafts with body citations and attachment undo', () => {
  it('persists the same marker as text, restores only the selected profile and preserves intervening typing', async () => {
    const { controller, open, sources } = setup();
    const undo = controller.removeFileWithUndo(profile, attachment.id);
    expect(controller.snapshot().drafts[profile].files).toEqual([]);
    controller.setDraft(profile, body + ' 补充');
    await Promise.all([undo(), undo()]);
    const current = controller.snapshot().drafts[profile];
    expect(current.text).toBe(body + ' 补充');
    expect(current.files).toEqual([attachment]);
    expect(current).not.toHaveProperty('annotations');
    expect(controller.snapshot().drafts['other-profile'].text).toBe('不变');
    expect(sources.remove).not.toHaveBeenCalled();
    await controller.close();
    const reopened = open();
    expect(reopened.snapshot().drafts[profile]).toEqual(current);
    await reopened.close();
  });

  it('does not change the frozen original manifest when removing or undoing its editable copy', async () => {
    const pending: PendingCapture = { command, state: 'unknown', draft_revision: 1, capture_attempted: true, files: [attachment] };
    const { controller } = setup({ pending });
    const frozen = controller.snapshot().pending[0].command;
    const undo = controller.removeFileWithUndo(profile, attachment.id);
    expect(controller.snapshot().pending[0].command).toBe(frozen);
    expect(frozen.text).toBe(body);
    expect(frozen.originals).toEqual(command.originals);
    await undo();
    expect(controller.snapshot().drafts[profile].restored_command_id).toBe(command.command_id);
    expect(controller.snapshot().pending[0].command).toBe(frozen);
    await controller.close();
  });

  it('fences an expired undo after its pending owner commits and records the local confirmation time', async () => {
    const pending: PendingCapture = { command, state: 'unknown', draft_revision: 1, capture_attempted: true, files: [attachment] };
    const { controller, open } = setup({ pending });
    const undo = controller.removeFileWithUndo(profile, attachment.id);
    await controller.retry(command.command_id);
    await expect(undo()).rejects.toThrow('重新选择原文件');
    expect(controller.snapshot().confirmed[0].confirmed_at_ms).toBe(201);
    expect(controller.snapshot().drafts[profile].files).toEqual([]);
    await controller.close();
    const reopened = open();
    expect(reopened.snapshot().confirmed[0].confirmed_at_ms).toBe(201);
    await reopened.close();
  });

  it('keeps a missing source actionable and accepts confirmations written by older clients', async () => {
    const unprepared: DraftFile = { ...attachment, original: undefined, state: 'preparing', next_offset: 0 };
    const { controller } = setup({ file: unprepared, oldConfirmation: true });
    expect(controller.snapshot().confirmed[0].confirmed_at_ms).toBeUndefined();
    await controller.removeFileWithUndo(profile, unprepared.id)();
    expect(controller.snapshot().drafts[profile].files?.[0]).toMatchObject({ id: unprepared.id, state: 'source_missing' });
    expect(controller.snapshot().drafts[profile].text).toBe(body);
    await controller.close();
  });
});
