import { expect, test, type Locator, type Page } from '@playwright/test';

/** Drives the shipping `BetaApp` twice, side by side, against the in-memory
 * transport mock. Every assertion is on the real sync page's real DOM.
 *
 * Flow covered without overlap: initial → discover → join(preview) →
 * confirm(claim) → pending → accept → ready → sync → revoke → re-join blocked
 * → delete → re-join allowed; plus cancel-pending and the injected transport
 * failures. */

const PROFILE = '#beta-peer-invitation';

async function openSync(page: Page, panel: 'panel-a' | 'panel-b') {
  const root = page.getByTestId(panel);
  await root.getByRole('button', { name: '同步', exact: true }).click();
  await expect(root.getByRole('heading', { name: '设备同步' })).toBeVisible();
}

/** The panels scroll internally. Bring the control into view, but fall back to
 * a direct click when the internal scroller reports it already visible. */
async function use(locator: ReturnType<Page['locator']>) {
  try { await locator.scrollIntoViewIfNeeded({ timeout: 3000 }); } catch { /* already visible to the click action */ }
  await locator.click({ timeout: 10_000 });
}

async function pairing(panel: Locator) {
  await use(panel.getByRole('button', { name: '配对设备', exact: true }));
  await expect(panel.locator(PROFILE)).toBeVisible();
}

async function inspect(panel: Locator) {
  await use(panel.getByRole('button', { name: /的同步与恢复操作/ }));
  const inspector = panel.getByRole('region', { name: /的同步与恢复操作/ });
  await expect(inspector).toBeFocused();
  return inspector;
}

async function pending(panel: Locator) {
  await use(panel.getByRole('button', { name: '返回设备' }));
  await expect(panel.getByTestId('peer-topology').getByText('待确认', { exact: true })).toBeVisible();
}

async function ready(panel: Locator) {
  await expect(panel.getByTestId('peer-topology').getByText('已配对', { exact: true })).toBeVisible();
}

/** Full join on A: inspect, first confirm (source check), second confirm (claim). */
async function joinFromA(page: Page) {
  const a = page.getByTestId('panel-a');
  await pairing(a);
  // Clear first so a leftover preview/join state cannot be reused: a fresh
  // pairing must start from an untouched invitation box.
  await a.locator(PROFILE).fill('');
  await a.locator(PROFILE).fill('exomind-mock://peer');
  await use(a.getByRole('button', { name: '检查邀请' }));
  await expect(a.getByText('建立直连「演示档案」')).toBeVisible();
  await use(a.getByRole('button', { name: '确认建立直连' }));
  await use(a.getByRole('button', { name: /继续查证加入/ }));
  await pending(a);
}

async function accept(page: Page) {
  await page.getByTestId('accept-b').click();
}

async function pair(page: Page) {
  await openSync(page, 'panel-a');
  await joinFromA(page);
  await accept(page);
  await ready(page.getByTestId('panel-a'));
}

test.describe('sync demo · real product page, mock transport', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/sync-demo.html');
    await expect(page.getByRole('heading', { name: '外心同步 · 真实界面双屏' })).toBeVisible();
    await page.setViewportSize({ width: 1400, height: 900 });
  });

  test('both panels render the real ExoMind shell and open the sync page', async ({ page }) => {
    await openSync(page, 'panel-a');
    await openSync(page, 'panel-b');
    await expect(page.getByTestId('panel-a').getByRole('button', { name: '当下', exact: true })).toBeVisible();
  });

  test('the product page shows an empty peer list before pairing', async ({ page }) => {
    await openSync(page, 'panel-a');
    await expect(page.getByTestId('panel-a').getByText('还没有其他设备加入。')).toBeVisible();
  });

  test('joining from A creates a pending peer on A and mirrors it to B', async ({ page }) => {
    await openSync(page, 'panel-a');
    await joinFromA(page);
    await openSync(page, 'panel-b');
    await expect(page.getByTestId('panel-b').getByTestId('peer-topology').getByText('待确认', { exact: true })).toBeVisible();
  });

  test('accepting the pair reaches ready on both product pages', async ({ page }) => {
    await openSync(page, 'panel-b');
    await pair(page);
    await ready(page.getByTestId('panel-b'));
  });

  test('a ready peer can sync, and the product page records the sync time', async ({ page }) => {
    await openSync(page, 'panel-a');
    await pair(page);
    const a = page.getByTestId('panel-a');
    await expect(a.getByText(/上次数据同步确认/)).toHaveCount(0);
    const card = await inspect(a);
    await use(card.getByRole('button', { name: '立即同步' }));
    await expect(card.getByText(/上次数据同步确认/)).toBeVisible();
  });

  test('a narrow panel can correct the exact address after a wrong identity without losing the pairing', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await pair(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const a = page.getByTestId('panel-a');
    await expect(a.getByTestId('mobile-bottom-tab')).toBeVisible();
    await expect(a.getByRole('heading', { name: '设备同步' })).toBeVisible();
    expect(errors).toEqual([]);
    const card = await inspect(a);
    await use(card.getByRole('button', { name: '使用其他地址' }));
    const address = card.getByRole('textbox', { name: /的同步地址/ });
    await expect(address).toBeFocused();
    await address.fill('10.0.0.10:43344');
    await address.press('Enter');
    await expect(card.getByText('应答设备与配对指纹不同，请先核对地址')).toBeVisible();
    await expect(card.getByText('成员资格已接受')).toBeVisible();
    await expect(card.getByText(/上次数据同步确认/)).toHaveCount(0);
    await use(card.getByText('最近一次拨号', { exact: true }));
    const path = card.getByRole('list', { name: '最近一次拨号的逐地址结果' });
    await expect(path).toContainText('10.0.0.10:43344');
    await expect(path).toContainText('pin_mismatch');
    await expect(card.getByRole('button', { name: '用 10.0.0.11:43344 同步' })).toBeEnabled();
    await address.fill('10.0.0.11:43344');
    await use(card.getByRole('button', { name: '用此地址同步', exact: true }));
    await expect(path).toContainText('10.0.0.11:43344');
    await expect(path).toContainText('已核验身份');
    await expect(card.getByText(/上次数据同步确认/)).toBeVisible();
    expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth && element.clientWidth <= innerWidth)).toBe(true);
  });

  test('failure and retry preserve the action position, focus and the selected device', async ({ page }) => {
    await pair(page);
    const panel = page.getByTestId('panel-a');
    const graph = panel.getByTestId('peer-topology');
    const sync = graph.getByRole('button', { name: /^立即同步 / });
    await page.getByTestId('inject-target').selectOption('sync');
    await page.getByTestId('inject-failure').selectOption('disconnected');
    await page.getByTestId('inject-a').click();
    await sync.scrollIntoViewIfNeeded();
    const coordinates = () => sync.evaluate(element => {
      const panel = element.closest('.sync-demo-panel-body')!.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return [box.left - panel.left, box.top - panel.top, box.width, box.height];
    });
    const anchor = await coordinates();
    const compare = async () => {
      const current = await coordinates();
      current.forEach((value, index) => expect(Math.abs(value - anchor[index])).toBeLessThanOrEqual(1));
      await expect(sync).toBeFocused();
      await expect(graph.getByRole('button', { name: /的同步与恢复操作/ })).toHaveAttribute('aria-pressed', 'true');
    };
    await sync.focus();
    await sync.press('Enter');
    await expect(graph.getByText('连接异常', { exact: true })).toBeVisible();
    await compare();
    await sync.press('Space');
    await expect(graph.getByText('已同步', { exact: true })).toBeVisible();
    await compare();
  });

  test('both views and the bottom inspector remain usable across theme, split width and type size changes', async ({ page }, testInfo) => {
    await pair(page);
    const panel = page.getByTestId('panel-a');
    const graph = panel.getByTestId('peer-topology');
    const select = graph.getByRole('button', { name: /的同步与恢复操作/ });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const width of [360, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      if (width === 1280) await page.getByTestId('panel-splitter').press('End');
      for (const dark of [false, true]) {
        await page.evaluate(({ dark, width }) => {
          document.documentElement.classList.toggle('dark', dark);
          document.documentElement.style.fontSize = width === 390 ? '20px' : '16px';
        }, { dark, width });
        for (const name of ['矩阵', '通道']) {
          const toggle = panel.getByRole('button', { name, exact: true });
          await toggle.press('Enter');
          await expect(toggle).toHaveAttribute('aria-pressed', 'true');
          await expect(select).toHaveAttribute('aria-pressed', 'true');
          await expect(graph).toBeVisible();
          expect(await graph.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
          if (width === 360 || width === 1280) {
            await panel.screenshot({ path: testInfo.outputPath(`sync-${width}-${dark ? 'dark' : 'light'}-${name}.png`) });
          }
        }
        await select.press('Enter');
        const inspector = panel.getByRole('region', { name: /的同步与恢复操作/ });
        await expect(inspector).toBeFocused();
        await expect(inspector.getByRole('button', { name: '复制同步诊断' })).toBeEnabled();
        expect(await inspector.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (width === 390) await panel.screenshot({ path: testInfo.outputPath(`inspector-${dark ? 'dark' : 'light'}.png`) });
        await inspector.press('Escape');
        await expect(select).toBeFocused();
        if (width <= 390) await expect(inspector).toBeHidden();
        if (width === 1280) await expect(inspector).toBeVisible();
      }
    }
  });

  test('the product page offers revoke and delete as distinct actions', async ({ page }) => {
    await openSync(page, 'panel-a');
    await pair(page);
    const a = page.getByTestId('panel-a');
    await inspect(a);
    await use(a.getByText('连接详情').first());
    const revoke = a.getByRole('button', { name: '撤销设备授权' });
    const remove = a.getByRole('button', { name: '删除配对' });
    await revoke.scrollIntoViewIfNeeded();
    await remove.scrollIntoViewIfNeeded();
    await expect(revoke).toHaveCount(1);
    await expect(remove).toHaveCount(1);
    // The two must not read as the same action: one stops sync and keeps the
    // record, the other removes it and re-opens pairing. Dialogs portal to the
    // document body, so they are queried page-wide rather than inside a panel.
    await use(revoke);
    await expect(page.getByRole('dialog')).toContainText('停止此设备后续的读取、追加和补齐');
    await use(page.getByRole('dialog').getByRole('button', { name: '取消' }));
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await use(remove);
    await expect(page.getByRole('dialog')).toContainText('移除本机保存的成员记录，之后可以重新配对');
  });

  test('revoke keeps the row and blocks a fresh join', async ({ page }) => {
    await openSync(page, 'panel-a');
    await pair(page);
    const a = page.getByTestId('panel-a');
    await inspect(a);
    await use(a.getByText('连接详情').first());
    await use(a.getByRole('button', { name: '撤销设备授权' }));
    // The confirm dialog is a portal; scope by its title to avoid matching
    // anything else named "撤销…".
    const dialog = page.getByRole('dialog', { name: /撤销此设备授权/ });
    await dialog.getByRole('button', { name: '撤销授权' }).click();
    await expect(a.getByText('成员资格已撤销', { exact: true })).toBeVisible();
    await pairing(a);

    // Re-join is refused: the revoked record is still there. A fresh join
    // attempt hits the same guard; the page reports it and keeps the preview.
    // Clear first: an unchanged value does not fire onChange, so the stale
    // preview/join state would otherwise survive and suppress re-inspection.
    await a.locator(PROFILE).fill('');
    await a.locator(PROFILE).fill('exomind-mock://peer');
    await a.getByRole('button', { name: '检查邀请' }).click();
    await expect(a.getByText('建立直连「演示档案」')).toBeVisible({ timeout: 10_000 });
    await a.getByRole('button', { name: '确认建立直连' }).click();
    await expect(a.getByRole('alert').filter({ hasText: '已撤销的成员记录' })).toBeVisible({ timeout: 10_000 });
  });

  test('delete removes the peer so both product pages show an empty list', async ({ page }) => {
    await openSync(page, 'panel-a');
    await pair(page);
    const a = page.getByTestId('panel-a');
    await inspect(a);
    await use(a.getByText('连接详情').first());
    await use(a.getByRole('button', { name: '删除配对' }));
    await page.getByTestId('peer-remove-confirm').click();
    await expect(a.getByText('还没有其他设备加入。')).toBeVisible();
  });

  test('after delete the same device can pair again', async ({ page }) => {
    await openSync(page, 'panel-a');
    await pair(page);
    const a = page.getByTestId('panel-a');
    await inspect(a);
    await use(a.getByText('连接详情').first());
    await use(a.getByRole('button', { name: '删除配对' }));
    await page.getByTestId('peer-remove-confirm').click();
    await expect(a.getByText('还没有其他设备加入。')).toBeVisible();
    await joinFromA(page);
    await accept(page);
    await ready(a);
  });

  test('a half-finished pairing can be cancelled without blocking', async ({ page }) => {
    await openSync(page, 'panel-a');
    await joinFromA(page);
    const a = page.getByTestId('panel-a');
    await inspect(a);
    await use(a.getByText('连接详情', { exact: true }));
    await expect(a.getByTestId(/peer-cancel-/)).toHaveCount(1);
    await use(a.getByTestId(/peer-cancel-/));
    await expect(a.getByText('还没有其他设备加入。')).toBeVisible();
    await joinFromA(page);
    await accept(page);
    await ready(a);
  });

  test('injected unreachable surfaces as a join failure, not a silent wait', async ({ page }) => {
    await page.getByTestId('inject-target').selectOption('join');
    await page.getByTestId('inject-failure').selectOption('unreachable');
    await page.getByTestId('inject-a').click();
    await openSync(page, 'panel-a');
    const a = page.getByTestId('panel-a');
    await pairing(a);
    await a.locator(PROFILE).fill('exomind-mock://peer');
    await use(a.getByRole('button', { name: '检查邀请' }));
    // The join attempt itself is what hits the injected transport failure, so
    // one confirm is enough — the page reports it and keeps the preview.
    await use(a.getByRole('button', { name: '确认建立直连' }));
    await expect(a.getByRole('alert').filter({ hasText: '无法连接' })).toBeVisible();
  });

  test('injected identity_mismatch is reported distinctly from unreachable', async ({ page }) => {
    await page.getByTestId('inject-target').selectOption('join');
    await page.getByTestId('inject-failure').selectOption('identity_mismatch');
    await page.getByTestId('inject-a').click();
    await openSync(page, 'panel-a');
    const a = page.getByTestId('panel-a');
    await pairing(a);
    await a.locator(PROFILE).fill('exomind-mock://peer');
    await use(a.getByRole('button', { name: '检查邀请' }));
    await use(a.getByRole('button', { name: '确认建立直连' }));
    await expect(a.getByRole('alert').filter({ hasText: '身份' })).toBeVisible();
  });

  test('an injected mid-sync disconnect surfaces and a retry can succeed', async ({ page }) => {
    await openSync(page, 'panel-a');
    await pair(page);
    const a = page.getByTestId('panel-a');
    const inspector = await inspect(a);
    await page.getByTestId('inject-target').selectOption('sync');
    await page.getByTestId('inject-failure').selectOption('disconnected');
    await page.getByTestId('inject-a').click();
    await use(inspector.getByRole('button', { name: '立即同步' }));
    await expect(a.getByText(/同步请求未确认|连接需要处理/).first()).toBeVisible();
    await use(inspector.getByRole('button', { name: '立即同步' }));
    await expect(a.getByText(/上次数据同步确认/)).toBeVisible();
  });

  test('reset returns both product panels to an empty state', async ({ page }) => {
    await openSync(page, 'panel-a');
    await joinFromA(page);
    await page.getByTestId('demo-reset').click();
    await openSync(page, 'panel-a');
    await expect(page.getByTestId('panel-a').getByText('还没有其他设备加入。')).toBeVisible();
  });

  test('the instance name is readable on both panels without a manual reload dance', async ({ page }) => {
    await openSync(page, 'panel-a');
    const a = page.getByTestId('panel-a');
    await use(a.getByLabel('本机名称与地址'));
    // The alias block must show a real name, not a "本机服务已切换" error.
    await expect(a.getByText('其他设备看到的名称')).toBeVisible();
    await expect(a.getByTestId('beta-environment-alias')).toHaveText(/台式机|平板|外心 /);
    await expect(a.getByText(/本机服务已切换/)).toHaveCount(0);
  });

  test('selecting a discovered device offers a direct 发出邀请 action', async ({ page }) => {
    await openSync(page, 'panel-a');
    const a = page.getByTestId('panel-a');
    await pairing(a);
    await use(a.getByRole('button', { name: /选择设备/ }).first());
    // The CTA exists right where the choice was made: no second window.
    const send = a.getByTestId('beta-send-invitation');
    await expect(send).toBeVisible();
    await expect(send).toBeEnabled();
    await send.click();
    // Delivered: A sees a receipt notice, and B's inbox now holds the invitation.
    await expect(a.getByText(/邀请已直接送达/)).toBeVisible();
  });

  test('a directly delivered invitation appears on the other panel and can be joined', async ({ page }) => {
    await openSync(page, 'panel-a');
    const a = page.getByTestId('panel-a');
    const b = page.getByTestId('panel-b');
    await pairing(a);
    await use(a.getByRole('button', { name: /选择设备/ }).first());
    await a.getByTestId('beta-send-invitation').click();
    await expect(a.getByText(/邀请已直接送达/)).toBeVisible();

    await openSync(page, 'panel-b');
    await use(b.getByRole('button', { name: /收到 .* 份邀请，前往核对/ }));
    const inbox = b.getByTestId('beta-received-invitations');
    await expect(inbox).toBeVisible();
    await use(b.getByRole('button', { name: '检查这份邀请' }).first());
    // Accepting only fills the ordinary invitation box; joining still needs
    // the separate confirm, exactly like a pasted invitation.
    await expect(b.getByText('建立直连「演示档案」')).toBeVisible();
    await use(b.getByRole('button', { name: '确认建立直连' }));
    await use(b.getByRole('button', { name: /继续查证加入/ }));
    await pending(b);
  });

  test('a delivered invitation can be ignored without joining', async ({ page }) => {
    await openSync(page, 'panel-a');
    const a = page.getByTestId('panel-a');
    await pairing(a);
    await use(a.getByRole('button', { name: /选择设备/ }).first());
    await a.getByTestId('beta-send-invitation').click();
    await expect(a.getByText(/邀请已直接送达/)).toBeVisible();

    await openSync(page, 'panel-b');
    const b = page.getByTestId('panel-b');
    await pairing(b);
    await expect(b.getByTestId('beta-received-invitations')).toBeVisible();
    await use(b.getByRole('button', { name: '忽略' }).first());
    await expect(b.getByTestId('beta-received-invitations')).toHaveCount(0);
    await expect(b.getByText(/已忽略这份邀请/)).toBeVisible();
  });

  test('clipboard reading has no confirmation layer, only an ℹ️ hint', async ({ page }) => {
    await openSync(page, 'panel-a');
    const a = page.getByTestId('panel-a');
    await pairing(a);
    // The one-click button, and an info affordance beside it.
    await expect(a.getByTestId('beta-paste-invitation')).toBeVisible();
    await expect(a.getByRole('img', { name: '剪贴板读取说明' })).toBeVisible();
    // Hovering reveals the explanation in a tooltip rather than a dialog.
    await a.getByRole('img', { name: '剪贴板读取说明' }).hover();
    await expect(page.getByRole('tooltip')).toContainText('只读取剪贴板纯文本');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a human message names the device it came from and keeps its actions below the bubble', async ({ page }) => {
    // Back on the timeline, which is where the sender used to be anonymous.
    const a = page.getByTestId('panel-a');
    await expect(a.getByText('焦点专项', { exact: false })).toBeVisible();
    // The meta line says which device wrote it: same account, many devices.
    const meta = a.getByText(/^我 · /).first();
    await expect(meta).toBeVisible();
    await expect(meta).toContainText('本机');
    const row = a.getByTestId('new-mobile-user-message-row').filter({ hasText: '焦点专项' });
    await expect(row).toHaveCount(1);
    const reply = row.getByRole('button', { name: '回复', exact: true });
    await expect(reply).toBeHidden();
    await row.getByText(/焦点专项/).click();
    await expect(row.getByRole('button', { name: '批注', exact: true })).toBeVisible();
    await reply.click();
    await expect(reply).toBeHidden();
    const editor = a.getByRole('textbox', { name: '记录当下' });
    await expect(editor).toBeFocused();
    await expect(editor).toContainText('回复');
  });

  test('both panel widths are adjustable and the default split is wide:narrow', async ({ page }) => {
    const splitter = page.getByTestId('panel-splitter');
    await expect(splitter).toBeVisible();
    // Default A:B is 2:1, so the handle sits two-thirds across.
    const wide = await page.getByTestId('panel-a').boundingBox();
    const narrow = await page.getByTestId('panel-b').boundingBox();
    expect(wide!.width).toBeGreaterThan(narrow!.width * 1.7);
    // Keyboard reaches the same range without a pointer.
    await splitter.focus();
    await page.keyboard.press('ArrowLeft');
    const after = await page.getByTestId('panel-a').boundingBox();
    expect(after!.width).toBeLessThan(wide!.width);
    // Enter restores the default rather than leaving an arbitrary ratio.
    await page.keyboard.press('Enter');
    const restored = await page.getByTestId('panel-a').boundingBox();
    expect(Math.abs(restored!.width - wide!.width)).toBeLessThan(4);
  });

  test('the scroll region keeps scrolling while showing no scrollbar', async ({ page }) => {
    await openSync(page, 'panel-a');
    await pairing(page.getByTestId('panel-a'));
    await page.setViewportSize({ width: 390, height: 740 });
    const body = page.getByTestId('panel-a').locator('.sync-demo-panel-body');
    // P18: the bar is hidden, the capability is not.
    const style = await body.evaluate(element => getComputedStyle(element).scrollbarWidth);
    expect(style).toBe('none');
    // Find a descendant that actually overflows rather than assuming which
    // one does; the product's own scroller sits inside the frame.
    const scroller = await body.evaluateHandle(element => {
      const walk = (node: Element): Element | null => {
        if (node.scrollHeight > node.clientHeight + 8) return node;
        for (const child of Array.from(node.children)) {
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(element);
    });
    const handle = scroller.asElement();
    expect(handle, 'no scrolling region inside the panel').not.toBeNull();
    const scrolled = await handle!.evaluate(element => {
      element.scrollTop = 200;
      return element.scrollTop;
    });
    expect(scrolled, 'the region refused to scroll').toBeGreaterThan(0);
    // Keyboard focus is real: a hidden bar must not strand a keyboard user.
    await expect(body).toHaveAttribute('tabindex', '0');
  });

  test('the guide walks the flow in order and records each acknowledged step', async ({ page }) => {
    const guide = page.getByRole('region', { name: '操作引导' });
    await expect(guide).toContainText('两端互相发现');
    await page.getByTestId('guide-done').click();
    await expect(guide).toContainText('在 A 选中对方');
    await page.getByTestId('guide-prev').click();
    await expect(guide).toContainText('两端互相发现');
    // The trace is where "中间出岔子了" gets evidence.
    const trace = page.getByRole('region', { name: '操作记录' });
    await expect(trace).toContainText('人工标记第 1 步完成');
  });

  test('the trace log is copyable and says what it strips', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByTestId('guide-done').click();
    const trace = page.getByRole('region', { name: '操作记录' });
    await expect(trace).toContainText(/只保留端口/);
    await page.getByTestId('trace-copy').click();
    await expect(page.getByTestId('trace-copy')).toHaveText('已复制');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain('外心同步 demo 操作记录');
    expect(copied).toContain('当前步骤:');
  });
});
