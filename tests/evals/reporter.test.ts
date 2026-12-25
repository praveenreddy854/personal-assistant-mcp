import { afterEach, expect, it, vi } from 'vitest';
import { telemetry } from '../../src/telemetry.js';
import EvalReporter from './reporter.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('counts a file that failed during setup, and unhandled errors, as failed cases', async () => {
  vi.spyOn(telemetry, 'start').mockResolvedValue(false);
  vi.spyOn(telemetry, 'enabled', 'get').mockReturnValue(true);
  vi.spyOn(telemetry, 'flush').mockResolvedValue();
  // Runs even with EVAL_TELEMETRY=false, and never sends these made-up results to a configured client.
  vi.stubEnv('EVAL_TELEMETRY', 'true');
  const items: { name: string; properties: Record<string, unknown>; measurements: Record<string, unknown> }[] = [];
  vi.spyOn(telemetry, 'event').mockImplementation((name, data = {}) => void items.push({ name, properties: data.props ?? {}, measurements: data.metrics ?? {} }));
  const passed = { fullName: 'works', result: () => ({ state: 'passed' }), meta: () => ({}), diagnostic: () => ({ duration: 1 }) };
  const modules = [
    { moduleId: '/repo/tests/evals/memory.test.ts', errors: () => [], children: { allTests: () => [passed] } },
    { moduleId: '/repo/tests/evals/forms.test.ts', errors: () => [{ message: 'Cosmos DB access is not blocked' }], children: { allTests: () => [] } }
  ];
  await new EvalReporter().onTestRunEnd(modules as never, [{ message: 'late rejection' }]);
  const cases = items.filter(i => i.name === 'eval.case').map(i => i.properties);
  expect(cases).toEqual([
    expect.objectContaining({ suite: 'memory', state: 'passed' }),
    expect.objectContaining({ suite: 'forms', case: '(file setup)', state: 'failed' }),
    expect.objectContaining({ suite: 'run', case: '(unhandled error)', state: 'failed' })]);
  expect(items.find(i => i.name === 'eval.run')!.measurements).toMatchObject({ cases: 3, passed: 1, failed: 2 });
});

it('keeps reporting locally when Application Insights cannot start', async () => {
  vi.stubEnv('EVAL_TELEMETRY', 'true');
  vi.spyOn(telemetry, 'start').mockRejectedValue(Error('resource lookup timed out'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), event = vi.spyOn(telemetry, 'event');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await expect(new EvalReporter().onTestRunEnd([] as never)).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('continuing without telemetry'));
  expect(event).not.toHaveBeenCalled();
});
