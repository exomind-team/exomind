import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUTPUT_DIR = process.env.BETA_VISUAL_OUTPUT
  ?? 'G:/exomind-handoff/visual-baseline/beta29-reject/actual';
const APP_URL = '/beta.html?mock=1&visual=1';

type Theme = 'light' | 'dark';
type Check = { name: string; status: 'pass' | 'fail'; detail: string };
type RunReport = {
  theme: Theme;
  viewport: { width: number; height: number };
  screenshot: string;
  checks: Check[];
  computed: Record<string, string | number | string[] | null>;
};

type Computed = Record<string, unknown>;

function pass(checks: Check[], name: string, condition: boolean, detail: string): void {
  checks.push({ name, status: condition ? 'pass' : 'fail', detail });
}

async function readComputed(page: Page, theme: Theme): Promise<Computed> {
  return page.evaluate((currentTheme) => {
    const app = document.querySelector<HTMLElement>('.beta-now-app');
    const header = document.querySelector<HTMLElement>('[data-testid="beta-now-header"]');
    const bubble = document.querySelector<HTMLElement>('.beta-now-msg.user .beta-now-bubble');
    const agentBubble = document.querySelector<HTMLElement>('.beta-now-msg.agent .beta-now-bubble');
    const userAttachment = document.querySelector<HTMLElement>('.beta-now-msg.user .beta-now-att');
    const agentAttachment = document.querySelector<HTMLElement>('.beta-now-msg.agent .beta-now-att');
    const grid = document.querySelector<HTMLElement>('.beta-now-att-grid');
    const status = document.querySelector<HTMLElement>('[data-testid="beta-now-status"]');
    const progress = document.querySelector<HTMLElement>('[data-testid="beta-now-status-progress"]');
    const composer = document.querySelector<HTMLElement>('[data-testid="new-now-input-row"]');
    const editor = document.querySelector<HTMLElement>('[data-testid="new-now-input-textarea"]');
    const mic = document.querySelector<HTMLElement>('[data-testid="beta-audio-recorder"] button');
    const blue = (value: string) => value === 'rgb(59, 130, 246)'
      || value === 'rgb(37, 99, 235)'
      || value === 'hsl(217, 91%, 60%)'
      || value === 'hsl(221, 83%, 53%)';
    const blueControls = Array.from(document.querySelectorAll<HTMLElement>('.beta-now-app button, .beta-now-app [aria-pressed="true"]'))
      .filter(element => {
        const style = getComputedStyle(element);
        return blue(style.backgroundColor) || blue(style.borderColor) || blue(style.color);
      })
      .map(element => ({
        text: (element.textContent ?? '').trim().slice(0, 40),
        background: getComputedStyle(element).backgroundColor,
        color: getComputedStyle(element).color,
        border: getComputedStyle(element).borderColor,
      }));
    const rect = (element: Element | null) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { top: Math.round(box.top), left: Math.round(box.left), width: Math.round(box.width), height: Math.round(box.height) };
    };
    return {
      pageBg: app ? getComputedStyle(app).backgroundColor : null,
      cardBg: header ? getComputedStyle(header).backgroundColor : null,
      headerHeight: header ? header.getBoundingClientRect().height : null,
      accentVar: app ? getComputedStyle(app).getPropertyValue('--bp-accent').trim() : null,
      userBubbleImage: bubble ? getComputedStyle(bubble).backgroundImage : null,
      agentBubbleBg: agentBubble ? getComputedStyle(agentBubble).backgroundColor : null,
      userAttachmentBg: userAttachment ? getComputedStyle(userAttachment).backgroundColor : null,
      agentAttachmentBg: agentAttachment ? getComputedStyle(agentAttachment).backgroundColor : null,
      attachmentColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean) : [],
      statusText: status?.innerText ?? null,
      progressWidth: progress ? getComputedStyle(progress).width : null,
      progressRatio: progress?.style.width ?? null,
      composerRect: rect(composer),
      editorVisible: !!editor && editor.getBoundingClientRect().height > 0,
      micVisible: !!mic && mic.getBoundingClientRect().height > 0,
      blueControls,
      theme: currentTheme,
      headerText: header?.innerText ?? null,
    };
  }, theme);
}

async function inspect(page: Page, theme: Theme, width: number, height: number, screenshot: string): Promise<RunReport> {
  const checks: Check[] = [];
  const rows = page.locator('.beta-now-msg');
  const userRows = page.locator('[data-testid="new-mobile-user-message-row"]');
  const agentRows = page.locator('[data-testid="new-mobile-system-message-row"]');
  const attachments = page.locator('[data-testid="beta-now-attachment"]');
  const status = page.locator('[data-testid="beta-now-status"]');
  const composer = page.locator('[data-testid="new-now-input-row"]');
  const header = page.locator('[data-testid="beta-now-header"]');

  const computed = await readComputed(page, theme);

  // 1. Header: brand + title + subtitle + theme switch, and no old toolbar.
  const headerText = (computed.headerText as string) ?? '';
  pass(checks, 'header', await header.isVisible()
    && headerText.includes('外心 · 记录')
    && headerText.includes('示例档案')
    && Number(computed.headerHeight) <= 58
    && await page.locator('[data-testid="beta-now-theme"]').isVisible()
    && await page.locator('[data-testid="beta-workspace-toolbar"]').count() === 0
    && await page.getByTestId('beta-home-panel').count() === 0,
  `header="${headerText.replace(/\n/g, ' / ')}"; height=${computed.headerHeight}; workspaceToolbar=${await page.locator('[data-testid="beta-workspace-toolbar"]').count()}; homePanel=${await page.getByTestId('beta-home-panel').count()}`);

  // 1b. Top bar is checked as `topbar_icons` after the theme palette checks.

  // 2. Message rows: 2 user + 3 agent, each with avatar/name/time/reply/annotate.
  const userCount = await userRows.count();
  const agentCount = await agentRows.count();
  let rowStructure = true;
  for (let index = 0; index < await rows.count(); index += 1) {
    const row = rows.nth(index);
    const toggle = row.getByTestId('beta-message-actions-toggle');
    const text = row.locator('[data-citation-source] p').first();
    const reply = row.getByRole('button', { name: '回复', exact: true });
    const annotate = row.getByRole('button', { name: '批注', exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(reply).toBeHidden();
    await text.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(reply).toBeVisible();
    await expect(annotate).toBeVisible();
    await expect(row.getByRole('button', { name: '引用消息' })).toHaveCount(0);
    const bubble = await row.getByTestId('beta-message-bubble').boundingBox();
    const action = await reply.boundingBox();
    rowStructure = rowStructure && !!bubble && !!action && action.y >= bubble.y + bubble.height - 1
      && await row.locator('.beta-now-who').count() === 1
      && await row.locator('.beta-now-meta').count() === 1
      && await row.locator('.beta-now-meta .beta-now-name').count() === 1
      && await row.locator('.beta-now-meta button time[datetime]').count() === 1
      && await row.locator('.beta-now-meta button:not(:has(time))').count() === 0;
    await text.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(annotate).toBeHidden();
  }
  await page.locator('.beta-now-scroll').evaluate(element => { element.scrollTop = 0; });
  const agentNames = await page.locator('.beta-now-msg.agent .beta-now-name').allInnerTexts();
  pass(checks, 'message_bubbles', userCount === 2 && agentCount === 3 && rowStructure
    && ['资料助手', '研究助手', '日程助手'].every(name => agentNames.includes(name))
    && await page.getByRole('button', { name: '工作台' }).count() === 0
    && await page.getByRole('button', { name: '活动流' }).count() === 0
    && await page.getByRole('button', { name: '专注', exact: true }).count() === 0,
  `user=${userCount}; agent=${agentCount}; avatars/meta/reply/annotate=${rowStructure}; agentNames=${agentNames.join(',')}; modeSwitch=${await page.getByRole('button', { name: '工作台' }).count()}`);

  // 3. Attachment cards: 2 columns, six cards, all inside bubbles.
  const kinds = await attachments.evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.kind));
  let insideBubble = true;
  for (let index = 0; index < await attachments.count(); index += 1) {
    insideBubble = insideBubble && await attachments.nth(index).evaluate(element => !!element.closest('.beta-now-bubble'));
  }
  const columns = computed.attachmentColumns as string[];
  const media = await page.evaluate(() => {
    const card = (kind: string) => document.querySelector<HTMLElement>(`[data-testid="beta-now-attachment"][data-kind="${kind}"]`);
    const image = card('image');
    const imageSrc = image?.querySelector('img')?.getAttribute('src') ?? null;
    const video = card('video');
    const videoFrame = !!video?.querySelector('[aria-label="视频首帧"] img');
    const videoPlay = !!video?.querySelector('.beta-now-play');
    const audioBars = card('audio')?.querySelectorAll('[aria-label="音频波形"] i').length ?? 0;
    const fallbackReasons: string[] = [];
    if (!imageSrc) fallbackReasons.push('image: no real thumbnail img');
    if (!videoFrame && !videoPlay) fallbackReasons.push('video: no first frame or play marker');
    if (!audioBars) fallbackReasons.push('audio: no waveform bars');
    return { imageSrc, videoFrame, videoPlay, audioBars, fallbackReasons };
  });
  pass(checks, 'media_cards', !!media.imageSrc && media.videoFrame && media.audioBars > 0,
    `imageSrc=${media.imageSrc ? 'present' : 'missing'}; videoFrame=${media.videoFrame}; videoPlay=${media.videoPlay}; audioBars=${media.audioBars}; fallback=${JSON.stringify(media.fallbackReasons)}`);
  computed.media = media;
  pass(checks, 'attachment_cards', await attachments.count() === 6
    && columns.length === 2
    && insideBubble
    && ['image', 'pdf', 'text', 'binary', 'video', 'audio'].every(kind => kinds.includes(kind)),
  `cards=${await attachments.count()}; columns=${columns.join(' / ')}; insideBubble=${insideBubble}; kinds=${kinds.join(',')}`);

  // 4. Status bar: dot + name + remaining + confirmation + progress, above composer.
  const statusText = (computed.statusText as string) ?? '';
  const statusBeforeComposer = await page.evaluate(() => {
    const statusElement = document.querySelector('[data-testid="beta-now-status"]');
    const composerElement = document.querySelector('[data-testid="new-now-input-row"]');
    return !!statusElement && !!composerElement
      && !!(statusElement.compareDocumentPosition(composerElement) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  pass(checks, 'status_bar', await status.isVisible()
    && statusText.includes('资料整理')
    && statusText.includes('剩余')
    && /\d{2}:\d{2}/.test(statusText)
    && (width <= 420 ? !statusText.includes('确认') : statusText.includes('10:05 确认'))
    && (computed.progressRatio as string) !== '0%'
    && statusBeforeComposer,
  `text="${statusText.replace(/\n/g, ' / ')}"; progress=${computed.progressRatio}; beforeComposer=${statusBeforeComposer}`);

  // 5. Composer: pill editor + microphone, no old export/record/period bars.
  pass(checks, 'composer', await composer.isVisible()
    && computed.editorVisible === true
    && computed.micVisible === true
    && await page.getByLabel('记录工具').count() === 0
    && await page.getByRole('group', { name: '浏览周期' }).count() === 0
    && await page.getByText('选择并导出', { exact: false }).count() === 0,
  `visible=${await composer.isVisible()}; editor=${computed.editorVisible}; mic=${computed.micVisible}; recordToolbar=${await page.getByLabel('记录工具').count()}; periodBar=${await page.getByRole('group', { name: '浏览周期' }).count()}`);

  // 6. Theme palette: exact page/card/accent tokens, gradient, no blue brand.
  const expected = theme === 'dark'
    ? { page: 'rgb(12, 10, 9)', card: 'rgb(28, 25, 23)', accent: '#E8734E', bubble: 'rgb(139, 58, 37)' }
    : { page: 'rgb(250, 247, 245)', card: 'rgb(255, 255, 255)', accent: '#C75B3A', bubble: 'rgb(232, 134, 111)' };
  const blueControls = computed.blueControls as unknown[];
  const paletteOk = computed.pageBg === expected.page
    && computed.cardBg === expected.card
    && computed.accentVar === expected.accent
    && typeof computed.userBubbleImage === 'string'
    && computed.userBubbleImage.includes('linear-gradient')
    && computed.userBubbleImage.includes(expected.bubble)
    && blueControls.length === 0;
  pass(checks, 'theme_palette', paletteOk,
  `page=${computed.pageBg}; card=${computed.cardBg}; accent=${computed.accentVar}; bubble=${computed.userBubbleImage}; blueControls=${JSON.stringify(blueControls)}`);

  // 7. Icon-led header: sync and settings stay visible, theme/more are icons.
  const topbar = await page.evaluate(() => {
    const read = (testId: string) => {
      const element = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (!element) return null;
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return {
        label: element.getAttribute('aria-label'),
        hasSvg: !!element.querySelector('svg'),
        title: element.getAttribute('title'),
        text: (element.textContent ?? '').trim(),
        visible: box.width > 0 && box.height > 0,
        width: Math.round(box.width),
        height: Math.round(box.height),
        color: style.color,
      };
    };
    const header = document.querySelector<HTMLElement>('[data-testid="beta-now-header"]');
    const actions = document.querySelector<HTMLElement>('.beta-now-top-actions');
    return {
      search: read('beta-now-search'),
      theme: read('beta-now-theme'),
      sync: read('beta-now-sync'),
      settings: read('beta-now-settings'),
      more: read('beta-now-more'),
      overflow: header ? header.scrollWidth - header.clientWidth : 0,
      actionsOverflow: actions ? actions.scrollWidth - actions.clientWidth : 0,
      headerRect: header ? Math.round(header.getBoundingClientRect().width) : 0,
      buttonTexts: Array.from(document.querySelectorAll<HTMLElement>('.beta-now-top-actions > button, .beta-now-top-actions > details > summary'))
        .map(element => (element.textContent ?? '').trim()).filter(Boolean),
    };
  });
  const iconOk = (entry: typeof topbar.theme, label: string | RegExp) => !!entry && entry.visible && entry.hasSvg
    && !!entry.label && (typeof label === 'string' ? entry.label === label : label.test(entry.label!))
    && entry.width >= 36 && entry.height >= 36 && entry.title === entry.label;
  const desktop = width >= 1024;
  const destinationsOk = desktop
    ? topbar.sync === null && topbar.settings === null
      && await page.getByTestId('desktop-sidebar').isVisible()
      && await page.getByTestId('desktop-sidebar-item-sync').isVisible()
      && await page.getByTestId('desktop-sidebar-item-settings').isVisible()
    : iconOk(topbar.sync, '同步') && iconOk(topbar.settings, '设置');
  pass(checks, 'topbar_icons', iconOk(topbar.search, '搜索记录')
    && iconOk(topbar.theme, /^切换到(亮色|暗色)主题$/)
    && destinationsOk
    && iconOk(topbar.more, '更多')
    && topbar.overflow <= 0
    && topbar.actionsOverflow <= 0
    && topbar.buttonTexts.length === 0,
  `search=${JSON.stringify(topbar.search)}; theme=${JSON.stringify(topbar.theme)}; sync=${JSON.stringify(topbar.sync)}; settings=${JSON.stringify(topbar.settings)}; more=${JSON.stringify(topbar.more)}; desktop=${desktop}; sidebarDestinations=${desktop ? await page.locator('[data-testid^="desktop-sidebar-item-"]').count() : 'n/a'}; overflow=${topbar.overflow}; actionsOverflow=${topbar.actionsOverflow}; visibleText=${JSON.stringify(topbar.buttonTexts)}`);

  await page.screenshot({ path: screenshot });
  return { theme, viewport: { width, height }, screenshot, checks, computed };
}

test('beta now journal matches the integrated-final baseline', async ({ browser }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const runs: RunReport[] = [];
  for (const theme of ['light', 'dark'] as const) {
    for (const viewport of [{ width: 1200, height: 900 }, { width: 390, height: 844 }]) {
      // The fixture is 02:05 UTC, 15 minutes into the block. Its observation
      // time is 10:05 in this zone, not a reconstructed 09:50 start time.
      const context = await browser.newContext({ viewport, timezoneId: 'Asia/Shanghai' });
      await context.addInitScript(value => localStorage.setItem('exomind:beta:theme', value), theme);
      const page = await context.newPage();
      await page.goto(APP_URL, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-testid="beta-now-header"]', { timeout: 30000 });
      await page.locator('.beta-now-scroll').evaluate(element => { element.scrollTop = 0; });
      await page.waitForTimeout(250);
      const screenshot = join(OUTPUT_DIR, `actual-${theme}-${viewport.width}x${viewport.height}.png`);
      runs.push(await inspect(page, theme, viewport.width, viewport.height, screenshot));
      await context.close();
    }
  }
  const failures = runs.flatMap(run => run.checks
    .filter(check => check.status === 'fail')
    .map(check => `${run.theme}-${run.viewport.width}x${run.viewport.height}:${check.name}`));
  const report = {
    generated_at: new Date().toISOString(),
    source: APP_URL,
    baseline: 'G:/exomind-handoff/concepts/integrated-final/index.html',
    output_dir: OUTPUT_DIR,
    runs,
    summary: { total_checks: runs.reduce((sum, run) => sum + run.checks.length, 0), failures, pass: failures.length === 0 },
  };
  writeFileSync(join(OUTPUT_DIR, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  expect(failures).toEqual([]);
});
