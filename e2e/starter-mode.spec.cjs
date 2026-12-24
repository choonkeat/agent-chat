// @ts-check
// Starter mode (?starter=1): a host page shows only the text box, before any
// agent exists. Send hands the message to the host and never queues it here.
const { test: base, expect } = require('@playwright/test');
const { chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
const { closeContext } = require('./close-context.cjs');
const { serverPort } = require('./server-port.cjs');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CDP_ENDPOINT = process.env.CDP_ENDPOINT
  || (process.env.BROWSER_CDP_PORT ? `http://localhost:${process.env.BROWSER_CDP_PORT}` : 'http://chrome:9223');

function startServer() {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-starter-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_')));
    env.AGENT_CHAT_PORT = serverPort();
    const proc = spawn(bin, ['-no-stdio-mcp', '-welcome-replies', ''], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (c) => {
      stderr += c.toString();
      const m = stderr.match(/Agent Chat UI: (http:\/\/localhost:\d+)/);
      if (m) resolve({ url: m[1], proc, dir });
    });
    proc.on('error', reject);
    setTimeout(() => reject(new Error('Server did not start within 10s: ' + stderr)), 10000);
  });
}

async function stopServer(s) {
  if (s.proc.exitCode === null) {
    const gone = new Promise((resolve) => s.proc.once('exit', resolve));
    s.proc.kill('SIGTERM');
    await gone;
  }
  fs.rmSync(s.dir, { recursive: true, force: true });
}

const test = base.extend({
  page: async ({}, use) => {
    const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
    const context = await browser.newContext();
    const page = await context.newPage();
    try { await use(page); } finally { await closeContext(context); }
  },
});

// The host page is served from agent-chat's own origin (as on swe-swe, where
// the path proxy makes both same-origin) and records what the frame posts.
async function openHost(page, url, query) {
  await page.route(url + '/host', (route) => route.fulfill({
    contentType: 'text/html',
    body: `<body><script>window.got = []; addEventListener('message', (e) => got.push(e.data));</script>
      <iframe id="f" style="width:600px;height:300px" src="/?parent_url=${encodeURIComponent(url + '/host')}&${query}"></iframe>`,
  }));
  await gotoRetry(page, url + '/host');
  const f = page.frameLocator('#f');
  await keysArrive(f.locator('#chat-input'));
  return f;
}
// Chrome also drops keys typed into a frame that has just loaded, any frame, for
// about a third of a second. Press Shift, which types nothing, until one lands.
async function keysArrive(input) {
  await input.evaluate((el) => {
    el.addEventListener('keydown', () => { el.dataset.keysArrive = '1'; }, { once: true });
  });
  await expect(async () => {
    await input.press('Shift');
    await expect(input).toHaveAttribute('data-keys-arrive', '1', { timeout: 100 });
  }).toPass({ timeout: 10000, intervals: [50] });
}
const got = (page, type) => page.evaluate((t) => window.got.filter((m) => m.type === t), type);
const reply = (page, msg) => page.evaluate((m) => document.getElementById('f').contentWindow.postMessage(m, '*'), msg);
// Chrome drops clicks into a frame that has not painted yet, so click again
// until the host has `count` sends. A repeat cannot send twice: the box locks.
async function clickSend(page, f, count = 1) {
  await expect(async () => {
    if ((await got(page, 'agent-chat-starter-send')).length < count) {
      await f.locator('#btn-send').click({ timeout: 1000 });
    }
    await expect.poll(() => got(page, 'agent-chat-starter-send'), { timeout: 1000 }).toHaveLength(count);
  }).toPass({ timeout: 15000 });
}
const inner = (page) => page.frames().find((f) => f.url().includes('parent_url='));

test.describe('starter mode', () => {
  let server;
  test.beforeEach(async () => { server = await startServer(); });
  test.afterEach(async () => { await stopServer(server); });

  test('Send hands text and files to the host, and queues nothing', async ({ page }) => {
    const f = await openHost(page, server.url, 'starter=1');
    await expect.poll(() => got(page, 'agent-chat-starter-ready')).toHaveLength(1);
    await expect(f.locator('#messages')).toBeHidden();
    await expect(f.locator('#chat-header')).toBeHidden();

    await f.locator('#file-picker').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(f.locator('#btn-send')).toBeEnabled();
    await f.locator('#chat-input').fill('fix the login page');
    await clickSend(page, f);

    const [msg] = await got(page, 'agent-chat-starter-send');
    expect(msg.text).toBe('fix the login page');
    expect(msg.files).toHaveLength(1);
    expect(msg.files[0].type).toContain('text/plain');
    expect(fs.readFileSync(msg.files[0].path, 'utf8')).toBe('hello');

    // Locked, still showing what was sent; a second Enter sends nothing more.
    await expect(f.locator('#chat-input')).toHaveValue('fix the login page');
    await expect(f.locator('#btn-send')).toBeDisabled();
    await f.locator('#chat-input').press('Control+Enter');
    expect(await got(page, 'agent-chat-starter-send')).toHaveLength(1);
    await expect(f.locator('.bubble.user')).toHaveCount(0);
    expect(await got(page, 'agent-chat-first-user-message')).toHaveLength(0);
  });

  test('a failed start gives the text and files back with the reason', async ({ page }) => {
    const f = await openHost(page, server.url, 'starter=1');
    await f.locator('#file-picker').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(f.locator('#btn-send')).toBeEnabled();
    await f.locator('#chat-input').fill('try me');
    await clickSend(page, f);
    await reply(page, { type: 'agent-chat-starter-failed', error: 'no agent installed' });

    await expect(f.locator('#starter-note')).toHaveText('no agent installed');
    await expect(f.locator('#chat-input')).toHaveValue('try me');
    await expect(f.locator('#file-staging .file-chip')).toHaveCount(1);
    await clickSend(page, f, 2);
    expect((await got(page, 'agent-chat-starter-send'))[1].files).toHaveLength(1);
  });

  test('a sent message does not come back as a draft', async ({ page }) => {
    const f = await openHost(page, server.url, 'starter=1');
    await f.locator('#chat-input').fill('once only');
    await clickSend(page, f);
    await reply(page, { type: 'agent-chat-starter-sent' });
    await expect(f.locator('#chat-input')).toHaveValue('');
    await page.reload();
    await expect.poll(() => got(page, 'agent-chat-starter-ready')).toHaveLength(1);
    await expect(f.locator('#chat-input')).toHaveValue('');
  });

  test('spoken words wait in the box until Send', async ({ page }) => {
    await page.addInitScript(() => { window.webkitSpeechRecognition = class { start() {} abort() {} }; });
    const f = await openHost(page, server.url, 'starter=1');
    await expect.poll(() => got(page, 'agent-chat-starter-ready')).toHaveLength(1);
    await inner(page).evaluate(() => {
      voiceMode = true;
      startListening();
      voiceRecognition.onresult({ results: [Object.assign([{ transcript: 'fix the login page' }], { isFinal: true })] });
    });
    await expect(f.locator('#chat-input')).toHaveValue('fix the login page');
    expect(await got(page, 'agent-chat-starter-send')).toHaveLength(0);
  });

  test('the host learns the height as the box grows', async ({ page }) => {
    const f = await openHost(page, server.url, 'starter=1');
    const last = async () => (await got(page, 'agent-chat-starter-height')).pop()?.height || 0;
    await expect.poll(last).toBeGreaterThan(20);
    const before = await last();
    await f.locator('#chat-input').fill('one\ntwo\nthree\nfour');
    await expect.poll(last).toBeGreaterThan(before);
  });

  test('the empty box fits its wrapped placeholder at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    const f = await openHost(page, server.url, 'starter=1');
    const setWidth = (w) => page.evaluate((px) => { document.getElementById('f').style.width = px + 'px'; }, w);
    await setWidth(356);
    await expect.poll(() => got(page, 'agent-chat-starter-ready')).toHaveLength(1);
    const input = f.locator('#chat-input');
    const height = () => input.evaluate((el) => el.clientHeight);
    // What the placeholder needs, measured as typed text would be.
    const needed = () => input.evaluate((el) => {
      const was = el.style.height;
      el.style.height = 'auto';
      el.value = el.placeholder;
      const h = el.scrollHeight;
      el.value = '';
      el.style.height = was;
      return h;
    });
    const fits = () => expect.poll(async () => (await height()) - (await needed())).toBe(0);

    await fits();
    const two = await height();
    await input.fill('one\ntwo\nthree\nfour');
    await expect.poll(height).toBeGreaterThan(two);
    // fill('') presses Delete, and Chrome drops input into a frame that has not
    // painted yet, so repeat it until the box really is empty.
    await expect(async () => {
      await input.fill('');
      await expect(input).toHaveValue('', { timeout: 500 });
    }).toPass();
    await expect.poll(height).toBe(two);

    await setWidth(800); // rotated: one line is enough
    await expect.poll(height).toBeLessThan(two);
    await fits();
    await setWidth(356);
    await expect.poll(height).toBe(two);
  });

  test('sizing the empty box keeps a saved draft', async ({ page }) => {
    const f = await openHost(page, server.url, 'starter=1');
    await expect.poll(() => got(page, 'agent-chat-starter-ready')).toHaveLength(1);
    await f.locator('#chat-input').fill('half a thought');
    await expect.poll(() => inner(page).evaluate(() => localStorage.getItem(draftKey))).toContain('half a thought');
    await page.reload();
    await expect(f.locator('#chat-input')).toHaveValue('half a thought');
  });

  // The host answers '/' with what is picked on its page; `results` is that.
  async function answering(page, results) {
    await page.evaluate((r) => {
      window.results = r;
      addEventListener('message', (e) => {
        if (e.data.type !== 'agent-chat-starter-complete') return;
        e.source.postMessage({ type: 'agent-chat-starter-completions', id: e.data.id, results: window.results }, '*');
      });
    }, results);
  }
  const values = (f) => f.locator('.ac-option').evaluateAll((l) => l.map((o) => o.dataset.value));
  const lastHeight = async (page) => (await got(page, 'agent-chat-starter-height')).pop();

  test("a host that completes is asked for '/' and told the room the list needs", async ({ page }) => {
    const f = await openHost(page, server.url, 'starter=1&complete=1');
    await expect.poll(() => got(page, 'agent-chat-starter-ready')).toHaveLength(1);
    await answering(page, [{ v: 'deploy', h: 'ship it' }, { v: 'swe-swe:setup' }]);
    const input = f.locator('#chat-input');
    const closed = (await lastHeight(page)).height;
    await input.pressSequentially('/');
    await expect.poll(() => values(f)).toEqual(['deploy', 'swe-swe:setup']);
    await expect.poll(async () => (await lastHeight(page)).list).toBeGreaterThan(40);
    expect((await lastHeight(page)).height).toBe(closed);

    // Another repo is picked while the list is open.
    await page.evaluate(() => { window.results = [{ v: 'other' }]; });
    await reply(page, { type: 'agent-chat-starter-completions-changed' });
    await expect.poll(() => values(f)).toEqual(['other']);
    // An answer to an older question changes nothing.
    await reply(page, { type: 'agent-chat-starter-completions', id: 1, results: [{ v: 'late' }] });
    await page.waitForTimeout(200);
    expect(await values(f)).toEqual(['other']);

    await input.press('Enter');
    await expect(input).toHaveValue('/other');
    await expect.poll(async () => (await lastHeight(page)).list).toBe(0);
    expect(await got(page, 'agent-chat-starter-send')).toHaveLength(0);
  });

  test("'@' is asked of the host; ':' is this server's own emoji list", async ({ page }) => {
    const f = await openHost(page, server.url, 'starter=1&complete=1');
    await expect.poll(() => got(page, 'agent-chat-starter-ready')).toHaveLength(1);
    await answering(page, [{ v: '/repos/a/workspace/notes.md' }]);
    const input = f.locator('#chat-input');
    await input.pressSequentially('see @no');
    await expect.poll(() => values(f)).toEqual(['/repos/a/workspace/notes.md']);
    expect((await got(page, 'agent-chat-starter-complete')).pop()).toMatchObject({ trigger: '@', query: 'no' });
    await input.press('Enter');
    await expect(input).toHaveValue('see @/repos/a/workspace/notes.md');

    const asked = (await got(page, 'agent-chat-starter-complete')).length;
    await input.pressSequentially(' :rocket');
    await expect.poll(() => values(f)).toContain('\u{1F680}');
    await expect.poll(async () => (await lastHeight(page)).list).toBeGreaterThan(20);
    // Another repo changes nothing about emoji.
    await reply(page, { type: 'agent-chat-starter-completions-changed' });
    await page.waitForTimeout(200);
    expect(await values(f)).toContain('\u{1F680}');
    expect(await got(page, 'agent-chat-starter-complete')).toHaveLength(asked);

    // Straight from an emoji list to a command: the '/' is kept.
    await page.evaluate(() => { window.results = [{ v: 'deploy' }]; });
    await input.fill('/de');
    await expect.poll(() => values(f)).toEqual(['deploy']);
    await input.press('Enter');
    await expect(input).toHaveValue('/deploy');
  });

  test("a host that does not complete is not asked, and '/' is plain text", async ({ page }) => {
    const f = await openHost(page, server.url, 'starter=1');
    await expect.poll(() => got(page, 'agent-chat-starter-ready')).toHaveLength(1);
    await f.locator('#chat-input').pressSequentially('/x @y :sm');
    await page.waitForTimeout(400);
    await expect(f.locator('#autocomplete-dropdown')).toBeHidden();
    expect(await got(page, 'agent-chat-starter-complete')).toHaveLength(0);
    expect(await lastHeight(page)).not.toHaveProperty('list');
  });

  test('without a host page the parameter does nothing', async ({ page }) => {
    await gotoRetry(page, server.url + '/?starter=1');
    await expect(page.locator('#messages')).toBeVisible();
  });
});

test.describe('links=parent', () => {
  let server;
  test.beforeEach(async () => { server = await startServer(); });
  test.afterEach(async () => { await stopServer(server); });

  async function clickLink(page, query, href) {
    const f = await openHost(page, server.url, query);
    await expect(f.locator('.bubble', { hasText: 'Connected' })).toBeVisible();
    // Chrome drops clicks into a frame that has not painted yet.
    await page.waitForTimeout(500);
    await inner(page).evaluate((h) => { addAgentMessage('[go](' + h + ')', null, null, Date.now()); }, href);
    return f.locator('.bubble a', { hasText: 'go' });
  }

  test('a session link is handed to the host', async ({ page }) => {
    const a = await clickLink(page, 'links=parent', '/session/abc?assistant=claude&session=chat');
    await a.click();
    await expect.poll(() => got(page, 'agent-chat-open-link')).toHaveLength(1);
    expect((await got(page, 'agent-chat-open-link'))[0].url).toBe(server.url + '/session/abc?assistant=claude&session=chat');
  });

  test('without the parameter it is not handed over as a session link', async ({ page }) => {
    const a = await clickLink(page, 'x=1', '/session/abc');
    await a.click();
    // As before: this test's host is localhost, which goes to App Preview.
    await expect.poll(() => got(page, 'agent-chat-open-preview')).toHaveLength(1);
    expect(await got(page, 'agent-chat-open-link')).toHaveLength(0);
  });
});
