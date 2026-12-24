import { afterEach, describe, expect, it, vi } from 'vitest';

// A stand-in Application Insights SDK that records what would be sent.
const sent = vi.hoisted(() => ({ setup: [] as string[], exceptions: [] as any[], collect: {} as Record<string, boolean> }));
vi.mock('applicationinsights', () => {
  const defaultClient = { config: {} as any, trackEvent: () => {}, trackException: (item: any) => sent.exceptions.push(item), flush: async () => {} };
  const sdk = { defaultClient, start: () => {}, setup: (connection: string) => { sent.setup.push(connection); const chain: any = { setAutoCollectConsole: (on: boolean) => { sent.collect.console = on; return chain; }, setAutoCollectExceptions: (on: boolean) => { sent.collect.exceptions = on; return chain; } }; return chain; } };
  return { default: sdk, ...sdk };
});

const credential = { getToken: async () => ({ token: 'arm-token', expiresOnTimestamp: Date.now() + 60_000 }) };
async function fresh() { vi.resetModules(); sent.setup = []; sent.exceptions = []; sent.collect = {}; return (await import('../src/telemetry.js')).telemetry; }
afterEach(() => vi.unstubAllGlobals());

describe('telemetry', () => {
  it('treats an empty connection string as absent and resolves one from the resource ID', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ properties: { ConnectionString: 'InstrumentationKey=resolved' } })));
    vi.stubGlobal('fetch', fetch);
    const telemetry = await fresh();
    await telemetry.start({ connectionString: '', resourceId: '/subscriptions/s/resourceGroups/g/providers/microsoft.insights/components/c', role: 'test', credential });
    expect(fetch).toHaveBeenCalledOnce();
    expect(sent.setup).toEqual(['InstrumentationKey=resolved']);
  });

  it('gives up on a stalled resource lookup so startup can continue without telemetry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const telemetry = await fresh();
      const stalled = { getToken: () => new Promise<never>(() => {}) };
      const started = telemetry.start({ resourceId: '/subscriptions/s/resourceGroups/g/providers/microsoft.insights/components/c', role: 'test', credential: stalled as any });
      const outcome = expect(started).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(10_000);
      await outcome;
      expect(telemetry.enabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('withholds exception messages and stacks when content logging is off', async () => {
    const telemetry = await fresh();
    await telemetry.start({ connectionString: 'InstrumentationKey=k', content: false, role: 'test', credential });
    telemetry.exception(new SyntaxError('Unexpected token in JSON: {"text":"my private note"}'), { route: '/mcp' });
    const { exception, properties } = sent.exceptions[0];
    expect(exception.name).toBe('SyntaxError');
    expect(`${exception.message}\n${exception.stack}`).not.toContain('private note');
    expect(properties).toMatchObject({ route: '/mcp' });
    // Console lines and uncaught exceptions would bypass that withholding.
    expect(sent.collect).toEqual({ console: false, exceptions: false });
  });

  it('sends exception messages when content logging is on', async () => {
    const telemetry = await fresh();
    await telemetry.start({ connectionString: 'InstrumentationKey=k', role: 'test', credential });
    telemetry.exception(new Error('details'));
    expect(sent.exceptions[0].exception.message).toBe('details');
    expect(sent.collect).toEqual({ console: true, exceptions: true });
  });
});
