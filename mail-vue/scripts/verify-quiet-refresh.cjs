// Run after building to mail-worker/dist. Requires Playwright and Chrome.
// No web server or real mail account is used. All requests are intercepted.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dist = path.resolve(__dirname, '../../mail-worker/dist');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const account = { userId: 1, email: 'admin@notify.test', accountId: 1, name: 'admin', allReceive: 1 };
const user = { ...account, account, permKeys: ['*'], role: {}, type: 1 };
const row = (n) => ({
  userId: 1,
  accountId: 1,
  emailId: n,
  name: 'Sender ' + n,
  subject: 'Letter ' + n,
  sendEmail: 'sender@example.test',
  toEmail: account.email,
  createTime: '2026-12-11 11:22:33',
  type: 0,
  status: 0,
  isDel: 0,
  unread: 1,
  labelIds: [],
  listText: 'Sample',
});
async function run(browser, folder) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    locale: 'en-US',
    serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', (err) => {
    errors.push(err.message);
    console.log('pageerror', err.message);
  });
  await page.addInitScript(() => localStorage.setItem('token', 'local-test'));
  let count = 0,
    live = [],
    fail = false,
    loads = 0,
    requests = 0,
    max = 0,
    delayed = 280;
  await page.route('**/*', async (r) => {
    const { pathname, origin } = new URL(r.request().url());
    if (origin !== 'http://localhost:8799') return r.abort();
    if (!pathname.startsWith('/api/')) {
      const resource = path.resolve(dist, '.' + pathname);
      if (!resource.startsWith(dist + path.sep)) return r.abort();
      if (!fs.existsSync(resource) || !fs.statSync(resource).isFile()) loads++;
      return r.fulfill({
        path:
          fs.existsSync(resource) && fs.statSync(resource).isFile() ? resource : path.join(dist, 'index.html'),
      });
    }
    let data = [];
    if (pathname.endsWith('/setting/websiteConfig'))
      data = {
        title: 'Mail',
        domainList: ['@notify.test'],
        autoRefresh: 2,
        notice: 1,
        send: 0,
        r2Domain: '',
        register: 1,
        manyEmail: 0,
      };
    if (pathname.endsWith('/my/loginUserInfo')) data = user;
    if (pathname.endsWith('/account/list')) data = [account];
    if (pathname.endsWith('/email/unreadCounts'))
      data = {
        counts: live.length
          ? [
              {
                accountId: 1,
                unread: live.length,
                allUnread: live.length,
                latestInboxUnreadId: live[0].emailId,
                latestUnreadId: live[0].emailId,
              },
            ]
          : [],
        latestId: live[0]?.emailId || 0,
      };
    if (pathname.endsWith('/workspace/detail') || pathname.endsWith('/allEmail/detail')) {
      const messageId = Number(new URL(r.request().url()).searchParams.get('emailId'));
      data = {
        ...row(messageId),
        text: 'Reader contents',
        content: '',
        recipient: '[]',
        cc: '[]',
        bcc: '[]',
        attList: [],
      };
    }
    if (pathname.endsWith('/workspace/list') || pathname.endsWith('/allEmail/list')) {
      requests++;
      max = Math.max(requests, max);
      data = { total: live.length, list: live };
      const status = fail;
      await sleep(delayed);
      count++;
      requests--;
      if (status) return r.fulfill({ status: 403, body: 'simulated offline' });
    }
    await r.fulfill({ json: { code: 200, data } });
  });
  const until = async (predicate) => {
    for (let i = 0; i < 110; i++) {
      if (predicate()) {
        await sleep(160);
        return;
      }
      await sleep(60);
    }
    throw Error('timed out, polls ' + count);
  };
  try {
    await page.goto('http://localhost:8799/' + folder);
    await page.locator('.message-list-body .workspace-empty').waitFor({ state: 'visible', timeout: 9000 });
    await page.evaluate(() => {
      window.artifacts = [];
      window.empty = document.querySelector('.message-list-body .workspace-empty');
      const observer = new MutationObserver(() => {
        const el = document.querySelector(
          '.message-list-body[aria-busy="true"],.message-list-body .el-skeleton,.mail-spinner,.el-message,.el-loading-mask,#nprogress',
        );
        if (el) window.artifacts.push(el.className);
      });
      observer.observe(document.body, { subtree: true, attributes: true, childList: true });
      window.stopWatch = () => observer.disconnect();
    });
    await until(() => count >= 2);
    assert(await page.evaluate(() => window.empty.isConnected));
    fail = true;
    await until(() => count >= 3);
    assert(await page.evaluate(() => window.empty.isConnected));
    fail = false;
    live = Array.from({ length: 24 }, (_, i) => row(24 - i));
    await until(() => count >= 4);
    assert.equal(await page.locator('.message-row').count(), 24);
    const before = await page.evaluate(() => {
      const scroll = document.querySelector('.message-list-body .el-scrollbar__wrap');
      scroll.scrollTop = 200;
      window.anchor = document.querySelectorAll('.message-row')[6];
      return window.anchor.getBoundingClientRect().top;
    });
    live = [row(25), ...live];
    await until(() => count >= 5);
    assert.equal(await page.locator('.message-row').count(), 25);
    assert(Math.abs((await page.evaluate(() => window.anchor.getBoundingClientRect().top)) - before) < 2);
    delayed = 2450;
    await until(() => count >= 6);
    assert.equal(max, 1);
    assert.deepEqual(await page.evaluate(() => window.artifacts), []);
    delayed = 280;
    await page.locator('.message-row .row-check').nth(5).click({ timeout: 3000 });
    const selectedAt = count;
    await sleep(2300);
    assert.equal(count, selectedAt, 'polling should pause while selecting messages');
    await page.locator('.message-row .row-check').nth(5).click({ timeout: 3000 });
    await page.locator('.message-row .message-summary').nth(5).click({ timeout: 3000 });
    await page.locator('.message-loaded').first().waitFor({ state: 'visible', timeout: 3500 });
    await page.evaluate(() => {
      window.reader = document.querySelector('.message-loaded');
      window.artifacts = [];
    });
    const first = count;
    live = [row(26), ...live.slice(0, 24)];
    await until(() => count > first);
    assert(
      await page.evaluate(() => window.reader === document.querySelector('.message-loaded')),
      'reader remounted',
    );
    assert.equal(loads, 1);
    assert.deepEqual(
      await page.evaluate(() => {
        window.stopWatch();
        return window.artifacts;
      }),
      [],
    );
    assert.deepEqual(errors, []);
    delayed = 300;
    const button = page.locator('.mail-workspace button[aria-label="Refresh"]').first();
    await button.click({ timeout: 3000 });
    await page.locator('.mail-workspace .mail-spinner').first().waitFor({ state: 'visible', timeout: 1500 });
    await page.locator('.mail-workspace .mail-spinner').first().waitFor({ state: 'hidden', timeout: 2000 });
    console.log(
      folder,
      'PASS quiet empty, failure, insertion, scroll, selection, open reader, slow request, manual indicator. Polls',
      count,
    );
  } catch (e) {
    console.log(
      folder,
      'polls',
      count,
      'loads',
      loads,
      'body',
      (await page.locator('body').innerText()).slice(0, 240),
    );
    throw e;
  } finally {
    await page.close();
  }
}
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const results = await Promise.allSettled(
      ['inbox', 'all-mail', 'admin-mail'].map((name) => run(browser, name)),
    );
    for (const r of results)
      if (r.status === 'rejected') {
        console.error(r.reason);
        process.exitCode = 1;
      }
  } finally {
    await browser.close();
  }
})();
