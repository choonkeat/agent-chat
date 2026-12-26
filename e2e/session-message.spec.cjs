// @ts-check
// A message another agent session wrote is on the left under that session's
// name. The chat does not become a shared one: no names or icons on the rest.
const { test, expect } = require('@playwright/test');
const { chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
const { closeContext } = require('./close-context.cjs');
const { serverPort } = require('./server-port.cjs');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CDP_ENDPOINT = process.env.CDP_ENDPOINT
  || (process.env.BROWSER_CDP_PORT ? `http://localhost:${process.env.BROWSER_CDP_PORT}` : 'http://chrome:9223');

function startServer() {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_')));
    const proc = spawn(bin, ['-no-stdio-mcp'], {
      cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, AGENT_CHAT_PORT: String(serverPort()), SESSION_UUID: 'session-message' },
    });
    let err = '';
    proc.stderr.on('data', (c) => {
      err += c;
      const m = err.match(/Agent Chat UI: (http:\/\/localhost:\d+)/);
      if (m) resolve({ url: m[1], stop: () => { proc.kill('SIGTERM'); fs.rmSync(dir, { recursive: true, force: true }); } });
    });
    proc.on('exit', (code) => reject(new Error(`exit ${code}: ${err}`)));
  });
}

/** swe-swe's way in. */
async function push(url, args) {
  const res = await fetch(url + '/mcp/orchestrator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_chat_message', arguments: args } }),
  });
  expect(await res.text()).toContain('message pushed');
}

for (const [size, viewport] of Object.entries({ desktop: { width: 900, height: 700 }, phone: { width: 390, height: 700 } })) {
  test(`a session's message shows its name (${size})`, async ({}, info) => {
    const server = await startServer();
    const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    try {
      await gotoRetry(page, server.url);
      const box = page.locator('#chat-input');
      await expect(box).toBeEnabled();
      const bubble = (text) => page.locator('.bubble.user', { hasText: text });
      await box.fill('Tell me when the login page is fixed');
      await box.press('Enter');
      await expect(bubble('Tell me when')).toBeVisible();
      await box.fill('a draft');
      const NAME = 'Fix login <b>choonkeat</b>/agent-chat@main';
      await push(server.url, { text: 'The login page is fixed.', from_name: NAME, from_session: 'mybox/1234' });
      await push(server.url, { text: 'The tests pass too.', from_name: NAME, from_session: 'mybox/1234' });
      await push(server.url, { text: 'From the homepage box' });
      const check = async () => {
        await expect(bubble('From the homepage')).toBeVisible();
        await expect(page.locator('.from-name')).toHaveText([NAME]);
        await expect(bubble('is fixed.').locator('.from-name')).toHaveCount(1);
        await expect(bubble('tests pass')).toHaveClass(/mate/);
        await expect(bubble('Tell me when')).not.toHaveClass(/mate/);
        await expect(bubble('From the homepage')).not.toHaveClass(/mate/);
        await expect(page.locator('.avatar')).toHaveCount(0);
        await expect(page.locator('#messages')).not.toHaveClass(/shared/);
        await expect(page.locator('#typing-line')).toBeHidden();
        const theirs = await bubble('is fixed.').boundingBox(), mine = await bubble('From the homepage').boundingBox();
        expect(theirs.x).toBeLessThan(mine.x);
        const name = await page.locator('.from-name').boundingBox();
        expect(name.y + name.height).toBeLessThanOrEqual(theirs.y + 1);
        const above = await bubble('Tell me when').boundingBox();
        expect(name.y).toBeGreaterThanOrEqual(above.y + above.height);
      };
      await check();
      await expect(box).toHaveValue('a draft');
      await page.screenshot({ path: info.outputPath(`session-${size}.png`) });
      await gotoRetry(page, server.url); // from history
      await check();
    } finally { await closeContext(context); server.stop(); }
  });
}
