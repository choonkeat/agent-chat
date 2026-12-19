// @ts-check
// "Ask aside": select text inside a bubble and, next to "Draft reply", an
// "Ask aside" button appears -- but only when agent-chat runs inside swe-swe
// (the iframe has fork_session + parent_url, and features lists aside -- an
// older swe-swe passes the first two but has no launch page). It puts the main
// text box in aside mode: the quote in a strip above it, and Send (now reading
// "Ask aside") opens a new tab on the swe-swe launch page:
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
    const strip = page.locator('#aside-strip');
    const input = page.locator('#chat-input');
    const send = page.locator('#btn-send');
    await expect(strip).toBeVisible();
    // The quote, as the markdown the side agent will get.
    await expect(strip.locator('.aside-quote')).toHaveText('> - **Retry** the request with `backoff`\n> - Show an error');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('');
    await expect(send).toHaveText('Ask aside');

    // No question: nothing opens, and aside mode stays.
    await send.click();
    await page.waitForTimeout(300);
    expect(page.context().pages().length).toBe(1);
    await expect(strip).toBeVisible();

    await input.fill('Why backoff and not a fixed delay?');
    await shot(page, testInfo, '2-aside-mode');
    const [tab] = await Promise.all([
      page.context().waitForEvent('page'),
      send.click(),
    ]);
    await tab.waitForLoadState();
    expect(tab.url().startsWith(PARENT + '/api/session/parent-1/aside#text=')).toBe(true);
    expect(opened[0]).toBe(PARENT + '/api/session/parent-1/aside');
    const lines = messageOf(tab.url()).split('\n');
    expect(lines[0]).toMatch(/^Side question about \[another chat\]\(agent-chats\/[^\s)]+\.md\):$/);
    expect(lines.slice(1).join('\n')).toBe(
      '\n> - **Retry** the request with `backoff`\n> - Show an error\n\nWhy backoff and not a fixed delay?');

    // This chat is back to normal, and got no message.
    await expect(strip).toHaveCount(0);
    await expect(send).toHaveText('Send');
    await expect(page.locator('.bubble.user')).toHaveCount(0);
  });

  async function enterAside(page) {
    await selectInBubble(page, 'Two ways', 'Retry', 'Show an error');
    await page.locator('#ask-aside-btn').click();
    await expect(page.locator('#aside-strip')).toBeVisible();
  }

  async function routeParent(page) {
    await page.context().route(PARENT + '/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }));
  }

  test('files go along, and the half-typed draft and its file come back', async ({ page }) => {
    await routeParent(page);
    await openWithPlan(page, embedded(server.url));
    const input = page.locator('#chat-input');
    const chips = page.locator('#file-staging .file-chip');
    const file = (name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('hello ' + name) });

    await input.fill('half-typed draft');
    await page.locator('#file-picker').setInputFiles(file('for-this-chat.txt'));
    await expect(chips).toHaveCount(1);
    await expect(page.locator('#btn-send')).toBeEnabled();

    await enterAside(page);
    await expect(input).toHaveValue('');
    await expect(chips).toHaveCount(0);
    await page.locator('#file-picker').setInputFiles(file('for-the-side.txt'));
    await expect(chips).toHaveCount(1);
    await expect(page.locator('#btn-send')).toBeEnabled();
    await input.fill('What is in this file?');

    const [tab] = await Promise.all([
      page.context().waitForEvent('page'),
      input.press('Control+Enter'),
    ]);
    await tab.waitForLoadState();
    const msg = messageOf(tab.url());
    const m = msg.match(/\n\nWhat is in this file\?\n\nAttached files:\n  (\/\S+) \(text\/plain[^)]*, [^)]+\)$/);
    expect(m, msg).toBeTruthy();
    expect(fs.readFileSync(m[1], 'utf8')).toBe('hello for-the-side.txt');
    expect(msg).not.toContain('for-this-chat');

    await expect(input).toHaveValue('half-typed draft');
    await expect(chips).toHaveCount(1);
    await expect(chips).toContainText('for-this-chat.txt');
  });

  test('X and Escape leave aside mode; a reload during it keeps the draft', async ({ page }) => {
    await openWithPlan(page, embedded(server.url));
    const input = page.locator('#chat-input');
    await input.fill('keep me');

    await enterAside(page);
    await input.fill('never mind');
    await page.locator('#aside-strip button').click();
    await expect(page.locator('#aside-strip')).toHaveCount(0);
    await expect(input).toHaveValue('keep me');

    await enterAside(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('#aside-strip')).toHaveCount(0);
    await expect(input).toHaveValue('keep me');
    expect(page.context().pages().length).toBe(1);

    await enterAside(page);
    await input.fill('a side question');
    await page.waitForTimeout(500); // longer than the draft-save delay
    await page.reload();
    await expect(input).toHaveValue('keep me');
    await input.fill('');
  });

  test('asking aside again swaps the quote and keeps the question and the draft', async ({ page }) => {
    await openWithPlan(page, embedded(server.url));
    const input = page.locator('#chat-input');
    await input.fill('keep me');
    await enterAside(page);
    await input.fill('my question');
    await selectInBubble(page, 'Two ways', 'Two ways', 'the upload');
    await page.locator('#ask-aside-btn').click();
    await expect(page.locator('#aside-strip .aside-quote')).toHaveText('> Two ways to fix the upload');
    await expect(input).toHaveValue('my question');
    await page.keyboard.press('Escape');
    await expect(input).toHaveValue('keep me');
    await input.fill('');
  });

  test('spoken words land in the box instead of going to this chat', async ({ page }) => {
    await page.addInitScript(() => {
      window.webkitSpeechRecognition = class { start() {} abort() {} };
    });
    await openWithPlan(page, embedded(server.url));
    await enterAside(page);
    await page.evaluate(() => {
      voiceMode = true;
      startListening();
      const say = (t) => voiceRecognition.onresult({ results: [Object.assign([{ transcript: t }], { isFinal: true })] });
      say('why backoff');
      startListening();
      say('and not a fixed delay');
    });
    await expect(page.locator('#chat-input')).toHaveValue('why backoff and not a fixed delay');
    await expect(page.locator('.bubble.user')).toHaveCount(0);
    // The mic starts again by itself, so the question can go on.
    await expect.poll(() => page.evaluate(() => isListening)).toBe(true);
  });
});
