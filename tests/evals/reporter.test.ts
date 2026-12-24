import { afterEach, expect, it, vi } from 'vitest';
import { telemetry, type TelemetryItem } from '../../src/telemetry.js';
import EvalReporter from './reporter.js';

afterEach(() => vi.restoreAllMocks());

it('counts a file that failed during setup, and unhandled errors, as failed cases', async () => {
  vi.spyOn(telemetry, 'start').mockResolvedValue(false);
  vi.spyOn(telemetry, 'enabled', 'get').mockReturnValue(true);
  vi.spyOn(telemetry, 'flush').mockResolvedValue();
  const items: TelemetryItem[] = [], stop = telemetry.listen(item => items.push(item));
  const passed = { fullName: 'works', result: () => ({ state: 'passed' }), meta: () => ({}), diagnostic: () => ({ duration: 1 }) };
  const modules = [
    { moduleId: '/repo/tests/evals/memory.test.ts', errors: () => [], children: { allTests: () => [passed] } },
    { moduleId: '/repo/tests/evals/forms.test.ts', errors: () => [{ message: 'Cosmos DB access is not blocked' }], children: { allTests: () => [] } }
  ];
  try { await new EvalReporter().onTestRunEnd(modules as never, [{ message: 'late rejection' }]); } finally { stop(); }
  const cases = items.filter(i => i.name === 'eval.case').map(i => i.properties);
  expect(cases).toEqual([
    expect.objectContaining({ suite: 'memory', state: 'passed' }),
    expect.objectContaining({ suite: 'forms', case: '(file setup)', state: 'failed' }),
    expect.objectContaining({ suite: 'run', case: '(unhandled error)', state: 'failed' })]);
  expect(items.find(i => i.name === 'eval.run')!.measurements).toMatchObject({ cases: 3, passed: 1, failed: 2 });
});
