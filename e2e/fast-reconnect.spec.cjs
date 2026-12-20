// @ts-check
// Pins the fast WebSocket reconnect after a server restart.
//
// Motivation: a crash or /mcp reconnect brings agent-chat back in about a
// second, but the page retried on a doubling timer (1 s, 2 s, 4 s ...), so a
// server back at 1.05 s was only noticed at 3 s. The first 15 s of an outage
// now retry every 250 ms. Retries that never connected must not each post a
// "Disconnected" bubble, or the fast retries would flood the chat.
const { test: base, expect } = require('@playwright/test');
const { chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
const { closeContext } = require('./close-context.cjs');
const { serverPort, isPinned } = require('./server-port.cjs');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CDP_ENDPOINT = process.env.CDP_ENDPOINT
  || (process.env.BROWSER_CDP_PORT ? `http://localhost:${process.env.BROWSER_CDP_PORT}` : 'http://chrome:9223');
const SLOW_MO = parseInt(process.env.SLOW_MO || '0', 10);

function startServer(port) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-reconnect-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = String(port);
    const proc = spawn(bin, ['-no-stdio-mcp'], { cwd: dir, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/Agent Chat UI: (http:\/\/localhost:(\d+))/);
      if (match) resolve({ url: match[1], port: match[2], proc });
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (!stderr.includes('Agent Chat UI:')) reject(new Error(`Server exited with code ${code}. stderr: ${stderr}`));
    });
    setTimeout(() => reject(new Error('Server did not start within 10s')), 10000);
  });
}

function stopServer(proc) {
  return new Promise((resolve) => {
    if (proc.exitCode !== null) return resolve();
    proc.once('exit', () => resolve());
    proc.kill('SIGTERM');
  });
}

function countSystem(page, word) {
  return page.evaluate((w) =>
    Array.from(document.querySelectorAll('.bubble.system'))
      .filter((el) => (el.textContent || '').includes(w)).length, word);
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

test('reconnects within a second of a restarted server, with one Disconnected bubble', async ({ page }) => {
  let server = await startServer(serverPort());
  try {
    await gotoRetry(page, server.url);
    await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });

    await stopServer(server.proc);
    // The input stays enabled while offline (drafts are allowed), so the
    // system bubbles are the signal. Counted in the DOM: a run of system
    // bubbles collapses behind a counter.
    await expect.poll(() => countSystem(page, 'Disconnected'), { timeout: 5000 }).toBe(1);
    // Down long enough for several failed retries; the old timer's next try
    // after this would be at 3 s from the drop.
    await page.waitForTimeout(1200);

    // Same port: the page reconnects to the address it loaded from.
    server = await startServer(isPinned() ? serverPort() : server.port);
    const restartedAt = Date.now();
    await expect.poll(() => countSystem(page, 'Reconnected'), { timeout: 10000, intervals: [50] }).toBe(1);
    const tookMs = Date.now() - restartedAt;
    expect(tookMs).toBeLessThan(1000);

    expect(await countSystem(page, 'Disconnected')).toBe(1);
  } finally {
    await stopServer(server.proc);
  }
});
