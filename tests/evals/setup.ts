import 'dotenv/config';
import { afterAll, beforeEach, expect } from 'vitest';
import { telemetry } from '../../src/telemetry.js';
import { runMetadata, startTelemetry, suiteOf } from './setup-options.js';

// The Cosmos DB block (tests/evals/no-cosmos.ts) runs first; see config.ts.
// Worker-side setup: service telemetry (tool calls, search stages, model calls)
// emitted during an eval carries the run, suite and case it belongs to.
if (process.env.EVAL_TELEMETRY !== 'false') await startTelemetry();
// Run and suite first, so model calls in beforeAll (seeding a vault) are attributed too; the case is added per test.
const suite = suiteOf(expect.getState().testPath ?? '');
telemetry.setBase({ ...runMetadata(), suite });
// The case matches the reporter's eval.case name: describe groups and the test name, without the file.
beforeEach(ctx => telemetry.setBase({ ...runMetadata(), suite: suiteOf(ctx.task.file.name), case: ctx.task.fullTestName ?? ctx.task.name }));
afterAll(() => telemetry.flush());
