// @ts-check
// "Ask aside": select text inside a bubble and, next to "Draft reply", an
// "Ask aside" button appears -- but only when agent-chat runs inside swe-swe
// (the iframe has fork_session + parent_url, and features lists aside -- an
// older swe-swe passes the first two but has no launch page). It opens a small box: the quote
// (read-only), a question field, and Send. Send is a plain link, opened in a
// new tab, to the swe-swe launch page:
//
//   <parent origin>/api/session/<fork_session>/aside#text=<first message>
//
// which starts a fresh side session with that first message already sent.
// The message names this chat's log file, so the side agent can read it.
const { test: base, expect } = require('@playwright/test');
const { chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-askaside-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = serverPort();
    // A chat log is being written, so /api/chatlog-path has an answer.
    cleanEnv.AGENT_CHAT_EXPORT_DIR = 'agent-chats';

    const proc = spawn(bin, ['-no-stdio-mcp'], {
      cwd: dir,
      env: cleanEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/Agent Chat UI: (http:\/\/localhost:\d+)/);
      if (match) resolve({ url: match[1], proc, dir });
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (!stderr.includes('Agent Chat UI:')) {
        reject(new Error(`Server exited with code ${code}. stderr: ${stderr}`));
      }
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
    try {
      await use(page);
    } finally {
      await context.close().catch(() => {});
    }
  },
});

const SHOT_DIR = process.env.ASK_ASIDE_SHOT_DIR || '';

async function shot(page, testInfo, name) {
  const file = SHOT_DIR ? path.join(SHOT_DIR, name + '.png') : testInfo.outputPath(name + '.png');
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

async function selectInBubble(page, bubbleText, from, to) {
  await page.evaluate(([bubbleText, from, to]) => {
    const bubble = [...document.querySelectorAll('.bubble')].find(b => b.textContent.includes(bubbleText));
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    const find = (s) => {
      const n = nodes.find(t => t.nodeValue.includes(s));
      if (!n) throw new Error('not found: ' + s);
      return [n, n.nodeValue.indexOf(s)];
    };
    const [sn, so] = find(from);
    const [en, eo] = find(to);
    const r = document.createRange();
    r.setStart(sn, so);
    r.setEnd(en, eo + to.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }, [bubbleText, from, to]);
}

const PLAN = [
  'Two ways to fix the upload:',
  '',
  '- **Retry** the request with `backoff`',
  '- Show an error and keep the file',
].join('\n');

// Fake swe-swe origin. The new tab is routed here so nothing real is hit.
const PARENT = 'http://swe.test';
const PARENT_URL = PARENT + '/session/parent-1?assistant=claude&session=chat';

function embedded(url) {
  const u = new URL(url);
  u.searchParams.set('parent_url', PARENT_URL);
  u.searchParams.set('fork_session', 'parent-1');
  u.searchParams.set('features', 'aside');
  return u.toString();
}

// What every swe-swe released before the aside page passes: no features.
function embeddedOldSweSwe(url) {
  const u = new URL(embedded(url));
  u.searchParams.delete('features');
  return u.toString();
}

async function openWithPlan(page, url) {
  await gotoRetry(page, url);
  await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
  await page.evaluate((plan) => window.addAgentMessage(plan, null, null, Date.now()), PLAN);
}

// The decoded first message a Send link carries, or null.
function messageOf(href) {
  const u = new URL(href);
  return new URLSearchParams(u.hash.slice(1)).get('text');
}

test.describe('Ask aside', () => {
  /** @type {{ url: string, proc: import('child_process').ChildProcess, dir: string } | null} */
  let server = null;

  test.beforeAll(async () => {
    server = await startServer();
  });

  test.afterAll(async () => {
    if (server?.proc) {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  test('standalone agent-chat shows Draft reply only', async ({ page }) => {
    await openWithPlan(page, server.url);
    await selectInBubble(page, 'Two ways', 'Retry', 'Show an error');
    await expect(page.locator('#draft-reply-btn')).toBeVisible();
    await expect(page.locator('#ask-aside-btn')).toHaveCount(0);
  });

  test('older swe-swe without features=aside shows Draft reply only', async ({ page }) => {
    await openWithPlan(page, embeddedOldSweSwe(server.url));
    await selectInBubble(page, 'Two ways', 'Retry', 'Show an error');
    await expect(page.locator('#draft-reply-btn')).toBeVisible();
    await expect(page.locator('#ask-aside-btn')).toHaveCount(0);
  });

  test('inside swe-swe: quote + question open the side session in a new tab', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 480, height: 760 });
    const opened = [];
    await page.context().route(PARENT + '/**', (route) => {
      opened.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>launch page</p>' });
    });
    await openWithPlan(page, embedded(server.url));

    await selectInBubble(page, 'Two ways', 'Retry', 'Show an error');
    const draft = page.locator('#draft-reply-btn');
    const aside = page.locator('#ask-aside-btn');
    await expect(draft).toBeVisible();
    await expect(aside).toBeVisible();
    // Side by side, same row, not overlapping.
    const pos = await page.evaluate(() => {
      const d = document.getElementById('draft-reply-btn').getBoundingClientRect();
      const a = document.getElementById('ask-aside-btn').getBoundingClientRect();
      return { dTop: d.top, aTop: a.top, dRight: d.right, aLeft: a.left, aRight: a.right, vw: innerWidth };
    });
    expect(Math.abs(pos.dTop - pos.aTop)).toBeLessThan(2);
    expect(pos.aLeft).toBeGreaterThanOrEqual(pos.dRight);
    expect(pos.aRight).toBeLessThanOrEqual(pos.vw);
    await shot(page, testInfo, '1-two-buttons');

    await aside.click();
    await expect(draft).toBeHidden();
    await expect(aside).toBeHidden();
    const box = page.locator('#ask-aside-box');
    await expect(box).toBeVisible();
    // The quote, read-only, as the markdown the side agent will get.
    await expect(box.locator('.ask-aside-quote')).toHaveText('> - **Retry** the request with `backoff`\n> - Show an error');
    const q = box.locator('#ask-aside-question');
    await expect(q).toBeFocused();
    // The draft text box is untouched.
    await expect(page.locator('#chat-input')).toHaveValue('');

    // Empty question: Send does nothing.
    const send = box.locator('#ask-aside-send');
    await expect(send).toHaveAttribute('aria-disabled', 'true');
    // force: Playwright itself refuses to click an aria-disabled element;
    // the point is that a real click on it opens nothing.
    await send.click({ force: true });
    await page.waitForTimeout(300);
    expect(page.context().pages().length).toBe(1);

    await q.fill('Why backoff and not a fixed delay?');
    await expect(send).not.toHaveAttribute('aria-disabled', 'true');
    const href = await send.getAttribute('href');
    expect(href.startsWith(PARENT + '/api/session/parent-1/aside#text=')).toBe(true);
    const msg = messageOf(href);
    const lines = msg.split('\n');
    expect(lines[0]).toBe('Side question about another conversation.');
    expect(lines[1]).toMatch(/^Original chat log: agent-chats\/\S+\.md \(read it if you need more context\)$/);
    expect(lines.slice(2).join('\n')).toBe(
      'Quote:\n> - **Retry** the request with `backoff`\n> - Show an error\nQuestion: Why backoff and not a fixed delay?');
    await shot(page, testInfo, '2-ask-aside-box');

    const [tab] = await Promise.all([
      page.context().waitForEvent('page'),
      send.click(),
    ]);
    await tab.waitForLoadState();
    expect(tab.url()).toBe(href);
    expect(opened[0]).toBe(PARENT + '/api/session/parent-1/aside');
    await expect(box).toBeHidden();
  });

  test('Ctrl+Enter sends, Escape cancels', async ({ page }) => {
    await page.context().route(PARENT + '/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }));
    await openWithPlan(page, embedded(server.url));

    await selectInBubble(page, 'Two ways', 'Retry', 'Show an error');
    await page.locator('#ask-aside-btn').click();
    await expect(page.locator('#ask-aside-box')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#ask-aside-box')).toBeHidden();
    expect(page.context().pages().length).toBe(1);

    await selectInBubble(page, 'Two ways', 'Retry', 'Show an error');
    await page.locator('#ask-aside-btn').click();
    await page.locator('#ask-aside-question').fill('quick one');
    const [tab] = await Promise.all([
      page.context().waitForEvent('page'),
      page.locator('#ask-aside-question').press('Control+Enter'),
    ]);
    await tab.waitForLoadState();
    expect(messageOf(tab.url())).toContain('Question: quick one');
    await expect(page.locator('#ask-aside-box')).toBeHidden();
  });
});
