// @ts-check
// Conversation mode does not rush: a spoken message waits for 10 quiet seconds,
// more words are added to it, and "hold on" waits for "send it".
//
// Recognition is faked, so what a real phone's recognition does in a long
// silence is not proven here. What is pinned: when it stops by itself, no words
// are lost and nothing is sent early.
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-unhurried-'));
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

function fakes() {
  const w = /** @type {any} */ (window);
  w.said = []; w.sent = []; w.starts = 0; w.broken = false;
  let speaking = null;
  const synth = {
    speaking: false, pending: false, onvoiceschanged: null,
    getVoices: () => [{ name: 'Test', lang: 'en-US' }],
    resume() {},
    speak(u) {
      speaking = u; synth.speaking = true; w.said.push(u.text);
      if (u.text === 'Ready') setTimeout(() => w.endSpeech(), 0);
    },
    cancel() { speaking = null; synth.speaking = false; },
  };
  w.endSpeech = () => { const u = speaking; synth.cancel(); if (u) u.onend({}); };
  Object.defineProperty(w, 'speechSynthesis', { value: synth });
  w.SpeechSynthesisUtterance = function (text) { this.text = text; };
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: () => Promise.resolve({ getTracks: () => [] }) },
  });

  // As a browser does it: results grow per instance, and events are late.
  w.webkitSpeechRecognition = function () {
    const rec = this;
    rec.results = [];
    let over = false;
    rec.end = (error) => {
      if (over) return;
      over = true;
      if (error) rec.onerror({ error });
      rec.onend();
    };
    rec.start = () => {
      w.starts++;
      setTimeout(() => {
        if (over) return;
        if (w.broken) { rec.end('audio-capture'); return; }
        w.mic = rec;
        rec.onstart();
      }, 20);
    };
    rec.abort = () => { if (w.mic === rec) w.mic = null; setTimeout(() => rec.end('aborted'), 20); };
  };
  /** Say words: a guess first, then the final result unless `guess`. */
  w.say = (text, guess) => {
    const rec = w.mic;
    const at = rec.results.length && !rec.results[rec.results.length - 1].isFinal ? rec.results.length - 1 : rec.results.length;
    rec.results[at] = Object.assign([{ transcript: text }], { isFinal: false });
    rec.onresult({ results: rec.results });
    if (guess) return;
    rec.results[at] = Object.assign([{ transcript: text }], { isFinal: true });
    rec.onresult({ results: rec.results });
  };
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d) {
    const m = JSON.parse(String(d));
    if (m.type === 'message') w.sent.push(m.text);
    return send.call(this, d);
  };
}

let server, browser, context, page;

test.beforeEach(async () => {
  server = await startServer();
  browser = await chromium.connectOverCDP(CDP_ENDPOINT);
  context = await browser.newContext({ viewport: { width: 390, height: 700 } });
  await context.addInitScript(fakes);
  page = await context.newPage();
  await gotoRetry(page, server.url);
  await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
  await page.waitForTimeout(500);
  await page.locator('#btn-voice').click();
  await page.getByRole('button', { name: 'Conversation mode' }).click();
  await listening();
  await page.evaluate(() => {
    window.cues = [];
    const play = window.playNotes;
    window.playNotes = (notes, volume) => { window.cues.push(notes[0][0]); play(notes, volume); };
  });
});
test.afterEach(async () => {
  if (context) await closeContext(context);
  if (server) server.stop();
});

const listening = () => expect.poll(() => page.evaluate(() => !!window.mic)).toBe(true);
const say = (text, guess) => page.evaluate(([t, g]) => window.say(t, g), [text, guess]);
const quiet = (ms) => page.waitForTimeout(ms);
const sent = () => page.evaluate(() => window.sent.map((s) => s.replace('🎤 ', '')));
const cues = () => page.evaluate(() => window.cues);
const strip = () => page.locator('#spoken-strip');
const pending = () => page.locator('#spoken-strip .spoken-text');
const status = () => page.locator('#spoken-strip .spoken-status');
const receive = (ev) => page.evaluate((e) => window.activeWs.onmessage({ data: JSON.stringify(e) }), ev);
const WARN = 587, HELD = 660;

test('a message waits 10 quiet seconds, with a sound after 3', async ({}, info) => {
  await say('Fix the login page');
  await expect(pending()).toHaveText('Fix the login page');
  await quiet(2500);
  expect(await cues()).toEqual([]);
  await quiet(1500);
  expect(await cues()).toEqual([WARN]);
  await expect(status()).toContainText('Sending in');
  await info.attach('sending', { body: await page.screenshot({ path: info.outputPath('sending.png') }), contentType: 'image/png' });
  await quiet(5000);
  expect(await sent()).toEqual([]);
  await expect.poll(sent, { timeout: 4000 }).toEqual(['Fix the login page']);
  await expect(strip()).toHaveCount(0);

  // The mic is back by itself, and the next message starts empty.
  await listening();
  await say('Then the logout page');
  await expect(pending()).toHaveText('Then the logout page');
});

test('any speech starts the wait again, and its words are added, without the um', async () => {
  await say('Fix the login page');
  await quiet(4000); // after the sound
  await say('um');
  await quiet(4000);
  expect(await sent()).toEqual([]);
  await say('and the logout page', true);
  await quiet(3000);
  // The final result with a capital is not speech.
  await say('And the logout page');
  expect(await sent()).toEqual([]);
  await expect.poll(sent, { timeout: 9000 }).toEqual(['Fix the login page And the logout page']);
  expect(await cues()).toEqual([WARN, WARN, WARN]);
});

test('a sound that is no word starts the wait again, but our own sound does not', async () => {
  await say('Fix the login page');
  await quiet(2000);
  await page.evaluate(() => window.mic.onspeechstart());
  await quiet(3700);
  expect(await sent()).toEqual([]);
  expect(await cues()).toEqual([WARN]);
  await page.evaluate(() => { window.spokenDeafUntil = Date.now() + 500; window.mic.onspeechstart(); });
  // Started over, it would take 10 seconds more.
  await expect.poll(sent, { timeout: 8000 }).toEqual(['Fix the login page']);
});

test('"hold on" waits for "send it", and neither is in the message', async ({}, info) => {
  await say('Fix the login page');
  await quiet(1500);
  await say('Hold on.');
  await expect(status()).toContainText('On hold');
  expect(await cues()).toEqual([HELD]);
  await quiet(11000);
  await info.attach('held', { body: await page.screenshot({ path: info.outputPath('held.png') }), contentType: 'image/png' });
  await say('and write the email and send it to Ann');
  await quiet(11000);
  expect(await sent()).toEqual([]);
  await say('Send it.');
  await expect.poll(sent, { timeout: 2500 }).toEqual(['Fix the login page and write the email and send it to Ann']);
  await expect(strip()).toHaveCount(0);
});

test('commands inside an ordinary sentence are words', async () => {
  await say('Tell them to hold on');
  await quiet(1500);
  await expect(status()).not.toContainText('On hold');
  await say('then write the email and send it');
  await quiet(2000);
  expect(await sent()).toEqual([]);
  await expect.poll(sent, { timeout: 10000 }).toEqual(['Tell them to hold on then write the email and send it']);
});

test('"hold on" right after the words, with no pause, is a hold', async () => {
  await say('Fix page 5 um hold on a second');
  await expect(status()).toContainText('On hold');
  await expect(pending()).toHaveText('Fix page 5');
  await quiet(1500);
  await say('okay send it');
  await expect.poll(sent, { timeout: 2500 }).toEqual(['Fix page 5']);
});

test('"wait" after a pause holds too, and in a sentence is a word', async () => {
  await say('Do not make them wait');
  await quiet(1500);
  await expect(status()).not.toContainText('On hold');
  await say('Wait.');
  await expect(status()).toContainText('On hold');
  await expect(pending()).toHaveText('Do not make them wait');
  await quiet(11000);
  expect(await sent()).toEqual([]);
  await say('send it');
  await expect.poll(sent, { timeout: 2500 }).toEqual(['Do not make them wait']);
  // Before any words too, and then it does not interrupt the agent.
  await listening();
  await say('wait a minute');
  await expect(status()).toContainText('On hold');
  expect((await sent()).length).toBe(1);
});

test('"send it" sends without the wait, and alone it is an answer', async () => {
  await say('Fix the login page');
  await quiet(1500);
  await say('send it');
  await expect.poll(sent, { timeout: 2500 }).toEqual(['Fix the login page']);
  await listening();
  await say('Send it');
  await expect.poll(sent, { timeout: 12000 }).toEqual(['Fix the login page', 'Send it']);
});

test('recognition that keeps stopping loses nothing and sends nothing early', async () => {
  await say('Fix the login page');
  await quiet(1500);
  await say('hold on');
  await expect(status()).toContainText('On hold');
  // More times than the retry limit, in silence, as iOS may do it.
  for (let i = 0; i < 7; i++) {
    await listening();
    await page.evaluate((error) => { const m = window.mic; window.mic = null; m.end(error); }, i % 2 ? 'no-speech' : undefined);
  }
  await listening();
  await say('and the lo', true); // cut off before a final result
  await page.evaluate(() => {
    const old = window.mic; window.mic = null; old.end();
    // A late result of the old instance must not count twice.
    old.onresult({ results: [Object.assign([{ transcript: 'and the logout' }], { isFinal: true })] });
  });
  await listening();
  await say('page');
  await expect(pending()).toHaveText('Fix the login page and the lo page');
  expect(await sent()).toEqual([]);
  await expect(page.locator('#btn-voice')).toHaveAttribute('data-mode', 'conversation');
  await quiet(1500);
  await say('send it');
  await expect.poll(sent, { timeout: 2500 }).toEqual(['Fix the login page and the lo page']);
});

test('time without a mic is not quiet, and a dead mic leaves the words in the box', async () => {
  test.setTimeout(90000);
  await say('Fix the login page');
  await page.evaluate(() => { window.broken = true; const m = window.mic; window.mic = null; m.end('audio-capture'); });
  await quiet(11000);
  expect(await sent()).toEqual([]);
  await expect(pending()).toHaveText('Fix the login page');
  await expect(page.locator('#btn-voice')).toHaveAttribute('data-mode', 'off', { timeout: 30000 });
  await expect(page.locator('#chat-input')).toHaveValue('Fix the login page');
  await expect(strip()).toHaveCount(0);
  expect(await sent()).toEqual([]);
});

test('"stop stop stop" ends the mode and sends nothing; "stop" goes at once', async () => {
  await say('stop');
  await expect.poll(sent, { timeout: 2500 }).toEqual(['stop']);
  await listening();
  await say('Fix the login page');
  await say('stop stop stop');
  await expect(page.locator('#btn-voice')).toHaveAttribute('data-mode', 'off');
  await expect(page.locator('#chat-input')).toHaveValue('Fix the login page');
  await quiet(10500);
  expect(await sent()).toEqual(['stop']);
});

test('the agent does not talk over a waiting message, and the mic is off while it talks', async () => {
  await page.evaluate(() => { window.said = []; });
  await say('Fix the login page');
  await receive({ type: 'verbalReply', text: 'Tests pass', ts: Date.now() });
  await quiet(1500);
  expect(await page.evaluate(() => window.said)).toEqual([]);
  await say('send it');
  await expect.poll(sent, { timeout: 2500 }).toEqual(['Fix the login page']);
  await expect.poll(() => page.evaluate(() => window.said)).toEqual(['Tests pass Be right back.']);
  await quiet(800);
  expect(await page.evaluate(() => window.mic)).toBeNull();
  await page.evaluate(() => window.endSpeech());
  await listening();
});

test('a phone that repeats its results does not double the words', async () => {
  const joined = (parts) => page.evaluate((p) => window.joinResults(p.map((t) => [{ transcript: t }])).join(' '), parts);
  expect(await joined(['fix the login', 'Fix the login page'])).toBe('Fix the login page');
  expect(await joined(['fix the login page', ' fix the login page'])).toBe('fix the login page');
  expect(await joined(['one', 'fix the login', 'fix the login page'])).toBe('one fix the login page');
  expect(await joined(['no', ' no', ' try again'])).toBe('no no try again');
});

test('a missed message is not read over a spoken one, nor heard by the mic', async () => {
  const missed = (text) => receive({ type: 'agentMessage', text, ts: Date.now(), quick_replies: ['OK'] });
  const said = () => page.evaluate(() => window.said);
  await page.locator('#btn-voice').click();
  await page.getByRole('button', { name: 'Stop conversation mode' }).click();
  await page.locator('#btn-voice').click();
  await page.getByRole('button', { name: 'Speak messages aloud' }).click();
  await page.evaluate(() => {
    window.endSpeech();
    window.said = [];
    window.writeSettingCookie('agent-chat-aloud-page', 'another-page');
  });
  await missed('Missed before talking');

  // Back, and straight into Conversation mode, before the reading has begun.
  expect(await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    const waiting = !!window.aloudUnreadTimer && !!window.aloudUnread;
    document.getElementById('btn-voice').click();
    document.querySelector('#voice-menu [data-action="conversation"]').click();
    return waiting;
  })).toBe(true);
  await listening();
  await say('fix the login page');

  // One more comes while the user is away in the middle of the message.
  await page.evaluate(() => window.writeSettingCookie('agent-chat-aloud-page', 'another-page'));
  await missed('Missed while talking');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await quiet(1600);
  expect((await said()).filter((t) => t !== 'Ready')).toEqual([]);
  await expect(pending()).toHaveText('fix the login page');
  expect(await page.evaluate(() => !!window.mic)).toBe(true);

  await say('send it');
  await expect.poll(sent).toEqual(['fix the login page']);
  await quiet(1600);
  expect((await said()).filter((t) => t !== 'Ready')).toEqual([]);
});
