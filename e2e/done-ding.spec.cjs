// @ts-check
// e2e coverage for the done-ding: the short tone played when a long run ends
// and the Send button turns from amber back to blue.
//
//   1. A run past the threshold dings, exactly once.
//   2. A run under the threshold stays silent (no ding per one-liner).
//   3. Progress updates mid-run redraw the loader without restarting the
//      clock, so a long run interrupted by progress still dings.
//   4. History streaming in on connect never dings, however long the runs in
//      it were.
//   5. Switched off in Settings, nothing sounds.
//
// These drive the real (embedded) client functions directly and stub playDing,
// because asserting on audio output is not something a browser test can do —
// the decision to play is the behaviour worth pinning.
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
const SETTLE_MS = 800;

function startServer(extraFlags = []) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-ding-'));
    fs.writeFileSync(path.join(dir, 'README.md'), '# README\n');

    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = serverPort();

    const proc = spawn(bin, ['-no-stdio-mcp', ...extraFlags], {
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

// Counts decisions to play instead of playing, and shortens the threshold so a
// "long" run is a test-length one.
async function setupPage(page, url, thresholdMs = 50) {
  await gotoRetry(page, url);
  await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
  await page.waitForTimeout(SETTLE_MS);
  await page.evaluate((ms) => {
    window.__dings = 0;
    window.playDing = function () { window.__dings++; };
    window.DING_MIN_MS = ms;
    window.historyStreaming = false;
    window.busySince = 0;
    window.removeLoading();
    window.__dings = 0; // the reset above must not count
  }, thresholdMs);
}

const dings = (page) => page.evaluate(() => window.__dings);

test.describe('Done-ding on long runs', () => {
  /** @type {{ url: string, proc: import('child_process').ChildProcess, dir: string } | null} */
  let server = null;

  test.beforeAll(async () => { server = await startServer(); });

  test.afterAll(async () => {
    if (server?.proc) {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  test('a run past the threshold dings once when the button goes blue', async ({ page }) => {
    await setupPage(page, server.url);

    await page.evaluate(() => window.showLoading());
    await expect(page.locator('#btn-send')).toHaveClass(/agent-busy/);
    await page.waitForTimeout(200);
    await page.evaluate(() => window.removeLoading());

    await expect(page.locator('#btn-send')).not.toHaveClass(/agent-busy/);
    expect(await dings(page)).toBe(1);

    // Idle now: a second removeLoading has no run to end.
    await page.evaluate(() => window.removeLoading());
    expect(await dings(page)).toBe(1);
  });

  test('a run under the threshold stays silent', async ({ page }) => {
    await setupPage(page, server.url, 5000);

    await page.evaluate(() => window.showLoading());
    await page.waitForTimeout(100);
    await page.evaluate(() => window.removeLoading());

    expect(await dings(page)).toBe(0);
  });

  test('a run under the threshold dings anyway when the page is hidden', async ({ page }) => {
    await setupPage(page, server.url, 5000);
    // The browser owns visibilityState, so the page's view of it is replaced
    // for the test — the same property the ding reads.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    });

    await page.evaluate(() => window.showLoading());
    await page.waitForTimeout(100);
    await page.evaluate(() => window.removeLoading());
    expect(await dings(page)).toBe(1);

    // Back on screen, the threshold applies again.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    });
    await page.evaluate(() => window.showLoading());
    await page.waitForTimeout(100);
    await page.evaluate(() => window.removeLoading());
    expect(await dings(page)).toBe(1);
  });

  test('hidden or not, history streaming in never dings', async ({ page }) => {
    await setupPage(page, server.url, 5000);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      window.historyStreaming = true;
      window.showLoading();
      window.removeLoading();
    });
    expect(await dings(page)).toBe(0);
  });

  test('progress updates mid-run do not restart the clock', async ({ page }) => {
    await setupPage(page, server.url, 300);

    await page.evaluate(() => window.showLoading());
    await page.waitForTimeout(200);
    await page.evaluate(() => window.showLoading()); // progress update redraw
    await page.waitForTimeout(200);
    await page.evaluate(() => window.removeLoading());

    // Neither half alone passes 300ms; the run as a whole does.
    expect(await dings(page)).toBe(1);
  });

  // A phone drops its connection every time the screen goes off. It reconnects
  // into a run that started minutes ago, and the run it is waiting on is the
  // one in the history it just replayed -- not the fraction of it this page has
  // been alive for. Timing from the bubble the run started after is what makes
  // the ding survive that.
  test('a run inherited from a reconnect is timed from the message that started it', async ({ page }) => {
    await setupPage(page, server.url, 300);

    await page.evaluate(() => {
      window.lastBubbleTs = Date.now() - 1000; // the user's message, a second ago
      window.showLoading();
    });
    // Timed from the message: no waiting here, and it is already past 300ms.
    expect(await page.evaluate(() => window.busySince)).toBe(
      await page.evaluate(() => window.lastBubbleTs)
    );
    await page.evaluate(() => window.removeLoading());

    expect(await dings(page)).toBe(1);
  });

  // The timestamp comes off the server's clock and the comparison happens on
  // this one. A server running ahead would otherwise date every run in the
  // future and make the elapsed time negative.
  test('a timestamp from a clock ahead of this one falls back to now', async ({ page }) => {
    await setupPage(page, server.url, 5000);

    await page.evaluate(() => {
      window.lastBubbleTs = Date.now() + 60000;
      window.showLoading();
    });
    await page.waitForTimeout(100);
    await page.evaluate(() => window.removeLoading());

    expect(await dings(page)).toBe(0);
  });

  test('history streaming in on connect never dings', async ({ page }) => {
    await setupPage(page, server.url);

    await page.evaluate(() => {
      window.historyStreaming = true;
      window.showLoading();
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => window.removeLoading());

    expect(await dings(page)).toBe(0);
  });

  test('switched off in Settings, nothing sounds', async ({ page }) => {
    await setupPage(page, server.url);
    await page.evaluate(() => window.setDing(false));

    await page.evaluate(() => window.showLoading());
    await page.waitForTimeout(200);
    await page.evaluate(() => window.removeLoading());

    expect(await dings(page)).toBe(0);

    // And the box reflects it when the panel is opened.
    await page.locator('#btn-settings').click();
    await expect(page.locator('#ding-input')).not.toBeChecked();
  });

  // The decision to play was never the fragile half. Building a fresh
  // AudioContext at ding time was: one created without a user gesture, or in a
  // backgrounded tab, can come up suspended and stay silent — precisely when
  // the ding matters. So the context is opened by the first interaction, kept
  // running, and reused.
  test('one audio context is opened by interaction and reused, never closed', async ({ page }) => {
    await gotoRetry(page, server.url);
    await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });

    // A real click — the gesture that unlocks audio.
    await page.locator('#chat-input').click();
    await expect.poll(() => page.evaluate(() => window.dingCtx && window.dingCtx.state))
      .toBe('running');

    const reused = await page.evaluate(async () => {
      const first = window.dingCtx;
      window.playDing();
      window.playDing();
      await new Promise((r) => setTimeout(r, 1200)); // past the old 800ms close
      return { same: window.dingCtx === first, state: window.dingCtx.state };
    });
    expect(reused.same).toBe(true);
    expect(reused.state).toBe('running');
  });

  test('the box is on by default and survives a reload', async ({ page }) => {
    await gotoRetry(page, server.url);
    await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
    await page.locator('#btn-settings').click();
    await expect(page.locator('#ding-input')).toBeChecked();

    await page.locator('#ding-input').uncheck();
    await gotoRetry(page, server.url);
    await page.locator('#btn-settings').click();
    await expect(page.locator('#ding-input')).not.toBeChecked();
  });
});
