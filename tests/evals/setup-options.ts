/** Shared by the worker setup and the reporter (main process). */
export const telemetryOptions = () => ({
  connectionString: process.env.APPLICATIONINSIGHTS_CONNECTION_STRING || undefined,
  resourceId: process.env.APPLICATIONINSIGHTS_RESOURCE_ID || undefined,
  authentication: process.env.APPLICATIONINSIGHTS_AUTHENTICATION_STRING,
  content: process.env.TELEMETRY_CONTENT !== 'false',
  role: 'personal-memory-evals',
  console: false
});

/** Run, commit and label; set once by evalConfig in the main process and inherited by workers. */
export const runMetadata = () => ({ run_id: process.env.EVAL_RUN_ID, profile: process.env.EVAL_PROFILE, label: process.env.EVAL_LABEL || undefined,
  git_sha: process.env.EVAL_GIT_SHA, git_branch: process.env.EVAL_GIT_BRANCH, git_dirty: process.env.EVAL_GIT_DIRTY === 'true' });

export const suiteOf = (file: string) => file.split('/').pop()!.replace(/\.(test|eval)\.ts$/, '');
