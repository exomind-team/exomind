import { expect, test } from '@playwright/test';
import { serializeBetaCitation } from '../../src/beta/citation-markers';

for (const mode of ['inline', 'below', 'compact']) {
  test(`long replies and annotations stay within the message column (${mode})`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('exomind:beta:citation-display', value), mode);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/beta.html?mock=1');
    const editor = page.getByRole('textbox', { name: '记录当下' });
    const text = '短句🙂\n' + 'sample'.repeat(80) + '\n多行中文';
    const source = { profileId: '11111111-1111-4111-8111-111111111111', eventId: '22222222-2222-4222-8222-222222222222',
      text, start: 0, end: text.length, prefix: '', suffix: '' };
    const draft = [serializeBetaCitation({ ...source, kind: 'reply' }),
      serializeBetaCitation({ ...source, kind: 'annotation', comment: '标注' + 'B'.repeat(220) }), '合成回复'].join('\n');
    await editor.fill(draft);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const row = page.getByTestId('new-mobile-user-message-row').filter({ hasText: '合成回复' });
    const cards = row.getByRole('button', { name: /^(回复|批注) ·/ });
    await expect(cards).toHaveCount(2);
    for (const width of [320, 390, 1200]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
      await expect(page.getByTestId(width < 1024 ? 'beta-now-sync' : 'desktop-sidebar')).toBeVisible();
      const overflow = await cards.evaluateAll(nodes => nodes.map(card => {
        const bounds = card.getBoundingClientRect();
        const column = card.closest('.beta-now-body')!.getBoundingClientRect();
        return Math.ceil(Math.max(0, column.left - bounds.left, bounds.right - column.right,
          card.scrollWidth - card.clientWidth, ...Array.from(card.children, el => el.scrollWidth - el.clientWidth)));
      }));
      expect.soft(overflow, `card overflow at ${width}`).toEqual([0, 0]);
      await cards.first().click({ button: 'right' });
      const dialog = page.getByRole('dialog', { name: '引用原文' });
      await expect(dialog).toBeVisible();
      expect.soft(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  });
}
