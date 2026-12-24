import { getCurrentTest } from 'vitest/suite';
import { telemetry } from '../../src/telemetry.js';

export type EvalRecord = { inputs?: unknown; outputs?: unknown; metrics?: Record<string, number>; props?: Record<string, unknown> };

/** Attach inputs, outputs and metrics to the running test. The eval reporter sends them to Application Insights. */
export function recordEval(data: EvalRecord) {
  const task = getCurrentTest();
  if (!task) return;
  const meta = task.meta as { eval?: EvalRecord };
  meta.eval = { ...meta.eval, ...data, metrics: { ...meta.eval?.metrics, ...data.metrics }, props: { ...meta.eval?.props, ...data.props } };
}


/**
 * Scores one pipeline step (0 to 1) inside the running eval case, e.g. stageScore('write', 'extract', 1, 'predicate').
 * Paths: write (remember → extract → resolve → plan → commit → levels), read (route → search stages), use (answering from context).
 */
export function stageScore(path: 'write' | 'read' | 'use', stage: string, score: number, check = stage, content?: unknown) {
  telemetry.event('eval.stage', { props: { path, stage, check }, metrics: { score }, content });
}
