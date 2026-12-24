import 'dotenv/config';
import type { Reporter, TestModule } from 'vitest/node';
import { telemetry } from '../../src/telemetry.js';
import type { EvalRecord } from './record.js';
import { runMetadata, suiteOf, telemetryOptions } from './setup-options.js';

/** Sends one eval.case per test and one eval.run summary to Application Insights. */
export default class EvalReporter implements Reporter {
  private started = Date.now();
  onTestRunStart() { this.started = Date.now(); }
  async onTestRunEnd(modules: ReadonlyArray<TestModule>, unhandled: ReadonlyArray<{ message?: string }> = []) {
    if (process.env.EVAL_TELEMETRY === 'false') return;
    await telemetry.start(telemetryOptions());
    if (!telemetry.enabled) { console.log('[eval] Application Insights is not configured; results were not sent.'); return; }
    const run = {
      ...runMetadata(),
      chat_deployment: process.env.AZURE_OPENAI_CHAT_DEPLOYMENT, embedding_deployment: process.env.AZURE_OPENAI_EMBEDDING_DEPLOYMENT,
      agent_deployment: process.env.AGENT_EVAL_DEPLOYMENT || process.env.AZURE_OPENAI_CHAT_DEPLOYMENT, repeat: process.env.EVAL_REPEAT
    };
    const counts = { cases: 0, passed: 0, failed: 0, skipped: 0 }, suites = new Set<string>();
    const withheld = (message?: string) => message && !telemetry.content ? 'Message withheld (TELEMETRY_CONTENT=false).' : message?.slice(0, 4000);
    // A setup or collection error (such as the Cosmos DB guard) fails the file before any case runs; count it as a failed case.
    const failure = (suite: string, name: string, message?: string) => {
      counts.cases++; counts.failed++;
      telemetry.event('eval.case', { props: { ...run, suite, case: name, state: 'failed', error: withheld(message) }, metrics: { passed: 0 } });
    };
    for (const module of modules) {
      const suite = suiteOf(module.moduleId);
      suites.add(suite);
      for (const error of module.errors()) failure(suite, '(file setup)', error.message);
      for (const test of module.children.allTests()) {
        const { state, errors } = test.result() as { state: string; errors?: { message?: string }[] };
        const meta = (test.meta() as { eval?: EvalRecord }).eval ?? {};
        // Assertion messages quote expected and received memory values and provider text.
        counts.cases++;
        if (state === 'passed') counts.passed++; else if (state === 'failed') counts.failed++; else counts.skipped++;
        telemetry.event('eval.case', {
          props: { ...run, suite, case: test.fullName, state, error: withheld(errors?.[0]?.message), ...meta.props },
          metrics: { duration_ms: test.diagnostic()?.duration, passed: state === 'passed' ? 1 : 0, ...meta.metrics },
          content: meta.inputs === undefined && meta.outputs === undefined ? undefined : { inputs: meta.inputs, outputs: meta.outputs }
        });
      }
    }
    for (const error of unhandled) failure('run', '(unhandled error)', error.message);
    telemetry.event('eval.run', {
      props: { ...run, suites: [...suites].sort().join(',') },
      metrics: { ...counts, pass_rate: counts.cases - counts.skipped ? counts.passed / (counts.cases - counts.skipped) : 0, duration_ms: Date.now() - this.started }
    });
    await telemetry.flush();
    console.log(`[eval] Sent run ${run.run_id} (${counts.passed}/${counts.cases} passed) to Application Insights.`);
  }
}
