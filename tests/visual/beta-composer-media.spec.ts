import { expect, test } from '@playwright/test';

test('200ms input cadence preserves focus and rejects stale clipboard reads', async ({ page }) => {
  await page.addInitScript(() => {
    let reads = 0;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      readText() {
        document.documentElement.dataset.readCount = String(++reads);
        return new Promise<string>(resolve => window.addEventListener('release-test-clipboard',
          () => resolve('code sample'), { once: true }));
      },
    } });
  });
  await page.goto('/beta.html?mock=1&visual=1');
  const editor = page.getByRole('textbox', { name: '记录当下' });
  const draft = '长稿。'.repeat(4000);
  const text = () => editor.textContent().then(value => value?.replace(/\u200b/g, ''));
  const release = () => page.evaluate(() => window.dispatchEvent(new Event('release-test-clipboard')));
  await editor.fill(draft);
  await editor.press('Control+End');
  await editor.press('Control+Alt+v');
  await expect(page.locator('html')).toHaveAttribute('data-read-count', '1');
  await page.keyboard.type('abcd', { delay: 200 });
  await release();
  await expect(page.getByText(/草稿已变化，请再次粘贴/).first()).toBeVisible();
  await expect.poll(text).toBe(draft + 'abcd');
  await expect(editor).toBeFocused();
  await editor.evaluate(element => element.blur());
  await page.keyboard.press('Enter');
  await expect(editor).toBeFocused();
  await expect.poll(text).toBe(draft + 'abcd');
  await editor.press('Control+End');
  for (const key of ['Control', 'Alt', 'Shift', 'v']) await page.keyboard.down(key);
  try {
    await expect(page.locator('html')).toHaveAttribute('data-read-count', '2');
    await release();
    const inserted = draft + 'abcd\n```\ncode sample\n```\n\n';
    await expect.poll(text).toBe(inserted);
    await new Promise(resolve => setTimeout(resolve, 200));
    await page.keyboard.down('v');
    await expect(page.locator('html')).toHaveAttribute('data-read-count', '2');
    await expect.poll(text).toBe(inserted);
  } finally {
    for (const key of ['v', 'Shift', 'Alt', 'Control']) await page.keyboard.up(key);
  }
  await page.keyboard.press('Control+z');
  await expect.poll(text).toBe(draft + 'abcd');
});

test('formatted paste uses the selection start, preserves surrounding text and undoes the whole edit', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { readText: async () => '外部评论' },
  }));
  await page.goto('/beta.html?mock=1');
  const editor = page.getByRole('textbox', { name: '记录当下' });
  for (const before of ['前文', '前文\n']) {
    const original = before + '替换\n后文';
    await editor.fill(original);
    await editor.press('Control+Home');
    for (let i = 0; i < before.length; i++) await editor.press('ArrowRight');
    await editor.press('Shift+ArrowRight');
    await editor.press('Shift+ArrowRight');
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('替换');
    await editor.press('Control+Alt+v');
    await expect.poll(() => editor.textContent()).toBe('前文\n> 外部评论\n\n后文');
    await editor.press('Control+z');
    await expect.poll(() => editor.textContent()).toBe(original);
  }
});

for (const touch of [false, true]) {
  test(`formatted paste preserves long draft and next keystroke (${touch ? 'touch' : 'keyboard'})`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ hasTouch: touch, viewport: { width: touch ? 360 : 1200, height: 800 } });
    try {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true, value: { readText: async () => '外部第一行\n外部第二行' },
        });
      });
      await page.goto('/beta.html?mock=1&visual=1');
      const editor = page.getByRole('textbox', { name: '记录当下' });
      const original = '长段口述，保留自己的原话。'.repeat(800);
      await editor.fill(original);
      await editor.press('Control+End');
      if (touch) {
        await page.getByRole('button', { name: '更多输入工具' }).tap();
        const trigger = page.getByRole('button', { name: '剪贴板', exact: true });
        await expect(trigger).toBeInViewport();
        const rect = await trigger.boundingBox();
        if (!rect) throw new Error('剪贴板不在当前页面');
        const session = await page.context().newCDPSession(page);
        try {
          await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }] });
          await expect(page.getByRole('button', { name: '粘贴引用' })).toBeVisible();
          await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await page.getByRole('button', { name: '粘贴引用' }).tap();
        } finally { await session.detach(); }
      } else {
        await editor.press('Control+Alt+v');
      }
      const pasted = original + '\n> 外部第一行\n> 外部第二行\n\n';
      await expect.poll(() => editor.textContent().then(value => value?.replace(/\u200b/g, ''))).toBe(pasted);
      await editor.focus();
      const started = await page.evaluate(() => performance.now());
      await page.keyboard.insertText('继续');
      await expect.poll(() => editor.textContent().then(value => value?.replace(/\u200b/g, ''))).toBe(pasted + '继续');
      const observedMs = await page.evaluate(start => performance.now() - start, started);
      await testInfo.attach('continued-input.json', { body: JSON.stringify({ draftLength: original.length, observedMs }), contentType: 'application/json' });
      await editor.press('Control+z');
      await editor.press('Control+z');
      await expect.poll(() => editor.textContent().then(value => value?.replace(/\u200b/g, ''))).toBe(original);
    } finally { await page.close(); }
  });
}

for (const width of [360, 768, 1280]) {
  test(`composer tools, reply and settings round trip at ${width}`, async ({ browser }, testInfo) => {
    const mobile = width < 1024;
    const page = await browser.newPage({
      viewport: { width, height: width === 360 ? 660 : 850 }, hasTouch: mobile,
      ...(mobile ? { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile' } : {}),
    });
    try {
      await page.addInitScript(() => localStorage.setItem('exomind:beta:theme', innerWidth === 768 ? 'dark' : 'light'));
      await page.goto('/beta.html?mock=1&visual=1');
      const more = page.getByRole('button', { name: '更多输入工具' });
      const editor = page.getByRole('textbox', { name: '记录当下' });
      const tools = page.getByRole('group', { name: '输入工具与附件' });
      if (mobile) await more.tap();
      else await more.click();
      await expect(tools).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath('tools.png') });
      await expect(tools.getByRole('button', { name: '拍照' })).toHaveCount(mobile ? 1 : 0);
      if (mobile) {
        const [capture] = await Promise.all([page.waitForEvent('filechooser'), tools.getByText('拍照').tap()]);
        expect(capture.isMultiple()).toBe(false);
        expect(await capture.element().getAttribute('capture')).toBe('environment');
        await capture.setFiles([]);
      }
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), tools.getByText('相册').click()]);
      expect(picker.isMultiple()).toBe(true);
      await picker.setFiles([{ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq5sAAAAASUVORK5CYII=', 'base64') }]);
      await expect(tools).toBeHidden();
      await expect(page.getByLabel('原件队列').getByText('sample.png', { exact: true })).toBeVisible();
      await editor.fill('照片说明');
      const row = page.locator('.beta-now-msg').last();
      await row.locator('[data-citation-source] p').first().click();
      await row.getByRole('button', { name: '回复', exact: true }).click();
      await expect(editor.locator('.beta-citation-chip')).toHaveCount(1);
      await expect(editor).toContainText('照片说明');
      await page.getByTestId(mobile ? 'beta-now-settings' : 'desktop-sidebar-item-settings').click();
      const search = page.getByRole('searchbox', { name: '搜索设置' });
      await search.fill('相册');
      await page.screenshot({ path: testInfo.outputPath('search.png') });
      await search.press('Enter');
      const target = page.locator('[data-setting-id="beta-composer-shortcut"]');
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
      await target.getByText('当下快捷入口', { exact: true }).click();
      await page.screenshot({ path: testInfo.outputPath('shortcut.png'), animations: 'disabled' });
      await page.getByRole('dialog').getByText('相册', { exact: true }).click();
      if (mobile) await page.getByRole('button', { name: '当下', exact: true }).click();
      else await page.getByTestId('desktop-sidebar-item-now').click();
      await expect(page.getByRole('button', { name: '快捷打开相册' })).toBeInViewport();
      await expect(editor.locator('.beta-citation-chip')).toHaveCount(1);
      await expect(editor).toContainText('照片说明');
      await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(editor).toHaveText('');
      const saved = page.getByTestId('new-mobile-user-message-row').filter({ hasText: '照片说明' });
      await expect(saved.getByRole('button', { name: /^回复 ·/ })).toBeVisible();
      await expect(saved.getByTestId('beta-now-attachment')).toHaveCount(1);
      await page.screenshot({ path: testInfo.outputPath('sent.png') });
      await page.reload();
      await expect(page.getByRole('button', { name: '快捷打开相册' })).toBeInViewport();
    } finally {
      await page.close();
    }
  });
}

test('multiple photos and a long draft leave the editor and send button reachable in a short viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 392 });
  await page.goto('/beta.html?mock=1&visual=1');
  const editor = page.getByRole('textbox', { name: '记录当下' });
  const history = page.getByLabel('记录历史', { exact: true });
  await expect(history).toBeVisible();
  await history.evaluate(element => { element.scrollTop = 0; });
  await editor.click();
  await expect.poll(() => history.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThan(3);
  await editor.fill('随手记一段多行文字\n'.repeat(12));
  await page.getByRole('button', { name: '更多输入工具' }).click();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '相册', exact: true }).click()]);
  await picker.setFiles(Array.from({ length: 6 }, (_, index) => ({
    name: `photo-${index}.png`, mimeType: 'image/png', buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq5sAAAAASUVORK5CYII=', 'base64'),
  })));
  await expect(page.getByText('photo-5.png', { exact: true })).toBeAttached();
  await expect(editor).toBeInViewport({ ratio: 0.98 });
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByLabel('原件队列')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
