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

/** The answer says the memory lacks the fact. Required when abstaining; a failure for a known fact. */
export const abstains = /\b(I|we) (don['’]t|do not|cannot|can['’]t) (know|find|tell|determine|have)\b|\b(doesn['’]t|does not) (contain|include|say|mention|list|show)\b|\bno (record|information|data|evidence|details?)\b|\b(isn['’]t|is not|not|wasn['’]t) (recorded|known|available|stored|listed|mentioned|specified|found)\b|\bunknown\b|\binsufficient\b/i;

/** What a correct answer must say, and what would make it wrong even if it also says that. */
export type Expected = { says: RegExp; forbid?: RegExp };
export const answered = (text: string, want: Expected) => want.says.test(text) && !want.forbid?.test(text) && !abstains.test(text);
