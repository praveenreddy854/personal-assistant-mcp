import 'dotenv/config';
import { afterAll, beforeEach, vi } from 'vitest';
import { telemetry } from '../../src/telemetry.js';
import { suiteOf, telemetryOptions } from './setup-options.js';

// Evals use in-memory vaults only. Refuse to create any Cosmos DB client so no
// eval (including agent scenarios that call forget) can reach a real account,
// even when the signed-in Azure identity has data access.
vi.mock('@azure/cosmos', async importOriginal => ({
  ...await importOriginal<typeof import('@azure/cosmos')>(),
  CosmosClient: class {
    constructor() { throw new Error('Evals never connect to Cosmos DB. Use syntheticVault() from tests/evals/vault.ts.'); }
  }
}));
// Fail closed: stop the whole eval file unless the block above is in effect.
const { Database } = await import('../../src/db.js');
let blocked = false;
try { new Database({ endpoint: 'https://example-account.documents.azure.com:443/' }); }
catch (error) { blocked = String(error).includes('Evals never connect'); if (!blocked) throw error; }
if (!blocked) throw new Error('Cosmos DB access is not blocked in this eval run; refusing to run evals.');

// Worker-side setup: service telemetry (tool calls, search stages, model calls)
// emitted during an eval carries the run, suite and case it belongs to.
if (process.env.EVAL_TELEMETRY !== 'false') await telemetry.start(telemetryOptions());
beforeEach(ctx => telemetry.setBase({ run_id: process.env.EVAL_RUN_ID, profile: process.env.EVAL_PROFILE, suite: suiteOf(ctx.task.file.name), case: ctx.task.name }));
afterAll(() => telemetry.flush());
