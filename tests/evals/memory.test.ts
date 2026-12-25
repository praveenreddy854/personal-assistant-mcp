import { describe, expect, it, vi } from 'vitest';
import { profile, syntheticVault } from './vault.js';

type Key = keyof Awaited<ReturnType<typeof profile>>['facts'];
type Case = {
  question: string;
  expected: Key[];
  level?: number;
  mode?: 'fast' | 'keywords';
  domain?: string;
  sam?: boolean;
};

const cases: Case[] = [
  { question: 'What is my DOB?', expected: ['birth'] },
  { question: 'What is my job?', expected: ['job'] },
  { question: 'Which programming languages do I use?', level: 1, expected: ['language'] },
  { question: 'languages', mode: 'fast', domain: 'identity', expected: ['spoken'] },
  { question: 'work', mode: 'fast', level: 1, expected: ['job', 'language', 'desired'] },
  { question: 'birthday', mode: 'fast', sam: true, expected: ['samBirth'] },
  { question: 'birth', mode: 'keywords', expected: ['birth'] },
  { question: 'dependents', expected: ['dependents'] },
  { question: 'smoker', expected: ['smoker'] },
  { question: 'destination', expected: ['trip'] },
  { question: 'desired salary', expected: ['desired'] },
  { question: 'passport number', mode: 'fast', expected: [] }
];

describe('personal memory retrieval', () => {
  it.each(cases)('$question', async ({ question, expected, level = 2, mode, domain, sam }) => {
    const { actor, memory, facts, ai, self, other } = await profile();
    const embed = vi.spyOn(ai, 'embed');
    const result = await memory.lookup(actor, question, level, { mode, domain, subject_id: sam ? other : undefined });
    expect(embed).not.toHaveBeenCalled();
    expect(result).toMatchObject({ mode: expected.length && mode !== 'keywords' ? 'fast' : 'keywords', truncated: false });
    const ids = expected.map(key => facts[key].id).sort();
    expect(result.claims.map(c => c.id).sort()).toEqual(ids);
    expect(result.evidence.map(e => e.claim_id).sort()).toEqual(ids);
    if (mode !== 'keywords' && expected.length) {
      expect(result).toMatchObject({ level, used_claim_ids: expect.arrayContaining(ids), answer: expect.any(String) });
      expect(result).toHaveProperty('used_claim_ids.length', ids.length);
    }
    if (!expected.length) expect(result).toMatchObject({ missing_information: [question] });
    for (const key of expected) {
      const { id, value, source, quote } = facts[key];
      const claim = result.claims.find(c => c.id === id);
      expect(claim).toMatchObject({ subject_id: sam ? other : self, value });
      expect(result.evidence).toContainEqual(expect.objectContaining({
        claim_id: id, source_id: source, relation: 'supports', quote
      }));
      if ('answer' in result) expect(result.answer).toContain(String(value));
      if (key === 'trip') expect(result).toMatchObject({ answer: expect.stringContaining('planned') });
      if (key === 'desired') expect(claim?.qualifiers).toEqual({ application: 'Atlas' });
    }
  });

  it('summarizes only the signed-in member at L0', async () => {
    const { actor, memory, self } = await profile();
    const result = await memory.lookup(actor, 'overview', 0);
    expect(result).toMatchObject({ mode: 'fast', level: 0, truncated: false });
    const counts = { identity: 3, work: 3, health: 1, travel: 1, devices: 1 };
    expect(result).toHaveProperty('topics.length', Object.keys(counts).length);
    for (const [domain, count] of Object.entries(counts)) {
      expect(result).toMatchObject({ topics: expect.arrayContaining([
        expect.objectContaining({ subject_id: self, domain, count })
      ]) });
    }
  });

  it.each([
    { question: 'What laptop do I use?', key: 'inquiry' },
    { question: 'What is my current salary?', key: 'desired' },
    { question: "What is Sam's birthday?", key: 'samBirth' }
  ] as const)('passes relevant evidence to the answer model for "$question"', async ({ question, key }) => {
    const { actor, memory, ai, facts } = await profile();
    await memory.lookup(actor, question, 2);
    expect(ai.answerRecords?.[0].evidence).toContainEqual(expect.objectContaining({
      claim_id: facts[key].id, quote: facts[key].quote, relation: 'supports'
    }));
  });

  it('flags conflicting values instead of silently choosing a preferred contact method', async () => {
    const { actor, memory, write } = await syntheticVault();
    const quote = 'One record lists my preferred contact as email, another says phone.';
    await write(quote, ...['email', 'phone'].map(value => ({
      predicate: 'preferred_contact', value, quote, value_quote: value
    })));
    const result = await memory.lookup(actor, 'preferred contact', 2);
    expect(result).toMatchObject({ mode: 'fast', conflicts: [expect.stringContaining('preferred_contact')] });
    expect(result.claims.map(c => c.value).sort()).toEqual(['email', 'phone']);
  });
});

describe('personal memory over time', () => {
  it('keeps a real move in history and switches residence on the effective day', async () => {
    const { actor, memory, fact, write } = await syntheticVault();
    const old = await fact('I live in Oslo.', 'residence', 'Oslo');
    const text = 'I moved to Lima on 2024-06-01.';
    const edit = await write(text, { predicate: 'residence', value: 'Lima', quote: text, value_quote: 'Lima',
      change: 'transition', valid_from: '2024-06-01', replaces: [old.id] });
    expect(edit.status).toBe('approval_required');
    await memory.decide(actor, edit.proposal_id, 'approve', text);
    const at = async (as_of: string) => (await memory.lookup(actor, 'Where do I live?', 2, { mode: 'fast', as_of })).claims;
    expect(await at('2024-05-31')).toMatchObject([{ id: old.id, status: 'historical', value: 'Oslo', valid_to: '2024-06-01' }]);
    expect(await at('2024-06-01')).toMatchObject([{ status: 'active', value: 'Lima', valid_from: '2024-06-01' }]);
  });

  it('gates a correction, then forgets both versions without losing a co-sourced fact', async () => {
    const { actor, memory, write } = await syntheticVault();
    const quote = 'My birthday is 1991-05-12 and my favorite color is teal.';
    await write(quote,
      { predicate: 'birthday', value: '1991-05-12', value_quote: '1991-05-12', quote },
      { predicate: 'favorite_color', value: 'teal', value_quote: 'teal', quote });
    const birthday = () => memory.lookup(actor, 'birthday', 2, { mode: 'fast' });
    const history = () => memory.lookup(actor, 'birth', 2, { mode: 'keywords', include_corrections: true });
    const original = (await birthday()).claims[0]!;
    const correction = 'I mistyped my DOB. It is 1991-05-21.';
    const edit = await write(correction, { predicate: 'DOB', value: '1991-05-21', value_quote: '1991-05-21',
      quote: correction, change: 'correction', replaces: [original.id] });
    expect(edit.status).toBe('approval_required');
    expect((await birthday()).claims).toMatchObject([{ value: '1991-05-12' }]);
    await memory.decide(actor, edit.proposal_id, 'approve', correction);
    const current = await birthday();
    expect(current.claims).toMatchObject([{ value: '1991-05-21', status: 'active', lineage_id: original.lineage_id }]);
    expect((await history()).claims.map(c => c.status).sort()).toEqual(['active', 'corrected']);
    const forget = await memory.proposeForget(actor, [current.claims[0]!.id], 'Forget my birthday');
    expect((await birthday()).claims).toHaveLength(1);
    await memory.decide(actor, forget.proposal_id, 'approve', 'Forget my birthday');
    expect(await history()).toMatchObject({ claims: [], evidence: [] });
    expect(await birthday()).toMatchObject({ claims: [], evidence: [] });
    const retained = await memory.lookup(actor, 'favorite color', 2);
    expect(retained).toMatchObject({ claims: [{ value: 'teal' }], evidence: [{ redacted: true, quote: expect.stringContaining('teal') }] });
    expect(JSON.stringify(retained)).not.toMatch(/1991-05-(12|21)/);
  });
});

describe('regressions found in real use', () => {
  it('does not flag list items that differ by qualifier as conflicts', async () => {
    const { actor, memory, write } = await syntheticVault();
    const quote = 'Medication 1 — Albuterol. Medication 2 — Budes. Last date Tylenol taken — 12/18/2026. Last date Motrin taken — 12/19/2026.';
    const health = { quote, domain: 'health' };
    await write(quote,
      { ...health, predicate: 'current_medication_form_answer', value: 'Albuterol', value_quote: 'Albuterol', qualifiers: { medication_number: 1 } },
      { ...health, predicate: 'current_medication_form_answer', value: 'Budes', value_quote: 'Budes', qualifiers: { medication_number: 2 } },
      { ...health, predicate: 'last_medication_taken_date_form_answer', value: '2026-12-18', value_quote: '12/18/2026', qualifiers: { medication: 'Tylenol' } },
      { ...health, predicate: 'last_medication_taken_date_form_answer', value: '2026-12-19', value_quote: '12/19/2026', qualifiers: { medication: 'Motrin' } });
    for (const question of ['current medication', 'last medication taken date']) {
      const result = await memory.lookup(actor, question, 2, { mode: 'fast' });
      expect(result.claims.length).toBeGreaterThanOrEqual(2);
      expect(result.conflicts).toEqual([]);
    }
  });

  it('flags different values whose validity overlaps, but not values in separate periods', async () => {
    const { actor, memory, fact } = await syntheticVault();
    await fact('I have lived in Dublin since 2020.', 'residence', 'Dublin', { valid_from: '2020-01-01' });
    await fact('I have lived in Cork since 2021.', 'residence', 'Cork', { valid_from: '2021-01-01' });
    expect((await memory.lookup(actor, 'residence', 2, { mode: 'fast' })).conflicts).toEqual(['Multiple values for residence. Check dates and qualifiers before use.']);
    const later = await syntheticVault();
    await later.fact('My office is in Oslo until 2099-01-01.', 'office', 'Oslo', { valid_to: '2099-01-01' });
    await later.fact('My office moves to Bergen on 2099-01-01.', 'office', 'Bergen', { valid_from: '2099-01-01' });
    const result = await later.memory.lookup(later.actor, 'office', 2, { mode: 'fast' });
    expect(result.claims).toHaveLength(2);
    expect(result.conflicts).toEqual([]);
    // A historical value still overlaps a current one that started before it ended.
    const past = await syntheticVault();
    const dublin = await past.fact('I lived in Dublin until mid-2022.', 'residence', 'Dublin', { valid_from: '2015-01-01' });
    await past.fact('I have lived in Cork since 2021.', 'residence', 'Cork', { valid_from: '2021-01-01' });
    await past.tx.set('claims', dublin.id, { status: 'historical', valid_to: '2022-06-30' });
    expect((await past.memory.lookup(past.actor, 'residence', 2, { mode: 'fast' }) as any).conflicts).toEqual(['Multiple values for residence. Check dates and qualifiers before use.']);
  });

  it("answers relative to the user's local date, not the UTC date", async () => {
    const { actor, memory, ai } = await profile();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T01:30:00Z')); // 20:30 on Dec 22 in New York
    try {
      const answer = vi.spyOn(ai, 'answer');
      await memory.lookup(actor, 'How old am I today?', 2, { mode: 'answer', timezone: 'America/New_York' } as never);
      expect(answer.mock.calls[0]?.[3]).toBe('2026-12-22');
    } finally { vi.useRealTimers(); }
  });
});
