// @ts-check
// "Bring back": a side conversation (started with Ask aside) reports back to
// the chat it came from. swe-swe posts a card into the ORIGINAL chat through
// the orchestrator's post_card. The card is for the user, not the agent: it
// shows the starting quote, how many messages the side chat has, a link to
// it, its log path and a summary. Arriving live, it also puts a draft (link +
// summary) at the end of the text box for the user to edit and send. A card
// replayed on reload does not touch the text box again.
//
// In the SIDE chat (iframe has parent_session), a "Bring back" button in the
// header asks that chat's agent to write the summary and call swe-swe's
// bring_back tool.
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-bringback-'));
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
      if (!stderr.includes('Agent Chat UI:')) reject(new Error(`Server exited with code ${code}. stderr: ${stderr}`));
    });
    setTimeout(() => reject(new Error('Server did not start within 10s')), 10000);
  });
}

const test = base.extend({
  page: async ({}, use) => {
    const browser = await chromium.connectOverCDP(CDP_ENDPOINT, { ...(SLOW_MO > 0 && { slowMo: SLOW_MO }) });
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await use(page);
    } finally {
      await context.close().catch(() => {});
    }
  },
});

const SHOT_DIR = process.env.BRING_BACK_SHOT_DIR || '';
async function shot(page, testInfo, name) {
  const file = SHOT_DIR ? path.join(SHOT_DIR, name + '.png') : testInfo.outputPath(name + '.png');
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

const PARENT = 'http://swe.test';

function embeddedAs(url, own, parentSession) {
  const u = new URL(url);
  u.searchParams.set('parent_url', PARENT + '/session/' + own + '?assistant=claude&session=chat');
  u.searchParams.set('fork_session', own);
  if (parentSession) u.searchParams.set('parent_session', parentSession);
  return u.toString();
}

async function orchestrator(baseUrl, name, args) {
  const res = await fetch(`${baseUrl}/mcp/orchestrator`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }),
  });
  return res.text();
}

const CARD = {
  kind: 'bringBack',
  child_session: 'child-1',
  child_url: '/session/child-1?assistant=claude&session=chat',
  log_path: 'agent-chats/2026-12/17-02-why-backoff.md',
  quote: '> - **Retry** the request with `backoff`',
  message_count: 6,
  summary: 'Backoff avoids hammering a struggling server.\nA fixed delay is fine for one retry.',
};
const CHILD_ABS = PARENT + CARD.child_url;
const DRAFT = 'Brought back from a side conversation: ' + CHILD_ABS + '\n'
  + 'Log: ' + CARD.log_path + '\n'
  + 'Summary:\n' + CARD.summary;

test.describe('Bring back', () => {
  /** @type {any} */
  let server = null;
  test.beforeAll(async () => { server = await startServer(); });
  test.afterAll(async () => {
    if (server?.proc) {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  test('a card posted live shows in the original chat and drafts the summary', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 480, height: 760 });
    await gotoRetry(page, embeddedAs(server.url, 'parent-1'));
    const input = page.locator('#chat-input');
    await expect(input).toBeEnabled({ timeout: 5000 });
    await input.fill('half typed');

    expect(await orchestrator(server.url, 'post_card', CARD)).toContain('card posted');

    const card = page.locator('.bring-back-card');
    await expect(card).toBeVisible({ timeout: 5000 });
    await expect(card).toContainText('Side conversation brought back');
    await expect(card).toContainText('6 messages');
    await expect(card).toContainText('Retry the request with backoff');
    await expect(card).toContainText('Backoff avoids hammering a struggling server.');
    await expect(card).toContainText(CARD.log_path);
    const open = card.locator('a.bring-back-open');
    await expect(open).toHaveAttribute('href', CHILD_ABS);
    await expect(open).toHaveAttribute('target', '_blank');
    // Drafted at the end of what was typed, nothing sent.
    await expect(input).toHaveValue('half typed\n\n' + DRAFT);
    await expect(page.locator('.bubble.user')).toHaveCount(0);
    await shot(page, testInfo, '1-card-and-draft');

    // The card's button puts the draft in again, on purpose.
    await input.fill('');
    await card.locator('.bring-back-use').click();
    await expect(input).toHaveValue(DRAFT);
  });

  test('no Bring back button outside a side session', async ({ page }) => {
    await gotoRetry(page, embeddedAs(server.url, 'parent-1'));
    await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
    await expect(page.locator('#btn-bring-back')).toHaveCount(0);
  });

  test('in a side session, Bring back asks its agent for the summary', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 480, height: 760 });
    await gotoRetry(page, embeddedAs(server.url, 'child-1', 'parent-1'));
    const input = page.locator('#chat-input');
    await expect(input).toBeEnabled({ timeout: 5000 });
    const btn = page.locator('#btn-bring-back');
    await expect(btn).toBeVisible();
    await expect(btn).toHaveText(/Bring back/);
    await shot(page, testInfo, '2-bring-back-button');
    await btn.click();
    // An ordinary message to THIS chat's agent, which writes the summary and
    // calls swe-swe's bring_back tool with it.
    const sent = page.locator('.bubble.user').last();
    await expect(sent).toContainText('Bring back', { timeout: 5000 });
    await expect(sent).toContainText('bring_back');
    await expect(sent).toContainText('summary');
    await expect(page.locator('.bring-back-card')).toHaveCount(1); // only the earlier one
  });

  test('a replayed card does not touch the text box', async ({ page }) => {
    // The card from the previous test is in history; a fresh page replays it.
    await gotoRetry(page, embeddedAs(server.url, 'parent-1'));
    const input = page.locator('#chat-input');
    await expect(input).toBeEnabled({ timeout: 5000 });
    await expect(page.locator('.bring-back-card')).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect(input).toHaveValue('');
  });
});
