// Run from teaching-tools: NODE_PATH="$(npm root -g)" node --test scripts/timer-smoke.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

async function openTimer(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: {width: 375, height: 667} });
  const errors = [];
  page.on('pageerror', error => errors.push(error));
  // Only serve local assets. The clock moves on demand while CSS runs in real time.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://timer.test') return route.abort();
    const file = decodeURIComponent(url.pathname).replace(/\/$/, '/index.html');
    return route.fulfill({path: path.join(__dirname, '../legacy-tools', file)});
  });
  await page.addInitScript(() => {
    Date.now = () => 1800000000000 + Number(sessionStorage.elapsed || 0);
  });
  const advance = ms => page.evaluate(amount => {
    sessionStorage.elapsed = Number(sessionStorage.elapsed || 0) + amount;
    return new Promise(requestAnimationFrame);
  }, ms);
  const key = code => page.keyboard.press(code);
  await page.goto('https://timer.test/课堂倒计时器/');
  await page.waitForURL('**/#countdown');
  t.after(() => assert.deepEqual(errors, []));
  return {page, advance, key};
}

test('switch clocks in place without losing laps or missing a countdown alarm', async t => {
  const {page, advance, key} = await openTimer(t);
  await page.click('#presets button:first-child');
  await key('Space');
  await advance(2000);
  await page.click('#upTab');
  await key('Space');
  await advance(1230);
  await key('l');
  await page.reload();
  assert.equal(await page.textContent('#timerDisplay'), '00:00:01.23');
  assert.equal(await page.textContent('#count'), '1');

  await page.click('#downTab');
  assert.equal(await page.textContent('#downDisplay'), '00:00:26.77');
  await key('Space');
  await advance(5000);
  assert.equal(await page.textContent('#downDisplay'), '00:00:26.77');
  await key('Space');
  await key('m');
  await advance(26770);
  assert.equal(await page.textContent('#timerDisplay'), '00:00:33.00');
  assert.equal(await page.textContent('#downStatus'), '时间到');
  assert(await page.isVisible('#finished'));
  await page.click('#viewDown');
  await key('r');
  assert.equal(await page.textContent('#downDisplay'), '00:00:30.00');

  for (let i = 0; i < 9; i++) await key('m');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('downFace')).visibility === 'hidden');
  assert.equal(await page.textContent('#count'), '1');
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 375);
});

test('six independent columns, invalid durations and the 99:59:59 boundary', async t => {
  const {page, advance, key} = await openTimer(t);
  const digits = page.locator('.digit input');
  const read = () => digits.evaluateAll(fields => fields.map(field => field.value).join(''));
  await page.click('#customBtn');
  await page.click('#clearDuration');
  assert(await page.isDisabled('.confirm'));
  for (const button of await page.locator('.digit [data-step="-1"]').all()) await button.click();
  assert.equal(await read(), '995959');
  await page.locator('.digit [data-step="1"]').nth(2).click();
  assert.equal(await read(), '990959');
  await digits.nth(2).fill('6');
  assert(await page.isDisabled('.confirm'));
  await digits.first().click();
  await page.keyboard.type('995959');
  await key('Enter');
  await page.reload();
  assert.equal(await page.textContent('#downDisplay'), '99:59:59.00');
  assert(await page.isDisabled('#addMinute'));
  await key('ArrowUp');
  await key('Space');
  await advance(3600000);
  assert.equal(await page.textContent('#downDisplay'), '98:59:59.00');
  await advance(356398000);
  assert.equal(await page.textContent('#downDisplay'), '00:00:01.00');
  await advance(1000);
  assert.equal(await page.textContent('#downStatus'), '时间到');
  await key('r');
  assert.equal(await page.textContent('#downDisplay'), '99:59:59.00');
});
