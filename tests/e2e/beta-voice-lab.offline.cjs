const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { chromium } = require('@playwright/test');

test('offline keyboard, preview, draft and local send', { timeout: 45000 }, async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ offline: true });
    const external = [];
    page.on('request', request => { if (!request.url().startsWith('file:')) external.push(request.url()); });
    await page.goto(pathToFileURL(resolve('public/beta-voice-lab.html')).href);
    const click = id => page.locator('#' + id).click();
    const draft = page.locator('#draft');
    await draft.fill('前后');
    await draft.evaluate(element => element.setSelectionRange(1, 1));
    await click('start'); await click('partial');
    assert.equal(await draft.inputValue(), '前后');
    assert.equal(await page.locator('#send').isDisabled(), true);
    await click('pause');
    assert.equal(await draft.inputValue(), '前今天的计划后');
    await page.keyboard.insertText('专名');
    await draft.press('Enter');
    await click('late');
    assert.equal(await draft.inputValue(), '前今天的计划专名后');
    await click('finalize'); await click('pause'); await click('undo');
    assert.equal(await draft.inputValue(), '前今天的计划专名后');
    await click('start'); await click('partial'); await click('discard'); await click('late');
    assert.equal(await page.locator('#sent li').count(), 0);
    await click('send'); await click('late');
    assert.equal(await page.locator('#sent li').textContent(), '前今天的计划专名后');
    assert.equal(await draft.inputValue(), '');
    await page.evaluate(() => {
      Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true });
      Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
    });
    await page.locator('#source').selectOption('local'); await click('start');
    assert.match(await page.locator('#status').textContent(), /本机识别不可用/);
    assert.deepEqual(external, []);
    await page.reload();
    assert.equal(await page.locator('#sent li').count(), 0);
    await page.evaluate(() => {
      class LocalRecognition {
        static available(options) {
          window.requestedOptions = options;
          return new Promise(resolve => { window.resolveAvailability = resolve; });
        }
        get processLocally() { return this.local === true; }
        set processLocally(value) { this.local = value; }
        start() { window.startedRecognition = this; }
        abort() {}
      }
      Object.defineProperty(window, 'SpeechRecognition', { value: LocalRecognition, configurable: true });
    });
    await page.locator('#source').selectOption('local'); await click('start');
    await click('discard');
    await page.evaluate(() => window.resolveAvailability('available'));
    assert.equal(await page.evaluate(() => Boolean(window.startedRecognition)), false);
    await click('start');
    await page.evaluate(() => window.resolveAvailability('available'));
    assert.deepEqual(await page.evaluate(() => window.requestedOptions), { langs: ['zh-CN'], processLocally: true });
    assert.equal(await page.evaluate(() => window.startedRecognition.processLocally), true);
    await page.evaluate(() => {
      const final = Object.assign([{ transcript: '已确认' }], { isFinal: true });
      const interim = Object.assign([{ transcript: '仍在预览' }], { isFinal: false });
      window.startedRecognition.onresult({ results: [final, interim] });
      window.startedRecognition.onresult({ results: [final, interim] });
    });
    assert.equal(await draft.inputValue(), '已确认');
    await click('pause'); await click('send');
    await page.evaluate(() => window.startedRecognition.onresult({ results: [] }));
    assert.equal(await page.locator('#sent li').textContent(), '已确认仍在预览');
    assert.equal(await draft.inputValue(), '');
    assert.deepEqual(external, []);
  } finally { await browser.close(); }
});
