// Run after building, with the native clients on PATH. No cloud accounts or real tokens.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { createApp } from '../dist/app.js';
import { loadConfig } from '../dist/config.js';
import { memberActor } from '../dist/db.js';

const dir = await mkdtemp(join(tmpdir(), 'memory-native-'));
const env = { PATH: process.env.PATH, HOME: dir, CI: 'true',
  COPILOT_HOME: join(dir, '.copilot'), COPILOT_AUTO_UPDATE: 'false', COPILOT_OFFLINE: 'true' };
const config = loadConfig({ PUBLIC_URL: 'https://memory.example', AUTH_MODE: 'token', SERVING_ENABLED: 'true',
  COSMOS_ENDPOINT: 'https://memory.documents.azure.com/' });
let token = randomUUID();
const methods = new Set();
const app = express();
// Keep Copilot's model traffic local while it discovers the installed plugin.
app.post('/v1/chat/completions', express.json(), (req, res) => {
  const chunk = { id: 'test', model: req.body.model, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] };
  res.type('text/event-stream').end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
});
app.use('/mcp', (req, res, next) => {
  res.on('finish', () => {
    if (res.statusCode === 200 && req.headers.authorization === 'Bearer ' + token) {
      methods.add(req.body?.method);
    }
  });
  next();
});
app.use(createApp(config, { db: { hasGrant: async actor => actor.subject === memberActor(token).subject } }));
const server = app.listen(0, '127.0.0.1');
async function run(command, args, extra = {}, input = '') {
  const pending = promisify(execFile)(command, args, {
    cwd: dir, env: { ...env, ...extra }, timeout: 60000
  });
  pending.child.stdin.end(input);
  const result = await pending;
  if (result.stdout.includes(token) || result.stderr.includes(token)) throw new Error('CLI printed the test token');
}
try {
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  await run(process.execPath, [resolve('scripts/package-plugins.mjs')], { MEMORY_URL: origin + '/mcp' });
  const root = './artifacts/client-plugins';
  await run('copilot', ['plugin', 'install', root + '/plugins/copilot']);
  token = randomUUID();
  await run('copilot', ['--disable-builtin-mcps', '--model', 'gpt-4o', '-p', 'Hello'], {
    MEMORY_TOKEN: token, COPILOT_PROVIDER_BASE_URL: origin + '/v1'
  });
  console.log('Copilot', methods);
  assert(methods.has('initialize') && methods.has('tools/list'), 'Copilot did not discover tools with the runtime token');

  methods.clear();
  await run('gemini', ['extensions', 'validate', root]);
  // Gemini asks separately whether to trust this freshly generated local folder.
  await run('gemini', ['extensions', 'install', root, '--consent', '--skip-settings'], {}, 'y\n');
  token = randomUUID();
  await run('gemini', ['mcp', 'list'], { MEMORY_TOKEN: token });
  console.log('Gemini', methods);
  assert(methods.has('initialize'), 'Gemini did not authenticate with the runtime token');
} finally {
  server.close();
  await rm(dir, { recursive: true, force: true });
}
