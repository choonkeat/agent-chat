// @ts-check
// "Agent stuck?" beside the loader: shown once a message has gone unread for a
// minute, and only when the embedder said (terminal_link=1) that it can open
// the agent's terminal. Look asks the embedder to do so and types nothing; Nudge
// is the same interrupt as the menu's "Send as interrupting".
//
// Time is moved by backdating the bubble's sentAt rather than waiting.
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
const SLOW_MO = parseInt(process.env.SLOW_MO || '0', 10);

function startServer() {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-stuck-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    env.AGENT_CHAT_PORT = serverPort();
    const proc = spawn(bin, ['-no-stdio-mcp'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/Agent Chat UI: (http:\/\/localhost:\d+)/);
      if (m) resolve({ url: m[1], proc, dir });
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (!stderr.includes('Agent Chat UI:')) reject(new Error(`exited ${code}: ${stderr}`));
    });
    setTimeout(() => reject(new Error('Server did not start within 10s')), 10000);
  });
}

const test = base.extend({
  page: async ({}, use) => {
    const browser = await chromium.connectOverCDP(CDP_ENDPOINT, {
      ...(SLOW_MO > 0 && { slowMo: SLOW_MO }),
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    try { await use(page); } finally { await closeContext(context); }
  },
});

async function embed(page, url, query) {
  await gotoRetry(page, url);
  await page.setContent(`<iframe id="chat" src="${url}/${query}" style="width:100%;height:600px;border:0"></iframe>`);
  await page.evaluate(() => {
    window.__msgs = [];
    window.addEventListener('message', (e) => { if (e.data && e.data.type) window.__msgs.push(e.data); });
  });
  const frame = page.frameLocator('#chat');
  await expect(frame.locator('#chat-input')).toBeEnabled({ timeout: 10000 });
  return frame;
}

async function send(frame, text) {
  await frame.locator('#chat-input').fill(text);
  await frame.locator('#chat-input').press('Enter');
  const bubble = frame.locator('.bubble.user[data-msg-id]', { hasText: text });
  await expect(bubble).toHaveCount(1, { timeout: 10000 });
  return bubble;
}

const age = (bubble, ms) =>
  bubble.evaluate((el, n) => { el.dataset.sentAt = String(Date.now() - n); }, ms);
const types = (page) => page.evaluate(() => window.__msgs.map((m) => m.type));

// Outlasts two of the loader's 1s ticks, so "no link" is a decision it made.
const TWO_TICKS = 2500;

test.describe('Agent stuck? link', () => {
  let server;
  test.beforeEach(async () => { server = await startServer(); });
  test.afterEach(async () => {
    const gone = new Promise((r) => server.proc.once('exit', r));
    server.proc.kill('SIGTERM');
    await gone;
    fs.rmSync(server.dir, { recursive: true, force: true });
  });

  test('appears after a minute unread and opens the terminal without typing', async ({ page }) => {
    const frame = await embed(page, server.url, '?terminal_link=1');
    const bubble = await send(frame, 'hello');
    const link = frame.locator('#loading-bubble .stuck-link');

    await age(bubble, 50000);
    await page.waitForTimeout(TWO_TICKS);
    await expect(link).toHaveCount(0);

    await age(bubble, 61000);
    await expect(link).toHaveText('Agent stuck?LookNudge');
    const before = await types(page);
    await link.getByText('Look').click();
    await expect.poll(() => types(page)).toContain('agent-chat-open-terminal');
    const added = (await types(page)).slice(before.length);
    expect(added).not.toContain('agent-chat-interrupt');
    expect(added).not.toContain('agent-chat-first-user-message');
  });

  test('Nudge interrupts once per 10s, shared with the menu row, and a failure allows a retry', async ({ page }) => {
    const frame = await embed(page, server.url, `?terminal_link=1&parent_url=${encodeURIComponent(server.url + '/')}`);
    const bubble = await send(frame, 'hello');
    await age(bubble, 61000);
    const nudge = frame.locator('.stuck-nudge');
    const toast = frame.locator('#copy-toast');
    const interrupts = () => page.evaluate(() => window.__msgs.filter((m) => m.type === 'agent-chat-interrupt'));

    await nudge.click();
    await expect(nudge).toHaveText('Nudged');
    await expect(nudge).toBeDisabled();
    await expect.poll(async () => (await interrupts()).length).toBe(1);
    expect((await interrupts())[0].report_failure).toBe(true);

    const viaMenu = async () => {
      await bubble.locator('.bubble-pending-menu').click();
      await frame.locator('.bubble-menu button[data-action="interrupt"]').click();
    };
    await viaMenu();
    await expect(toast).toHaveText('Nudged');
    expect((await interrupts()).length).toBe(1);

    await page.evaluate(() => document.getElementById('chat').contentWindow
      .postMessage({ type: 'agent-chat-interrupt-failed' }, '*'));
    await expect(toast).toHaveText('Not connected, try again');
    await expect(nudge).toHaveText('Nudge');
    await viaMenu();
    await expect.poll(async () => (await interrupts()).length).toBe(2);
    await expect(nudge).toHaveText('Nudged');

    await frame.locator('body').evaluate(() => { nudgedUntil = Date.now(); });
    await expect(nudge).toHaveText('Nudge');
  });

  test('goes by the oldest unread message and leaves once all are read', async ({ page }) => {
    const frame = await embed(page, server.url, '?terminal_link=1');
    const first = await send(frame, 'one');
    await send(frame, 'two');
    const link = frame.locator('#loading-bubble .stuck-link');
    await age(first, 61000);
    await expect(link).toHaveCount(1);

    const ids = await frame.locator('.bubble.user[data-msg-id]').evaluateAll(
      (els) => els.map((el) => el.dataset.msgId));
    await frame.locator('body').evaluate((_, v) => window.markMessagesHandedOver(v), ids);
    await page.waitForTimeout(TWO_TICKS);
    await expect(link).toHaveCount(1); // handed over is not read

    await frame.locator('body').evaluate((_, v) => window.markMessagesRead(v), ids);
    await expect(link).toHaveCount(0);
  });

  test('keeps the message age across a reload', async ({ page }) => {
    const frame = await embed(page, server.url, '?terminal_link=1');
    const bubble = await send(frame, 'hello');
    await page.waitForTimeout(TWO_TICKS);
    await frame.locator('body').evaluate(() => location.reload()).catch(() => {});
    await expect(bubble).toHaveCount(1, { timeout: 15000 });
    const waited = await bubble.evaluate((el) => Date.now() - Number(el.dataset.sentAt));
    expect(waited).toBeGreaterThanOrEqual(TWO_TICKS - 500);
  });

  test('never appears unless the embedder offers a terminal', async ({ page }) => {
    const frame = await embed(page, server.url, '');
    const bubble = await send(frame, 'hello');
    await age(bubble, 600000);
    await page.waitForTimeout(TWO_TICKS);
    await expect(frame.locator('.stuck-link')).toHaveCount(0);
  });

  test('never appears outside a frame', async ({ page }) => {
    await gotoRetry(page, server.url + '/?terminal_link=1');
    await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 10000 });
    const bubble = await send(page, 'hello');
    await age(bubble, 600000);
    await page.waitForTimeout(TWO_TICKS);
    await expect(page.locator('.stuck-link')).toHaveCount(0);
  });
});
