// Standalone Node 22 bridge for this server's stateless, JSON-only MCP endpoint.
// Only JSON-RPC responses go to stdout. Credentials never enter argv or mcp.json.
import { createInterface } from 'node:readline';

const token = process.env.MEMORY_TOKEN;
if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) {
  console.error('Set MEMORY_TOKEN to a valid family token before starting Copilot.');
  process.exit(1);
}
const endpoint = new URL(process.argv[2]);
const local = ['localhost', '127.0.0.1'].includes(endpoint.hostname);
if ((endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/mcp') {
  throw new Error('Use an HTTPS memory endpoint ending in /mcp or a local development server.');
}
let protocol;
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let message;
  try { message = JSON.parse(line); }
  catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } });
    continue;
  }
  const notification = message?.id === undefined;
  let error = 'Memory server request failed.';
  try {
    const headers = {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer ' + token
    };
    if (protocol) headers['MCP-Protocol-Version'] = protocol;
    const response = await fetch(endpoint, {
      method: 'POST', headers, body: line, redirect: 'error', signal: AbortSignal.timeout(120000)
    });
    if (!response.ok) {
      error = 'Memory server returned HTTP ' + response.status + '.';
      await response.body?.cancel();
      throw new Error(error);
    }
    if (notification) {
      await response.body?.cancel();
      continue;
    }
    const result = await response.json();
    if (result?.jsonrpc !== '2.0' || result.id !== message.id) throw new Error('Invalid response.');
    if (message.method === 'initialize') protocol = result.result?.protocolVersion;
    send(result);
  } catch {
    if (!notification) send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error } });
  }
}
