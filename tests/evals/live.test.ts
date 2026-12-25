import { afterEach, describe, expect, it, vi } from 'vitest';
import { telemetry } from '../../src/telemetry.js';
import { respond } from './live.js';

// The agent eval's model call: failures before or while reading the reply still count as failed model calls.
describe('agent model call telemetry', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  const failedCall = async (fetch: () => Promise<unknown>) => {
    vi.stubEnv('AZURE_OPENAI_ENDPOINT', 'https://example.invalid');
    vi.stubEnv('AZURE_OPENAI_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn(fetch));
    const event = vi.spyOn(telemetry, 'event');
    await expect(respond({ input: [] })).rejects.toThrow();
    return event.mock.calls.filter(([name]) => name === 'ai.call').map(([, data]) => (data as any).props);
  };
  it('records a timed-out request', async () => {
    expect(await failedCall(() => Promise.reject(Object.assign(Error('timed out'), { name: 'TimeoutError' }))))
      .toEqual([expect.objectContaining({ kind: 'agent', ok: false, error_code: 'ai_unavailable' })]);
  });
  it('records a reply that is not JSON', async () => {
    expect(await failedCall(async () => new Response('<html>bad gateway</html>', { status: 200 })))
      .toEqual([expect.objectContaining({ ok: false, http_status: 200 })]);
  });
  it('rejects a reply that did not complete', async () => {
    expect(await failedCall(async () => Response.json({ id: 'r1', status: 'incomplete', output: [{ type: 'message', content: [{ text: 'Partial' }] }] })))
      .toEqual([expect.objectContaining({ ok: false, http_status: 200, finish_reason: 'incomplete' })]);
  });
  it('rejects a completed reply with only reasoning', async () => {
    expect(await failedCall(async () => Response.json({ id: 'r1', status: 'completed', output: [{ type: 'reasoning' }] })))
      .toEqual([expect.objectContaining({ ok: false, http_status: 200 })]);
  });
  it('records an HTTP error', async () => {
    expect(await failedCall(async () => Response.json({ error: { code: 'rate_limit' } }, { status: 429 })))
      .toEqual([expect.objectContaining({ ok: false, http_status: 429 })]);
  });
});
