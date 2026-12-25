import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { telemetry, type TelemetryItem } from '../src/telemetry.js';
import { MemoryError } from '../src/errors.js';
import { context, extraction } from './helpers.js';
import { syntheticVault } from './evals/vault.js';

let items: TelemetryItem[] = [], stop = () => {};
const listen = () => { stop(); items = []; stop = telemetry.listen(item => items.push(item)); };
afterEach(() => stop());
const steps = () => items.filter(i => i.name === 'write.stage').map(i => i.properties.stage);

describe('write-path telemetry', () => {
  it('reports extract, plan, commit and the rebuilt levels for a saved fact', async () => {
    const vault = await syntheticVault();
    listen();
    await vault.fact('I live in Dublin.', 'residence', 'Dublin');
    expect(steps()).toEqual(['extract', 'plan', 'commit', 'result']);
    const [extract, plan, commit, result] = items.filter(i => i.name === 'write.stage');
    expect(extract!.measurements).toMatchObject({ claims: 1, new_entities: 0, corrections: 0 });
    expect(plan!.properties.outcome).toBe('save');
    expect(plan!.measurements).toMatchObject({ claims: 1, targeted: 0, duplicates: 0 });
    expect(commit!).toMatchObject({ properties: { via: 'direct' }, measurements: { claims: 1, superseded: 0 } });
    expect(result!.properties.outcome).toBe('saved');
    expect(items.find(i => i.name === 'view.rebuild')!.measurements).toMatchObject({ claims: 1, topics: 1, entries: 1, summaries: 1, overflow: 0 });
  });

  it('reports a correction as needing approval, and its commit only once approved', async () => {
    const vault = await syntheticVault();
    const old = await vault.fact('I live in Dublin.', 'residence', 'Dublin');
    listen();
    const result = await vault.write('Correction: I live in Cork.', { quote: 'I live in Cork.', predicate: 'residence', value: 'Cork', value_quote: 'Cork', change: 'correction', replaces: [old.id] });
    expect(result.status).toBe('approval_required');
    expect(items.find(i => i.properties.stage === 'plan')!).toMatchObject({ properties: { outcome: 'approval_required' }, measurements: { targeted: 1 } });
    expect(steps()).toEqual(['extract', 'plan', 'result']);
    expect(items.at(-1)!.properties.outcome).toBe('approval_required');
    listen();
    await vault.memory.decide(vault.actor, result.proposal_id, 'approve', 'Correction: I live in Cork.');
    expect(items.filter(i => i.name === 'write.stage')).toEqual([expect.objectContaining({ properties: expect.objectContaining({ stage: 'commit', via: 'approval' }), measurements: expect.objectContaining({ claims: 1, superseded: 1 }) })]);
  });

  it('counts a target superseded by duplicate corrections once', async () => {
    const vault = await syntheticVault();
    const old = await vault.fact('I live in Dublin.', 'residence', 'Dublin');
    const cork = { quote: 'I live in Cork.', predicate: 'residence', value: 'Cork', value_quote: 'Cork', change: 'correction' as const, replaces: [old.id] };
    const result = await vault.write('Correction: I live in Cork. I live in Cork.', cork, cork);
    listen();
    await vault.memory.decide(vault.actor, result.proposal_id, 'approve', 'Correction: I live in Cork.');
    expect(items.find(i => i.properties.stage === 'commit')!.measurements).toMatchObject({ claims: 1, superseded: 1 });
  });

  it('reports a rejected request key as a failed attempt and a replay as none', async () => {
    const vault = await syntheticVault();
    listen();
    await expect(vault.memory.remember(vault.actor, 'I live in Dublin.', context, 'not-a-uuid')).rejects.toMatchObject({ code: 'invalid_request_key' });
    expect(items.filter(i => i.name === 'write.stage').map(i => i.properties)).toEqual([expect.objectContaining({ stage: 'result', outcome: 'failed', step: 'reserve', error_code: 'invalid_request_key' })]);
    const key = randomUUID();
    vault.ai.extractions.push(extraction(vault.self, [{ quote: 'I live in Dublin.', predicate: 'residence', value: 'Dublin', value_quote: 'Dublin' }]));
    await vault.memory.remember(vault.actor, 'I live in Dublin.', context, key);
    listen();
    expect((await vault.memory.remember(vault.actor, 'I live in Dublin.', context, key)).status).toBe('saved');
    expect(steps()).toEqual([]);
  });

  it('does not count a write again when another attempt finished it during extraction', async () => {
    const vault = await syntheticVault(), key = randomUUID(), extract = vault.ai.extract.bind(vault.ai);
    const finished = { status: 'saved', claim_ids: [] };
    // The lease expired and another attempt stored this request while this one was extracting.
    vault.ai.extract = async (...args) => {
      const result = await extract(...args);
      await vault.memory.db.withVault(vault.actor, true, async tx => tx.set('operations', key, { result: finished, lease_until: null }));
      return result;
    };
    vault.ai.extractions.push(extraction(vault.self, [{ quote: 'I live in Dublin.', predicate: 'residence', value: 'Dublin', value_quote: 'Dublin' }]));
    listen();
    expect(await vault.memory.remember(vault.actor, 'I live in Dublin.', context, key)).toEqual(finished);
    expect(steps()).toEqual(['extract', 'plan']);
  });

  it('keeps another attempt\'s result when a clarification finds the request already finished', async () => {
    const vault = await syntheticVault(), key = randomUUID(), extract = vault.ai.extract.bind(vault.ai);
    const finished = { status: 'saved', claim_ids: [] };
    vault.ai.extract = async (...args) => {
      const result = await extract(...args);
      await vault.memory.db.withVault(vault.actor, true, async tx => tx.set('operations', key, { result: finished, lease_until: null }));
      return result;
    };
    vault.ai.extractions.push({ clarification: 'Who is he?', entities: [], claims: [] });
    listen();
    expect(await vault.memory.remember(vault.actor, 'He changed his number.', context, key)).toEqual(finished);
    expect(await vault.memory.db.withVault(vault.actor, false, async tx => (await tx.get('operations', key))?.result)).toEqual(finished);
    expect(steps()).toEqual(['extract']);
  });

  it('does not report a commit when the storing transaction fails', async () => {
    const vault = await syntheticVault(), withVault = vault.memory.db.withVault.bind(vault.memory.db);
    let writes = 0;
    vault.memory.db.withVault = (async (actor: any, write: boolean, run: any) => {
      const result = await withVault(actor, write, run);
      // The first write reserves the request; the second stores the plan.
      if (write && ++writes === 2) throw new MemoryError('concurrent_change', 'Simulated conflict.', 409);
      return result;
    }) as typeof withVault;
    listen();
    await expect(vault.fact('I live in Dublin.', 'residence', 'Dublin')).rejects.toThrow();
    expect(steps()).toEqual(['extract', 'plan', 'result']);
    expect(items.at(-1)!.properties).toMatchObject({ outcome: 'failed', step: 'commit', error_code: 'concurrent_change' });
  });

  it('reports a failure to store a clarification as a commit failure', async () => {
    const vault = await syntheticVault(), withVault = vault.memory.db.withVault.bind(vault.memory.db);
    let writes = 0;
    vault.memory.db.withVault = (async (actor: any, write: boolean, run: any) => {
      const result = await withVault(actor, write, run);
      if (write && ++writes === 2) throw new MemoryError('concurrent_change', 'Simulated conflict.', 409);
      return result;
    }) as typeof withVault;
    vault.ai.extractions.push({ clarification: 'Who is he?', entities: [], claims: [] });
    listen();
    await expect(vault.memory.remember(vault.actor, 'He changed his number.', context, randomUUID())).rejects.toThrow();
    expect(items.at(-1)!.properties).toMatchObject({ outcome: 'failed', step: 'commit', error_code: 'concurrent_change' });
  });

  it('reports the step and error code of a rejected write', async () => {
    const vault = await syntheticVault();
    listen();
    vault.ai.extractions.push({ clarification: null, entities: [], claims: [{ subject_ref: vault.self, predicate: 'residence', object_ref: null, value: 'Paris', domain: 'identity',
      valid_from: null, valid_to: null, modality: 'asserted', qualifiers: {}, quote: 'I live in Paris.', value_quote: 'Paris', change: 'add', replaces: [] }] });
    await expect(vault.memory.remember(vault.actor, 'I moved.', context, randomUUID())).rejects.toMatchObject({ code: 'ungrounded_claim' });
    expect(items.find(i => i.properties.stage === 'result')!.properties).toMatchObject({ outcome: 'failed', step: 'plan', error_code: 'ungrounded_claim' });
  });
});
