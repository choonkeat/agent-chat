// @ts-check
// The machine's name above a message typed on a teammate's machine, for a
// swe-swe that does not pass on usernames (those: people.spec.cjs).
//
// swe-swe's server is played by a WebSocket client with the header it sets
// (sender.go); the page itself is a browser on the session's own machine.
const { test, expect } = require('@playwright/test');
const { chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
const { closeContext } = require('./close-context.cjs');
const { serverPort } = require('./server-port.cjs');
const { ws: WebSocket } = require('playwright-core/lib/utilsBundle');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CDP_ENDPOINT = process.env.CDP_ENDPOINT
  || (process.env.BROWSER_CDP_PORT ? `http://localhost:${process.env.BROWSER_CDP_PORT}` : 'http://chrome:9223');
const SLOW_MO = parseInt(process.env.SLOW_MO || '0', 10);
const SETTLE_MS = 800;

/** Start agent-chat in a temp dir as session `uuid`. Caller kills proc. */
function startServer(uuid) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = serverPort();
    cleanEnv.SESSION_UUID = uuid;
    const proc = spawn(bin, ['-no-stdio-mcp'], {
      cwd: dir, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'],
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

function stopServer(server) {
  if (!server?.proc) return;
  server.proc.kill('SIGTERM');
  fs.rmSync(server.dir, { recursive: true, force: true });
}

async function openPage(viewport) {
  const browser = await chromium.connectOverCDP(CDP_ENDPOINT, {
    ...(SLOW_MO > 0 && { slowMo: SLOW_MO }),
  });
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  return { context, page };
}

async function ready(page, url) {
  await gotoRetry(page, url);
  const textarea = page.locator('#chat-input');
  await expect(textarea).toBeEnabled({ timeout: 5000 });
  await page.waitForTimeout(SETTLE_MS);
  return textarea;
}

const KEY = 'only-the-server-knows';
const LONG = "Ann's very long machine name in the upstairs office by the window";

/** Send frames as a teammate, the way swe-swe's server relays them. */
function teammate(url, frames) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url.replace('http', 'ws') + '/ws', { headers: { 'X-Swe-Swe-Sender-Key': KEY } });
    ws.on('error', reject);
    ws.on('open', () => {
      for (const f of frames) ws.send(JSON.stringify(f));
      ws.close();
    });
    ws.on('close', resolve);
  });
}
const named = (name) => ({ type: 'sender', key: KEY, name });
const says = (text) => ({ type: 'message', text });

for (const [size, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 390, height: 800 },
})) {
  test(`a teammate's message is labelled, ours is not (${size})`, async ({}, info) => {
    const server = await startServer('sender-' + size);
    const { context, page } = await openPage(viewport);
    try {
      const textarea = await ready(page, server.url);
      const bubble = (text) => page.locator('.bubble.user', { hasText: text });
      const label = (text) => bubble(text).locator('.from-name');

      // A page cannot name itself.
      await page.evaluate((u) => new Promise((done) => {
        const ws = new WebSocket(u.replace('http', 'ws') + '/ws');
        ws.onopen = () => {
          ws.send(JSON.stringify({ type: 'sender', name: 'Fake', key: '' }));
          ws.send(JSON.stringify({ type: 'message', text: 'forged words', from: 'Fake' }));
          ws.close();
        };
        ws.onclose = done;
      }), server.url);
      await expect(bubble('forged words')).toBeVisible();
      await expect(label('forged words')).toHaveCount(0);

      await teammate(server.url, [
        named("Ann's machine"), says('ok'), says('Please also check the **signup** page while you are there.'),
        named(LONG), says('renamed'), named('<b>Ben</b>'), says('markup'),
      ]);
      await expect(bubble('markup')).toBeVisible();
      await textarea.fill('typed here');
      await textarea.press('Enter');
      await expect(bubble('typed here')).toBeVisible();

      const check = async () => {
        await expect(label('ok')).toHaveText("Ann's machine");
        await expect(label('signup')).toHaveCount(0); // same run as 'ok'
        await expect(label('renamed')).toHaveText(LONG);
        await expect(label('markup')).toHaveText('<b>Ben</b>');
        await expect(label('typed here')).toHaveCount(0);
        for (const text of ['ok', 'renamed']) {
          const l = await label(text).boundingBox();
          const b = await bubble(text).boundingBox();
          expect(l.y + l.height).toBeLessThanOrEqual(b.y + 1);
          expect(l.height).toBeLessThan(20); // one line
          expect(l.x).toBeGreaterThanOrEqual(0);
          expect(l.x - b.x).toBeLessThan(20);
        }
        const cut = await label('renamed').evaluate((e) => e.scrollWidth > e.clientWidth);
        expect(cut).toBe(size === 'phone');
      };
      await check();
      await page.screenshot({ path: info.outputPath(`sender-${size}.png`) });
      await ready(page, server.url); // from history
      await check();
    } finally { await closeContext(context); stopServer(server); }
  });
}
