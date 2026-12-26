// @ts-check
// A chat started in a git worktree saves its log in the main folder's archive,
// and a chat whose log folder is refused says so in the chat.
const { test, expect, chromium } = require('@playwright/test');
const { gotoRetry } = require('./goto-retry.cjs');
const { closeContext } = require('./close-context.cjs');
const { serverPort } = require('./server-port.cjs');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CDP_ENDPOINT = process.env.CDP_ENDPOINT
  || (process.env.BROWSER_CDP_PORT ? `http://localhost:${process.env.BROWSER_CDP_PORT}` : 'http://chrome:9223');

function startServer(cwd, exportDir) {
  return new Promise((resolve, reject) => {
    const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_')));
    env.AGENT_CHAT_PORT = serverPort();
    env.AGENT_CHAT_EXPORT_DIR = exportDir;
    const proc = spawn(bin, ['-no-stdio-mcp'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/Agent Chat UI: (http:\/\/localhost:\d+)/);
      if (match) resolve({ url: match[1], proc });
    });
    proc.on('error', reject);
    proc.on('exit', (code) => reject(new Error(`Server exited with code ${code}. stderr: ${stderr}`)));
    setTimeout(() => reject(new Error('Server did not start within 10s')), 10000);
  });
}

async function withChat(cwd, exportDir, fn) {
  const server = await startServer(cwd, exportDir);
  try {
    const browser = await chromium.connectOverCDP(CDP_ENDPOINT);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await gotoRetry(page, server.url);
      await fn(page);
    } finally {
      await closeContext(context);
    }
  } finally {
    const gone = new Promise((r) => server.proc.once('exit', r));
    server.proc.kill();
    await gone;
  }
}

function repoWithWorktree() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-wt-')));
  const main = path.join(root, 'main');
  const worktree = path.join(root, 'wt');
  const git = (...args) => execFileSync('git', args, { stdio: 'pipe' });
  git('init', '-q', main);
  git('-C', main, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false',
    'commit', '-q', '--allow-empty', '-m', 'x');
  git('-C', main, 'worktree', 'add', '-q', '-b', 'wt', worktree);
  return { root, main, worktree };
}

const NOTICE = 'This chat is not being saved to a log file';

test('a chat in a worktree saves its log in the main folder', async () => {
  const { main, worktree } = repoWithWorktree();
  const dir = path.join(main, 'agent-chats');
  await withChat(worktree, dir, async (page) => {
    await page.fill('#chat-input', 'hello from a worktree');
    await page.press('#chat-input', 'Enter');
    await expect(page.locator('.bubble.user', { hasText: 'hello from a worktree' })).toBeVisible();
    await expect(page.locator('.bubble.system', { hasText: NOTICE })).toHaveCount(0);
    const logs = () => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.md'));
    await expect.poll(() => logs().map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('')).toContain('hello from a worktree');
    expect(logs()).toHaveLength(1);
    expect(fs.existsSync(path.join(worktree, 'agent-chats'))).toBe(false);
    const { path: reported } = await page.evaluate(() => fetch('api/chatlog-path').then((r) => r.json()));
    expect(path.isAbsolute(reported) && fs.existsSync(reported), reported).toBe(true);
  });
});

test('a refused log folder is reported in the chat', async () => {
  const { root, worktree } = repoWithWorktree();
  const dir = path.join(root, 'elsewhere');
  await withChat(worktree, dir, async (page) => {
    await expect(page.locator('.bubble.system', { hasText: NOTICE })).toContainText(dir);
    expect(fs.existsSync(dir)).toBe(false);
  });
});
