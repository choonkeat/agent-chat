// @ts-check
// The conversation icon opens a 2-choice menu: Conversation mode (the voice
// mode there always was) and Speak messages aloud (type, and hear the replies).
//
// Speech and the mic are faked: a test cannot listen. What is pinned is which
// words are handed to the browser, when, and what stops them.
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-voice-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_')));
    const proc = spawn(bin, ['-no-stdio-mcp'], {
      cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, AGENT_CHAT_PORT: String(serverPort()) },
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

/** Fakes that record. `inTap` is whether the browser would have allowed it. */
function fakes() {
  const w = /** @type {any} */ (window);
  w.said = []; w.mics = 0; w.sent = [];
  let current = null;
  const synth = {
    speaking: false, pending: false, onvoiceschanged: null,
    getVoices: () => [{ name: 'Test', lang: 'en-US' }],
    resume() {},
    speak(u) {
      current = u; synth.speaking = true;
      w.said.push({ text: u.text, inTap: !!(w.event && w.event.isTrusted && w.event.type === 'click') });
      setTimeout(() => u.onstart && u.onstart({}), 0);
    },
    // As Safari does it: a cancelled utterance reports a normal end.
    cancel() { const u = current; current = null; synth.speaking = false; if (u) setTimeout(() => u.onend && u.onend({}), 0); },
  };
  w.endSpeech = () => synth.cancel();
  Object.defineProperty(w, 'speechSynthesis', { value: synth });
  w.SpeechSynthesisUtterance = function (text) { this.text = text; };
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: () => { w.mics++; return Promise.resolve({ getTracks: () => [] }); } },
  });
  w.webkitSpeechRecognition = function () {
    this.start = () => this.onstart && this.onstart();
    this.abort = () => {};
  };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d) { w.sent.push(String(d)); return send.call(this, d); };
}

let server, browser, context, page;

test.beforeEach(async () => {
  server = await startServer();
  browser = await chromium.connectOverCDP(CDP_ENDPOINT);
  context = await browser.newContext({ viewport: { width: 820, height: 700 } });
  await context.addInitScript(fakes);
  page = await context.newPage();
  await gotoRetry(page, server.url);
  await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
  await page.waitForTimeout(500);
});
test.afterEach(async () => {
  if (context) await closeContext(context);
  if (server) server.stop();
});

const mode = () => page.locator('#btn-voice').getAttribute('data-mode');
const said = () => page.evaluate(() => window.said.map((s) => s.text));
/** An event as the server's websocket delivers it. */
const receive = (ev) => page.evaluate((e) => window.activeWs.onmessage({ data: JSON.stringify(e) }), ev);
const reply = (text, extra) => receive({ type: 'agentMessage', text, ts: Date.now(), quick_replies: ['OK'], ...extra });

async function speakAloud() {
  await page.locator('#btn-voice').click();
  await page.getByRole('button', { name: 'Speak messages aloud' }).click();
  await page.waitForTimeout(50);
  await page.evaluate(() => { window.endSpeech(); window.hello = window.said; window.said = []; window.sent = []; });
}
async function shot(info, name) {
  await page.mouse.move(400, 5);
  await info.attach(name, { body: await page.screenshot({ path: info.outputPath(name + '.png') }), contentType: 'image/png' });
}

test('the icon opens a menu of two, and closes it', async ({}, info) => {
  const menu = page.locator('#voice-menu');
  await expect(page.locator('#btn-voice .ic-talk')).toBeVisible();
  await expect(page.locator('#btn-voice .ic-mic')).toBeHidden();
  await reply('The upload fix is in, and all the tests pass.\n\nShall I merge it?');
  await shot(info, 'off');

  await page.locator('#btn-voice').click();
  await expect(menu.locator('button')).toHaveText(['Conversation mode', 'Speak messages aloud']);
  const box = await menu.boundingBox();
  const btn = await page.locator('#btn-voice').boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(btn.y);
  await shot(info, 'menu');

  await page.locator('#btn-voice').click();
  await expect(menu).toHaveCount(0);
  await page.locator('#btn-voice').click();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.locator('#btn-voice').click();
  await page.mouse.click(400, 300);
  await expect(menu).toHaveCount(0);
  expect(await mode()).toBe('off');
  expect(await page.evaluate(() => window.mics)).toBe(0);
});

test('Conversation mode is voice mode, and a tap stops it', async ({}, info) => {
  await page.locator('#btn-voice').click();
  await page.getByRole('button', { name: 'Conversation mode' }).click();
  await expect(page.locator('#btn-voice .ic-mic')).toBeVisible();
  await expect(page.locator('#btn-voice')).toHaveClass(/active/);
  expect(await page.evaluate(() => window.mics)).toBe(1);
  await shot(info, 'conversation');

  // A typed-style reply is not read here, as before; a spoken one is.
  await reply('Only on screen');
  await receive({ type: 'verbalReply', text: 'Out loud', ts: Date.now(), quick_replies: ['OK'] });
  await page.waitForTimeout(300);
  expect((await said()).filter((t) => t !== 'Ready')).toEqual(['Out loud Let me know.']);

  await page.locator('#btn-voice').click(); // quiet, still on
  expect(await mode()).toBe('conversation');
  await page.locator('#btn-voice').click();
  expect(await mode()).toBe('off');
  await expect(page.locator('#btn-voice')).not.toHaveClass(/active/);
});

test('Speak messages aloud reads replies with the mic off', async ({}, info) => {
  await speakAloud();
  await expect(page.locator('#btn-voice .ic-speaker')).toBeVisible();
  // iOS only lets a page speak later if it first spoke inside a tap.
  expect(await page.evaluate(() => window.hello)).toEqual([{ text: 'Speaking messages aloud', inTap: true }]);

  await receive({ type: 'agentMessage', text: 'Still working', ts: Date.now() });
  await reply('First reply');
  await reply('Second reply');
  await page.waitForTimeout(300);
  expect(await said()).toEqual(['First reply.']);
  await expect(page.locator('#btn-voice')).toHaveClass(/speaking/);
  await shot(info, 'aloud');
  await page.evaluate(() => window.endSpeech());
  await page.waitForTimeout(300);
  expect(await said()).toEqual(['First reply.', 'Second reply.']);

  await page.locator('#btn-voice').click();
  await reply('Not read');
  await page.waitForTimeout(300);
  expect(await mode()).toBe('off');
  expect((await said()).length).toBe(2);
  expect(await page.evaluate(() => window.mics)).toBe(0);
});

for (const [how, act] of /** @type {[string, () => Promise<void>][]} */ ([
  ['typing', () => page.locator('#chat-input').pressSequentially('h')],
  ['tapping', () => page.locator('#messages .bubble.agent').last().click()],
])) {
  test(`${how} stops the speech, not the agent or the mode`, async () => {
    await speakAloud();
    // Long enough for several chunks: none may follow the stop.
    await reply('This is a sentence that takes a while to read. '.repeat(12));
    await reply('Waiting behind it');
    await page.waitForTimeout(300);
    expect((await said()).length).toBe(1);
    await act();
    await page.waitForTimeout(400);
    expect((await said()).length).toBe(1);
    expect(await mode()).toBe('aloud');
    const sent = await page.evaluate(() => window.sent);
    expect(sent.filter((s) => /interrupt|"stop|"message"/i.test(s))).toEqual([]);

    await reply('The next one');
    await page.waitForTimeout(300);
    expect((await said()).pop()).toBe('The next one.');
  });
}

test('after a reconnect only the last missed reply is read', async () => {
  await speakAloud();
  await receive({ type: 'connected' });
  await reply('Missed one');
  await reply('Missed two');
  await receive({ type: 'historyEnd' });
  await page.waitForTimeout(300);
  expect(await said()).toEqual(['Missed two.']);
});

test('only the main text is spoken', async () => {
  const spoken = (md) => page.evaluate((t) => window.spokenText(t), md);
  expect(await spoken('## Done\n\nRun `make test` now.\n\n```sh\nrm -rf build\n```\n\n| a | b |\n|---|---|\n| one | two |\n\nThat is all'))
    .toBe('Done. Run make test now. That is all.');
  expect(await spoken('1. Open it\n2. **Tap** Send')).toBe('1. Open it. 2. Tap Send.');
  expect(await spoken('See [the bug report](https://example.com/x?y=1) or https://example.com/z today')).toBe('See the bug report or today.');
  expect(await spoken('I changed /repos/app/client-dist/app.js and docs/a/plan.md, and/or more')).toBe('I changed app.js and plan.md, and/or more.');
  expect(await spoken('Session 4706700e-f7f7-419b-b109-e18b3e7be1d6 ended')).toBe('Session uuid 4 7 0 6 ended.');
  expect(await spoken('The uuid 4706700E-f7f7-419b-b109-e18b3e7be1d6 ended')).toBe('The uuid 4 7 0 6 ended.');
  expect(await spoken('```\nonly code\n```')).toBe('');
});
