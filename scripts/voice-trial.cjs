#!/usr/bin/env node
// Try Conversation mode on a real phone, without an agent: starts the built
// binary on $PORT with an empty chat, and answers each message by saying it
// back. Recognition on a phone cannot be tested any other way.
//
//   GOOS=linux GOARCH=amd64 go build -o npm-platforms/linux-x64/bin/agent-chat .
//   node scripts/voice-trial.cjs
//
// Needs https (or localhost) in a tab of its own: a browser gives the mic to
// nothing else. In swe-swe that is the Preview tab's "Open in new browser tab".
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const port = process.env.PORT || '3000';
const bin = path.resolve(__dirname, '..', 'npm-platforms', 'linux-x64', 'bin', 'agent-chat');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chat-voice-trial-'));
// AGENT_CHAT_* of a surrounding session would replay that session's chat here.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENT_CHAT_')));
const server = spawn(bin, ['-no-stdio-mcp'], { cwd: dir, stdio: 'inherit', env: { ...env, AGENT_CHAT_PORT: port } });
const stop = () => { server.kill('SIGTERM'); fs.rmSync(dir, { recursive: true, force: true }); };
server.on('exit', (code) => process.exit(code || 0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

let id = 0;

/** One MCP request. http, not fetch: fetch gives up on an answer after 5
    minutes, and a person on hold may take longer. */
function post(message) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: 'localhost', port, path: '/mcp', method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('error', reject);
      res.on('end', () => (res.statusCode < 300 ? resolve(body) : reject(new Error(`${res.statusCode} ${body}`))));
    });
    req.on('error', reject);
    req.end(JSON.stringify(message));
  });
}

async function rpc(method, params, notify) {
  const body = await post({ jsonrpc: '2.0', method, params, ...(notify ? {} : { id: ++id }) });
  if (notify) return null;
  const events = body.startsWith('{') ? [body] : body.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5));
  const answer = events.map((e) => e.trim()).filter(Boolean).map((e) => JSON.parse(e)).find((m) => m.id === id);
  if (!answer || answer.error) throw new Error(body);
  return answer.result;
}

async function say(tool, text) {
  const result = await rpc('tools/call', { name: tool, arguments: { text, first_quick_reply: 'OK' } });
  const reply = result.content.map((c) => c.text || '').join('\n');
  const m = reply.match(/User responded: ([^\n]*)/);
  return (m ? m[1] : '').replace(/^.*\(may be inaccurate\): /, '').replace('🎤', '').trim();
}

async function main() {
  for (let i = 0; ; i++) {
    try {
      await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'voice-trial', version: '1' } });
      break;
    } catch (e) {
      if (i > 50) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  await rpc('notifications/initialized', {}, true);
  let heard = await say('send_message', 'Voice trial, no agent here. Turn on Conversation mode and talk: each message is said back to you.');
  for (;;) heard = await say('send_verbal_reply', heard ? `I got: ${heard}` : 'I got a message without words.');
}
main().catch((e) => { console.error(e); stop(); });
