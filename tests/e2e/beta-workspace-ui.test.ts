import { expect, test, type Locator, type Page } from '@playwright/test';

const counters = (page: Page) => page.evaluate(() => (window as unknown as { __betaUiFixture: { counters: Record<string, number> } }).__betaUiFixture.counters);
async function activate(page: Page, locator: Locator) {
  if (test.info().project.use.hasTouch) await locator.tap(); else await locator.click();
}
test.beforeEach(async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/beta-workspace.html');
  await expect(page.getByRole('textbox', { name: '记录当下' })).toBeVisible();
  await expect(page.getByLabel('记录历史')).toHaveAttribute('aria-busy', 'false');
});

test('grant card keeps its identity readable beside reachable actions on a narrow screen',async({page})=>{
  await page.setViewportSize({width:375,height:667});
  await page.goto('/tests/e2e/fixtures/beta-agent-grants.html');
  await activate(page,page.getByRole('button',{name:'管理 Agent 授权',exact:true}));
  const card=page.getByRole('article');
  await activate(page,card.getByRole('button',{name:'查证凭据',exact:true}));
  await expect(card.getByRole('button',{name:'复制接入信息',exact:true})).toBeVisible();
  const heading=card.getByRole('heading',{name:'只读观察者',exact:true});
  const geometry=await heading.evaluate(element=>{
    const style=getComputedStyle(element),box=element.getBoundingClientRect();
    const canvas=document.createElement('canvas'),context=canvas.getContext('2d')!;
    context.font=[style.fontWeight,style.fontSize,style.fontFamily].join(' ');
    return {width:box.width,height:box.height,lineHeight:parseFloat(style.lineHeight),textWidth:context.measureText(element.textContent??'').width};
  });
  expect(geometry.width).toBeGreaterThanOrEqual(geometry.textWidth-1);
  expect(geometry.height).toBeLessThanOrEqual(geometry.lineHeight+1);
  await activate(page,card.getByRole('button',{name:'查看授权 ID 详情',exact:true}));
  await activate(page,card.getByRole('button',{name:'清除本机接入材料',exact:true}));
  await expect(page.getByRole('button',{name:'确认清除本机材料',exact:true})).toBeInViewport();
  const contrast=await page.getByRole('button',{name:'确认清除本机材料',exact:true}).evaluate(element=>{
    const style=getComputedStyle(element);
    const luminance=(color:string)=>{
      const parts=color.match(/[\d.]+/g)!.slice(0,3).map(Number).map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;});
      return .2126*parts[0]+.7152*parts[1]+.0722*parts[2];
    };
    const foreground=luminance(style.color),background=luminance(style.backgroundColor);
    return (Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  const dialog=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:'清除本机接入材料？',exact:true})});
  expect(await dialog.evaluate(element=>element.scrollWidth-element.clientWidth)).toBeLessThanOrEqual(1);
});

test('text preview stays literal, wraps long lines and returns to the same draft',async({page},info)=>{
  const input=page.getByRole('textbox',{name:'记录当下'}),draft='文本预览期间继续保留这份草稿。';
  await input.fill(draft);const editor=await input.elementHandle();
  const trigger=page.getByRole('button',{name:'预览文本 合成说明.md'});
  await expect(trigger).toBeVisible();expect((await counters(page)).textReads).toBe(0);
  await activate(page,trigger);
  const dialog=page.getByRole('dialog'),body=dialog.getByTestId('beta-text-preview-body');
  await expect(dialog).toBeInViewport({ratio:1});await expect(body).toContainText('BEGIN_TEXT');
  await expect(body).toContainText('<script>');await expect(dialog.locator('script')).toHaveCount(0);
  expect(await page.evaluate(()=>(window as unknown as {__betaTextExecuted?:boolean}).__betaTextExecuted)).toBeUndefined();
  const layout=await body.evaluate(element=>({width:element.clientWidth,scrollWidth:element.scrollWidth,scrollbar:getComputedStyle(element).getPropertyValue('scrollbar-width')}));
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width+1);expect(layout.scrollbar).toBe('none');
  if(info.project.use.hasTouch){
    await body.evaluate(element=>{element.scrollTop=element.scrollHeight;});
  }else{
    await expect(dialog.getByRole('button',{name:'Close'})).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(body).toBeFocused();
    await page.keyboard.press('End');
    await expect.poll(()=>body.evaluate(element=>element.scrollTop)).toBeGreaterThan(0);
  }
  const reads=(await counters(page)).textReads;
  await activate(page,dialog.getByRole('button',{name:'下一段'}));
  await expect(body).toContainText('END_TEXT');expect(await body.evaluate(element=>element.scrollTop)).toBe(0);
  expect((await counters(page)).textReads).toBe(reads);
  await page.screenshot({path:info.outputPath('text-preview.png'),fullPage:true});
  if(info.project.use.hasTouch)await activate(page,dialog.getByRole('button',{name:'Close'}));else await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();await expect(trigger).toBeFocused();
  expect(await input.evaluate((element,previous)=>element===previous,editor)).toBe(true);await expect(input).toHaveValue(draft);
  expect((await counters(page)).captures).toBe(0);expect((await counters(page)).timerCommands).toBe(0);
});

test('one editor survives image preview, reading, independent panes, navigation and reload', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const input = page.getByRole('textbox', { name: '记录当下' });
  await input.fill('还在写的半句话，不要被界面切换打断。');
  const editor = await input.elementHandle();
  const image = page.getByRole('button', { name: '预览图片 把此刻留给下一刻.png' });
  await expect(image.getByRole('img')).toBeVisible();
  await page.screenshot({ path: info.outputPath('initial-workspace.png'), fullPage: true });
  const reads = (await counters(page)).imageReads;
  await activate(page, image);
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
  await expect(page.getByRole('dialog')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  await activate(page, page.getByRole('dialog').getByRole('button', { name: 'Close' }));
  await expect(image).toBeFocused();
  expect((await counters(page)).imageReads).toBe(reads);
  const history = page.getByLabel('记录历史');
  await history.evaluate(element => { element.scrollTop = Math.round(element.scrollHeight / 3); element.dispatchEvent(new Event('scroll', { bubbles: true })); });
  const before = await history.evaluate(element => element.scrollTop);
  await activate(page, page.getByRole('button', { name: '折叠记录', exact: true }));
  await expect(history).toBeHidden();
  await activate(page, page.getByRole('button', { name: '折叠记录', exact: true }));
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBe(before);
  await activate(page, page.getByRole('button', { name: '隐藏记录', exact: true }));
  await activate(page, page.getByRole('button', { name: '隐藏专注', exact: true }));
  await expect(history).toBeHidden(); await expect(input).toBeVisible();
  await input.press('End'); await input.press('Shift+ArrowLeft');
  await activate(page, page.getByRole('button', { name: '设置', exact: true }));
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await activate(page, page.getByRole('button', { name: '当下', exact: true }));
  expect(await input.evaluate((element, previous) => element === previous, editor)).toBe(true);
  await expect(input).toHaveValue('还在写的半句话，不要被界面切换打断。');
  await activate(page, page.getByRole('button', { name: '恢复默认视图' }));
  await expect(history).toBeVisible();
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBe(before);
  expect((await counters(page)).captures).toBe(0);
  await page.screenshot({ path: info.outputPath('workspace.png'), fullPage: true });
  await activate(page, page.getByRole('button', { name: '隐藏专注', exact: true }));
  await page.reload();
  await expect(page.getByRole('textbox', { name: '记录当下' })).toHaveValue('还在写的半句话，不要被界面切换打断。');
  await expect(page.getByRole('button', { name: '隐藏专注' })).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('timer, feedback and message input keep their own keyboard and touch semantics', async ({ page }, info) => {
  await activate(page, page.getByRole('button', { name: '配置时间块', exact: true }));
  await activate(page, page.getByTestId('new-focus-config-collapse-button'));
  expect((await counters(page)).timerCommands).toBe(0);
  await activate(page, page.getByRole('button', { name: '配置时间块', exact: true }));
  const name = page.getByTestId('new-focus-task-input');
  await name.fill('写下一轮计划');
  await expect(page.getByRole('button', { name: '开始计时', exact: true })).toBeInViewport();
  await activate(page, page.getByRole('button', { name: '开始计时', exact: true }));
  await expect(page.getByTestId('new-focus-running-name-display')).toHaveText('写下一轮计划');
  await activate(page, page.getByTestId('new-focus-pause-resume-button'));
  await expect(page.getByTestId('new-focus-pause-resume-button')).toHaveAccessibleName('继续（Resume）');
  await activate(page, page.getByTestId('new-focus-pause-resume-button'));
  await activate(page, page.getByRole('button', { name: '追加反馈', exact: true }));
  const feedback = page.getByTestId('new-focus-feedback-textarea');
  await feedback.fill('现在的操作保持在同一段上下文里。');
  expect(await page.getByRole('dialog').evaluate(element=>getComputedStyle(element).scrollbarWidth)).toBe('none');
  expect(await page.getByRole('dialog').evaluate(element=>getComputedStyle(element,'::-webkit-scrollbar').display)).toBe('none');
  const before = (await counters(page)).timerCommands;
  await feedback.press('Enter'); await feedback.press('Shift+Enter');
  expect((await counters(page)).timerCommands).toBe(before);
  if (info.project.use.hasTouch) await activate(page, page.getByTestId('new-focus-feedback-confirm'));
  else await feedback.press('Control+Enter');
  await expect(page.getByRole('dialog')).toBeHidden();
  expect((await counters(page)).timerCommands).toBe(before + 1);
  const input = page.getByRole('textbox', { name: '记录当下' });
  await input.fill('这一条由记录输入框提交');
  if (info.project.use.hasTouch) await activate(page, page.getByRole('button', { name: '发送', exact: true }));
  else await input.press('Control+Enter');
  await expect(input).toHaveValue('');
  await expect(page.getByLabel('记录历史').getByText('这一条由记录输入框提交', { exact: true })).toBeVisible();
  expect((await counters(page)).captures).toBe(1);
});

test('files dropped on Now and pasted into the editor mount without sending or replacing the draft',async({page})=>{
  const editor=page.getByRole('textbox',{name:'记录当下'});await editor.fill('retain the current draft');
  await page.evaluate(()=>{
    const data=new DataTransfer();data.items.add(new File([new Uint8Array([0,255,1,42])],'synthetic-drop.bin',{type:'application/octet-stream'}));
    document.querySelector('[data-beta-workspace]')!.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));
  });
  await expect(page.getByLabel('原件队列').getByText('synthetic-drop.bin',{exact:true})).toBeVisible();
  await page.evaluate(()=>{
    const data=new DataTransfer();data.items.add(new File([new Uint8Array([7,8,9])],'synthetic-paste.custom'));
    document.querySelector('[aria-label="记录当下"]')!.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
  });
  await expect(page.getByLabel('原件队列').getByText('synthetic-paste.custom',{exact:true})).toBeVisible();
  await expect(editor).toHaveText('retain the current draft');
  expect((await counters(page)).captures).toBe(0);expect((await counters(page)).timerCommands).toBe(0);
  await expect(page.getByLabel('原件队列').getByText('附件已校验就绪 · 记录尚未提交',{exact:false})).toHaveCount(2);
});

test('real container keeps controls reachable and fits narrow or short layouts', async ({ page }, info) => {
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('textbox', { name: '记录当下' })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.setViewportSize(info.project.use.hasTouch ? { width: 844, height: 390 } : { width: 860, height: 580 });
  await expect(page.getByRole('textbox', { name: '记录当下' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await activate(page, page.getByRole('button', { name: '配置时间块', exact: true }));
  await page.getByTestId('new-focus-task-input').fill('短屏仍能开始');
  await activate(page, page.getByRole('button', { name: '开始计时', exact: true }));
  await expect(page.getByTestId('new-focus-running-name-display')).toHaveText('短屏仍能开始');
  await expect(page.getByRole('textbox', { name: '记录当下' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('short-layout.png'), fullPage: true });
});

test('mobile composer keeps the editor visible above tools and bottom navigation while the keyboard reduces the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  const input = page.getByRole('textbox', { name: '记录当下' });
  const editorWidth = await input.evaluate(element => element.getBoundingClientRect().width);
  expect(editorWidth).toBeGreaterThan(260);

  await activate(page, page.getByRole('button', { name: /编辑记录标签/ }));
  const tagInput = page.getByRole('textbox', { name: '添加记录标签' });
  await tagInput.fill('合成竖屏标签');
  await activate(page, page.getByRole('button', { name: '添加', exact: true }));

  await input.fill('合成内容：输入区在软键盘展开后仍然可见、可编辑。');
  await page.setViewportSize({ width: 360, height: 340 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport({ ratio: 1 });
  const tools = page.getByTestId('new-now-input-tools');
  const toolLayout = await tools.evaluate(element => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    overflowY: getComputedStyle(element).overflowY,
  }));
  expect(toolLayout.scrollHeight).toBeGreaterThan(toolLayout.clientHeight);
  expect(toolLayout.overflowY).toBe('auto');
  const separated = await tools.evaluate(element => {
    const inputBox = document.querySelector('[data-testid="new-now-input-textarea"]')!.getBoundingClientRect();
    const toolsBox = element.getBoundingClientRect();
    return toolsBox.bottom <= inputBox.top + 1;
  });
  expect(separated).toBe(true);

  const inputTopBeforeToolsScroll = (await input.boundingBox())!.y;
  await tools.evaluate(element => { element.scrollTop = element.scrollHeight; });
  expect((await input.boundingBox())!.y).toBe(inputTopBeforeToolsScroll);
  await input.press('End');
  await input.press('Shift+ArrowLeft');
  await expect(input).toHaveValue('合成内容：输入区在软键盘展开后仍然可见、可编辑。');
  await expect(page.getByRole('button', { name: '附件', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '附件', exact: true })).toBeInViewport({ ratio: 1 });

  await page.setViewportSize({ width: 360, height: 760 });
  await input.evaluate(element => element.blur());
  const nav = page.getByTestId('mobile-bottom-tab');
  await expect(nav).toBeVisible();
  const composerNavigationLayout = await page.getByTestId('new-now-input-row').evaluate(element => {
    const navigation = document.querySelector('[data-testid="mobile-bottom-tab"]')!.getBoundingClientRect();
    return {
      navigationTop: navigation.top,
      controls: ['new-now-input-textarea', 'new-now-attachment-button', 'new-now-send-button']
        .map(testId => {
        const control = element.querySelector(`[data-testid="${testId}"]`);
        if (!control) return { testId, missing: true };
        const box = control.getBoundingClientRect();
        return { testId, top: box.top, bottom: box.bottom };
      }),
    };
  });
  expect(composerNavigationLayout.controls.every(control => !('missing' in control) && control.top >= 0 && control.bottom <= composerNavigationLayout.navigationTop + 1), JSON.stringify(composerNavigationLayout)).toBe(true);
  expect(await page.getByTestId('new-now-input-row').getAttribute('class')).toContain('focus-within:pb-[env(safe-area-inset-bottom,0px)]');

  await page.evaluate(() => {
    const chooser = document.querySelector<HTMLInputElement>('input[aria-label="选择原件"]')!;
    (window as unknown as { __betaAttachmentPickerRequested?: boolean }).__betaAttachmentPickerRequested = false;
    chooser.click = () => { (window as unknown as { __betaAttachmentPickerRequested?: boolean }).__betaAttachmentPickerRequested = true; };
  });
  await activate(page, page.getByRole('button', { name: '附件', exact: true }));
  expect(await page.evaluate(() => (window as unknown as { __betaAttachmentPickerRequested?: boolean }).__betaAttachmentPickerRequested)).toBe(true);
  expect(await page.locator('input[aria-label="选择原件"]').evaluate(element => (element as HTMLInputElement).multiple)).toBe(true);
});

test('keyboard operates the same pane controls and keeps the editor selection across navigation', async ({ page }) => {
  const hide = page.getByRole('button', { name: '隐藏记录', exact: true });
  await hide.focus(); await hide.press('Space');
  await expect(hide).toHaveAttribute('aria-pressed', 'true');
  await hide.press('Space'); await expect(hide).toHaveAttribute('aria-pressed', 'false');
  const collapse = page.getByRole('button', { name: '折叠记录', exact: true });
  await collapse.focus(); await collapse.press('Enter');
  await expect(collapse).toHaveAttribute('aria-expanded', 'false');
  await collapse.press('Enter'); await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  const input = page.getByRole('textbox', { name: '记录当下' });
  await input.fill('保留光标位置'); await input.press('Home'); await input.press('Shift+ArrowRight');
  const selected = await input.evaluate(element => ({ start: (element as HTMLTextAreaElement).selectionStart, end: (element as HTMLTextAreaElement).selectionEnd }));
  await page.getByRole('button', { name: '设置', exact: true }).focus(); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '当下', exact: true }).focus(); await page.keyboard.press('Enter');
  expect(await input.evaluate(element => ({ start: (element as HTMLTextAreaElement).selectionStart, end: (element as HTMLTextAreaElement).selectionEnd }))).toEqual(selected);
  expect((await counters(page)).captures).toBe(0);
});

test('record body and durable draft status retain readable contrast in the active theme', async ({ page }) => {
  await page.getByRole('textbox', { name: '记录当下' }).fill('对比度验收');
  const body = page.getByLabel('记录历史').getByText('第 48 条合成记录', { exact: false });
  await activate(page, page.getByRole('button', { name: '记录保存状态' }));
  const status = page.getByRole('dialog').getByText('记录草稿已暂存 · 尚未提交', { exact: true });
  await expect(status).toBeVisible();
  for (const target of [body, status]) {
    const ratio = await target.evaluate(element => {
      const channels = (color: string) => color.match(/[\d.]+/g)!.map(Number);
      const foreground = channels(getComputedStyle(element).color);
      let background: number[] | null = null;
      for (let parent: Element | null = element; parent; parent = parent.parentElement) {
        const color = channels(getComputedStyle(parent).backgroundColor);
        if (color.length === 3 || color[3] === 1) { background = color; break; }
      }
      if (!background) throw new Error('No verified opaque background');
      const luminance = (rgb: number[]) => rgb.slice(0, 3).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
      const first = luminance(foreground), second = luminance(background);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  }
});

test('a short workspace gives records the main area and keeps configuration beside its controls', async ({ page }, info) => {
  await page.setViewportSize({ width: 1000, height: 650 });
  const input = page.getByRole('textbox', { name: '记录当下' });
  const row = page.getByTestId('new-now-input-row');
  await expect(input).toBeInViewport({ ratio: 1 });
  const inputBox = await input.boundingBox(), rowBox = await row.boundingBox();
  expect(rowBox!.y + rowBox!.height - (inputBox!.y + inputBox!.height)).toBeLessThanOrEqual(14);
  await activate(page, page.getByRole('button', { name: '配置时间块', exact: true }));
  const card = page.locator('#new-focus-config-panel');
  const geometry = await card.evaluate(element => {
    const card = element.getBoundingClientRect(), workspace = element.closest('[data-beta-workspace]')!.getBoundingClientRect();
    const history = document.querySelector('[aria-label="记录历史"]')!.getBoundingClientRect();
    return { cardWidth: card.width, cardTop: card.top, workspaceWidth: workspace.width, historyHeight: history.height };
  });
  expect(geometry.cardWidth).toBeGreaterThan(geometry.workspaceWidth * 0.9);
  expect(geometry.cardTop).toBeLessThan(130);
  expect(geometry.historyHeight).toBeGreaterThan(200);
  await page.screenshot({ path: info.outputPath('compact-configuration.png'), fullPage: true });
  await activate(page, page.getByRole('button', { name: '简洁记录', exact: true }));
  await expect(page.getByRole('button', { name: '折叠专注', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: '折叠记录', exact: true })).toBeHidden();
  const historyBox = await page.getByLabel('记录历史').boundingBox();
  expect(historyBox!.height).toBeGreaterThan(450);
  await page.screenshot({ path: info.outputPath('quiet-records.png'), fullPage: true });
  expect((await counters(page)).timerCommands).toBe(0);
});
