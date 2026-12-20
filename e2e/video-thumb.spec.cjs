// @ts-check
// A video attachment shows its first frame with a play button (circle +
// triangle) in the middle, both in a sent bubble and in the box of a file
// waiting to be sent. A video the browser cannot draw shows its name instead.
// Driven through the shipped renderFileAttachments() / staging + CSS.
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-video-thumb-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = serverPort();
    const proc = spawn(bin, ['-no-stdio-mcp'], { cwd: dir, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'] });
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

/** Put a bubble with these attachments on the page; returns its id. */
function addBubble(page, files) {
  return page.evaluate((fs) => {
    const messages = document.getElementById('messages');
    const bubble = document.createElement('div');
    bubble.className = 'bubble user';
    bubble.id = '__video_bubble';
    // @ts-ignore -- page global from app.js
    bubble.appendChild(renderFileAttachments(fs));
    messages.insertBefore(bubble, document.getElementById('quick-replies'));
  }, files);
}

/** A short real video, recorded in the page from a red canvas. */
function makeWebm(page) {
  return page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 160; c.height = 120;
    const ctx = c.getContext('2d');
    const stream = c.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const parts = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const done = new Promise((r) => { rec.onstop = r; });
    rec.start();
    const t0 = performance.now();
    while (performance.now() - t0 < 600) {
      ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 160, 120);
      await new Promise((r) => requestAnimationFrame(r));
    }
    rec.stop();
    await done;
    return URL.createObjectURL(new Blob(parts, { type: 'video/webm' }));
  });
}

test.describe('video attachments', () => {
  /** @type {{ url: string, proc: import('child_process').ChildProcess, dir: string } | null} */
  let server = null;

  test.beforeAll(async () => { server = await startServer(); });
  test.afterAll(async () => {
    if (server?.proc) {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  test.beforeEach(async ({ page }) => {
    await gotoRetry(page, server.url);
    await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
  });

  test('a sent video shows its first frame with a centred play button', async ({ page }) => {
    const url = await makeWebm(page);
    await addBubble(page, [{ name: 'clip.webm', type: 'video/webm', url }]);
    const thumb = page.locator('#__video_bubble .file-thumb.video-thumb');
    await expect(thumb).toHaveCount(1);
    await expect.poll(() => thumb.locator('video').evaluate((v) => /** @type {HTMLVideoElement} */ (v).videoWidth), { timeout: 10000 }).toBeGreaterThan(0);
    await expect(thumb).not.toHaveClass(/no-frame/);
    await expect(thumb.locator('.video-thumb-name')).toBeHidden();

    // The play button sits in the middle and is round.
    const box = await thumb.boundingBox();
    const play = await thumb.locator('.video-play').boundingBox();
    expect(Math.abs((play.x + play.width / 2) - (box.x + box.width / 2))).toBeLessThan(1.5);
    expect(Math.abs((play.y + play.height / 2) - (box.y + box.height / 2))).toBeLessThan(1.5);
    expect(await thumb.locator('.video-play').evaluate((el) => getComputedStyle(el).borderRadius)).toBe('50%');
    // ...with a triangle in it.
    expect(await thumb.locator('.video-play').evaluate((el) => getComputedStyle(el, '::after').borderLeftWidth)).toBe('15px');
  });

  test('a video the browser cannot draw shows its name behind the play button', async ({ page }) => {
    const url = await page.evaluate(() => URL.createObjectURL(new Blob([new Uint8Array(64)], { type: 'video/quicktime' })));
    await addBubble(page, [{ name: 'IMG_5532.mov', type: 'video/quicktime', url }]);
    const thumb = page.locator('#__video_bubble .file-thumb.video-thumb');
    await expect(thumb).toHaveClass(/no-frame/, { timeout: 10000 });
    await expect(thumb.locator('.video-thumb-name')).toHaveText('IMG_5532.mov');
    await expect(thumb.locator('.video-thumb-name')).toBeVisible();
    await expect(thumb.locator('.video-play')).toBeVisible();
  });

  test('a video waiting to be sent shows a small play button in its box', async ({ page }) => {
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(64)], 'IMG_5532.mov', { type: 'video/quicktime' }));
      document.getElementById('chat-input').dispatchEvent(new ClipboardEvent('paste', {
        clipboardData: dt, bubbles: true, cancelable: true,
      }));
    });
    const chip = page.locator('#file-staging .file-chip');
    await expect(chip.locator('.chip-video .video-play')).toBeVisible();
    await expect(chip.locator('.file-icon')).toHaveCount(0);
  });
});
