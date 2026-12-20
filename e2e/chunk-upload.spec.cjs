// @ts-check
// Uploads go in 5 MB pieces (client-dist/app.js runChunkedUpload,
// chunkupload.go). A failed piece is sent again on its own; a piece that
// arrived but whose answer was lost is not stored twice; and the server
// refuses a file whose SHA-256 does not match the one the page worked out.
const { test, expect } = require('@playwright/test');
const { chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
const { closeContext } = require('./close-context.cjs');
const { serverPort } = require('./server-port.cjs');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CDP_ENDPOINT = process.env.CDP_ENDPOINT
  || (process.env.BROWSER_CDP_PORT ? `http://localhost:${process.env.BROWSER_CDP_PORT}` : 'http://chrome:9223');
const SLOW_MO = parseInt(process.env.SLOW_MO || '0', 10);
const MB = 1024 * 1024;

function startServer() {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-chunk-'));
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_'))
    );
    cleanEnv.AGENT_CHAT_PORT = serverPort();
    const proc = spawn(bin, ['-no-stdio-mcp', '-upload-dir', path.join(dir, 'up')], {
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
      if (!stderr.includes('Agent Chat UI:')) reject(new Error(`Server exited with code ${code}. stderr: ${stderr}`));
    });
    setTimeout(() => reject(new Error('Server did not start within 10s')), 10000);
  });
}

// The same bytes on both sides: byte i is (i * 7 + (i >> 13)) & 255.
function pattern(size) {
  const b = Buffer.alloc(size);
  for (let i = 0; i < size; i++) b[i] = (i * 7 + (i >> 13)) & 255;
  return b;
}

/** Stage a generated file of `size` bytes as if it were pasted. */
async function pasteBigFile(page, size) {
  await page.evaluate((n) => {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = (i * 7 + (i >> 13)) & 255;
    const dt = new DataTransfer();
    dt.items.add(new File([b], 'clip.bin', { type: 'application/octet-stream' }));
    document.getElementById('chat-input').dispatchEvent(new ClipboardEvent('paste', {
      clipboardData: dt, bubbles: true, cancelable: true,
    }));
  }, size);
}

/** The saved file, read from disk once its chip is done. */
async function savedBytes(page) {
  await expect(page.locator('#file-staging .file-chip.uploading')).toHaveCount(0, { timeout: 60000 });
  await expect(page.locator('#file-staging .file-chip.upload-failed')).toHaveCount(0);
  const ref = await page.evaluate(() => stagedFiles[0].ref); // eslint-disable-line no-undef
  return fs.readFileSync(ref.path);
}

test.describe('Uploads in pieces', () => {
  /** @type {any} */
  let server = null;
  /** @type {any} */
  let context = null;
  /** @type {import('@playwright/test').Page} */
  let page;

  test.beforeEach(async () => {
    server = await startServer();
    const browser = await chromium.connectOverCDP(CDP_ENDPOINT, { ...(SLOW_MO > 0 && { slowMo: SLOW_MO }) });
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    page = await context.newPage();
    await gotoRetry(page, server.url);
    await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 5000 });
  });
  test.afterEach(async () => {
    await closeContext(context);
    server?.proc.kill('SIGTERM');
    if (server) fs.rmSync(server.dir, { recursive: true, force: true });
  });

  test('a piece the tunnel refuses is sent again, and the file arrives whole', async () => {
    let refused = 0;
    let pieces = 0;
    // The resend is held until the chip has been seen saying so: the note
    // only lasts as long as the resend does.
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    await page.route('**/upload/chunk?**', async (route) => {
      pieces++;
      if (pieces === 3) await gate;
      if (pieces === 2 && refused === 0) {
        refused++;
        // What the swe-swe tunnel sends back: an HTML error page.
        await route.fulfill({ status: 502, contentType: 'text/html', body: '<!doctype html><html><body>Bad gateway</body></html>' });
        return;
      }
      await route.continue();
    });
    const size = 12 * MB + 12345; // three pieces
    await pasteBigFile(page, size);
    // Stuck: the end of the chip says which try, the fill stops part way
    // (at least the first of three pieces is in), and the menu says why.
    const chip = page.locator('#file-staging .file-chip');
    await expect(chip.locator('.file-end')).toHaveText('retry 2/8', { timeout: 10000 });
    await expect(chip).toHaveClass(/uploading/);
    await expect(chip).toHaveClass(/stuck/);
    const fill = parseFloat(await chip.evaluate((el) => el.style.getPropertyValue('--upload-fill')));
    expect(fill).toBeGreaterThanOrEqual(100 * 5 / 12.01 - 0.5);
    expect(fill).toBeLessThan(100);
    await chip.click();
    await expect(page.locator('#chip-menu .chip-menu-why')).toHaveText('server returned 502, try 2 of 8');
    await chip.click(); // close it again
    release();
    const saved = await savedBytes(page);
    // Done: solid, a tick, then the menu mark.
    await expect(chip).not.toHaveClass(/stuck|uploading/);
    await expect(chip.locator('.file-end')).toHaveText('\u2713');
    await expect(chip.locator('.file-end')).toHaveText('\u25be', { timeout: 5000 });
    expect(refused).toBe(1);
    expect(pieces).toBe(4); // 3 pieces + 1 resend
    expect(saved.equals(pattern(size))).toBe(true);
    await expect(page.locator('#file-staging .file-name')).toHaveText('clip.bin');
  });

  test('a piece with no movement for a while is sent again', async () => {
    // A browser cannot tell slow from dead; it can see that nothing moves. A
    // phone that paused the page while another app was open leaves exactly
    // this: a request that never answers.
    await page.evaluate(() => {
      UPLOAD_STALL_MS = 3000; // eslint-disable-line no-undef
      UPLOAD_RETRY_WAITS_MS[0] = 3000; // long enough to read the menu while stuck
    });
    let pieces = 0;
    /** @type {any} */
    let hung = null;
    await page.route('**/upload/chunk?**', async (route) => {
      pieces++;
      if (pieces === 2) { hung = route; return; } // never answered
      await route.continue();
    });
    const size = 12 * MB + 12345; // three pieces
    await pasteBigFile(page, size);
    const chip = page.locator('#file-staging .file-chip');
    await expect(chip.locator('.file-end')).toHaveText('retry 2/8', { timeout: 10000 });
    await chip.click();
    await expect(page.locator('#chip-menu .chip-menu-why')).toHaveText('no answer from the server, try 2 of 8');
    await chip.click();
    const saved = await savedBytes(page);
    // 3 pieces + the resent one; a busy test machine can stall a healthy
    // piece past the shortened limit too, which only adds resends.
    expect(pieces).toBeGreaterThanOrEqual(4);
    expect(saved.equals(pattern(size))).toBe(true);
    await hung.abort().catch(() => {});
  });

  test('a file of one piece fills up as its bytes go', async () => {
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    await page.route('**/upload/chunk?**', async (route) => { await gate; await route.continue(); });
    await pasteBigFile(page, 2 * MB);
    const chip = page.locator('#file-staging .file-chip');
    // Starting looks different from done: dashed, a percentage at the end.
    await expect(chip).toHaveClass(/uploading/);
    await expect(chip).toHaveCSS('border-top-style', 'dashed');
    await expect(chip.locator('.file-end')).toHaveText(/^\d+%$/);
    release();
    await savedBytes(page);
    await expect(chip).toHaveCSS('border-top-style', 'solid');
  });

  test('Delete on a half-sent file removes its partial copy from the server', async () => {
    let pieces = 0;
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    await page.route('**/upload/chunk?**', async (route) => {
      pieces++;
      if (pieces === 2) { await gate; await route.abort().catch(() => {}); return; }
      await route.continue();
    });
    await pasteBigFile(page, 12 * MB + 12345);
    const partial = path.join(server.dir, 'up', '.partial');
    // The first piece is on the server, the second is on its way.
    await expect.poll(() => pieces, { timeout: 10000 }).toBe(2);
    await expect.poll(() => fs.readdirSync(partial).map((n) => fs.statSync(path.join(partial, n)).size))
      .toEqual([5 * MB]);
    const chip = page.locator('#file-staging .file-chip');
    await chip.click();
    await page.locator('#chip-menu .chip-menu-delete').click();
    await page.locator('#chip-menu .chip-menu-delete').click(); // "Tap again to delete"
    await expect(chip).toHaveCount(0);
    await expect.poll(() => fs.readdirSync(partial), { timeout: 5000 }).toEqual([]);
    release();
  });

  test('a piece whose answer is lost is not stored twice', async () => {
    let lost = 0;
    await page.route('**/upload/chunk?**', async (route) => {
      if (lost === 0 && /offset=0\b/.test(route.request().url())) {
        lost++;
        await route.fetch(); // the server stores it...
        await route.abort('connectionreset'); // ...but the page never hears back
        return;
      }
      await route.continue();
    });
    const size = 7 * MB;
    await pasteBigFile(page, size);
    const saved = await savedBytes(page);
    expect(lost).toBe(1);
    expect(saved.length).toBe(size);
    expect(saved.equals(pattern(size))).toBe(true);
  });

  test('a fingerprint mismatch is refused; Retry sends it again', async () => {
    await page.route('**/upload/finish', async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      body.sha256 = '0'.repeat(64);
      await route.continue({ postData: JSON.stringify(body) });
    });
    const size = 1 * MB;
    await pasteBigFile(page, size);
    const chip = page.locator('#file-staging .file-chip');
    await expect(chip).toHaveClass(/upload-failed/, { timeout: 10000 });
    // The name stays the name; the reason is the menu's first line.
    await expect(chip.locator('.file-name')).toHaveText('clip.bin');
    await expect(chip.locator('.file-end')).toHaveText('\u2717 \u25be');
    await chip.click();
    await expect(page.locator('#chip-menu .chip-menu-why')).toHaveText('file arrived damaged, attach it again');
    await chip.click();
    // Nothing half-made is left where the agent could find it.
    expect(fs.readdirSync(path.join(server.dir, 'up')).filter((n) => n !== '.partial')).toEqual([]);

    await page.unroute('**/upload/finish');
    await chip.click();
    await page.locator('#chip-menu .chip-menu-retry').click();
    const saved = await savedBytes(page);
    expect(crypto.createHash('sha256').update(saved).digest('hex'))
      .toBe(crypto.createHash('sha256').update(pattern(size)).digest('hex'));
  });

  test('half-uploaded files are not served', async () => {
    const res = await page.request.get(server.url + '/uploads/.partial/');
    expect(res.status()).toBe(404);
  });
});
