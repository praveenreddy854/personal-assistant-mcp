import 'dotenv/config';
import { afterAll, beforeEach } from 'vitest';
import { telemetry } from '../../src/telemetry.js';
import { runMetadata, suiteOf, telemetryOptions } from './setup-options.js';

// The Cosmos DB block (tests/evals/no-cosmos.ts) runs first; see config.ts.
// Worker-side setup: service telemetry (tool calls, search stages, model calls)
// emitted during an eval carries the run, suite and case it belongs to.
if (process.env.EVAL_TELEMETRY !== 'false') await telemetry.start(telemetryOptions());
beforeEach(ctx => telemetry.setBase({ ...runMetadata(), suite: suiteOf(ctx.task.file.name), case: ctx.task.name }));
afterAll(() => telemetry.flush());
