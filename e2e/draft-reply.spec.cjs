// @ts-check
// "Draft reply": select text inside a bubble, press the button that appears
// under the end of the selection, and the selection lands at the end of the
// text box as a markdown quote ("> " on every line) followed by a blank line,
// with the cursor on that blank line — ready for the answer.
//
// The blank line after each quote is the point: without it the answer typed
// under a quote is pulled into the quote, and two quotes merge into one.
// A partial selection is turned back into markdown (list marks, bold, code);
// a whole-bubble selection quotes the bubble's own markdown source exactly.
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-draftreply-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = serverPort();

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
      await closeContext(context);
    }
  },
});

const SHOT_DIR = process.env.DRAFT_REPLY_SHOT_DIR || '';

async function shot(page, testInfo, name) {
  const file = SHOT_DIR ? path.join(SHOT_DIR, name + '.png') : testInfo.outputPath(name + '.png');
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

// Select from the first occurrence of `from` to the end of `to`, both inside
// the bubble containing `bubbleText`. Text nodes only, like a drag would.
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

async function selectWholeBubble(page, bubbleText) {
  await page.evaluate((bubbleText) => {
    const bubble = [...document.querySelectorAll('.bubble')].find(b => b.textContent.includes(bubbleText));
    const r = document.createRange();
    r.selectNodeContents(bubble);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }, bubbleText);
}

const PLAN = [
  'Two ways to fix the upload:',
  '',
  '- **Retry** the request with `backoff`',
  '- Show an error and keep the file',
  '- Drop the file silently',
  '',
  'I recommend the first.',
].join('\n');

const QUESTION = 'Should the retry give up after **3** tries?';

test.describe('Draft reply', () => {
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

  test('quotes twice: list marks survive, a blank line follows each quote', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 480, height: 760 });
    await gotoRetry(page, server.url);
    const input = page.locator('#chat-input');
    await expect(input).toBeEnabled({ timeout: 5000 });
    await page.evaluate(([a, b]) => {
      window.addAgentMessage(a, null, null, Date.now());
      window.addAgentMessage(b, null, null, Date.now());
    }, [PLAN, QUESTION]);

    const btn = page.locator('#draft-reply-btn');
    await expect(btn).toBeHidden();

    // 1. Part of the list: from "Retry" into the second item.
    await selectInBubble(page, 'Two ways', 'Retry', 'Show an error');
    await expect(btn).toBeVisible();
    // The button sits under where the selection ends.
    const pos = await page.evaluate(() => {
      const r = window.getSelection().getRangeAt(0).getClientRects();
      const last = r[r.length - 1];
      const b = document.getElementById('draft-reply-btn').getBoundingClientRect();
      return { selBottom: last.bottom, btnTop: b.top, btnLeft: b.left, btnRight: b.right, vw: innerWidth };
    });
    expect(pos.btnTop).toBeGreaterThanOrEqual(pos.selBottom);
    expect(pos.btnTop - pos.selBottom).toBeLessThan(20);
    expect(pos.btnLeft).toBeGreaterThanOrEqual(0);
    expect(pos.btnRight).toBeLessThanOrEqual(pos.vw);
    await shot(page, testInfo, '1-selection-and-button');

    await btn.click();
    await expect(btn).toBeHidden();
    await expect(input).toHaveValue('> - **Retry** the request with `backoff`\n> - Show an error\n\n');
    await expect(input).toBeFocused();
    // Cursor on the blank line after the quote.
    expect(await input.evaluate(el => [el.selectionStart, el.value.length])).toEqual(
      await input.evaluate(el => [el.value.length, el.value.length]));

    await page.keyboard.type('Retry, yes.');

    // 2. A whole bubble: its markdown source, exactly.
    await selectWholeBubble(page, 'Should the retry');
    await expect(btn).toBeVisible();
    await btn.click();
    await page.keyboard.type('Yes, 3.');

    await expect(input).toHaveValue(
      '> - **Retry** the request with `backoff`\n> - Show an error\n\nRetry, yes.\n\n' +
      '> Should the retry give up after **3** tries?\n\nYes, 3.');
    await shot(page, testInfo, '2-draft-with-two-quotes');

    // Sent, the draft renders as two quotes, each followed by its answer.
    await input.press('Control+Enter');
    const sent = page.locator('.bubble.user').last();
    await expect(sent.locator('blockquote')).toHaveCount(2);
    await expect(sent.locator('blockquote').first().locator('li')).toHaveCount(2);
    await expect(sent.locator('blockquote').first().locator('strong')).toHaveText('Retry');
    await shot(page, testInfo, '3-sent-message');
  });

  test('a selection inside one list item keeps its list mark', async ({ page }) => {
    await gotoRetry(page, server.url);
    const input = page.locator('#chat-input');
    await expect(input).toBeEnabled({ timeout: 5000 });
    await page.evaluate((a) => window.addAgentMessage(a, null, null, Date.now()), PLAN);
    await selectInBubble(page, 'Two ways', 'Drop the', 'silently');
    await page.locator('#draft-reply-btn').click();
    await expect(input).toHaveValue('> - Drop the file silently\n\n');
  });

  test('a numbered item keeps its number', async ({ page }) => {
    await gotoRetry(page, server.url);
    const input = page.locator('#chat-input');
    await expect(input).toBeEnabled({ timeout: 5000 });
    await page.evaluate((a) => window.addAgentMessage(a, null, null, Date.now()),
      'Steps:\n\n4. alpha one\n5. beta two\n   1. inner one\n   2. inner two\n6. gamma three\n7. delta four');
    const quote = async (from, to) => {
      await input.fill('');
      await selectInBubble(page, 'Steps', from, to);
      await page.locator('#draft-reply-btn').click();
      return (await input.inputValue()).trimEnd();
    };
    expect(await quote('gamma', 'three')).toBe('> 6. gamma three');
    expect(await quote('gamma', 'four')).toBe('> 6. gamma three\n> 7. delta four');
    expect(await quote('alpha', 'one')).toBe('> 4. alpha one');
    // Two lists deep: both keep their place.
    expect(await quote('inner two', 'three')).toMatch(/^> 5\. +2\. inner two\n> 6\. gamma three$|^> 5\. \n> +2\. inner two\n> 6\. gamma three$/);
    expect(await page.locator('[data-quote-start]').count()).toBe(0);
    await input.fill('');
  });

  test('typed text stays, and the quote goes after it', async ({ page }) => {
    await gotoRetry(page, server.url);
    const input = page.locator('#chat-input');
    await expect(input).toBeEnabled({ timeout: 5000 });
    await page.evaluate((a) => window.addAgentMessage(a, null, null, Date.now()), 'line one\nline two\n\nline four');
    await input.fill('Already typed');
    await input.evaluate(el => el.setSelectionRange(0, 0)); // cursor at the start
    await selectWholeBubble(page, 'line one');
    await page.locator('#draft-reply-btn').click();
    await expect(input).toHaveValue('Already typed\n\n> line one\n> line two\n>\n> line four\n\n');
  });

  test('no button for a selection across two bubbles, or outside bubbles', async ({ page }) => {
    await gotoRetry(page, server.url);
    await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
    await page.evaluate(() => {
      window.addAgentMessage('first bubble', null, null, Date.now());
      window.addAgentMessage('second bubble', null, null, Date.now());
    });
    await page.evaluate(() => {
      const bubbles = [...document.querySelectorAll('.bubble.agent')];
      const textOf = (word) => {
        const b = bubbles.find(x => x.textContent.includes(word));
        return document.createTreeWalker(b, NodeFilter.SHOW_TEXT).nextNode();
      };
      const r = document.createRange();
      r.setStart(textOf('first bubble'), 0);
      r.setEnd(textOf('second bubble'), 3);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    });
    await page.waitForTimeout(300);
    await expect(page.locator('#draft-reply-btn')).toBeHidden();

    // Selecting inside one bubble shows it; clearing the selection hides it.
    await selectInBubble(page, 'first bubble', 'first', 'bubble');
    await expect(page.locator('#draft-reply-btn')).toBeVisible();
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await expect(page.locator('#draft-reply-btn')).toBeHidden();
  });

  // Phones show their own Copy menu above a selection, or below it when there
  // is no room above. Ours goes on the opposite side.
  for (const touch of [true, false]) {
    test(`${touch ? 'touch' : 'desktop'}: button side for a selection at the top, middle and bottom`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 700 });
      await page.addInitScript((touch) => {
        const real = window.matchMedia.bind(window);
        window.matchMedia = (q) => q === '(pointer: coarse)' ? { matches: touch } : real(q);
      }, touch);
      await gotoRetry(page, server.url);
      await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
      await page.evaluate((a) => window.addAgentMessage(a, null, null, Date.now()), 'pick this line');
      const sideAt = async (top) => {
        // Pin the bubble so the selection sits exactly where the case needs it.
        await page.evaluate((top) => {
          const b = [...document.querySelectorAll('.bubble')].find(x => x.textContent.includes('pick this'));
          Object.assign(b.style, { position: 'fixed', left: '20px', top: top + 'px', zIndex: 5 });
          window.getSelection().removeAllRanges();
        }, top);
        await selectInBubble(page, 'pick this', 'pick', 'line');
        // Placement runs in the next frame; until then the button is still
        // where the previous selection put it.
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        return page.evaluate(() => {
          const s = window.getSelection().getRangeAt(0).getBoundingClientRect();
          const b = document.getElementById('draft-reply-btn').getBoundingClientRect();
          const cut = b.top < 0 || b.bottom > innerHeight ? ', cut off' : '';
          const near = (gap) => gap >= 0 && gap <= 10;
          if (near(s.top - b.bottom)) return 'above' + cut;
          if (near(b.top - s.bottom)) return 'below' + cut;
          return 'over';
        });
      };
      // No room above for ours either: it keeps its place and is cut off by the
      // screen edge, never moved onto the selected text.
      expect(await sideAt(10)).toBe(touch ? 'above, cut off' : 'below');
      expect(await sideAt(60)).toBe(touch ? 'above' : 'below');
      expect(await sideAt(190)).toBe(touch ? 'above' : 'below');
      expect(await sideAt(230)).toBe('below');
      expect(await sideAt(300)).toBe('below');
      expect(await sideAt(590)).toBe('below');
      // Too low for a button under it: desktop flips up; touch must not join
      // the native menu up there, so it is cut off by the bottom edge.
      expect(await sideAt(655)).toBe(touch ? 'below, cut off' : 'above');
    });
  }
});
