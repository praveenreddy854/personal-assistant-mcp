import { getCurrentTest } from 'vitest/suite';

export type EvalRecord = { inputs?: unknown; outputs?: unknown; metrics?: Record<string, number>; props?: Record<string, unknown> };

/** Attach inputs, outputs and metrics to the running test. The eval reporter sends them to Application Insights. */
export function recordEval(data: EvalRecord) {
  const task = getCurrentTest();
  if (!task) return;
  const meta = task.meta as { eval?: EvalRecord };
  meta.eval = { ...meta.eval, ...data, metrics: { ...meta.eval?.metrics, ...data.metrics }, props: { ...meta.eval?.props, ...data.props } };
}

