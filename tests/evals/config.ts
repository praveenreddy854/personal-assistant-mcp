import { randomUUID } from 'node:crypto';
import { execSync } from 'node:child_process';
import { defineConfig } from 'vitest/config';

const git = (args: string) => { try { return execSync(`git ${args}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

/** One eval run: every worker and the reporter share the run ID, commit, branch and label through the environment. */
export function evalConfig(profile: 'offline' | 'live', include: string[], testTimeout: number) {
  process.env.EVAL_RUN_ID ??= randomUUID();
  process.env.EVAL_PROFILE = profile;
  process.env.EVAL_GIT_SHA ??= git('rev-parse --short HEAD');
  process.env.EVAL_GIT_BRANCH ??= git('rev-parse --abbrev-ref HEAD');
  process.env.EVAL_GIT_DIRTY ??= String(git('status --porcelain') !== '');
  return defineConfig({
    test: { include, testTimeout, hookTimeout: testTimeout, fileParallelism: false,
      setupFiles: ['tests/evals/no-cosmos.ts', 'tests/evals/setup.ts'], reporters: ['verbose', './tests/evals/reporter.ts'] }
  });
}
