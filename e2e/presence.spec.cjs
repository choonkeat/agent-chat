// @ts-check
// "Ann joined" and "Ann left" in a shared chat (presence.go):
//   1. The log already has them in the chat: say nothing.
//   2. It does not, or it says they left: "Ann joined".
//   3. No connection for a while: "Ann left".
//
// Everybody opens the one address the browser can reach, a small proxy. It adds
// the header swe-swe's server sets for a teammate (sender.go), except for Ben,
// who is on the session's own machine and is told apart by his user agent.
const { test, expect, chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
const { closeContext } = require('./close-context.cjs');
const { serverPort } = require('./server-port.cjs');
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const CDP_ENDPOINT = process.env.CDP_ENDPOINT
  || (process.env.BROWSER_CDP_PORT ? `http://localhost:${process.env.BROWSER_CDP_PORT}` : 'http://chrome:9223');
const LEFT_AFTER = 6000; // 5 minutes in real life
const OWNER = 'the-owner';

let dir, server, proxy, browser, target, open;

function startServer() {
  return new Promise((resolve, reject) => {
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_')));
    const proc = spawn(bin, ['-no-stdio-mcp'], {
      cwd: dir, stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...env, SESSION_UUID: 'presence', AGENT_CHAT_PORT: '0', AGENT_CHAT_LEFT_AFTER: `${LEFT_AFTER}ms`,
        AGENT_CHAT_EVENT_LOG: path.join(dir, 'events.jsonl'), AGENT_CHAT_EXPORT_DIR: 'chats',
      },
    });
    let err = '';
    proc.stderr.on('data', (c) => {
      err += c;
      const m = err.match(/Agent Chat UI: http:\/\/localhost:(\d+)/);
      if (m) { target = Number(m[1]); resolve(proc); }
    });
    proc.on('exit', (code) => reject(new Error(`exit ${code}: ${err}`)));
  });
}

const stopServer = () => new Promise((resolve) => { server.once('exit', resolve); server.kill('SIGTERM'); });

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-'));
  open = [];
  server = await startServer();
  proxy = net.createServer((c) => {
    const up = net.connect(target, '127.0.0.1');
    c.on('data', (b) => {
      const s = b.toString('latin1');
      const mate = /^GET [^\r]*\r\n/.test(s) && /\r\nUpgrade: websocket/i.test(s) && !s.includes(OWNER);
      up.write(mate ? Buffer.from(s.replace('\r\n', '\r\nX-Swe-Swe-Sender-Key: k\r\n'), 'latin1') : b);
    });
    up.pipe(c);
    c.on('error', () => up.destroy()); up.on('error', () => c.destroy());
    c.on('close', () => up.destroy()); up.on('close', () => c.destroy());
  });
  await new Promise((r) => proxy.listen(Number(serverPort()), '0.0.0.0', () => r(undefined)));
  browser = await chromium.connectOverCDP(CDP_ENDPOINT);
});

test.afterEach(async () => {
  const [last, ...rest] = open;
  for (const { context } of rest) await context.close().catch(() => {});
  if (last) await closeContext(last.context);
  proxy.close();
  if (server.exitCode === null) await stopServer();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function visit(id, name, owner = false) {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 }, ...(owner ? { userAgent: OWNER } : {}) });
  const page = await context.newPage();
  const v = { context, page, leave: async () => { open.splice(open.indexOf(v), 1); await context.close(); } };
  open.push(v);
  await context.addInitScript((p) => localStorage.setItem('agent-chat-profile', JSON.stringify(p)), { id, name });
  await gotoRetry(page, `http://localhost:${/** @type {any} */ (proxy.address()).port}`);
  await expect(page.locator('#chat-input')).toBeEnabled();
  return v;
}

const lines = (v) => v.page.locator('.renamed');
const wait = (v) => v.page.waitForTimeout(LEFT_AFTER + 1500);
const soon = { timeout: LEFT_AFTER + 6000 };

test('joined, back in time, left, and joined again; also after a reload and in the saved log', async ({}, info) => {
  const ann = await visit('a1', 'Ann');
  await expect(lines(ann)).toHaveText(['Ann joined']);
  let cat = await visit('c1', 'Cat');
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined']);
  await cat.leave();
  cat = await visit('c1', 'Cat'); // before the chat said she left
  await wait(ann);
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined']);
  await cat.leave();
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined', 'Cat left'], soon);
  await visit('c1', 'Cat');
  const all = ['Ann joined', 'Cat joined', 'Cat left', 'Cat joined'];
  await expect(lines(ann)).toHaveText(all);
  await ann.page.screenshot({ path: info.outputPath('joined-left.png') });

  await ann.page.reload();
  await expect(lines(ann)).toHaveText(all);
  expect(await ann.page.evaluate(() => /** @type {any} */ (window).buildExportHtml({}))).toContain('<div class="renamed">Cat left</div>');
  const chats = path.join(dir, 'chats');
  const md = fs.readdirSync(chats, { recursive: true }).map(String).find((f) => f.endsWith('.md'));
  const log = fs.readFileSync(path.join(chats, String(md)), 'utf8');
  expect([...log.matchAll(/^<small>(.* (?:joined|left))<\/small><br>$/gm)].map((m) => m[1])).toEqual(all);
});

test('a second device adds no line, and "left" waits for the last one', async () => {
  const ann = await visit('a1', 'Ann');
  const laptop = await visit('c1', 'Cat');
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined']);
  const phone = await visit('c2', 'Cat');
  await laptop.leave();
  await wait(ann);
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined']);
  await phone.leave();
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined', 'Cat left'], soon);
});

test('a restart says nothing about who comes back, and "left" about who does not', async () => {
  const ann = await visit('a1', 'Ann');
  const cat = await visit('c1', 'Cat');
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined']);
  await stopServer();
  await cat.leave();
  server = await startServer();
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined', 'Cat left'], soon);
  await ann.page.reload();
  await expect(lines(ann)).toHaveText(['Ann joined', 'Cat joined', 'Cat left']);
});

test('people on the session\'s own machine come and go without a line', async () => {
  const ann = await visit('a1', 'Ann');
  const ben = await visit('b1', 'Ben', true);
  await ben.page.locator('#chat-input').fill('hello from Ben');
  await ben.page.locator('#chat-input').press('Enter');
  await expect(ann.page.locator('.bubble.user', { hasText: 'hello from Ben' })).toHaveClass(/mate/);
  await ben.leave();
  await wait(ann);
  await expect(lines(ann)).toHaveText(['Ann joined']);
});
