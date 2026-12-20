// @ts-check
// e2e coverage for the secret pop-up: the agent calls request_secret, the user
// types a value, `agent-chat with-secret` runs a command with it, and the value
// is nowhere in the page, browser storage, WebSocket traffic, event log or
// chat log.
const { test, expect, chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
const { closeContext } = require('./close-context.cjs');
const { serverPort } = require('./server-port.cjs');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CDP_ENDPOINT = process.env.CDP_ENDPOINT
  || (process.env.BROWSER_CDP_PORT ? `http://localhost:${process.env.BROWSER_CDP_PORT}` : 'http://chrome:9223');
const BIN = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
const FAKE = 'fake-Secret-4f9\nsecond-line-of-it';

let server, browser, context, page, sent;

test.beforeEach(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-secret-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_')));
  Object.assign(env, {
    AGENT_CHAT_PORT: serverPort(),
    AGENT_CHAT_EVENT_LOG: path.join(dir, 'events.jsonl'),
    AGENT_CHAT_EXPORT_DIR: path.join(dir, 'chats'),
    XDG_CACHE_HOME: path.join(dir, 'cache'),
  });
  server = await new Promise((resolve, reject) => {
    const proc = spawn(BIN, ['-no-stdio-mcp'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const s = { proc, dir, env, out: '', url: '' };
    const onData = (c) => {
      s.out += c;
      const m = s.out.match(/Agent Chat UI: (http:\/\/localhost:\d+)/);
      if (m) { s.url = m[1]; resolve(s); }
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.on('exit', () => reject(new Error('server exited: ' + s.out)));
    setTimeout(() => reject(new Error('no server in 10s')), 10000);
  });
  browser = await chromium.connectOverCDP(CDP_ENDPOINT);
  context = await browser.newContext();
  page = await context.newPage();
  sent = [];
  page.on('websocket', (ws) => {
    ws.on('framesent', (f) => sent.push(String(f.payload)));
    ws.on('framereceived', (f) => sent.push(String(f.payload)));
  });
  page.on('console', (m) => sent.push(m.text()));
  await gotoRetry(page, server.url);
  await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 15000 });
});

test.afterEach(async () => {
  await closeContext(context);
  server?.proc.kill();
});

async function requestSecret(name, reason) {
  const res = await fetch(server.url + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_secret', arguments: { name, reason } } }),
  });
  const line = (await res.text()).split('\n').find((l) => l.startsWith('data: ') && l.includes('"result"'));
  return JSON.parse(line.slice(6)).result;
}

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    // Regular files only: the secret socket lives here too.
    return e.isDirectory() ? filesUnder(p) : e.isFile() ? [p] : [];
  });
}

test('save: the value is used by with-secret and leaks nowhere', async () => {
  const answer = requestSecret('STRIPE_KEY', 'run <b>the</b> tests');
  const dlg = page.locator('#secret-dialog');
  await expect(dlg).toBeVisible();
  await expect(page.locator('#secret-reason')).toHaveText('run <b>the</b> tests');
  await expect(page.locator('#secret-save')).toBeDisabled();

  // Typed for real, so every page-level key handler and draft save runs.
  const value = page.locator('#secret-value');
  await expect(value).toBeFocused();
  await value.pressSequentially('fake-Secret-4f9');
  await value.press('Enter');
  await value.pressSequentially('second-line-of-it');
  expect(await value.evaluate((e) => getComputedStyle(e).webkitTextSecurity)).toBe('disc');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeVisible();

  // Mid-typing: a draft autosave or a WebSocket echo would show up here.
  await page.waitForTimeout(1200);
  const storage = () => page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage) + document.cookie);
  expect(await storage()).not.toContain('fake-Secret');

  await page.locator('#secret-save').click();
  await expect(dlg).toBeHidden();
  const result = JSON.stringify(await answer);
  expect(result).toContain('with-secret');
  await expect(page.locator('.bubble.agent', { hasText: 'STRIPE_KEY provided' })).toBeVisible();

  const run = spawnSync(BIN, ['with-secret', '--port', new URL(server.url).port, 'STRIPE_KEY', '--', 'sh', '-c', 'echo "[$STRIPE_KEY]"; echo ${#STRIPE_KEY}'], { env: server.env, encoding: 'utf8' });
  expect(run.stdout).toBe(`[[STRIPE_KEY hidden]]\n${FAKE.length}\n`);

  // A second page replays history from the start.
  await page.reload();
  await expect(page.locator('.bubble.agent', { hasText: 'STRIPE_KEY provided' })).toBeVisible();
  await expect(dlg).toBeHidden();

  const places = {
    result, server: server.out, websocketAndConsole: sent.join('\n'), storage: await storage(), page: await page.content(),
  };
  for (const f of filesUnder(server.dir)) places[f] = fs.readFileSync(f, 'utf8');
  expect(Object.keys(places).some((k) => k.endsWith('events.jsonl'))).toBe(true);
  for (const [where, text] of Object.entries(places)) {
    expect(text.includes('fake-Secret'), `leaked into ${where}`).toBe(false);
    expect(text.includes('second-line-of-it'), `leaked into ${where}`).toBe(false);
  }
});

test('cancel tells the agent, and a reload keeps the pop-up', async () => {
  const answer = requestSecret('K', 'why');
  await expect(page.locator('#secret-dialog')).toBeVisible();
  await page.reload();
  await expect(page.locator('#secret-dialog')).toBeVisible();
  await page.locator('#secret-cancel').click();
  await expect(page.locator('#secret-dialog')).toBeHidden();
  expect(JSON.stringify(await answer)).toContain('was not provided');
});

// Clicking beside the box leaves the page, not the box, focused. A paste then
// must not land in the chat input (and from there in the saved draft).
test('a paste outside the text box never reaches the chat', async () => {
  requestSecret('K', 'why').catch(() => {});
  await expect(page.locator('#secret-dialog')).toBeVisible();
  for (const where of ['body', '#secret-cancel']) {
    const left = await page.evaluate((sel) => {
      // As in a browser without insertText: the page then sets .value itself.
      document.execCommand = () => false;
      if (document.activeElement) document.activeElement.blur();
      const target = document.querySelector(sel);
      if (sel !== 'body') target.focus();
      for (const type of ['paste', 'drop']) {
        const dt = new DataTransfer();
        dt.setData('text/plain', 'fake-Secret-pasted');
        const e = type === 'paste'
          ? new ClipboardEvent(type, { clipboardData: dt, bubbles: true, cancelable: true })
          : new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true });
        target.dispatchEvent(e);
      }
      return document.getElementById('chat-input').value + document.getElementById('file-staging').textContent;
    }, where);
    expect(left, where).toBe('');
  }
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('fake-Secret');
});

// A short screen (or a phone keyboard) makes the pop-up scroll; Cancel and
// Save must stay on screen without scrolling to them.
test('Cancel and Save stay in view on a short screen', async () => {
  await page.setViewportSize({ width: 360, height: 300 });
  requestSecret('K', 'a long reason '.repeat(30)).catch(() => {});
  await expect(page.locator('#secret-dialog')).toBeVisible();
  const inView = () => page.evaluate(() => {
    const d = document.getElementById('secret-dialog').getBoundingClientRect();
    return ['secret-cancel', 'secret-save'].every((id) => {
      const b = document.getElementById(id).getBoundingClientRect();
      return b.top >= d.top && b.bottom <= d.bottom && b.bottom <= window.innerHeight;
    });
  });
  expect(await page.evaluate(() => {
    const d = document.getElementById('secret-dialog');
    return d.scrollHeight > d.clientHeight;
  })).toBe(true);
  expect(await inView()).toBe(true);
  await page.evaluate(() => { document.getElementById('secret-dialog').scrollTop = 99999; });
  expect(await inView()).toBe(true);
});

// The user pasted the key into the chat first, then the agent asked for it.
// Saving it hides the earlier copy on screen, in the history file and in the
// streamed chat log, and the chat says to rotate it.
test('saving hides a copy already in the chat', async () => {
  const early = 'fake-Secret-early-9c2';
  await page.locator('#chat-input').fill('here is my key ' + early);
  await page.locator('#chat-input').press('Enter');
  await expect(page.locator('.bubble.user', { hasText: early })).toBeVisible();

  requestSecret('K', 'why').catch(() => {});
  const value = page.locator('#secret-value');
  await expect(value).toBeFocused();
  await value.pressSequentially('short');
  await expect(page.locator('#secret-short')).toBeVisible();
  await value.fill(early);
  await expect(page.locator('#secret-short')).toBeHidden();
  await page.locator('#secret-save').click();

  // The page reloads itself with the cleaned history.
  await expect(page.locator('.bubble.user', { hasText: 'here is my key [K hidden]' })).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.bubble.agent', { hasText: 'rotate' })).toBeVisible();
  expect(await page.content()).not.toContain(early);
  const files = filesUnder(server.dir);
  expect(files.some((f) => f.endsWith('.md'))).toBe(true);
  for (const f of files) {
    expect(fs.readFileSync(f, 'utf8').includes(early), `still in ${f}`).toBe(false);
  }
});

// The eye shows what was typed and hides it again; the pop-up opens with dots.
test('the eye button shows and hides the value', async () => {
  requestSecret('K', 'why').catch(() => {});
  const value = page.locator('#secret-value');
  const eye = page.locator('#secret-reveal');
  const security = () => value.evaluate((e) => getComputedStyle(e).webkitTextSecurity);
  await expect(value).toBeFocused();
  await value.pressSequentially('fake-Secret-eye');
  expect(await security()).toBe('disc');
  await expect(eye).toHaveAttribute('aria-pressed', 'false');
  await eye.click();
  expect(await security()).toBe('none');
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  await expect(value).toBeFocused();
  await eye.click();
  expect(await security()).toBe('disc');
  // Cancel and ask again: back to dots.
  await eye.click();
  await page.locator('#secret-cancel').click();
  requestSecret('K2', 'why').catch(() => {});
  await expect(page.locator('#secret-dialog')).toBeVisible();
  expect(await security()).toBe('disc');
});

// A message sent AFTER the secret is saved comes back from the server with
// the secret hidden, so it no longer matches the drawn bubble word for word.
// It must still take that bubble over: one bubble, secret hidden, box free.
test('a message with a saved secret in it is one bubble, not a stuck one', async () => {
  const later = 'fake-Secret-later-7d1';
  const answer = requestSecret('K', 'why');
  const value = page.locator('#secret-value');
  await expect(value).toBeFocused();
  await value.fill(later);
  await page.locator('#secret-save').click();
  await answer;

  const input = page.locator('#chat-input');
  await input.fill('use ' + later + ' please');
  await input.press('Enter');
  await expect(page.locator('.bubble.user', { hasText: 'use [K hidden] please' })).toHaveCount(1);
  await expect(page.locator('.bubble.user')).toHaveCount(1);
  await expect(page.locator('.bubble.user[data-msg-id]')).toHaveCount(1);
  await expect(input).not.toHaveJSProperty('readOnly', true);
  expect(await page.content()).not.toContain(later);
});
