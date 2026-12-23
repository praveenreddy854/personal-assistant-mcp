import 'dotenv/config';
import { execSync } from 'node:child_process';
import type { Reporter, TestModule } from 'vitest/node';
import { telemetry } from '../../src/telemetry.js';
import type { EvalRecord } from './record.js';
import { suiteOf, telemetryOptions } from './setup-options.js';

const git = (args: string) => { try { return execSync(`git ${args}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

/** Sends one eval.case per test and one eval.run summary to Application Insights. */
export default class EvalReporter implements Reporter {
  private started = Date.now();
  onTestRunStart() { this.started = Date.now(); }
  async onTestRunEnd(modules: ReadonlyArray<TestModule>) {
    if (process.env.EVAL_TELEMETRY === 'false') return;
    await telemetry.start(telemetryOptions());
    if (!telemetry.enabled) { console.log('[eval] Application Insights is not configured; results were not sent.'); return; }
    const run = {
      run_id: process.env.EVAL_RUN_ID, profile: process.env.EVAL_PROFILE, label: process.env.EVAL_LABEL || undefined,
      git_sha: git('rev-parse --short HEAD'), git_branch: git('rev-parse --abbrev-ref HEAD'), git_dirty: git('status --porcelain') !== '',
      chat_deployment: process.env.AZURE_OPENAI_CHAT_DEPLOYMENT, embedding_deployment: process.env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT,
      agent_deployment: process.env.AGENT_EVAL_DEPLOYMENT || process.env.AZURE_OPENAI_CHAT_DEPLOYMENT, repeat: process.env.EVAL_REPEAT
    };
    const counts = { cases: 0, passed: 0, failed: 0, skipped: 0 }, suites = new Set<string>();
    for (const module of modules) {
      const suite = suiteOf(module.moduleId);
      suites.add(suite);
      for (const test of module.children.allTests()) {
        const { state, errors } = test.result() as { state: string; errors?: { message?: string }[] };
        const meta = (test.meta() as { eval?: EvalRecord }).eval ?? {};
        counts.cases++;
        if (state === 'passed') counts.passed++; else if (state === 'failed') counts.failed++; else counts.skipped++;
        telemetry.event('eval.case', {
          props: { ...run, suite, case: test.fullName, state, error: errors?.[0]?.message?.slice(0, 4000), ...meta.props },
          metrics: { duration_ms: test.diagnostic()?.duration, passed: state === 'passed' ? 1 : 0, ...meta.metrics },
          content: meta.inputs === undefined && meta.outputs === undefined ? undefined : { inputs: meta.inputs, outputs: meta.outputs }
        });
      }
    }
    telemetry.event('eval.run', {
      props: { ...run, suites: [...suites].sort().join(',') },
      metrics: { ...counts, pass_rate: counts.cases - counts.skipped ? counts.passed / (counts.cases - counts.skipped) : 0, duration_ms: Date.now() - this.started }
    });
    await telemetry.flush();
    console.log(`[eval] Sent run ${run.run_id} (${counts.passed}/${counts.cases} passed) to Application Insights.`);
  }
}
