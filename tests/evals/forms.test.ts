import { describe, expect, it } from 'vitest';
import type { Field } from '../../src/models.js';
import { context, extraction } from '../helpers.js';
import { recordEval } from './record.js';
import { syntheticVault } from './vault.js';

// A pre-anesthesia style intake for a child, answered by a parent. Field keys
// use letters only so a numeric answer like 0 can only match its own value.
const origin = 'https://forms.example';
const device = '00000000-0000-4000-8000-0000000000d1';
const key = (n: number) => 'f'.repeat(56) + ('abcdef'[Math.floor(n / 6)]! + 'abcdef'[n % 6]!).repeat(4);
const answers: { label: string; value: string | number; display?: string }[] = [
  { label: 'Currently taking medication', value: 'Yes' },
  { label: 'Medication 1', value: 'Albuterol' },
  { label: 'Medication 2', value: 'Budesonide' },
  { label: 'Medication, food or latex allergies', value: 'No' },
  { label: 'Emergency room visits in the last year', value: 0 },
  { label: 'Weight', value: '18 kg' },
  { label: 'Preferred form of medication', value: 'L', display: 'Liquid' },
  { label: 'Other concerns', value: '' }
];
const events = (): Field[] => answers.map((a, i) => ({
  event_id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, device_id: device, sequence: i + 1, field_key: key(i),
  label: a.label, value: a.value, ...(a.display ? { display: a.display } : {}), input_type: 'text',
  observed_at: '2026-12-20T15:00:00Z', page_path: '/intake', origin: 'user'
}));
// The line finalize_form writes for each field, which grounds the extracted claim.
const line = (i: number) => {
  const a = answers[i]!;
  return `${a.label} [${key(i)}]: ${JSON.stringify(a.display ? { value: a.value, display: a.display } : a.value)}`;
};

describe('health form capture', () => {
  it('keeps drafts out of memory, then promotes exact answers, negatives, zeroes and units on finalize', async () => {
    const { actor, memory, forms, ai, person } = await syntheticVault();
    const child = await person('Mia');
    const session = await forms.start(actor, 'Pre-anesthesia history', origin, child);
    const { capture_token } = await forms.pair(session.pairing_code, origin);
    expect(await forms.capture(capture_token, { events: events() })).toMatchObject({ accepted: answers.length });

    // Drafts are never facts or reusable history.
    expect((await memory.lookup(actor, 'medication', 2, { mode: 'fast', subject_id: child })).claims).toEqual([]);
    expect((await forms.history(actor, { subject_id: child })).fields).toEqual([]);
    const draft = await forms.get(actor, session.session_id);
    expect(draft.fields).toHaveLength(answers.length);
    expect(draft.fields.find(f => f.label === 'Preferred form of medication')).toMatchObject({ value: 'L', display: 'Liquid' });

    // Finalize waits for the extension's final snapshot.
    expect(await forms.finalize(actor, session.session_id, context, crypto.randomUUID())).toMatchObject({ status: 'awaiting_final_snapshot' });
    const { snapshot_challenge } = await forms.status(capture_token);
    await forms.checkpoint(capture_token, snapshot_challenge, 0);

    const claim = (i: number, predicate: string, value: unknown, value_quote: string, extra = {}) =>
      ({ subject_ref: 'child', predicate, value: value as never, quote: line(i), value_quote, domain: 'health', ...extra });
    ai.extractions.push(extraction(child, [
      claim(0, 'currently_taking_medication', true, 'Yes'),
      claim(1, 'current_medication', 'Albuterol', 'Albuterol', { qualifiers: { medication_number: 1 } }),
      claim(2, 'current_medication', 'Budesonide', 'Budesonide', { qualifiers: { medication_number: 2 } }),
      claim(3, 'medication_food_or_latex_allergies', false, 'No', { modality: 'negated' }),
      claim(4, 'emergency_room_visits_last_year', 0, '0'),
      claim(5, 'weight', 18, '18 kg', { qualifiers: { unit: 'kg' } }),
      claim(6, 'preferred_medication_form', 'Liquid', 'Liquid')
    ], [{ ref: 'child', existing_id: child, kind: 'person', name: 'Mia', aliases: [] }]));
    const saved = await forms.finalize(actor, session.session_id, context, crypto.randomUUID()) as { status: string; claim_ids: string[] };
    expect(saved).toMatchObject({ status: 'saved', claim_ids: expect.any(Array) });
    expect(saved.claim_ids).toHaveLength(7);

    const fast = (question: string) => memory.lookup(actor, question, 2, { mode: 'fast', subject_id: child });
    // Fast lookup also returns other "medication" answers; the retrieval eval measures ranking precision.
    const meds = await fast('current medication'), listed = meds.claims.filter(c => c.predicate === 'current_medication');
    expect(listed.map(c => c.value).sort()).toEqual(['Albuterol', 'Budesonide']);
    expect(meds.conflicts).toEqual([]);
    expect((await fast('allergies')).claims).toMatchObject([{ value: false, modality: 'negated', subject_id: child }]);
    expect((await fast('emergency room visits')).claims).toMatchObject([{ value: 0 }]);
    expect((await fast('weight')).claims).toMatchObject([{ value: 18, qualifiers: { unit: 'kg' } }]);
    for (const c of listed) expect(meds.evidence).toContainEqual(expect.objectContaining({ claim_id: c.id, form_session_id: session.session_id }));

    // Finalized answers become prior-answer history, including the blank one.
    const history = await forms.history(actor, { subject_id: child, labels: ['medication'] });
    expect(history.fields.map(f => f.label).sort()).toEqual(
      ['Currently taking medication', 'Medication 1', 'Medication 2', 'Medication, food or latex allergies', 'Preferred form of medication']);
    expect((await forms.history(actor, { subject_id: child, labels: ['concerns'] })).fields).toMatchObject([{ value: '' }]);

    recordEval({ inputs: answers, outputs: { claims: saved.claim_ids.length, medications: meds.claims.map(c => c.value) },
      metrics: { fields: answers.length, promoted: saved.claim_ids.length, conflicts: meds.conflicts.length,
        medication_precision: listed.length / meds.claims.length } });
  });

  it('cannot finalize a form whose answers changed after the final snapshot', async () => {
    const { actor, forms } = await syntheticVault();
    const session = await forms.start(actor, 'Pre-anesthesia history', origin);
    const { capture_token } = await forms.pair(session.pairing_code, origin);
    const [first, second] = events();
    await forms.capture(capture_token, { events: [first!] });
    await forms.finalize(actor, session.session_id, context, crypto.randomUUID());
    const { snapshot_challenge } = await forms.status(capture_token);
    await forms.checkpoint(capture_token, snapshot_challenge, 0);
    await forms.capture(capture_token, { events: [second!] });
    expect(await forms.finalize(actor, session.session_id, context, crypto.randomUUID())).toMatchObject({ status: 'awaiting_final_snapshot' });
  });
});
