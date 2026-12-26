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
    getVoices: () => [{ name: 'Test', lang: 'en-US' }, { name: 'Other', lang: 'en-GB' }],
    resume() {},
    speak(u) {
      current = u; synth.speaking = true;
      w.said.push({ text: u.text, rate: u.rate, inTap: !!(w.event && w.event.isTrusted && w.event.type === 'click') });
      setTimeout(() => u.onstart && u.onstart({}), 0);
    },
    // As Safari does it: a cancelled utterance reports a normal end.
    cancel() { const u = current; current = null; synth.speaking = false; if (u) setTimeout(() => u.onend && u.onend({}), 0); },
  };
  w.endSpeech = () => synth.cancel();
  w.failSpeech = () => { const u = current; current = null; synth.speaking = false; u.onerror({ error: 'synthesis-failed' }); };
  // As Chrome does it: a cancelled utterance reports an error.
  w.cancelLikeChrome = () => {
    synth.cancel = () => { const u = current; current = null; synth.speaking = false; if (u) setTimeout(() => u.onerror && u.onerror({ error: 'interrupted' }), 0); };
  };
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

test('Conversation mode is voice mode, and its row stops it', async ({}, info) => {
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

  await page.evaluate(() => document.getElementById('btn-voice').click()); // quiet, still on
  expect(await mode()).toBe('conversation');
  // Stopped at once, before the mic's delayed restart: it must stay off.
  await page.evaluate(() => {
    document.getElementById('btn-voice').click();
    document.querySelector('#voice-menu [data-action="conversation"]').click();
  });
  await page.waitForTimeout(400);
  expect(await mode()).toBe('off');
  await expect(page.locator('#btn-voice')).not.toHaveClass(/active/);
});

test('Speak messages aloud reads replies with the mic off', async ({}, info) => {
  await speakAloud();
  await expect(page.locator('#btn-voice .ic-speaker')).toBeVisible();
  // iOS only lets a page speak later if it first spoke inside a tap.
  expect(await page.evaluate(() => window.hello)).toMatchObject([{ text: 'Speaking messages aloud', inTap: true }]);

  await receive({ type: 'agentMessage', text: 'A notice from the server', ts: Date.now() });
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
  await page.getByRole('button', { name: 'Stop speaking messages' }).click();
  await reply('Not read');
  await page.waitForTimeout(300);
  expect(await mode()).toBe('off');
  expect((await said()).length).toBe(2);
  expect(await page.evaluate(() => window.mics)).toBe(0);
});

test('messages from others are read with their name, your own are not', async () => {
  // Who "you" are comes from the profile, as swe-swe hands it over.
  await page.evaluate(() => localStorage.setItem('agent-chat-profile', JSON.stringify({ id: 'b1', name: 'Ben' })));
  await page.reload();
  await expect(page.locator('#chat-input')).toBeEnabled();
  await page.waitForTimeout(500);
  await speakAloud();
  const user = (id, text, extra) => receive({ type: 'userMessage', id, text, ts: Date.now(), ...extra });
  await user('u1', 'The build is ready', { from: 'Ann', from_id: 'a1' });
  await user('u2', 'Tests pass', { sender: 'session', session_name: 'Fix login', from_session: 'x/y' });
  await user('u3', 'My own words', { from: 'Ben', from_id: 'b1' });
  await reply('Noted');
  const all = ['Ann says: The build is ready.', 'Fix login says: Tests pass.', 'Noted.'];
  for (let i = 1; i <= all.length; i++) {
    await page.waitForTimeout(300);
    expect(await said()).toEqual(all.slice(0, i));
    await page.evaluate(() => window.endSpeech());
  }
});

test('voice and speed are in the menu, also while speaking, and every session remembers them', async ({}, info) => {
  await page.locator('#btn-voice').click();
  await expect(page.locator('#voice-menu #voice-select')).toBeVisible();
  await expect(page.locator('#rate-select')).toHaveValue('1');
  await expect(page.locator('#rate-select option')).toHaveText(['0.75x', '1x', '1.12x', '1.25x', '1.5x', '2x']);
  await page.locator('#rate-select').selectOption('1.5');
  await expect(page.locator('#voice-menu')).toBeVisible();
  expect(await page.evaluate(() => window.said.pop())).toMatchObject({ text: 'This is the new speed', rate: 1.5 });
  await page.locator('#btn-voice').click();

  await speakAloud();
  expect(await page.evaluate(() => window.hello[0])).toMatchObject({ text: 'Speaking messages aloud', rate: 1.5 });
  await reply('A reply to hear');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.said[0].rate)).toBe(1.5);
  // Opening the menu and changing the speed leave the speech running.
  await page.locator('#btn-voice').click();
  await page.locator('#rate-select').selectOption('2');
  await expect(page.locator('#btn-voice')).toHaveClass(/speaking/);
  expect(await said()).toEqual(['A reply to hear.']);
  expect(await mode()).toBe('aloud');
  await shot(info, 'menu-while-speaking');
  await page.evaluate(() => window.endSpeech());
  await reply('Faster');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.said.pop().rate)).toBe(2);

  await page.locator('#voice-select').selectOption({ label: 'Other (en-GB)' });

  // Another session is another port, which shares cookies but not localStorage.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator('#btn-voice').click();
  await expect(page.locator('#rate-select')).toHaveValue('2');
  await expect(page.locator('#voice-select option:checked')).toHaveText('Other (en-GB)');
});

test('behind the tunnel, where each session has its own hostname, settings are shared', async () => {
  const at = (port) => server.url.replace('localhost', `${port}.box.localhost`);
  // A choice an older version saved for one hostname only.
  await gotoRetry(page, at(4001));
  await page.evaluate(() => { document.cookie = 'agent-chat-speech-rate=0.75; path=/; max-age=9999'; });

  await gotoRetry(page, at(4002));
  await page.locator('#btn-voice').click();
  await page.locator('#rate-select').selectOption('1.12');
  await page.locator('#voice-select').selectOption({ label: 'Other (en-GB)' });

  for (const port of [4003, 4001]) {
    await gotoRetry(page, at(port));
    await page.locator('#btn-voice').click();
    await expect(page.locator('#rate-select')).toHaveValue('1.12');
    await expect(page.locator('#voice-select option:checked')).toHaveText('Other (en-GB)');
  }

  // Changing it on the hostname that had its own reaches the others.
  await page.locator('#rate-select').selectOption('1.5');
  await gotoRetry(page, at(4002));
  await page.locator('#btn-voice').click();
  await expect(page.locator('#rate-select')).toHaveValue('1.5');

  // The homepage's chat has no port in its hostname. It shares both ways.
  await gotoRetry(page, server.url.replace('localhost', 'box.localhost'));
  await page.locator('#btn-voice').click();
  await expect(page.locator('#rate-select')).toHaveValue('1.5');
  await page.locator('#rate-select').selectOption('2');
  await gotoRetry(page, at(4003));
  await page.locator('#btn-voice').click();
  await expect(page.locator('#rate-select')).toHaveValue('2');
});

test('every way swe-swe is reached maps to one place for the settings', async () => {
  const domains = {
    'localhost': '', '127.0.0.1': '', '192.168.1.5': '', '[::1]': '', 'mybox': '', '24003.localhost': '24003.localhost',
    'mybox.tail-scale.ts.net': 'mybox.tail-scale.ts.net',
    'box.tunnel.example.com': 'box.tunnel.example.com', '24003.box.tunnel.example.com': 'box.tunnel.example.com',
    'example.com': 'example.com', '1977.example.com': 'example.com',
    '127.0.0.1.sslip.io': '127.0.0.1.sslip.io', '24003.127.0.0.1.sslip.io': '127.0.0.1.sslip.io',
  };
  const got = await page.evaluate((hosts) => hosts.map((h) => [h, window.settingsCookieDomain(h)]), Object.keys(domains));
  expect(Object.fromEntries(got)).toEqual(domains);
});

test('speaking is one setting for every session, and the one looked at last speaks', async ({}, info) => {
  const at = (port) => server.url.replace('localhost', `${port}.box.localhost`);
  const on = (p) => ({
    mode: () => p.locator('#btn-voice').getAttribute('data-mode'),
    said: () => p.evaluate(() => window.said.map((s) => s.text).filter((t) => t.trim())),
    reply: (text) => p.evaluate((e) => window.activeWs.onmessage({ data: JSON.stringify(e) }),
      { type: 'agentMessage', text, ts: Date.now(), quick_replies: ['OK'] }),
    look: () => p.locator('#messages').click({ position: { x: 5, y: 5 } }),
  });
  await gotoRetry(page, at(4001));
  await expect(page.locator('#chat-input')).toBeEnabled();
  await page.waitForTimeout(500);
  await speakAloud();
  const a = on(page);

  // A new session has it on, says nothing by itself, and is silent until a tap.
  const second = await context.newPage();
  await gotoRetry(second, at(4002));
  await expect(second.locator('#chat-input')).toBeEnabled();
  await second.waitForTimeout(500);
  const b = on(second);
  expect(await b.mode()).toBe('aloud');
  await expect(second.locator('#btn-voice')).toHaveClass(/needs-tap/);
  await second.screenshot({ path: info.outputPath('needs-tap.png') });
  await b.reply('Before the tap');
  await second.waitForTimeout(300);
  expect(await second.evaluate(() => window.said)).toEqual([]);
  await b.look();
  await expect(second.locator('#btn-voice')).not.toHaveClass(/needs-tap/);
  // The browser is asked inside the tap, with nothing to hear.
  expect(await second.evaluate(() => window.said)).toMatchObject([{ text: ' ', inTap: true }]);
  await second.evaluate(() => window.endSpeech());
  // Then what came before the tap is read.
  await expect.poll(b.said).toEqual(['Before the tap.']);
  await second.evaluate(() => { window.endSpeech(); window.said = []; });

  // Both get a message: only the one looked at last speaks.
  await a.reply('From the first');
  await b.reply('From the second');
  await second.waitForTimeout(300);
  expect(await a.said()).toEqual([]);
  expect(await b.said()).toEqual(['From the second.']);

  // Going back to the first quiets the second, mid-message, and reads what
  // was missed there. The tap that brings the user back does not stop it.
  await a.look();
  await expect.poll(a.said).toEqual(['From the first.']);
  await expect(page.locator('#btn-voice')).toHaveClass(/speaking/);
  await page.evaluate(() => { window.endSpeech(); window.said = []; });
  await expect(second.locator('#btn-voice')).not.toHaveClass(/speaking/, { timeout: 5000 });
  await a.reply('First again');
  await b.reply('Not heard');
  await page.waitForTimeout(300);
  expect(await a.said()).toEqual(['First again.']);
  expect(await b.said()).toEqual(['From the second.']);

  // Off in the second is off in the first, which stops where it is.
  await second.locator('#btn-voice').click();
  await second.getByRole('button', { name: 'Stop speaking messages' }).click();
  await expect(page.locator('#btn-voice')).toHaveAttribute('data-mode', 'off', { timeout: 5000 });
  await expect(page.locator('#btn-voice')).not.toHaveClass(/speaking/);
  await a.look();
  await a.reply('Off now');
  await page.waitForTimeout(300);
  expect(await a.mode()).toBe('off');
  expect(await a.said()).toEqual(['First again.']);
  await gotoRetry(second, at(4003));
  await second.waitForTimeout(500);
  expect(await b.mode()).toBe('off');
});

test.describe('coming back to a chat', () => {
  // Another session's page takes over the speaking, as a look at it does.
  const leave = () => page.evaluate(() => window.writeSettingCookie('agent-chat-aloud-page', 'another-page'));
  const comeBack = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  const wait = () => page.waitForTimeout(1600);

  test('reads only the newest message missed there, once', async () => {
    await speakAloud();
    await leave();
    await reply('Old');
    await reply('Newest');
    await receive({ type: 'agentMessage', text: 'A notice from the server', ts: Date.now() });
    await wait();
    expect(await said()).toEqual([]);
    await comeBack();
    await wait();
    expect(await said()).toEqual(['Newest.']);
    await page.evaluate(() => window.endSpeech());
    await leave();
    await comeBack();
    await wait();
    expect(await said()).toEqual(['Newest.']);
  });

  test('a message heard before leaving is not read again, one still waiting is', async () => {
    await speakAloud();
    await reply('Being read');
    await page.waitForTimeout(300);
    await leave();
    await wait();
    await comeBack();
    await wait();
    expect(await said()).toEqual(['Being read.']);

    await reply('Read next');
    await reply('Waiting one');
    await reply('Waiting two');
    await page.waitForTimeout(300);
    await leave();
    await wait();
    await comeBack();
    await wait();
    expect(await said()).toEqual(['Being read.', 'Read next.', 'Waiting two.']);
  });

  test('a glance keeps it, typing drops it, and a tap stops it', async () => {
    await speakAloud();
    await leave();
    await reply('Kept');
    await comeBack();
    await leave();
    await wait();
    expect(await said()).toEqual([]);
    await comeBack();
    await wait();
    expect(await said()).toEqual(['Kept.']);
    await page.locator('#messages .bubble.agent').last().click();
    await expect(page.locator('#btn-voice')).not.toHaveClass(/speaking/);

    await leave();
    await reply('Dropped');
    await page.locator('#chat-input').pressSequentially('h');
    await wait();
    expect(await said()).toEqual(['Kept.']);
  });

  test('a message missed while disconnected waits too, and old history does not', async () => {
    await speakAloud();
    await leave();
    await receive({ type: 'connected' });
    await reply('Missed one');
    await reply('Missed two');
    await receive({ type: 'historyEnd' });
    await wait();
    expect(await said()).toEqual([]);
    await comeBack();
    await wait();
    expect(await said()).toEqual(['Missed two.']);

    // The first history of a page is what the chat was, not what was missed.
    await page.evaluate(() => { window.said = []; window.historyLoaded = false; });
    await receive({ type: 'connected' });
    await reply('From yesterday');
    await receive({ type: 'historyEnd' });
    await comeBack();
    await wait();
    expect(await said()).toEqual([]);
  });

  test('the same chat in two tabs: heard in one is not read in the other', async () => {
    await speakAloud();
    const second = await context.newPage();
    await gotoRetry(second, server.url);
    await expect(second.locator('#chat-input')).toBeEnabled();
    await second.waitForTimeout(500);
    const ev = { type: 'agentMessage', text: 'Heard once', ts: Date.now(), quick_replies: ['OK'] };
    await second.locator('#messages').click({ position: { x: 5, y: 5 } });
    await second.evaluate(() => { window.endSpeech(); window.said = []; });
    for (const p of [page, second]) await p.evaluate((e) => window.activeWs.onmessage({ data: JSON.stringify(e) }), ev);
    await second.waitForTimeout(300);
    expect(await second.evaluate(() => window.said.map((s) => s.text))).toEqual(['Heard once.']);
    await comeBack();
    await wait();
    expect(await said()).toEqual([]);
  });
});

test('Conversation mode is of one session, and leaves speaking on for the others', async () => {
  await speakAloud();
  await page.locator('#btn-voice').click();
  await page.getByRole('button', { name: 'Conversation mode' }).click();
  await expect(page.locator('#btn-voice')).toHaveAttribute('data-mode', 'conversation');
  await page.waitForTimeout(1300); // past the next look at the cookies
  expect(await mode()).toBe('conversation');

  const second = await context.newPage();
  await gotoRetry(second, server.url);
  await expect(second.locator('#btn-voice')).toHaveAttribute('data-mode', 'aloud');
  expect(await second.evaluate(() => window.mics)).toBe(0);

  // Done talking: this session follows the shared setting again.
  await page.locator('#btn-voice').click();
  await page.getByRole('button', { name: 'Stop conversation mode' }).click();
  expect(await mode()).toBe('aloud');
});

test('progress updates are read too, in order with the reply', async () => {
  await speakAloud();
  await receive({ type: 'agentMessage', text: 'Reading the code', ts: Date.now(), agent_tool_name: 'send_progress' });
  await receive({ type: 'verbalReply', text: 'Running the tests', ts: Date.now(), agent_tool_name: 'send_verbal_progress' });
  await reply('All done');
  const all = ['Reading the code.', 'Running the tests.', 'All done.'];
  for (let i = 1; i <= all.length; i++) {
    await page.waitForTimeout(300);
    expect(await said()).toEqual(all.slice(0, i));
    await page.evaluate(() => window.endSpeech());
  }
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

const NOTE = 'Could not finish reading this message aloud';

test('a failed part is read once more, then the rest', async () => {
  await speakAloud();
  await reply('A sentence of the long reply, to fill more than one part. '.repeat(6));
  await page.waitForTimeout(300);
  await page.evaluate(() => window.endSpeech());
  await page.waitForTimeout(100);
  expect((await said()).length).toBe(2);
  await page.evaluate(() => window.failSpeech());
  await page.waitForTimeout(500);
  const words = await said();
  expect(words.length).toBe(3);
  expect(words[2]).toBe(words[1]);
  await expect(page.locator('#messages')).not.toContainText(NOTE);
  await expect(page.locator('#btn-voice')).toHaveClass(/speaking/);
});

test('a part that fails twice is given up with one note, and the next message is read', async () => {
  await speakAloud();
  await reply('Broken');
  await reply('Waiting behind it');
  await page.waitForTimeout(300);
  await page.evaluate(() => window.failSpeech());
  await page.waitForTimeout(500);
  await page.evaluate(() => window.failSpeech());
  await page.waitForTimeout(500);
  expect(await said()).toEqual(['Broken.', 'Broken.', 'Waiting behind it.']);
  await expect(page.getByText(NOTE)).toHaveCount(1);
});

test('speech that freezes is tried again', async () => {
  await speakAloud();
  await reply('Frozen');
  await page.waitForTimeout(14000);
  expect(await said()).toEqual(['Frozen.']);
  await page.waitForTimeout(2500);
  expect(await said()).toEqual(['Frozen.', 'Frozen.']);
});

test('a lost end event is not a freeze: nothing is read twice', async () => {
  await speakAloud();
  await reply('Read once');
  await reply('Then this');
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.speechSynthesis.speaking = false; }); // silent, and no event
  await page.waitForTimeout(15500);
  expect(await said()).toEqual(['Read once.', 'Then this.']);
  await expect(page.locator('#messages')).not.toContainText(NOTE);
});

test('where the browser reports words, the second try goes on from the last one', async () => {
  await speakAloud();
  await reply('One two three four');
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.speakingNow.onboundary({ charIndex: 4 }); window.speakingNow.onboundary({ charIndex: 8 }); window.failSpeech(); });
  await page.waitForTimeout(500);
  expect(await said()).toEqual(['One two three four.', 'three four.']);
});

for (const touch of [true, false]) {
  test(`speaking keeps the screen on: ${touch ? 'phones and tablets' : 'not on a desktop'}`, async () => {
    await page.evaluate((coarse) => {
      const w = /** @type {any} */ (window);
      w.locks = []; w.refuse = false;
      Object.defineProperty(navigator, 'wakeLock', { value: { request: () => {
        w.asked = (w.asked || 0) + 1;
        if (w.refuse) return Promise.reject(new Error('NotAllowedError'));
        const lock = new EventTarget();
        /** @type {any} */ (lock).release = () => { w.locks = w.locks.filter((l) => l !== lock); lock.dispatchEvent(new Event('release')); return Promise.resolve(); };
        w.locks.push(lock);
        return Promise.resolve(lock);
      } } });
      const mm = w.matchMedia.bind(w);
      w.matchMedia = (q) => (q === '(pointer: coarse)' ? { matches: coarse } : mm(q));
    }, touch);
    const held = () => page.evaluate(() => window.locks.length);
    await page.waitForTimeout(1200);
    expect(await held()).toBe(0);
    await speakAloud();
    await page.waitForTimeout(1200);
    expect(await held()).toBe(touch ? 1 : 0);
    if (!touch) { expect(await page.evaluate(() => window.asked)).toBeUndefined(); return; }

    // Half an hour without anything lets the screen sleep; a message holds it.
    await page.evaluate(() => { window.screenUsedAt -= 31 * 60 * 1000; });
    await expect.poll(held).toBe(0);
    await reply('Back again');
    await expect.poll(held).toBe(1);

    await page.locator('#btn-voice').click();
    await page.getByRole('button', { name: 'Stop speaking messages' }).click();
    await expect.poll(held).toBe(0);

    // Refused (an older swe-swe, low battery): asked once, not every second.
    await page.evaluate(() => { window.refuse = true; window.asked = 0; });
    await speakAloud();
    await page.waitForTimeout(2500);
    expect(await page.evaluate(() => window.asked)).toBe(1);
    expect(await mode()).toBe('aloud');
  });
}

test('stopping the speech is not a failure', async () => {
  await page.evaluate(() => window.cancelLikeChrome());
  await speakAloud();
  await reply('Stopped by a tap');
  await page.waitForTimeout(300);
  await page.locator('#messages .bubble.agent').last().click();
  await page.waitForTimeout(600);
  expect(await said()).toEqual(['Stopped by a tap.']);
  await expect(page.locator('#messages')).not.toContainText(NOTE);
});

test('stopping Conversation mode while it speaks is not a failure, and keeps the quick replies', async () => {
  await page.evaluate(() => window.cancelLikeChrome());
  await page.locator('#btn-voice').click();
  await page.getByRole('button', { name: 'Conversation mode' }).click();
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.ttsUnlocked = true; window.said = []; });
  await receive({ type: 'verbalReply', text: 'Which one', ts: Date.now(), quick_replies: ['This one'] });
  await page.waitForTimeout(300);
  expect((await said()).length).toBe(1);
  await page.evaluate(() => window.disableVoiceMode());
  await page.waitForTimeout(600);
  expect((await said()).length).toBe(1);
  expect(await mode()).toBe('off');
  await expect(page.locator('#messages')).not.toContainText(NOTE);
  await expect(page.locator('#quick-replies .chip').first()).toHaveText('This one');
});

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
