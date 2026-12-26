// @ts-check
// A shared chat shows who is who: sides, names, icons, "Ann is typing".
//
// Ben's page is on the session's own machine. Ann's comes through a small proxy
// that adds the header swe-swe's server sets for a teammate (sender.go). Each
// gets a profile the way swe-swe hands it over: from the page around the chat.
const { test, expect } = require('@playwright/test');
const { chromium } = require('@playwright/test');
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

// Two addresses are needed at once, and a pinned run has one.
const onePort = String(serverPort()) !== '0';

function startServer(env = {}) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_')));
    const proc = spawn(bin, ['-no-stdio-mcp'], {
      cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...cleanEnv, AGENT_CHAT_PORT: String(serverPort()), SESSION_UUID: 'people', ...env },
    });
    let err = '';
    proc.stderr.on('data', (c) => {
      err += c;
      const m = err.match(/Agent Chat UI: (http:\/\/localhost:(\d+))/);
      if (m) resolve({ url: m[1], port: Number(m[2]), stop: () => { proc.kill('SIGTERM'); fs.rmSync(dir, { recursive: true, force: true }); } });
    });
    proc.on('exit', (code) => reject(new Error(`exit ${code}: ${err}`)));
  });
}

/** Ann's address: the same chat, marked as coming from a teammate. */
function teammateProxy(port) {
  return new Promise((resolve) => {
    const srv = net.createServer((c) => {
      const up = net.connect(port, '127.0.0.1');
      c.on('data', (b) => {
        const s = b.toString('latin1');
        up.write(/^GET [^\r]*\r\n/.test(s) && /\r\nUpgrade: websocket/i.test(s)
          ? Buffer.from(s.replace('\r\n', '\r\nX-Swe-Swe-Sender-Key: k\r\n'), 'latin1') : b);
      });
      up.pipe(c);
      c.on('error', () => up.destroy()); up.on('error', () => c.destroy());
      c.on('close', () => up.destroy());
    });
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://localhost:${/** @type {any} */ (srv.address()).port}`, stop: () => srv.close() }));
  });
}

async function openAs(browser, url, profile, viewport) {
  const context = await browser.newContext({ viewport });
  if (profile) await context.addInitScript((p) => localStorage.setItem('agent-chat-profile', JSON.stringify(p)), profile);
  const page = await context.newPage();
  await gotoRetry(page, url);
  await expect(page.locator('#chat-input')).toBeEnabled();
  return { context, page };
}

const say = async (page, text) => {
  await page.locator('#chat-input').fill(text);
  await page.locator('#chat-input').press('Enter');
  await expect(page.locator('.bubble.user', { hasText: text })).toBeVisible();
};
const bubble = (page, text) => page.locator('.bubble.user', { hasText: text });
const FOX = '\u{1F98A}';
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

for (const [size, viewport] of Object.entries({ desktop: { width: 900, height: 800 }, phone: { width: 390, height: 800 } })) {
  test(`everyone sees who wrote what (${size})`, async ({}, info) => {
    test.skip(onePort, 'needs two addresses');
    const server = await startServer({ AGENT_CHAT_AGENT: 'codex' });
    const proxy = await teammateProxy(server.port);
    const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
    const ben = await openAs(browser, server.url, { id: 'b1', name: 'Ben', icon: FOX }, viewport);
    let ann;
    try {
      // Alone: as it always was.
      await say(ben.page, 'before Ann came');
      await expect(ben.page.locator('.avatar')).toHaveCount(0);
      await expect(ben.page.locator('#typing-line')).toBeHidden();

      ann = await openAs(browser, proxy.url, { id: 'a1', name: 'Ann', icon: PIXEL }, viewport);
      await expect(ben.page.locator('#typing-line')).toBeVisible();
      await say(ann.page, 'one from Ann');
      await say(ann.page, 'two from Ann');
      await say(ben.page, 'back to Ben');

      const check = async () => {
        for (const [page, mine, theirs] of [[ben.page, 'back to Ben', 'one from Ann'], [ann.page, 'one from Ann', 'back to Ben']]) {
          await expect(bubble(page, theirs)).toHaveClass(/mate/);
          await expect(bubble(page, mine)).not.toHaveClass(/mate/);
          await expect(bubble(page, mine).locator('.from-name')).toHaveCount(0);
          const l = await bubble(page, theirs).boundingBox(), r = await bubble(page, mine).boundingBox();
          expect(l.x).toBeLessThan(60);
          expect(r.x + r.width).toBeGreaterThan(viewport.width - 70);
        }
        // Name on the first of a run, icon on the last.
        await expect(bubble(ben.page, 'one from Ann').locator('.from-name')).toHaveText('Ann');
        await expect(bubble(ben.page, 'one from Ann').locator('.avatar')).toHaveCount(0);
        await expect(bubble(ben.page, 'two from Ann').locator('.from-name')).toHaveCount(0);
        await expect(bubble(ben.page, 'two from Ann').locator('.avatar img')).toHaveAttribute('src', PIXEL);
        await expect(bubble(ann.page, 'back to Ben').locator('.avatar')).toHaveText(FOX);
        // Written before the chat was shared, still put to its writer.
        await expect(bubble(ann.page, 'before Ann came').locator('.from-name')).toHaveText('Ben');
        for (const { page } of [ben, ann]) {
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
      };
      await check();
      await expect(ben.page.locator('.bubble.agent .from-name')).toHaveText(['Codex']);
      await expect(ben.page.locator('#loading-bubble .avatar.logo img')).toHaveCount(1);
      await ben.page.screenshot({ path: info.outputPath(`ben-${size}.png`) });
      await ann.page.screenshot({ path: info.outputPath(`ann-${size}.png`) });

      await ben.page.reload(); await ann.page.reload();
      await expect(bubble(ann.page, 'back to Ben')).toBeVisible();
      await expect(bubble(ben.page, 'back to Ben')).toBeVisible();
      await check();
    } finally {
      await closeContext(ben.context); if (ann) await closeContext(ann.context);
      proxy.stop(); server.stop();
    }
  });
}

test('a new name is a line of its own, for everyone and after a reload', async ({}, info) => {
  test.skip(onePort, 'needs two addresses');
  const server = await startServer();
  const proxy = await teammateProxy(server.port);
  const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
  const size = { width: 390, height: 800 };
  const ben = await openAs(browser, server.url, { id: 'b1', name: 'Ben' }, size);
  const ann = await openAs(browser, proxy.url, { id: 'a1', name: 'User4821' }, size);
  const renamed = (page) => page.locator('.renamed', { hasText: ' is now ' });
  try {
    await say(ann.page, 'first');
    await ann.page.evaluate(() => { me.name = 'Ann'; sendMe(); }); // as the page around the chat does
    for (const { page } of [ben, ann]) await expect(renamed(page)).toHaveText(['User4821 is now Ann']);
    await say(ann.page, 'second');
    await expect(bubble(ben.page, 'second')).toBeVisible();
    for (const reload of [false, true]) {
      if (reload) await ben.page.reload();
      await expect(bubble(ben.page, 'second').locator('.from-name')).toHaveText('Ann');
      await expect(bubble(ben.page, 'first').locator('.from-name')).toHaveText('User4821');
      const y = async (l) => (await l.boundingBox()).y;
      const line = await y(renamed(ben.page));
      expect(await y(bubble(ben.page, 'first'))).toBeLessThan(line);
      expect(await y(bubble(ben.page, 'second'))).toBeGreaterThan(line);
    }
    await ben.page.screenshot({ path: info.outputPath('renamed.png') });
    expect(await ben.page.evaluate(() => buildExportHtml({}))).toContain('<div class="renamed">User4821 is now Ann</div>');
  } finally {
    await closeContext(ben.context); await closeContext(ann.context);
    proxy.stop(); server.stop();
  }
});

test('typing shows to the other side only, and goes away', async () => {
  test.skip(onePort, 'needs two addresses');
  const server = await startServer();
  const proxy = await teammateProxy(server.port);
  const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
  const size = { width: 900, height: 800 };
  const ben = await openAs(browser, server.url, { id: 'b1', name: 'Ben' }, size);
  const ann = await openAs(browser, proxy.url, { id: 'a1', name: 'Ann' }, size);
  try {
    const seenByBen = ben.page.locator('#typing-line'), seenByAnn = ann.page.locator('#typing-line');
    const top = async () => (await ben.page.locator('#input-bar').boundingBox()).y;
    const before = await top();
    const box = ann.page.locator('#chat-input');
    await box.pressSequentially('hel');
    await expect(seenByBen).toHaveText('Ann is typing');
    await expect(seenByAnn).toHaveText('');
    expect(await top()).toBe(before);
    await box.fill(''); // emptied
    await expect(seenByBen).toHaveText('');
    await box.pressSequentially('hello');
    await expect(seenByBen).toHaveText('Ann is typing');
    await box.press('Enter'); // sent
    await expect(seenByBen).toHaveText('', { timeout: 2000 });
    await box.pressSequentially('and then nothing');
    await expect(seenByBen).toHaveText('Ann is typing');
    await expect(seenByBen).toHaveText('', { timeout: 9000 }); // a pause
    await box.pressSequentially(' more');
    await expect(seenByBen).toHaveText('Ann is typing');
    await ann.context.close(); // left; Ben's page shares the connection
    await expect(seenByBen).toHaveText('', { timeout: 5000 });
  } finally {
    await closeContext(ben.context); await closeContext(ann.context).catch(() => {});
    proxy.stop(); server.stop();
  }
});

test('the page around the chat hands over the profile and hears of sharing', async () => {
  test.skip(onePort, 'needs two addresses');
  const server = await startServer();
  const proxy = await teammateProxy(server.port);
  const host = require('http').createServer((_, res) => res.end(`<!DOCTYPE html><iframe style="width:800px;height:600px"></iframe><script>
    window.heard = []; const f = document.querySelector('iframe');
    window.give = (name) => f.contentWindow.postMessage({ type: 'agent-chat-profile', profile: { id: 'b1', name, icon: '#b45309' } }, '*');
    addEventListener('message', (e) => { heard.push(e.data.type); if (e.data.type === 'agent-chat-profile-wanted') give('Ben'); });
    f.src = '${server.url}/?parent_url=' + encodeURIComponent(location.href);
  </script>`));
  await new Promise((r) => host.listen(0, '127.0.0.1', () => r(undefined)));
  const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
  const context = await browser.newContext();
  const page = await context.newPage();
  let ann;
  try {
    await gotoRetry(page, `http://localhost:${/** @type {any} */ (host.address()).port}/`);
    const chat = page.frameLocator('iframe');
    await expect(chat.locator('#chat-input')).toBeEnabled();
    ann = await openAs(browser, proxy.url, { id: 'a1', name: 'Ann' }, { width: 900, height: 800 });
    await expect.poll(() => page.evaluate(() => /** @type {any} */ (window).heard)).toContain('agent-chat-shared');
    await chat.locator('#chat-input').fill('first');
    await chat.locator('#chat-input').press('Enter');
    await expect(bubble(ann.page, 'first').locator('.from-name')).toHaveText('Ben');
    await expect(bubble(ann.page, 'first').locator('.avatar')).toHaveCSS('background-color', 'rgb(180, 83, 9)');
    await page.evaluate(() => /** @type {any} */ (window).give('Benny'));
    await say(ann.page, 'in between');
    await expect(chat.locator('#chat-input')).toBeEditable();
    await chat.locator('#chat-input').fill('second');
    await chat.locator('#chat-input').press('Enter');
    await expect(bubble(ann.page, 'second').locator('.from-name')).toHaveText('Benny');
    await expect(bubble(ann.page, 'first').locator('.from-name')).toHaveText('Ben'); // as it was then
  } finally {
    await closeContext(context); if (ann) await closeContext(ann.context);
    host.close(); proxy.stop(); server.stop();
  }
});
