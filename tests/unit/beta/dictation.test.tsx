import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BetaDictation } from '@/beta/BetaDictation';
import { BetaDictationSettings } from '@/beta/BetaDictationSettings';
import { approveDictation, readDictationSettings, revokeDictation } from '@/beta/dictation-settings';
import { type DictationAdapter, type DictationUpdate, createAndroidDictation, readDictationHistory } from '@/beta/dictation';

function fixture() {
  let notify: (update: DictationUpdate) => void = () => {};
  const cancel = vi.fn();
  const stop = vi.fn();
  const start = vi.fn<DictationAdapter['start']>((_request, publish) => {
    notify = publish;
    return { cancel, stop };
  });
  const insert = vi.fn();
  const close = vi.fn();
  const preview = vi.fn();
  const props = { adapter: { start }, profileName: '当前档案', onInsert: insert, onPreview: preview, onClose: close };
  return { start, cancel, stop, insert, preview, close, props, send: (update: DictationUpdate) => act(() => notify(update)) };
}

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); });

describe('explicit dictation in the current draft', () => {
  it('keeps the literal transcript and applies the template only once when retrying insertion', async () => {
    localStorage.setItem('exomind:beta:dictation-mode', 'device');
    localStorage.setItem('exomind:beta:dictation-transcript-template', '【语音】{text}');
    const flow = fixture();
    flow.insert.mockRejectedValueOnce(new Error('busy'));
    render(<BetaDictation {...flow.props}/>);
    await waitFor(() => expect(flow.start).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: '说完了' }));
    flow.send({ phase: 'result', text: '原文 $&' });
    fireEvent.click(await screen.findByRole('button', { name: '加入草稿' }));
    expect(flow.insert.mock.calls).toEqual([['【语音】原文 $&'], ['【语音】原文 $&']]);
  });

  it('does not initialize the browser speech engine just to render settings', async () => {
    const construct = vi.fn();
    const available = vi.fn(async () => 'available');
    class Engine {
      static available = available;
      get processLocally() { return true; }
      constructor() { construct(); }
    }
    vi.stubGlobal('SpeechRecognition', Engine);
    try {
      render(<BetaDictationSettings/>);
      await screen.findByRole('option', { name: /^仅在本机识别$/ });
      expect(construct).not.toHaveBeenCalled();
      expect(available).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it('keeps a disabled local option and distinguishes unset, explicit and unreadable settings', async () => {
    render(<BetaDictationSettings/>);
    const offline = await screen.findByRole('option', { name: /仅在本机识别 · 不可用/ });
    expect(offline).toBeDisabled();
    expect(screen.getByText('停顿多久算说完 · 4000 毫秒（默认）')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '4 秒' }));
    expect(screen.getByText('停顿多久算说完 · 4000 毫秒（已设置）')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '2 秒' }));
    expect(readDictationSettings()).toMatchObject({ pauseForMs: 2000, minimumMs: 2000 });
    fireEvent.click(screen.getByRole('button', { name: '停顿多久算说完恢复默认' }));
    expect(readDictationSettings().raw.pauseForMs).toBeNull();
    localStorage.setItem('exomind:beta:dictation-minimum', 'NaN');
    act(() => window.dispatchEvent(new Event('beta-dictation-settings')));
    expect(screen.getByRole('alert')).toHaveTextContent('读取失败');
    fireEvent.click(screen.getByRole('button', { name: '恢复听写默认值并撤销授权' }));
    expect(readDictationSettings().minimumMs).toBe(4000);
  });

  it('continues across recognizer segments and does not insert twice on a late callback', async () => {
    vi.useFakeTimers();
    localStorage.setItem('exomind:beta:dictation-mode', 'device');
    const flow = fixture();
    render(<BetaDictation {...flow.props}/>);
    await act(async () => { await Promise.resolve(); });
    const previous = flow.start.mock.calls[0][1];
    flow.send({ phase: 'result', text: '第一段。' });
    expect(flow.insert).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(300));
    expect(flow.start).toHaveBeenCalledTimes(2);
    act(() => previous({ phase: 'result', text: '晚到' }));
    flow.send({ phase: 'listening', text: '第二' });
    expect(flow.preview).toHaveBeenLastCalledWith('第一段。第二');
    fireEvent.click(screen.getByRole('button', { name: '说完了' }));
    flow.send({ phase: 'result', text: '第二段。' });
    expect(flow.insert).toHaveBeenCalledWith('第一段。第二段。');
    expect(flow.insert).toHaveBeenCalledOnce();
  });

  it('streams revised partials inline and commits exactly one edit on explicit stop', async () => {
    localStorage.setItem('exomind:beta:dictation-mode', 'device');
    const flow = fixture();
    render(<BetaDictation {...flow.props}/>);
    await waitFor(() => expect(flow.start).toHaveBeenCalledTimes(1));
    expect(flow.start.mock.calls[0][0].network).toBe(false);
    flow.send({ phase: 'listening', text: '中间词', level: 0.45 });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(flow.preview).toHaveBeenLastCalledWith('中间词');
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '45');
    flow.send({ phase: 'listening', text: '整理会议' });
    expect(flow.preview).toHaveBeenLastCalledWith('整理会议');
    expect(flow.insert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '说完了' }));
    expect(flow.stop).toHaveBeenCalledTimes(1);
    flow.send({ phase: 'result', text: '整理会议资料' });
    expect(flow.insert).toHaveBeenCalledOnce();
    expect(flow.insert).toHaveBeenCalledWith('整理会议资料');
    expect(flow.close).toHaveBeenCalledOnce();
    expect(JSON.stringify(readDictationHistory())).not.toContain('整理');
  });

  it('requires fresh permission for each network attempt, including retries, and ignores late results', async () => {
    localStorage.setItem('exomind:beta:dictation-mode', 'system');
    const flow = fixture();
    render(<BetaDictation {...flow.props}/>);
    expect(flow.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '开启' }));
    expect(flow.start.mock.calls[0][0].network).toBe(true);
    const stale = flow.start.mock.calls[0][1];
    flow.send({ phase: 'failed', code: 'no_match' });
    fireEvent.click(screen.getByRole('button', { name: '重新听写' }));
    expect(flow.start).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '开启' }));
    expect(flow.start).toHaveBeenCalledTimes(2);
    act(() => stale({ phase: 'result', text: '旧结果' }));
    expect(screen.queryByLabelText('听写文字')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '取消听写' }));
    flow.send({ phase: 'result', text: '迟到的结果' });
    expect(flow.insert).not.toHaveBeenCalled();
    expect(readDictationHistory().map(item => item.outcome)).toEqual(['cancelled', 'failed']);
    expect(JSON.stringify(readDictationHistory())).not.toMatch(/档案|结果/);
  });

  it('offers a one-time fallback without changing the explicit offline choice or double-starting on remount', async () => {
    localStorage.setItem('exomind:beta:dictation-mode', 'device');
    const flow = fixture();
    render(<StrictMode><BetaDictation {...flow.props}/></StrictMode>);
    await waitFor(() => expect(flow.start).toHaveBeenCalledOnce());
    flow.send({ phase: 'failed', code: 'offline_unavailable' });
    fireEvent.click(screen.getByRole('button', { name: '本次改用系统服务' }));
    expect(flow.start).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '开启' }));
    expect(flow.start.mock.calls[1][0].network).toBe(true);
    expect(localStorage.getItem('exomind:beta:dictation-mode')).toBe('device');
  });

  it('bounds a silent permission request, keeps manual text when insertion is rejected and cancels on unmount', async () => {
    localStorage.setItem('exomind:beta:dictation-mode', 'device');
    vi.useFakeTimers();
    const flow = fixture();
    const view = render(<BetaDictation {...flow.props}/>);
    await act(async () => { await Promise.resolve(); });
    act(() => vi.advanceTimersByTime(65_000));
    expect(flow.cancel).toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('超时');
    fireEvent.click(screen.getByRole('button', { name: '重新听写' }));
    flow.insert.mockImplementation(() => { throw new Error('not ready'); });
    flow.send({ phase: 'listening' });
    fireEvent.click(screen.getByRole('button', { name: '说完了' }));
    flow.send({ phase: 'result', text: '留在这里' });
    fireEvent.click(screen.getByRole('button', { name: '加入草稿' }));
    expect(screen.getByLabelText('听写文字')).toHaveValue('留在这里');
    expect(flow.close).not.toHaveBeenCalled();
    view.unmount();
    act(() => vi.advanceTimersByTime(1000));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops listening when the profile leaves and cannot reuse the previous result', async () => {
    localStorage.setItem('exomind:beta:dictation-mode', 'device');
    const flow = fixture();
    const view = render(<BetaDictation {...flow.props}/>);
    await act(async () => { await Promise.resolve(); });
    const notify = flow.start.mock.calls[0][1];
    view.unmount();
    expect(flow.cancel).toHaveBeenCalledOnce();
    act(() => notify({ phase: 'result', text: '晚到的听写' }));
    expect(flow.insert).not.toHaveBeenCalled();
  });

  it('only remembers the grant on confirm, including across four further requests', async () => {
    const cancelled = fixture();
    const modal = render(<BetaDictation {...cancelled.props}/>);
    fireEvent.click(screen.getByRole('checkbox', { name: '以后默认开启' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(cancelled.start).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    modal.unmount();
    for (let index = 0; index < 5; index++) {
      const flow = fixture();
      const view = render(<BetaDictation {...flow.props}/>);
      if (!index) {
        fireEvent.click(screen.getByRole('checkbox', { name: '以后默认开启' }));
        fireEvent.click(screen.getByRole('button', { name: '开启' }));
      }
      await waitFor(() => expect(flow.start).toHaveBeenCalledOnce());
      expect(flow.start.mock.calls[0][0]).toMatchObject({ network: true, pauseForMs: 4000, minimumMs: 4000, timeoutMs: 60000 });
      view.unmount();
    }
    expect(readDictationHistory()).toHaveLength(5);
  });

  it('offers Windows voice typing after a Web Speech network failure without restarting or losing partial text', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const flow = fixture();
    try {
      render(<BetaDictation {...flow.props}/>);
      fireEvent.click(screen.getByRole('button', { name: '开启' }));
      flow.send({ phase: 'listening', text: '前半段' });
      const late = flow.start.mock.calls[0][1];
      flow.send({ phase: 'failed', code: 'network' });
      expect(screen.getByRole('alert')).toHaveTextContent('Win + H');
      fireEvent.click(screen.getByRole('button', { name: '改用 Windows 语音键入' }));
      const input = screen.getByLabelText('听写文字');
      expect(input).toHaveFocus();
      expect(input).toHaveValue('前半段');
      expect((input as HTMLTextAreaElement).selectionStart).toBe(3);
      act(() => late({ phase: 'result', text: '迟到结果' }));
      fireEvent.change(input, { target: { value: '前半段后半段' } });
      expect(flow.start).toHaveBeenCalledOnce();
      expect(flow.insert).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '加入草稿' }));
      expect(flow.insert).toHaveBeenCalledExactlyOnceWith('前半段后半段');
      expect(readDictationSettings().mode).toBe('system');
      expect(readDictationHistory()[0]).toMatchObject({ provider: 'system', code: 'network' });
      expect(JSON.stringify(readDictationHistory())).not.toContain('前半段');
    } finally { vi.restoreAllMocks(); }
  });

  it('wraps committed transcription with the configured template without changing the raw preview', async () => {
    localStorage.setItem('exomind:beta:dictation-mode', 'device');
    const flow = fixture();
    localStorage.setItem('exomind:beta:dictation-transcript-template', '【语音】{text}（现场）');
    render(<BetaDictation {...flow.props}/>);
    await waitFor(() => expect(flow.start).toHaveBeenCalledOnce());
    flow.send({ phase: 'listening', text: '原始转写' });
    expect(flow.preview).toHaveBeenLastCalledWith('原始转写');
    fireEvent.click(screen.getByRole('button', { name: '说完了' }));
    flow.send({ phase: 'result', text: '原始转写' });
    expect(flow.insert).toHaveBeenCalledExactlyOnceWith('【语音】原始转写（现场）');
    expect(JSON.stringify(readDictationHistory())).not.toContain('原始转写');
  });

  it('saves and validates the configurable transcript template in voice settings', async () => {
    render(<BetaDictationSettings/>);
    const input = await screen.findByRole('textbox', { name: '转写文本模板' });
    fireEvent.change(input, { target: { value: '【语音】{text}。' } });
    fireEvent.click(screen.getByRole('button', { name: '应用模板' }));
    expect(readDictationSettings().transcriptTemplate).toBe('【语音】{text}。');
    fireEvent.change(input, { target: { value: '缺少占位符' } });
    fireEvent.click(screen.getByRole('button', { name: '应用模板' }));
    expect(screen.getByRole('alert')).toHaveTextContent('未能更新听写设置');
    expect(readDictationSettings().transcriptTemplate).toBe('【语音】{text}。');
  });

  it('does not suggest Windows online typing for offline recognition or on Android', async () => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get');
    try {
      for (const [platform, mode] of [['Windows NT 10.0', 'device'], ['Android 15', 'system']] as const) {
        userAgent.mockReturnValue(platform);
        localStorage.setItem('exomind:beta:dictation-mode', mode);
        const flow = fixture();
        const view = render(<BetaDictation {...flow.props}/>);
        if (mode === 'system') fireEvent.click(screen.getByRole('button', { name: '开启' }));
        await waitFor(() => expect(flow.start).toHaveBeenCalledOnce());
        flow.send({ phase: 'failed', code: 'network' });
        expect(screen.getByRole('alert')).not.toHaveTextContent('Win + H');
        expect(screen.queryByRole('button', { name: '改用 Windows 语音键入' })).toBeNull();
        expect(flow.start).toHaveBeenCalledOnce();
        view.unmount();
      }
    } finally { userAgent.mockRestore(); }
  });

  it('keeps the non-focusable Windows overlay read-only on a service failure', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0');
    const flow = fixture();
    try {
      render(<BetaDictation {...flow.props} desktop onCopy={vi.fn()}/>);
      fireEvent.click(screen.getByRole('button', { name: '开启' }));
      flow.send({ phase: 'failed', code: 'network', text: '保留' });
      expect(screen.queryByRole('button', { name: '改用 Windows 语音键入' })).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent('原窗口');
      fireEvent.click(screen.getByRole('button', { name: '就这样' }));
      expect(screen.getByLabelText('听写文字')).toHaveAttribute('readonly');
      expect(flow.insert).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); }
  });

  it('retains partial text on a service timeout without blaming the connection or recording words', async () => {
    const flow = fixture();
    render(<BetaDictation {...flow.props}/>);
    fireEvent.click(screen.getByRole('button', { name: '开启' }));
    flow.send({ phase: 'listening', text: '保留这部分' });
    flow.send({ phase: 'failed', code: 'network_timeout' });
    expect(screen.getByRole('alert')).toHaveTextContent('服务响应超时');
    expect(flow.preview).toHaveBeenLastCalledWith('保留这部分');
    fireEvent.click(screen.getByRole('button', { name: '就这样' }));
    expect(flow.insert).toHaveBeenCalledWith('保留这部分');
    expect(readDictationHistory()[0]).toMatchObject({ provider: 'system', code: 'network_timeout', durationMs: expect.any(Number) });
    expect(JSON.stringify(readDictationHistory())).not.toContain('保留');
  });

  it('carries partial text and distinct errors through the Android bridge', async () => {
    const emit = vi.fn();
    const call = vi.fn(async (_name: string, args: Record<string, unknown>) =>
      ({ requestId: args.requestId, phase: 'failed', code: 'network_timeout', text: '已经识别' }));
    createAndroidDictation(call).start({ network: true, language: 'zh-CN' }, emit);
    await waitFor(() => expect(emit).toHaveBeenCalledWith({ phase: 'failed', code: 'network_timeout', text: '已经识别' }));
    expect(call.mock.calls[0][1]).toMatchObject({ pauseForMs: 4000, minimumMs: 4000, timeoutMs: 60000 });
  });

  it('stops an active remembered service on revocation and does not feed a new segment', async () => {
    approveDictation('system');
    const flow = fixture();
    render(<BetaDictation {...flow.props}/>);
    await waitFor(() => expect(flow.start).toHaveBeenCalledOnce());
    flow.send({ phase: 'listening', text: '授权内的文字' });
    act(() => revokeDictation());
    expect(flow.cancel).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert')).toHaveTextContent('撤销');
    flow.send({ phase: 'result', text: '撤销之后' });
    expect(flow.preview).toHaveBeenLastCalledWith('授权内的文字');
    fireEvent.click(screen.getByRole('button', { name: '重新听写' }));
    expect(screen.getByRole('button', { name: '开启' })).toBeInTheDocument();
    expect(flow.start).toHaveBeenCalledOnce();
  });

  it('separates desktop stop, copy and explicit insertion', async () => {
    const flow = fixture();
    const copy = vi.fn(async () => {});
    render(<BetaDictation {...flow.props} desktop onCopy={copy}/>);
    fireEvent.click(screen.getByRole('button', { name: '开启' }));
    flow.send({ phase: 'listening', text: '文字' });
    fireEvent.click(screen.getByRole('button', { name: '说完了' }));
    flow.send({ phase: 'result', text: '一个想法' });
    expect(flow.insert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    expect(await screen.findByText('已复制到系统剪贴板')).toBeVisible();
    expect(copy).toHaveBeenCalledWith('一个想法');
    expect(flow.insert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '插入原窗口' }));
    expect(flow.insert).toHaveBeenCalledWith('一个想法');
  });

  it('cancels a native request even if its permission response arrives after leaving', async () => {
    let release!: (value: unknown) => void;
    const pending = new Promise(resolve => { release = resolve; });
    const call = vi.fn(async (_name: string, args: Record<string, unknown>) =>
      args.action === 'start' ? pending : { phase: 'cancelled' });
    const emit = vi.fn();
    const session = createAndroidDictation(call).start({ network: false, language: 'zh-CN' }, emit);
    session.cancel();
    release({ phase: 'listening', text: '迟到', level: 0 });
    await pending;
    await Promise.resolve();
    await waitFor(() => expect(call.mock.calls.filter(([, args]) => args.action === 'cancel')).toHaveLength(2));
    expect(new Set(call.mock.calls.map(([, args]) => args.requestId)).size).toBe(1);
    expect(emit).not.toHaveBeenCalled();
  });
});
