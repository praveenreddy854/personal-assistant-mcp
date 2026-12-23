import { randomUUID } from 'node:crypto';
import { defineConfig } from 'vitest/config';

/** One eval run: every worker and the reporter share EVAL_RUN_ID. */
export function evalConfig(profile: 'offline' | 'live', include: string[], testTimeout: number) {
  process.env.EVAL_RUN_ID ??= randomUUID();
  process.env.EVAL_PROFILE = profile;
  return defineConfig({
    test: { include, testTimeout, hookTimeout: testTimeout, fileParallelism: false,
      setupFiles: ['tests/evals/setup.ts'], reporters: ['verbose', './tests/evals/reporter.ts'] }
  });
}
