// @ts-check
// Paste-to-upload behavior.
//
// Intended behavior (see the 'paste' handler in client-dist/app.js):
//   - Pasting a file/image with NO meaningful text (e.g. a screenshot) stages
//     it for upload, same as drag-drop, and suppresses the default text paste.
//   - Pasting when real text is present (rich text / spreadsheet ranges carry
//     text/plain alongside an image/png snapshot) pastes as text and IGNORES
//     the image — no file is staged.
//
// Observable for "staged": renderStaging() inserts a .file-chip into
// #file-staging synchronously, before the upload round-trip completes.
// Observable for "not staged": #file-staging stays empty.
const { test, expect } = require('@playwright/test');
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
const SETTLE_MS = 800;

/** Start agent-chat in a temp dir on a random port. Caller kills proc. */
function startServer(extraFlags = []) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-e2e-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = serverPort();
    const proc = spawn(bin, ['-no-stdio-mcp', ...extraFlags], {
      cwd: dir, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'],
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

async function openPage() {
  const browser = await chromium.connectOverCDP(CDP_ENDPOINT, {
    ...(SLOW_MO > 0 && { slowMo: SLOW_MO }),
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  return { context, page };
}

/** Wait until every chip's upload has finished (Rename is offered only then). */
async function uploaded(page) {
  await expect(page.locator('#file-staging .file-chip')).not.toHaveCount(0);
  await expect(page.locator('#file-staging .file-chip.uploading')).toHaveCount(0, { timeout: 5000 });
}

/** Delete takes two taps, far enough apart not to be one double-tap. */
async function confirmDelete(page) {
  const del = page.locator('#chip-menu .chip-menu-delete');
  await del.click();
  await expect(del).toHaveText('Tap again to delete');
  await page.waitForTimeout(700);
  await del.click();
}

/** Navigate, wait for WebSocket-enabled textarea, focus it, clear it. */
async function ready(page, url) {
  await gotoRetry(page, url);
  const textarea = page.locator('#chat-input');
  await expect(textarea).toBeEnabled({ timeout: 5000 });
  await textarea.click();
  await page.waitForTimeout(SETTLE_MS);
  await textarea.fill('');
  return textarea;
}

/**
 * Dispatch a synthetic paste on #chat-input carrying a fake PNG file, and
 * optionally a text/plain payload. Returns whether the event's default was
 * prevented (i.e. the handler intercepted it as an upload).
 */
async function pastePng(page, text) {
  return page.evaluate((textPayload) => {
    const el = document.getElementById('chat-input');
    const dt = new DataTransfer();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // "\x89PNG"
    dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
    if (textPayload) dt.setData('text/plain', textPayload);
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt, bubbles: true, cancelable: true,
    });
    el.dispatchEvent(evt);
    return evt.defaultPrevented;
  }, text || null);
}

/**
 * Dispatch a synthetic plain-text paste (no file) on #chat-input. Returns
 * whether the handler intercepted it (staged it as an attachment).
 */
async function pasteText(page, text) {
  return page.evaluate((textPayload) => {
    const el = document.getElementById('chat-input');
    const dt = new DataTransfer();
    dt.setData('text/plain', textPayload);
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt, bubbles: true, cancelable: true,
    });
    el.dispatchEvent(evt);
    return evt.defaultPrevented;
  }, text);
}

/**
 * Dispatch a paste that carries no file and no text — the shape iOS produces
 * when "Share > Copy" hands over a file the page cannot read. `types` seeds
 * extra clipboard entries (e.g. a file URL) so the handler can name the chip.
 */
async function pasteNothing(page, entries) {
  return page.evaluate((seed) => {
    const el = document.getElementById('chat-input');
    const dt = new DataTransfer();
    for (const [type, value] of seed) dt.setData(type, value);
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt, bubbles: true, cancelable: true,
    });
    el.dispatchEvent(evt);
    return evt.defaultPrevented;
  }, entries || []);
}

/**
 * Dispatch a paste on the document with focus deliberately outside the
 * composer — the everyday case of clicking a transcript bubble and then
 * hitting Cmd/Ctrl+V. The handler is bound to `document`, so this must be
 * handled exactly as a paste made with the composer focused.
 */
async function pasteWhileUnfocused(page, entries, withFile) {
  return page.evaluate(({ seed, file }) => {
    document.getElementById('chat-input').blur();
    const dt = new DataTransfer();
    if (file) {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // "\x89PNG"
      dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
    }
    for (const [type, value] of seed) dt.setData(type, value);
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt, bubbles: true, cancelable: true,
    });
    document.body.dispatchEvent(evt);
    return evt.defaultPrevented;
  }, { seed: entries || [], file: !!withFile });
}

/**
 * Paste into a different text field on the page. The composer must keep its
 * hands off, or the style-name box (and any future input) loses its own paste.
 */
async function pasteIntoOtherInput(page, text) {
  return page.evaluate((payload) => {
    const probe = document.createElement('input');
    probe.type = 'text';
    document.body.appendChild(probe);
    probe.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', payload);
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt, bubbles: true, cancelable: true,
    });
    probe.dispatchEvent(evt);
    const prevented = evt.defaultPrevented;
    probe.remove();
    return prevented;
  }, text);
}

/**
 * Dispatch a synthetic drop on the drop zone (document.body). `files` is a
 * list of [name, type, bytes] triples — bytes 0 makes a zero-byte file.
 * `entries` seeds text flavours the OS would attach alongside.
 */
async function dropOnPage(page, files, entries) {
  return page.evaluate(({ specs, seed }) => {
    const dt = new DataTransfer();
    for (const [name, type, size] of specs) {
      dt.items.add(new File([new Uint8Array(size)], name, { type }));
    }
    for (const [type, value] of seed) dt.setData(type, value);
    const evt = new DragEvent('drop', {
      dataTransfer: dt, bubbles: true, cancelable: true,
    });
    document.body.dispatchEvent(evt);
    return evt.defaultPrevented;
  }, { specs: files || [], seed: entries || [] });
}

/** Paste a file of an exact byte length (0 = the empty-file case). */
async function pasteSizedFile(page, name, type, size) {
  return page.evaluate(({ n, t, sz }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(sz)], n, { type: t }));
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt, bubbles: true, cancelable: true,
    });
    document.getElementById('chat-input').dispatchEvent(evt);
    return evt.defaultPrevented;
  }, { n: name, t: type, sz: size });
}

/**
 * A plain-text paste the way a real browser finishes it: when the handler
 * leaves the default alone, insert the text at the caret ourselves (a
 * synthetic ClipboardEvent never inserts anything on its own).
 */
async function pasteTextInserted(page, text) {
  return page.evaluate((payload) => {
    const el = document.getElementById('chat-input');
    el.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', payload);
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt, bubbles: true, cancelable: true,
    });
    el.dispatchEvent(evt);
    if (!evt.defaultPrevented) document.execCommand('insertText', false, payload);
    return evt.defaultPrevented;
  }, text);
}

/** n lines of filler text, joined by newlines. */
function lines(n) {
  return Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');
}

test.describe('Paste to upload', () => {
  /** @type {{ url: string, proc: import('child_process').ChildProcess, dir: string } | null} */
  let server = null;

  test.beforeEach(async () => { server = await startServer(); });
  test.afterEach(async () => {
    if (server?.proc) {
      server.proc.kill('SIGTERM');
      fs.rmSync(server.dir, { recursive: true, force: true });
    }
    server = null;
  });

  test('image with no text is staged for upload', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pastePng(page, '');
      expect(prevented).toBe(true); // default text paste suppressed
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(1, { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('image accompanied by real text pastes as text, does not stage a file', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pastePng(page, 'hello from a rich-text copy');
      expect(prevented).toBe(false); // let the browser insert the text
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('whitespace-only text still counts as no text (screenshot case)', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pastePng(page, '   \n\t ');
      expect(prevented).toBe(true);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(1, { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  // PASTE_AS_FILE_MIN_LINES in client-dist/app.js is 30.
  test('30-line text paste is staged as a .txt attachment, not inserted', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const prevented = await pasteText(page, lines(30));
      expect(prevented).toBe(true); // default text insert suppressed
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(1, { timeout: 3000 });
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-30-lines.txt');
      await expect(textarea).toHaveValue(''); // composer left clean
    } finally { await context.close().catch(() => {}); }
  });

  test('29-line text paste stays inline, no attachment', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pasteText(page, lines(29));
      expect(prevented).toBe(false); // browser inserts it as usual
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('empty paste stages a failed chip instead of doing nothing', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pasteNothing(page, []);
      expect(prevented).toBe(true);
      const chip = page.locator('#file-staging .file-chip');
      await expect(chip).toHaveCount(1, { timeout: 3000 });
      await expect(chip).toHaveClass(/paste-failed/);
      await expect(chip).toHaveClass(/upload-failed/); // reuses the red style
      await expect(page.locator('#file-staging .file-name')).toHaveText('clipboard-empty');
      await expect(page.locator('#btn-send')).toBeEnabled(); // never blocks sending
    } finally { await context.close().catch(() => {}); }
  });

  test('empty paste carrying a file URL names the chip after the real file', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pasteNothing(page, [['text/uri-list', 'file:///private/var/mobile/Scan%20Jul%2031.pdf']]);
      await expect(page.locator('#file-staging .file-name'))
        .toHaveText('Scan Jul 31.pdf', { timeout: 3000 });
      await expect(page.locator('#file-staging .file-icon')).toHaveText('PDF');
    } finally { await context.close().catch(() => {}); }
  });

  test('empty paste advertising only a MIME type names the chip by extension', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pasteNothing(page, [['application/pdf', '']]);
      await expect(page.locator('#file-staging .file-name'))
        .toHaveText('clipboard-empty.pdf', { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('removing the failed paste chip clears the staging area', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pasteNothing(page, []);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(1, { timeout: 3000 });
      await page.locator('#file-staging .file-chip').click();
      await expect(page.locator('#chip-menu .chip-menu-item')).toHaveText(['Delete']); // nothing to view
      await confirmDelete(page);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('text pasted with focus outside the composer still lands in it', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const prevented = await pasteWhileUnfocused(page, [['text/plain', 'from a bubble']], false);
      expect(prevented).toBe(true); // nothing else would have inserted it
      await expect(textarea).toHaveValue('from a bubble', { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('image pasted with focus outside the composer is still staged', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pasteWhileUnfocused(page, [], true);
      expect(prevented).toBe(true);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(1, { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('a paste into another text field is left alone', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      // 40 lines: if the composer had grabbed it, it would stage a .txt chip.
      const prevented = await pasteIntoOtherInput(page, lines(40));
      expect(prevented).toBe(false);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
      await expect(textarea).toHaveValue('');
    } finally { await context.close().catch(() => {}); }
  });

  test('a zero-byte paste is shown as failed, not uploaded', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pasteSizedFile(page, 'photo.heic', 'image/heic', 0);
      expect(prevented).toBe(true);
      const chip = page.locator('#file-staging .file-chip');
      await expect(chip).toHaveCount(1, { timeout: 3000 });
      await expect(chip).toHaveClass(/paste-failed/);
      await expect(page.locator('#file-staging .file-name')).toHaveText('photo.heic (empty)');
    } finally { await context.close().catch(() => {}); }
  });

  test('a dropped file is staged even when the OS attaches its path as text', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const prevented = await dropOnPage(
        page,
        [['shot.png', 'image/png', 4]],
        [['text/plain', '/home/me/shot.png']],
      );
      expect(prevented).toBe(true);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(1, { timeout: 3000 });
      await expect(textarea).toHaveValue(''); // the path is not typed into the composer
    } finally { await context.close().catch(() => {}); }
  });

  test('a dropped folder (zero bytes) is shown as failed, not uploaded', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await dropOnPage(page, [['my-folder', '', 0]], []);
      const chip = page.locator('#file-staging .file-chip');
      await expect(chip).toHaveCount(1, { timeout: 3000 });
      await expect(chip).toHaveClass(/paste-failed/);
      await expect(page.locator('#file-staging .file-name')).toHaveText('my-folder (empty)');
    } finally { await context.close().catch(() => {}); }
  });

  test('dropped text lands in the composer instead of doing nothing', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const prevented = await dropOnPage(page, [], [['text/plain', 'dragged words']]);
      expect(prevented).toBe(true);
      await expect(textarea).toHaveValue('dragged words', { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('a drop carrying nothing readable shows the failed chip', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await dropOnPage(page, [], []);
      await expect(page.locator('#file-staging .file-name'))
        .toHaveText('clipboard-empty', { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('a long dropped text becomes a .txt attachment, same as paste', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await dropOnPage(page, [], [['text/plain', lines(30)]]);
      await expect(page.locator('#file-staging .file-name'))
        .toHaveText('pasted-30-lines.txt', { timeout: 3000 });
      await expect(textarea).toHaveValue('');
    } finally { await context.close().catch(() => {}); }
  });

  // P3 — the clipboard offers the same content in several flavours and some
  // sources skip text/plain entirely. Reading only text/plain made those look
  // like an empty clipboard.
  test('a paste carrying only text/html recovers its visible text', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const prevented = await pasteNothing(page, [
        ['text/html', '<style>p{color:red}</style><p>first line</p><p>second &amp; last</p>'],
      ]);
      expect(prevented).toBe(true); // ours to insert: the browser would paste nothing
      await expect(textarea).toHaveValue('first line\nsecond & last\n', { timeout: 3000 });
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('a paste carrying only a web URL inserts the URL', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteNothing(page, [['text/uri-list', '# comment\nhttps://example.com/a?b=1']]);
      await expect(textarea).toHaveValue('https://example.com/a?b=1', { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('a paste carrying only text/rtf recovers its words', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const rtf = '{\\rtf1\\ansi{\\fonttbl{\\f0 Helvetica;}}{\\*\\generator Word}'
        + '\\f0\\fs24 hello\\tab there\\par bye\\par}';
      await pasteNothing(page, [['text/rtf', rtf]]);
      await expect(textarea).toHaveValue('hello\tthere\nbye\n', { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('text/plain wins when it has content of its own', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const prevented = await pasteNothing(page, [
        ['text/plain', 'the plain one'],
        ['text/html', '<p>the html one</p>'],
      ]);
      expect(prevented).toBe(false); // unchanged: the browser inserts it as usual
      await expect(textarea).toHaveValue('');
    } finally { await context.close().catch(() => {}); }
  });

  // P9 — copying blank Excel cells gives "\t\t\r\n", which used to insert
  // something invisible instead of saying the clipboard was empty.
  test('a whitespace-only paste shows the failed chip', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const prevented = await pasteNothing(page, [['text/plain', '\t\t\r\n']]);
      expect(prevented).toBe(true);
      await expect(page.locator('#file-staging .file-name'))
        .toHaveText('clipboard-empty', { timeout: 3000 });
      await expect(textarea).toHaveValue('');
    } finally { await context.close().catch(() => {}); }
  });

  test('whitespace text/plain does not block a real text/html reading', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteNothing(page, [
        ['text/plain', '   \n'],
        ['text/html', '<table><tr><td>Q3</td><td>41</td></tr></table>'],
      ]);
      await expect(textarea).toHaveValue('Q341\n', { timeout: 3000 });
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('a whitespace-only drop shows the failed chip too', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await dropOnPage(page, [], [['text/plain', '  \t ']]);
      await expect(page.locator('#file-staging .file-name'))
        .toHaveText('clipboard-empty', { timeout: 3000 });
      await expect(textarea).toHaveValue('');
    } finally { await context.close().catch(() => {}); }
  });

  test('trailing newline does not push a 29-line paste over the threshold', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pasteText(page, lines(29) + '\n');
      expect(prevented).toBe(false);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });
  // The 30-line rule judges what the composer would hold, not one paste alone:
  // "copy, paste, copy, paste" of 20 lines each used to leave 40 lines inline.
  test('a second 20-line paste that takes the composer past 30 lines becomes a .txt', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await textarea.fill(lines(20));
      const prevented = await pasteText(page, lines(20));
      expect(prevented).toBe(true);
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-20-lines.txt', { timeout: 3000 });
      await expect(textarea).toHaveValue(lines(20)); // the first paste is untouched
    } finally { await context.close().catch(() => {}); }
  });

  test('a one-line paste into a long typed message stays inline', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await textarea.fill(lines(29));
      const prevented = await pasteText(page, 'one more word');
      expect(prevented).toBe(false);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  // Excel, Word and Slack put an image snapshot beside the text; that used to
  // skip the 30-line rule and dump a whole sheet into the composer.
  test('long rich text with an image snapshot becomes a .txt, not the image', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      const prevented = await pastePng(page, lines(30));
      expect(prevented).toBe(true);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(1, { timeout: 3000 });
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-30-lines.txt');
      await expect(textarea).toHaveValue('');
    } finally { await context.close().catch(() => {}); }
  });

  // PASTE_AS_FILE_MIN_CHARS in client-dist/app.js is 8000.
  test('one very long line becomes a .txt even though it is one line', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pasteText(page, 'x'.repeat(8000));
      expect(prevented).toBe(true);
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-1-lines.txt', { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });

  test('a 30-line paste with bare \\r line endings counts as 30 lines', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const prevented = await pasteText(page, lines(30).split('\n').join('\r'));
      expect(prevented).toBe(true);
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-30-lines.txt', { timeout: 3000 });
    } finally { await context.close().catch(() => {}); }
  });
  // --- "Paste as attachment instead" pill (PASTE_PILL_MIN_LINES is 5) ---

  test('a 22-line paste stays inline and offers "Paste as attachment instead"', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await textarea.fill('see below:\n');
      await pasteTextInserted(page, lines(22));
      const pill = page.locator('#paste-pill');
      await expect(pill).toHaveText(/^📎 Paste as attachment instead \(22 lines\)$/, { timeout: 3000 });
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
      await pill.click();
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-22-lines.txt', { timeout: 3000 });
      await expect(textarea).toHaveValue('see below:'); // the line break before it goes too
      await expect(pill).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('"Quote it" marks every pasted line as a quote, in place', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await textarea.fill('see below:\n');
      await pasteTextInserted(page, 'a\nb\n\nc\nd');
      const quote = page.locator('#quote-pill');
      await expect(quote).toHaveText('❝ Quote it', { timeout: 3000 });
      await quote.click();
      await expect(textarea).toHaveValue('see below:\n> a\n> b\n>\n> c\n> d');
      await expect(quote).toHaveCount(0);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(0);
      // The choice can be taken back with a tap: "Unquote" replaces "Quote it".
      const unquote = page.locator('#unquote-pill');
      await expect(unquote).toHaveText('↩ Unquote');
      await expect(page.locator('#paste-pill')).toHaveCount(1);
      await unquote.click();
      await expect(textarea).toHaveValue('see below:\na\nb\n\nc\nd');
      await expect(unquote).toHaveCount(0);
      await expect(quote).toHaveCount(1);
      // ...and quoted again, then attached: the file gets the plain text.
      await quote.click();
      await page.locator('#paste-pill').click();
      await expect(textarea).toHaveValue('see below:');
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-5-lines.txt', { timeout: 3000 });
      await expect(unquote).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('Ctrl+Z after "Quote it" puts the plain text back', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteTextInserted(page, 'one line');
      await page.locator('#quote-pill').click();
      await expect(textarea).toHaveValue('> one line');
      await textarea.press('ControlOrMeta+z');
      await expect(textarea).toHaveValue('one line');
    } finally { await context.close().catch(() => {}); }
  });

  test('typing after "Quote it" retires "Unquote"', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteTextInserted(page, 'one line');
      await page.locator('#quote-pill').click();
      await expect(page.locator('#unquote-pill')).toHaveCount(1);
      await textarea.press('Shift+Enter');
      await expect(page.locator('#unquote-pill')).toHaveCount(0);
      await expect(textarea).toHaveValue('> one line\n');
    } finally { await context.close().catch(() => {}); }
  });

  test('a one-line paste into an empty box offers "Quote it" only', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteTextInserted(page, 'one line');
      const quote = page.locator('#quote-pill');
      await expect(quote).toHaveCount(1, { timeout: 3000 });
      await expect(page.locator('#paste-pill')).toHaveCount(0);
      await quote.click();
      await expect(textarea).toHaveValue('> one line');
    } finally { await context.close().catch(() => {}); }
  });

  test('a paste that carries on a typed line does not offer "Quote it"', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await textarea.fill('look at ');
      await pasteTextInserted(page, 'this bit');
      await page.waitForTimeout(300);
      await expect(page.locator('#quote-pill')).toHaveCount(0);
      // A long one still offers the attachment, but not the quote.
      await pasteTextInserted(page, lines(6));
      await expect(page.locator('#paste-pill')).toHaveCount(1, { timeout: 3000 });
      await expect(page.locator('#quote-pill')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('a 4-line paste does not offer "Paste as attachment instead"', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pasteTextInserted(page, lines(4));
      await page.waitForTimeout(300);
      await expect(page.locator('#paste-pill')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('editing the pasted text retires the pill', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteTextInserted(page, lines(6));
      await expect(page.locator('#paste-pill')).toHaveCount(1, { timeout: 3000 });
      await textarea.press('Backspace'); // eats the last character of "line 6"
      await expect(page.locator('#paste-pill')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('typing on after a paste dismisses both offers', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteTextInserted(page, lines(6));
      await expect(page.locator('#paste-pill')).toHaveCount(1, { timeout: 3000 });
      await expect(page.locator('#quote-pill')).toHaveCount(1);
      await textarea.press('Shift+Enter'); // a new line after the paste, text untouched
      await textarea.type('my comment');
      await expect(page.locator('#paste-pill')).toHaveCount(0);
      await expect(page.locator('#quote-pill')).toHaveCount(0);
      await expect(textarea).toHaveValue(lines(6) + '\nmy comment');
    } finally { await context.close().catch(() => {}); }
  });

  test('Esc dismisses the offers and leaves the text alone', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteTextInserted(page, lines(6));
      await expect(page.locator('#quote-pill')).toHaveCount(1, { timeout: 3000 });
      await textarea.press('Escape');
      await expect(page.locator('#paste-pill')).toHaveCount(0);
      await expect(page.locator('#quote-pill')).toHaveCount(0);
      await expect(textarea).toHaveValue(lines(6));
    } finally { await context.close().catch(() => {}); }
  });

  // --- Chip menu ---

  test('tapping a text chip offers Move into chat, View, Rename, Delete', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteText(page, lines(30)); // staged as pasted-30-lines.txt
      const chip = page.locator('#file-staging .file-chip');
      await expect(chip).toHaveCount(1, { timeout: 3000 });
      await expect(chip.locator('.file-remove')).toHaveCount(0); // no x any more
      await uploaded(page);
      await chip.click();
      await expect(page.locator('#chip-menu .chip-menu-item')).toHaveText(['Move into chat', 'View', 'Rename', 'Delete']);
      await page.locator('#chip-menu .chip-menu-move').click();
      await expect(textarea).toHaveValue(lines(30));
      await expect(chip).toHaveCount(0);
      // ...and the way back is offered at once.
      await page.locator('#paste-pill').click();
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-30-lines.txt', { timeout: 3000 });
      await expect(textarea).toHaveValue('');
    } finally { await context.close().catch(() => {}); }
  });

  test('moving text into chat puts it on its own lines at the caret', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteText(page, lines(30));
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(1, { timeout: 3000 });
      await textarea.fill('before after');
      await textarea.evaluate((el) => el.setSelectionRange(6, 6)); // after "before"
      await page.locator('#file-staging .file-chip').click();
      await page.locator('#chip-menu .chip-menu-move').click();
      await expect(textarea).toHaveValue('before\n' + lines(30) + '\n after');
    } finally { await context.close().catch(() => {}); }
  });

  test('an image chip offers View, Rename and Delete only; Escape closes the menu', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pastePng(page, '');
      const chip = page.locator('#file-staging .file-chip');
      await expect(chip).toHaveCount(1, { timeout: 3000 });
      await uploaded(page);
      await chip.click();
      await expect(page.locator('#chip-menu .chip-menu-item')).toHaveText(['View', 'Rename', 'Delete']);
      await page.keyboard.press('Escape');
      await expect(page.locator('#chip-menu')).toHaveCount(0);
      await chip.click();
      await confirmDelete(page);
      await expect(chip).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('View opens the staged file in a new tab', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pasteText(page, lines(30));
      await page.locator('#file-staging .file-chip').click();
      const [popup] = await Promise.all([
        context.waitForEvent('page'),
        page.locator('#chip-menu .chip-menu-view').click(),
      ]);
      await expect(popup.locator('body')).toContainText('line 30');
    } finally { await context.close().catch(() => {}); }
  });
  test('moving 8000+ characters into chat takes a second tap', async () => {
    const { context, page } = await openPage();
    try {
      const textarea = await ready(page, server.url);
      await pasteText(page, 'x'.repeat(8000)); // staged as pasted-1-lines.txt
      const chip = page.locator('#file-staging .file-chip');
      await expect(chip).toHaveCount(1, { timeout: 3000 });
      await chip.click();
      const move = page.locator('#chip-menu .chip-menu-move');
      await move.click();
      await expect(move).toHaveText('Tap again: all 7.8 KB into the message box');
      await expect(chip).toHaveCount(1); // nothing moved yet
      await expect(textarea).toHaveValue('');
      await move.click();
      await expect(chip).toHaveCount(0);
      await expect(textarea).toHaveValue('x'.repeat(8000));
    } finally { await context.close().catch(() => {}); }
  });

  test('closing the menu forgets a half-done big move', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pasteText(page, 'x'.repeat(8000));
      const chip = page.locator('#file-staging .file-chip');
      await expect(chip).toHaveCount(1, { timeout: 3000 });
      await chip.click();
      await page.locator('#chip-menu .chip-menu-move').click();
      await page.keyboard.press('Escape');
      await chip.click();
      await expect(page.locator('#chip-menu .chip-menu-move')).toHaveText('Move into chat');
    } finally { await context.close().catch(() => {}); }
  });

  test('the chip menu opens from the keyboard and closes on an outside click', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pasteText(page, lines(30));
      const chip = page.locator('#file-staging .file-chip');
      await expect(chip).toHaveCount(1, { timeout: 3000 });
      await chip.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#chip-menu .chip-menu-move')).toBeFocused();
      await page.locator('#messages').click({ position: { x: 5, y: 5 } });
      await expect(page.locator('#chip-menu')).toHaveCount(0);
      await expect(chip).toHaveCount(1); // closing is not deleting
    } finally { await context.close().catch(() => {}); }
  });

  // --- Rename and the two-tap Delete ---

  /** Stage a long text paste, wait for the upload, open the rename box. */
  async function openRename(page) {
    await pasteText(page, lines(30));
    await uploaded(page);
    await page.locator('#file-staging .file-chip').click();
    await page.locator('#chip-menu .chip-menu-rename').click();
    return page.locator('#rename-dialog .rename-input');
  }

  test('Delete sits below a line, and one tap or a double-tap does not delete', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await pasteText(page, lines(30));
      await uploaded(page);
      const chip = page.locator('#file-staging .file-chip');
      await chip.click();
      const kinds = await page.locator('#chip-menu > *').evaluateAll((els) => els.map((e) => e.className));
      expect(kinds.slice(-2)).toEqual(['chip-menu-separator', 'chip-menu-item chip-menu-delete']);
      const heights = await page.locator('#chip-menu .chip-menu-item').evaluateAll(
        (els) => els.map((e) => e.getBoundingClientRect().height));
      for (const h of heights) expect(h).toBeGreaterThanOrEqual(44);
      await page.locator('#chip-menu .chip-menu-delete').dblclick();
      await expect(page.locator('#chip-menu .chip-menu-delete')).toHaveText('Tap again to delete');
      await expect(chip).toHaveCount(1);
      await page.keyboard.press('Escape'); // forgets the half-done delete
      await chip.click();
      await expect(page.locator('#chip-menu .chip-menu-delete')).toHaveText('Delete');
      await confirmDelete(page);
      await expect(chip).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('Rename preselects the stem, and the sent message carries the new path', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      await expect(input).toBeFocused();
      await page.keyboard.type('meeting notes');
      await expect(input).toHaveValue('meeting notes.txt');
      await page.keyboard.press('Enter');
      await expect(page.locator('#file-staging .file-name')).toHaveText('meeting notes.txt');
      await expect(page.locator('#chip-menu')).toHaveCount(0);
      const ref = await page.evaluate(() => stagedFiles[0].ref);
      expect(ref.name).toBe('meeting notes.txt');
      expect(path.basename(ref.path)).toMatch(/^[0-9a-f]{8}-meeting notes\.txt$/);
      expect(fs.readFileSync(ref.path, 'utf8')).toContain('line 30');
      const status = await page.evaluate((u) => fetch(u).then((r) => r.status), ref.url);
      expect(status).toBe(200);
      await page.locator('#btn-send').click();
      await expect(page.locator('.bubble.user').last()).toContainText('meeting notes.txt');
    } finally { await context.close().catch(() => {}); }
  });

  test('a bad name is refused in place; Cancel and Escape keep the old one', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      const error = page.locator('#rename-dialog .rename-error');
      await input.fill('a/b.txt');
      await page.locator('#rename-dialog .rename-submit').click();
      await expect(error).toHaveText('A name cannot contain / or \\');
      await input.fill('   ');
      await input.press('Enter');
      await expect(error).toHaveText('Enter a name');
      await input.fill('x'.repeat(101));
      await input.press('Enter');
      await expect(error).toHaveText('That name is too long');
      await page.locator('#rename-dialog .rename-cancel').click();
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-30-lines.txt');
      await page.locator('#file-staging .file-chip').click();
      await page.locator('#chip-menu .chip-menu-rename').click();
      await input.fill('other.txt');
      await input.press('Escape');
      await expect(page.locator('#rename-dialog')).toHaveCount(0);
      await expect(page.locator('#file-staging .file-name')).toHaveText('pasted-30-lines.txt');
    } finally { await context.close().catch(() => {}); }
  });

  test('a half-typed name survives a resize, another upload, and an agent reply', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      await input.fill('half-ty');
      await page.setViewportSize({ width: 390, height: 500 }); // on-screen keyboard
      await page.evaluate(() => {
        addStagedFiles([new File(['x'], 'second.txt', { type: 'text/plain' })]);
        enableInput([]); // what a live agent message ends with
      });
      await uploaded(page);
      await expect(page.locator('#file-staging .file-chip')).toHaveCount(2);
      await expect(input).toHaveValue('half-ty');
      await expect(input).toBeFocused();
      await input.press('Enter');
      await expect(page.locator('#file-staging .file-name').first()).toHaveText('half-ty');
    } finally { await context.close().catch(() => {}); }
  });

  // --- Leaving the rename dialog ---

  const RENAME_URL = '**/api/upload-rename';
  const dialog = (page) => page.locator('#rename-dialog');
  const stagedName = (page) => page.locator('#file-staging .file-name').first();
  const fileOnDisk = async (page) => {
    const ref = await page.evaluate(() => stagedFiles[0].ref);
    return { saved: path.basename(ref.path), exists: fs.existsSync(ref.path) };
  };

  test('the rename button says Rename, not Save', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await openRename(page);
      await expect(page.locator('#rename-dialog .rename-buttons button')).toHaveText(['Cancel', 'Rename']);
    } finally { await context.close().catch(() => {}); }
  });

  for (const spot of ['messages', 'send', 'chip']) {
    test(`a click on ${spot} behind the rename dialog discards and does nothing else`, async () => {
      const { context, page } = await openPage();
      try {
        await ready(page, server.url);
        const sel = { messages: '#messages', send: '#btn-send', chip: '#file-staging .file-chip' }[spot];
        const input = await openRename(page);
        await input.fill('new.txt');
        const r = await page.locator(sel).boundingBox();
        await page.mouse.click(r.x + 5, r.y + r.height - 5);
        await expect(dialog(page)).toHaveCount(0);
        await page.waitForTimeout(300);
        await expect(page.locator('#chip-menu')).toHaveCount(0);
        await expect(stagedName(page)).toHaveText('pasted-30-lines.txt'); // still staged: not sent
        await expect(page.locator('.bubble.user')).toHaveCount(0);
      } finally { await context.close().catch(() => {}); }
    });
  }

  test('a touch outside the rename dialog discards, and does not send', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      await input.fill('new.txt');
      const r = await page.locator('#btn-send').boundingBox();
      const cdp = await context.newCDPSession(page);
      const point = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(dialog(page)).toHaveCount(0);
      await page.waitForTimeout(300);
      await expect(stagedName(page)).toHaveText('pasted-30-lines.txt');
      await expect(page.locator('.bubble.user')).toHaveCount(0);
    } finally { await context.close().catch(() => {}); }
  });

  test('dragging a selection out, padding clicks, and an IME Escape keep the dialog', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      await input.fill('new.txt');
      const r = await input.boundingBox();
      await page.mouse.move(r.x + 30, r.y + 20);
      await page.mouse.down();
      await page.mouse.move(10, 100);
      await page.mouse.up();
      await expect(input).toHaveValue('new.txt');
      await page.mouse.click(r.x + 5, r.y - 3); // the box's own padding
      await expect(input).toHaveValue('new.txt');
      const prevented = await input.evaluate((el) => !el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true })));
      expect(prevented).toBe(true);
      await expect(dialog(page)).toHaveCount(1);
    } finally { await context.close().catch(() => {}); }
  });

  test('Tab never reaches the page behind the rename dialog', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      await openRename(page);
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.activeElement === document.body ||
          renameDialog.contains(document.activeElement))).toBe(true);
      }
    } finally { await context.close().catch(() => {}); }
  });

  test('while renaming: the dialog stays, Send waits, then the new name lands', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      let release;
      const gate = new Promise((res) => { release = res; });
      await page.route(RENAME_URL, async (route) => { await gate; await route.continue(); });
      await input.fill('new.txt');
      await input.press('Enter');
      await expect(page.locator('#rename-dialog .rename-submit')).toHaveText('Renaming…');
      await expect(page.locator('#rename-dialog .rename-cancel')).toBeDisabled();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.mouse.click(30, 100);
      await expect(dialog(page)).toHaveCount(1);
      await expect(page.locator('#btn-send')).toBeDisabled();
      await page.evaluate(() => handleSend()); // Enter in the composer ends here
      await expect(page.locator('.bubble.user')).toHaveCount(0);
      release();
      await expect(dialog(page)).toHaveCount(0);
      await expect(stagedName(page)).toHaveText('new.txt');
      await expect(page.locator('#btn-send')).toBeEnabled();
    } finally { await context.close().catch(() => {}); }
  });

  test('a refused rename is shown and can be retried', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      await page.route(RENAME_URL, (route) => route.fulfill({ status: 400, body: 'That name cannot be used' }));
      await input.fill('new.txt');
      await input.press('Enter');
      await expect(page.locator('#rename-dialog .rename-error')).toHaveText('That name cannot be used');
      await expect(page.locator('#btn-send')).toBeEnabled();
      await page.unroute(RENAME_URL);
      await input.press('Enter');
      await expect(stagedName(page)).toHaveText('new.txt');
    } finally { await context.close().catch(() => {}); }
  });

  test('a lost answer is looked up: the file ends with the path the server has', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      let first = true;
      await page.route(RENAME_URL, async (route) => {
        if (!first) return route.continue();
        first = false;
        await route.fetch(); // the server renames...
        await route.abort(); // ...but the answer never arrives
      });
      await input.fill('new.txt');
      await input.press('Enter');
      await expect(dialog(page)).toHaveCount(0);
      await expect(stagedName(page)).toHaveText('new.txt');
      const f = await fileOnDisk(page);
      expect(f.saved).toMatch(/-new\.txt$/);
      expect(f.exists).toBe(true);
    } finally { await context.close().catch(() => {}); }
  });

  test('no answer at all: it times out, can be left, and Send unlocks once known', async () => {
    const { context, page } = await openPage();
    try {
      await ready(page, server.url);
      const input = await openRename(page);
      await page.evaluate(() => { RENAME_TIMEOUT_MS = 300; RENAME_RECHECK_MS = 300; });
      await page.route(RENAME_URL, () => {}); // swallowed
      await input.fill('new.txt');
      await input.press('Enter');
      await expect(page.locator('#rename-dialog .rename-error')).toContainText('Still checking', { timeout: 5000 });
      await page.locator('#rename-dialog .rename-cancel').click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(page.locator('#btn-send')).toBeDisabled();
      await page.locator('#file-staging .file-chip').click();
      await expect(page.locator('#chip-menu .chip-menu-rename')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await page.unroute(RENAME_URL);
      await expect(page.locator('#btn-send')).toBeEnabled({ timeout: 5000 });
      await expect(stagedName(page)).toHaveText('pasted-30-lines.txt');
      expect((await fileOnDisk(page)).exists).toBe(true);
    } finally { await context.close().catch(() => {}); }
  });
});
