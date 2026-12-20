// @ts-check
// Pins the `/clear-and-then <instruction>` sequence.
//
// Motivation: wiping the agent's memory and handing it a new instruction are
// two halves of one action, and each half is a separate message to the parent
// frame, so a regression here is silent — the chat simply stops answering. The
// order is load-bearing (wipe, then record, then resume), and so is which
// carrier the resume line calls the instruction: naming both the chat log and
// the queue got the same question answered twice, in two different styles.
//
// The agent-chat page is loaded inside a parent page that records every
// postMessage it receives, which is exactly what swe-swe's terminal pane does
// with them.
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
// The one wake-up line (chatNudgeText in tools.go) typed on every path.
const NUDGE = 'agent-chat mcp: check_messages and report progress before you start. If nothing new comes back, the last user message is your instruction, unless you are already on it';

// Starts a fresh agent-chat server with the streaming chat-log export on —
// without it there is no file for the resume line to name.
function startServer(extraArgs = []) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-clear-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = serverPort();
    cleanEnv.AGENT_CHAT_EXPORT_DIR = 'agent-chats';

    const proc = spawn(bin, ['-no-stdio-mcp', ...extraArgs], {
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

// Loads agent-chat in an iframe under a parent that records postMessages.
async function embed(page, url) {
  await gotoRetry(page, url); // proves the server answers before we frame it
  await page.setContent(
    `<iframe id="chat" src="${url}" style="width:100%;height:600px;border:0"></iframe>`
  );
  await page.evaluate(() => {
    window.__msgs = [];
    window.addEventListener('message', (e) => {
      if (e.data && e.data.type) window.__msgs.push(e.data);
    });
  });
  const frame = page.frameLocator('#chat');
  await expect(frame.locator('#chat-input')).toBeEnabled({ timeout: 10000 });
  return frame;
}

// mcpClient performs the minimal Streamable-HTTP handshake (initialize +
// initialized) and exposes call() for tools/call. The go-sdk returns responses
// as SSE frames, so we extract the JSON from the `data:` line.
async function mcpClient(base) {
  let id = 0;
  let sessionId = null;

  async function rpc(body, expectResult) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    const res = await fetch(base + '/mcp', { method: 'POST', headers, body: JSON.stringify(body) });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    if (!expectResult) return null;
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data:'));
    const json = JSON.parse((line ? line.slice(5) : text).trim());
    if (json.error) throw new Error(`MCP error: ${JSON.stringify(json.error)}`);
    return json.result;
  }

  await rpc({
    jsonrpc: '2.0', id: ++id, method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } },
  }, true);
  await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, false);

  return {
    call: (name, args) => rpc(
      { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } },
      true,
    ),
  };
}

const interrupts = (page) =>
  page.evaluate(() => window.__msgs.filter((m) => m.type === 'agent-chat-interrupt').map((m) => m.text));

test.describe('/clear-and-then prefix', () => {
  test('wipes first, records the command and instruction, then names the log file', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);

      await frame.locator('#chat-input').fill('/clear-and-then now fix the logout bug');
      await frame.locator('#chat-input').press('Enter');

      // 1. The wipe goes out immediately — before anything is recorded, so a
      //    still-running agent cannot eat the instruction and then be erased.
      await expect.poll(() => interrupts(page), { timeout: 5000 }).toEqual(['/clear']);

      // 2. The stripped instruction lands in the chat as the user's own bubble.
      //    The `/clear ` prefix is not part of the recorded message, and the
      //    wipe leaves no bubble of its own — no marker, no status line.
      const userBubble = frame.locator('.bubble.user', { hasText: 'now fix the logout bug' });
      await expect(userBubble).toBeVisible({ timeout: 10000 });
      // The command stays on the record, worn as a badge above the words.
      await expect(userBubble.locator('.reset-cmd')).toHaveText('/clear-and-then');
      await expect(userBubble).toContainText('now fix the logout bug');
      await expect(frame.locator('.bubble', { hasText: /context cleared/i })).toHaveCount(0);
      // Still unread: the instruction is sitting in the queue waiting for the
      // agent that comes back, which is what the resume line sends it to
      // collect. A dead waiter swallowing it would show as read.
      await expect(userBubble).toHaveClass(/pending-agent/);

      // 3. Only then is the resume line typed, naming the file by its current
      //    path. The instruction itself comes from check_messages, not from the
      //    file: naming both as the instruction made the agent answer twice.
      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(2);
      const [, resume] = await interrupts(page);
      expect(resume).toMatch(/^resume agent-chats\/(\d{4}-\d{2}\/)?[\d-]+-untitled.*\.md /);
      expect(resume).toContain('for context');
      expect(resume.endsWith('for context. ' + NUDGE)).toBe(true);
      // An `@` would open the agent CLI's file picker and the trailing Enter
      // would pick an entry instead of submitting the line.
      expect(resume).not.toContain('@');

      // The file the resume line names must exist and hold the instruction.
      const named = resume.slice('resume '.length).split(' ')[0];
      const md = fs.readFileSync(path.join(server.dir, named), 'utf8');
      expect(md).toContain('> /clear-and-then now fix the logout bug');
      expect(md).not.toContain('context cleared');
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // A log worth cutting: the line names the shortened copy to read and the full
  // log beside it. The copy is made after the record, so it holds the new
  // message, but the queue is still the only thing called the instruction.
  test('a long chat resumes from a shortened copy, with the full log named', async ({ page }) => {
    const server = await startServer();
    let copy = '';
    try {
      const frame = await embed(page, server.url);
      const mcp = await mcpClient(server.url);
      await mcp.call('send_progress', { text: 'EARLY ' + 'working '.repeat(400) + 'which one, (a) or (b)?' });
      await frame.locator('#chat-input').fill('Both');
      await frame.locator('#chat-input').press('Enter');
      await expect(frame.locator('.bubble.user', { hasText: 'Both' })).toBeVisible({ timeout: 10000 });
      await mcp.call('check_messages', {});
      await mcp.call('send_progress', { text: 'LATEST ' + 'done '.repeat(100) });

      await expect(frame.locator('#chat-input')).toHaveJSProperty('readOnly', false, { timeout: 10000 });
      const before = (await interrupts(page)).length;
      await frame.locator('#chat-input').fill('/clear-and-then now the logout bug');
      await frame.locator('#chat-input').press('Enter');
      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(before + 2);
      const resume = (await interrupts(page))[before + 1];

      const m = resume.match(/^resume (\S+agent-chat-elided-\S+\.md) - read the whole file for context; the full log is at (agent-chats\/\S+\.md)\. /);
      expect(m, resume).toBeTruthy();
      expect(resume).toBe(m[0] + NUDGE);
      expect(resume).not.toContain('@');
      copy = m[1];
      const full = fs.readFileSync(path.join(server.dir, m[2]), 'utf8');
      const cut = fs.readFileSync(copy, 'utf8');
      expect(path.resolve(copy).startsWith(path.resolve(server.dir))).toBe(false);
      expect(fs.statSync(copy).mode & 0o777).toBe(0o600);
      expect(full).toContain('EARLY');
      expect(cut).not.toContain('EARLY');
      expect(cut).toContain('which one, (a) or (b)?');
      expect(cut).toContain('> Both');
      expect(cut).toContain('LATEST');
      expect(cut).toContain('> /clear-and-then now the logout bug');
      expect(cut.toLowerCase()).not.toContain('instruction');
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
      if (copy) fs.rmSync(copy, { force: true });
    }
  });

  test('bare /clear wipes and resumes with no instruction, and is on the record', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);

      await frame.locator('#chat-input').fill('/clear');
      await frame.locator('#chat-input').press('Enter');

      // No instruction for the agent, but the resume line must still be typed —
      // otherwise the wiped agent sits there and the chat looks dead. The reset
      // itself is a line in the log and a bubble on screen, one never handed to
      // the agent and so read the moment it lands.
      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(2);
      const bare = frame.locator('.bubble.user');
      await expect(bare).toHaveCount(1, { timeout: 10000 });
      await expect(bare.locator('.reset-cmd')).toHaveText('/clear');
      await expect(bare).not.toHaveClass(/pending-agent/);
      await expect(frame.locator('.bubble', { hasText: /context cleared/i })).toHaveCount(0);
      const [wipe, resume] = await interrupts(page);
      expect(wipe).toBe('/clear');
      expect(resume).toMatch(/^resume agent-chats\//);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // "Conversation context only" is the same sequence without the prefix: tick
  // it once in the settings panel and every ordinary message wipes, records and
  // resumes. Worth pinning separately from the typed prefix, because the two
  // reach maybeHandleClearPrefix by different routes and the checkbox is the
  // one with no visible `/clear` to tell the user what it did.
  test('conversation-context-only routes an ordinary message through the clear sequence', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);

      await frame.locator('#btn-settings').click();
      await frame.locator('#ctx-only-input').check();
      await frame.locator('#btn-settings-done').click();

      await frame.locator('#chat-input').fill('now fix the logout bug');
      await frame.locator('#chat-input').press('Enter');

      await expect.poll(() => interrupts(page), { timeout: 5000 }).toEqual(['/clear']);

      // The bubble is the user's own words — the prefix the checkbox stands in
      // for must not leak into what was said.
      const userBubble = frame.locator('.bubble.user', { hasText: 'now fix the logout bug' });
      await expect(userBubble).toBeVisible({ timeout: 10000 });
      await expect(userBubble.locator('.reset-cmd')).toHaveText('/clear-and-then');

      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(2);
      const [, resume] = await interrupts(page);
      expect(resume).toMatch(/^resume agent-chats\//);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // A message carrying an attachment goes the same way. It used to be the one
  // exception: the browser skipped the reset for it, so a file-carrying message
  // quietly kept the context every other message had just dropped. Nothing
  // about a file makes it hard to carry — it is uploaded before the message is
  // sent, so what travels is a path, and the `clear` frame has always had a
  // field for it.
  test('conversation-context-only routes an attachment through the clear sequence', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);

      await frame.locator('#btn-settings').click();
      await frame.locator('#ctx-only-input').check();
      await frame.locator('#btn-settings-done').click();

      const upload = path.join(server.dir, 'notes.txt');
      fs.writeFileSync(upload, 'the failing stack trace');
      await frame.locator('#file-picker').setInputFiles(upload);
      // The send button unlocks only once the upload has a path to send.
      await expect(frame.locator('#file-staging')).toHaveClass(/visible/, { timeout: 10000 });
      await expect(frame.locator('#btn-send')).toBeEnabled({ timeout: 10000 });

      await frame.locator('#chat-input').fill('what does this say');
      await frame.locator('#chat-input').press('Enter');

      // Same two-step reset as a message with no file.
      await expect.poll(() => interrupts(page), { timeout: 5000 }).toEqual(['/clear']);
      const userBubble = frame.locator('.bubble.user', { hasText: 'what does this say' });
      await expect(userBubble).toBeVisible({ timeout: 10000 });
      await expect(userBubble.locator('.reset-cmd')).toHaveText('/clear-and-then');
      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(2);
      const [, resume] = await interrupts(page);
      expect(resume).toMatch(/^resume agent-chats\//);

      // The file went with it: the server's copy of the message carries the
      // attachment, which is what puts it in the log the resume line names.
      const named = resume.slice('resume '.length).split(' ')[0];
      await expect.poll(
        () => fs.readFileSync(path.join(server.dir, named), 'utf8'),
        { timeout: 10000 }
      ).toContain('notes.txt');

      // The staging strip is empty again — a file left staged would ride along
      // with the next message too.
      await expect(frame.locator('#file-staging')).not.toHaveClass(/visible/, { timeout: 10000 });
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // The reset does not reach the server for a couple of seconds — the terminal
  // has to be typed into and left to settle. Waiting for the server's copy to
  // draw the bubble left the message nowhere at all for that whole gap, which
  // reads as having lost it. It is drawn on the way out instead, unread, and
  // the server's copy takes that bubble over rather than adding a second.
  test('the message is drawn as an unread bubble before the server has it', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);
      await frame.locator('#btn-settings').click();
      await frame.locator('#ctx-only-input').check();
      await frame.locator('#btn-settings-done').click();

      const input = frame.locator('#chat-input');
      await input.fill('what did we just talk about?');
      await input.press('Enter');

      // Drawn while the reset is still settling — the resume line, which only
      // goes out once the server has the message, has not been typed yet.
      const bubble = frame.locator('.bubble.user', { hasText: 'what did we just talk about?' });
      await expect(bubble).toBeVisible({ timeout: 1500 });
      await expect(bubble).toHaveClass(/pending-agent/);
      expect(await interrupts(page)).toEqual(['/clear']);
      // The box is empty and locked: the words are on screen, and they must not
      // be sendable twice.
      await expect(input).toHaveValue('');
      await expect(input).toHaveJSProperty('readOnly', true);

      // The server's copy brings the id and takes the same bubble over. One
      // bubble, not two, and it can be unsent now that it has an id.
      await expect(bubble).toHaveAttribute('data-msg-id', /.+/, { timeout: 10000 });
      await expect(frame.locator('.bubble.user')).toHaveCount(1);
      await expect(bubble.locator('.bubble-pending-menu')).toHaveCount(1);
      await expect(input).toHaveJSProperty('readOnly', false);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // Drawing the bubble before the server has the message is only safe if a
  // failure takes it back down. The connection dying inside the settle window
  // is the one failure this route can actually detect.
  test('a send that fails puts the bubble away and the words back in the box', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);
      await frame.locator('#btn-settings').click();
      await frame.locator('#ctx-only-input').check();
      await frame.locator('#btn-settings-done').click();

      const input = frame.locator('#chat-input');
      await input.fill('this one never lands');
      await input.press('Enter');
      await expect(frame.locator('.bubble.user', { hasText: 'this one never lands' })).toBeVisible({ timeout: 1500 });

      // Kill the server inside the settle window, before the instruction is sent.
      server.proc.kill('SIGKILL');

      await expect(frame.locator('.bubble', { hasText: /back in the box/i })).toBeVisible({ timeout: 10000 });
      await expect(frame.locator('.bubble.user', { hasText: 'this one never lands' })).toHaveCount(0);
      await expect(input).toHaveValue('this one never lands');
      await expect(input).toHaveJSProperty('readOnly', false);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // Off unless switched on. A browser that has never touched the box sends the
  // ordinary way, and ticking still has to win — a default is a starting
  // position, not a lock.
  test('starts unticked with no flag, and ticking beats it', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);
      await frame.locator('#btn-settings').click();
      await expect(frame.locator('#ctx-only-input')).not.toBeChecked();

      await frame.locator('#btn-settings-done').click();
      await frame.locator('#chat-input').fill('first message');
      await frame.locator('#chat-input').press('Enter');
      await expect(frame.locator('.bubble.user', { hasText: 'first message' })).toBeVisible({ timeout: 10000 });
      expect(await interrupts(page)).toHaveLength(0);

      // Tick: this browser has now answered, and its answer outranks the
      // session's opening position.
      await frame.locator('#btn-settings').click();
      await frame.locator('#ctx-only-input').check();
      await frame.locator('#btn-settings-done').click();
      await frame.locator('#chat-input').fill('second message');
      await frame.locator('#chat-input').press('Enter');
      await expect.poll(() => interrupts(page), { timeout: 5000 }).toEqual(['/clear']);
      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(2);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  test('-conversation-context-only starts ticked', async ({ page }) => {
    const server = await startServer(['-conversation-context-only']);
    try {
      const frame = await embed(page, server.url);
      await frame.locator('#btn-settings').click();
      await expect(frame.locator('#ctx-only-input')).toBeChecked();

      await frame.locator('#btn-settings-done').click();
      await frame.locator('#chat-input').fill('an ordinary message');
      await frame.locator('#chat-input').press('Enter');
      await expect.poll(() => interrupts(page), { timeout: 5000 }).toEqual(['/clear']);
      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(2);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // The answer seeds forward but never reaches back: a chat that has not been
  // answered opens with the browser's last choice, and a chat already running
  // keeps its own regardless of what happens elsewhere.
  test('the tick seeds the next chat and leaves running chats alone', async ({ page }) => {
    // Two chats means two servers on two ports, both reachable from the
    // browser at once. Where the tunnel forwards a single port (see
    // server-port.cjs) that cannot be staged at all — the second server has
    // nowhere to bind, and one origin cannot tell two chats apart.
    test.skip(isPinned(), 'needs two browser-reachable ports; this tunnel forwards one');
    const first = await startServer();
    const second = await startServer();
    try {
      await gotoRetry(page, first.url);
      await page.locator('#btn-settings').click();
      await page.locator('#ctx-only-input').check();
      await expect(page.locator('#ctx-only-input')).toBeChecked();

      // A chat never answered here: opens with the browser's last choice.
      await gotoRetry(page, second.url);
      await page.locator('#btn-settings').click();
      await expect(page.locator('#ctx-only-input')).toBeChecked();

      // Answering the second chat is the second chat's business only.
      await page.locator('#ctx-only-input').uncheck();
      await gotoRetry(page, first.url);
      await page.locator('#btn-settings').click();
      await expect(page.locator('#ctx-only-input')).toBeChecked();

      // And it holds across a reload of the chat that owns it.
      await gotoRetry(page, second.url);
      await page.locator('#btn-settings').click();
      await expect(page.locator('#ctx-only-input')).not.toBeChecked();
    } finally {
      first.proc.kill('SIGTERM');
      second.proc.kill('SIGTERM');
      fs.rmSync(first.dir, { recursive: true, force: true });
      fs.rmSync(second.dir, { recursive: true, force: true });
    }
  });

  // The reset works by asking the surrounding page to type into the agent's
  // terminal, so a chat opened on its own cannot perform one. Routing there
  // would turn every message into an error and the chat would not work at all —
  // so outside an embedder the tick does nothing, even when it is on.
  test('with no embedder the tick is inert and messages send normally', async ({ page }) => {
    const server = await startServer();
    try {
      await gotoRetry(page, server.url);
      await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 10000 });
      await page.locator('#btn-settings').click();
      await page.locator('#ctx-only-input').check();
      await expect(page.locator('#ctx-only-input')).toBeChecked();
      await page.locator('#btn-settings-done').click();

      await page.locator('#chat-input').fill('hello with no parent frame');
      await page.locator('#chat-input').press('Enter');

      await expect(page.locator('.bubble.user', { hasText: 'hello with no parent frame' })).toBeVisible({ timeout: 10000 });
      await expect(page.locator('.bubble', { hasText: /parent frame not connected/i })).toHaveCount(0);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // A tapped chip is a message too. It reaches the send path by its own route,
  // so the tick has to be honoured there separately or half the chat quietly
  // behaves differently from the other half.
  test('conversation-context-only routes a quick-reply chip through the clear sequence', async ({ page }) => {
    const server = await startServer(['-welcome-replies', 'Give me an overview']);
    try {
      const frame = await embed(page, server.url);
      await expect(frame.locator('#quick-replies .chip')).toHaveCount(1, { timeout: 5000 });

      await frame.locator('#btn-settings').click();
      await frame.locator('#ctx-only-input').check();
      await frame.locator('#btn-settings-done').click();

      await frame.locator('#quick-replies .chip').click();

      await expect.poll(() => interrupts(page), { timeout: 5000 }).toEqual(['/clear']);
      await expect(frame.locator('.bubble.user', { hasText: 'Give me an overview' })).toBeVisible({ timeout: 10000 });
      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(2);
      expect((await interrupts(page))[1]).toMatch(/^resume agent-chats\//);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // Speech recognition cannot be driven from a test, so the spoken path is
  // pinned at the decision the voice handler makes: what it hands the clear
  // sequence. The mic marker must survive into the recorded instruction — it is
  // what tells the wiped agent it is being spoken to — and a spoken interrupt
  // runs on ("stop, wrong file") where a typed one may not.
  test('conversation-context-only keeps the mic marker and spares run-on spoken interrupts', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);
      await frame.locator('#btn-settings').click();
      await frame.locator('#ctx-only-input').check();
      await frame.locator('#btn-settings-done').click();

      // The embedded copy, not the page around it: setContent leaves the outer
      // frame's URL pointing at the server too, and the routing deliberately
      // does nothing in a frame with no embedder above it.
      const inner = page.frames().find((f) => f !== page.mainFrame() && f.url().startsWith(server.url));
      const routed = await inner.evaluate(() => ({
        spoken: clearRouteText(VOICE_MARK + 'fix the logout bug', isInterruptPhrase('fix the logout bug', true)),
        runOn: clearRouteText(VOICE_MARK + 'stop, wrong file', isInterruptPhrase('stop, wrong file', true)),
        typedRunOn: clearRouteText('stop the retry loop', isInterruptPhrase('stop the retry loop', false)),
      }));

      expect(routed.spoken).toBe('/clear-and-then 🎤 fix the logout bug');
      expect(routed.runOn).toBe('🎤 stop, wrong file'); // untouched: an interrupt
      expect(routed.typedRunOn).toBe('/clear-and-then stop the retry loop'); // typed: work, not a stop
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // "stop" asks for an interrupt, not an erasure. Routing it through the clear
  // sequence would kill the agent the user was trying to get the attention of,
  // and there would be nothing left to answer the question that follows.
  test('conversation-context-only leaves interrupt words alone', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);

      await frame.locator('#btn-settings').click();
      await frame.locator('#ctx-only-input').check();
      await frame.locator('#btn-settings-done').click();

      await frame.locator('#chat-input').fill('stop');
      await frame.locator('#chat-input').press('Enter');

      await expect(frame.locator('.bubble.user', { hasText: 'stop' })).toBeVisible({ timeout: 10000 });
      // Exactly the interrupt the chat has always sent — the break-in that
      // reaches a busy agent, carrying the one wake-up line — and no `/clear`
      // in front of it.
      await expect.poll(() => interrupts(page), { timeout: 10000 })
        .toEqual([NUDGE]);
      // And the box is free again straight away, so a second "stop" needs no
      // waiting: the reset route is what holds it, and this did not take it.
      await expect(frame.locator('#chat-input')).toHaveJSProperty('readOnly', false);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  // With `/` registered as an autocomplete trigger — which is how agent-chat
  // runs inside swe-swe — a bare `/clear` still has its dropdown open when
  // Enter is pressed, because the trigger only dies on the first space. The
  // dropdown must not eat that Enter: a status-only dropdown ("No results")
  // has nothing to select, so the message would simply never send.
  test('bare /clear submits even with the autocomplete dropdown open', async ({ page }) => {
    const server = await startServer(['-autocomplete-triggers', '/=builtin:filepath']);
    try {
      const frame = await embed(page, server.url);

      // Typed character by character so the trigger fires exactly as it would
      // for a real user; fill() would set the value in one shot.
      await frame.locator('#chat-input').pressSequentially('/clear', { delay: 30 });
      await expect(frame.locator('#autocomplete-dropdown')).toHaveClass(/visible/, { timeout: 5000 });

      await frame.locator('#chat-input').press('Enter');
      await expect.poll(() => interrupts(page), { timeout: 10000 }).toHaveLength(2);
      expect(await frame.locator('#chat-input').inputValue()).toBe('');
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });
});

// The reset commands are agent-chat's own, so they must be offered where a
// slash command is typed — but only at the very start of the box, where a
// reset command can actually be one, and ahead of whatever the embedder's
// provider says.
test.describe('built-in slash commands', () => {
  test('a leading / offers the reset commands with no provider configured', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);
      const input = frame.locator('#chat-input');
      const dropdown = frame.locator('#autocomplete-dropdown');

      await input.pressSequentially('/cl', { delay: 30 });
      await expect(dropdown).toHaveClass(/visible/, { timeout: 5000 });
      // Both clear commands, neither compact one. Ranking puts the shorter
      // `clear` first, so the order is not pinned here.
      await expect(dropdown.locator('.ac-option')).toHaveCount(2);
      const texts = await dropdown.locator('.ac-option').allTextContents();
      expect(texts.join('\n')).toContain('clear-and-then');
      expect(texts.join('\n')).not.toContain('compact');

      await input.pressSequentially('ear-a', { delay: 30 });
      await expect(dropdown.locator('.ac-option')).toHaveCount(1, { timeout: 5000 });
      await input.press('Enter');
      await expect(input).toHaveValue('/clear-and-then');
      // Nothing was sent: selecting is not submitting.
      expect(await interrupts(page)).toHaveLength(0);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  test('a / after other words offers nothing without a provider', async ({ page }) => {
    const server = await startServer();
    try {
      const frame = await embed(page, server.url);
      const input = frame.locator('#chat-input');
      const dropdown = frame.locator('#autocomplete-dropdown');

      await input.pressSequentially('see /cl', { delay: 30 });
      await page.waitForTimeout(600);
      await expect(dropdown).not.toHaveClass(/visible/);
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });

  test('with a provider, a leading / lists the reset commands first and a later / does not', async ({ page }) => {
    const server = await startServer(['-autocomplete-triggers', '/=builtin:filepath']);
    try {
      const frame = await embed(page, server.url);
      const input = frame.locator('#chat-input');
      const dropdown = frame.locator('#autocomplete-dropdown');

      await input.pressSequentially('/', { delay: 30 });
      await expect(dropdown).toHaveClass(/visible/, { timeout: 5000 });
      await expect(dropdown.locator('.ac-option').first()).toContainText('clear-and-then', { timeout: 5000 });

      await input.fill('');
      await input.pressSequentially('look in /', { delay: 30 });
      await expect(dropdown).toHaveClass(/visible/, { timeout: 5000 });
      await expect.poll(async () => (await dropdown.locator('.ac-option').allTextContents()).join('\n'), { timeout: 5000 })
        .not.toContain('clear-and-then');
    } finally {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
  });
});
