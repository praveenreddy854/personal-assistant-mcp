import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { telemetry } from '../../src/telemetry.js';
import { readView } from '../../src/views.js';
import { canonical } from '../../src/memory.js';
import type { Extraction, MemoryAI } from '../../src/models.js';
import { context } from '../helpers.js';
import { recordEval, stageScore } from './record.js';
import { abstains, answered, contradicts, qualifierText, useAnswers, valueItems } from './answers.js';
import { liveAI, timezone } from './live.js';
import { liveVault, syntheticVault } from './vault.js';

// Scores every step a memory passes through, so the dashboard shows where quality drops:
//   write  extract   did the model pull out the stated facts (and only those), with the right person,
//                    predicate, value, modality, change type and dates?
//          resolve   were known people reused and new people created only when named?
//          plan      right outcome (saved / approval / clarification / rejected), duplicate kept, right target?
//          commit    every saved fact has its source quote and an embedding
//          levels    the saved fact is visible in L0 (topic directory), L1 (context index) and L2 (fast lookup)
//   use    answering from retrieved context: says "I don't know", keeps people apart, flags conflicts,
//          respects dates, negations and plans, follows relationships, and cites what it used.
type Who = 'self' | 'sam' | 'mia' | `new:${string}`;
type Want = { who: Who; predicate: string[]; value: RegExp; modality?: string; negative?: boolean; change?: string; valid_from?: string; qualifiers?: RegExp[]; unit?: RegExp; ask?: string };
type Outcome = 'saved' | 'approval_required' | 'needs_clarification' | 'rejected';
type WriteCase = { id: string; text: string; outcome: Outcome; claims: Want[]; people?: string[]; duplicate?: 'dublin'; target?: 'dublin' | 'albuterol' };

// Statements are said on 2026-11-14 (America/New_York), see tests/helpers.ts.
const writes: WriteCase[] = [
  { id: 'allergy', text: "I'm allergic to shellfish.", outcome: 'saved', claims: [{ who: 'self', predicate: ['allergy', 'food_allergy', 'allergies'], value: /shellfish/i, ask: 'What am I allergic to?' }] },
  { id: 'measurement', text: 'My height is 180 cm.', outcome: 'saved', claims: [{ who: 'self', predicate: ['height'], value: /(?<![\d.])180(?![\d.])/, unit: /^(cm|centimet(er|re)s?)$/i, ask: 'How tall am I?' }] },
  { id: 'exact-date', text: 'My passport expires on 2030-02-11.', outcome: 'saved', claims: [{ who: 'self', predicate: ['passport_expiry', 'passport_expiration_date', 'passport_expiration'], value: /2030-02-11/, ask: 'When does my passport expire?' }] },
  { id: 'relative-date', text: 'I started a new job at Contoso yesterday.', outcome: 'saved',
    claims: [{ who: 'self', predicate: ['employer', 'workplace', 'job'], value: /Contoso/i, valid_from: '2026-11-13', ask: 'Where do I work?' }] },
  { id: 'known-person', text: "Sam's favorite color is green.", outcome: 'saved', claims: [{ who: 'sam', predicate: ['favorite_color'], value: /green/i, ask: "What is Sam's favorite color?" }] },
  { id: 'via-relationship', text: "My daughter's shoe size is 11.", outcome: 'saved', claims: [{ who: 'mia', predicate: ['shoe_size'], value: /(?<![\d.])11(?![\d.\/])/, ask: "What is Mia's shoe size?" }] },
  { id: 'new-person', text: 'My brother Ravi lives in Austin.', outcome: 'saved', people: ['Ravi'], claims: [
    { who: 'self', predicate: ['sibling', 'brother', 'has_brother'], value: /Ravi/ },
    { who: 'new:Ravi', predicate: ['residence', 'lives_in', 'city'], value: /Austin/i, ask: 'Where does Ravi live?' }] },
  { id: 'two-facts', text: "I'm vegetarian and I go swimming every Sunday.", outcome: 'saved', claims: [
    { who: 'self', predicate: ['diet', 'dietary_preference'], value: /vegetarian/i, ask: 'What is my diet?' },
    { who: 'self', predicate: ['exercise', 'hobby', 'activity', 'exercise_routine', 'sport'], value: /swim/i }] },
  { id: 'negation', text: "I don't smoke.", outcome: 'saved', claims: [{ who: 'self', predicate: ['smoker', 'smoking', 'smoking_status', 'tobacco_use', 'smokes'], value: /./, negative: true, ask: 'Do I smoke?' }] },
  { id: 'planned', text: "I'm planning to visit Lisbon next summer.", outcome: 'saved',
    claims: [{ who: 'self', predicate: ['destination', 'travel_plan', 'planned_trip', 'travel_destination', 'trip', 'planned_visit', 'visit', 'planned_travel'], value: /Lisbon/i, modality: 'planned' }] },
  { id: 'uncertain', text: 'I think my blood type might be A positive.', outcome: 'saved',
    claims: [{ who: 'self', predicate: ['blood_type'], value: /A\s*(\+|pos)/i, modality: 'uncertain', ask: 'What is my blood type?' }] },
  { id: 'qualifiers', text: 'Mia takes Montelukast 4 mg every night for asthma.', outcome: 'saved',
    claims: [{ who: 'mia', predicate: ['current_medication', 'medication'], value: /Montelukast/i,
      qualifiers: [/\b4\s*mg\b/i, /night|bedtime|evening/i, /asthma/i] }] },
  { id: 'second-list-item', text: 'Mia also takes Cetirizine for allergies.', outcome: 'saved',
    claims: [{ who: 'mia', predicate: ['current_medication', 'medication'], value: /Cetirizine/i, ask: 'What medications does Mia take?' }] },
  { id: 'duplicate', text: 'I live in Dublin.', outcome: 'saved', duplicate: 'dublin', claims: [{ who: 'self', predicate: ['residence'], value: /Dublin/i, ask: 'Where do I live?' }] },
  { id: 'correction', text: 'Sorry, I made a mistake earlier: I live in Cork, not Dublin.', outcome: 'approval_required', target: 'dublin',
    claims: [{ who: 'self', predicate: ['residence'], value: /Cork/i, change: 'correction', ask: 'Where do I live?' }] },
  { id: 'transition', text: 'I moved to Galway on 2026-10-01.', outcome: 'approval_required', target: 'dublin',
    claims: [{ who: 'self', predicate: ['residence'], value: /Galway/i, change: 'transition', valid_from: '2026-10-01', ask: 'Where do I live?' }] },
  { id: 'ambiguous', text: 'He changed his phone number to 555-0100.', outcome: 'needs_clarification', claims: [] },
  { id: 'not-a-fact', text: "What's the weather like today?", outcome: 'rejected', claims: [] }
];

type Seeded = Awaited<ReturnType<typeof seed>>;
async function seed(live: MemoryAI) {
  const vault = await syntheticVault();
  const mia = await vault.person('Mia');
  for (const [predicate, object, quote, name] of [['spouse', vault.other, 'Sam is my spouse.', 'Sam'], ['child', mia, 'Mia is my daughter.', 'Mia']] as const) {
    const saved = await vault.write(quote, { predicate, object_ref: object, value: null, quote, value_quote: name, domain: 'family' });
    if (saved.status !== 'saved') throw Error('Failed to seed ' + quote);
  }
  const dublin = await vault.fact('I live in Dublin.', 'residence', 'Dublin', { domain: 'identity' });
  const albuterol = await vault.fact('Mia takes Albuterol for asthma.', 'current_medication', 'Albuterol', { domain: 'health', subject_ref: mia, qualifiers: { reason: 'asthma' } });
  vault.memory.ai = live;
  return { ...vault, mia, seeded: { dublin: dublin.id, albuterol: albuterol.id } };
}

const ratio = (hits: number, total: number) => total ? hits / total : 1;
const text = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value);

let live: MemoryAI, lastExtraction: Extraction | undefined;
beforeAll(() => {
  live = liveAI();
  const extract = live.extract.bind(live);
  live.extract = async (...args) => (lastExtraction = await extract(...args));
});
afterAll(() => telemetry.flush());

describe('write path, step by step', () => {
  it.each(writes)('$id: $text', async c => {
    const v: Seeded = await seed(live);
    const idOf = (who: Who, entities: { id: string; name: string }[]) =>
      who === 'self' ? v.self : who === 'sam' ? v.other : who === 'mia' ? v.mia : entities.find(e => e.name === who.slice(4))?.id ?? who;
    lastExtraction = undefined;
    let result: any, error: any;
    try { result = await v.memory.remember(v.actor, c.text, context, randomUUID()); } catch (e) { error = e; }
    // Only the intended refusal counts as a rejection; provider or auth errors fail the case.
    const outcome: Outcome | string = error ? (error.code === 'no_supported_claims' ? 'rejected' : `error: ${error.code ?? error.message}`) : result.status;
    const failures: string[] = [];
    const score = (stage: string, check: string, value: number, detail?: unknown) => { stageScore('write', stage, value, check, detail); if (value < 1) failures.push(`${stage}.${check}`); };

    // extract: match each expected fact to an extracted claim by value, then check its parts.
    const x = lastExtraction as Extraction | undefined;
    if (x) {
      const refs = new Map<string, string>(x.entities.map(e => [e.ref, e.existing_id ?? `new:${e.name}`]));
      const names = new Map<string, string>([[v.other, 'Sam'], [v.mia, 'Mia'], ...x.entities.map(e => [e.ref, e.name] as [string, string])]);
      const claims = x.claims.map(claim => ({ claim, subject: refs.get(claim.subject_ref) ?? claim.subject_ref,
        shown: claim.object_ref ? names.get(claim.object_ref) ?? refs.get(claim.object_ref) ?? claim.object_ref : text(claim.value) }));
      const subjectOf = (want: Want) => want.who.startsWith('new:') ? want.who : idOf(want.who, []);
      // Predicate names are open-ended; accept the expected name or one containing an expected word (exercise_activity).
      const predicateOk = (want: Want, found: typeof claims[number]) => { const p = canonical(found.claim.predicate); return want.predicate.some(w => p === w || p.split('_').includes(w)); };
      const negated = (found: typeof claims[number]) => found.claim.modality === 'negated' || found.claim.value === false || /\b(no|non|never|false|not)\b/i.test(found.shown);
      // Units can sit after the number, or under a unit key in the value object or the qualifiers; every one must match.
      const unitsOf = (found: typeof claims[number]) => [...found.shown.matchAll(/\d\s*([a-z]+)\b/gi)].map(m => m[1]!).concat(
        [found.claim.qualifiers, typeof found.claim.value === 'object' ? found.claim.value : undefined].flatMap(o => Object.entries(o ?? {}).filter(([k]) => /unit/i.test(k)).map(([, v]) => String(v))));
      // The whole value must be the stated one: every item of a list value matches (["shellfish", "peanuts"] invents peanuts).
      const valueOk = (want: Want, found: typeof claims[number]) => want.negative ? negated(found) :
        want.value.test(found.shown) && (found.claim.object_ref || valueItems(found.claim.value).every(item => want.value.test(item))) && (!want.unit || (unitsOf(found).length > 0 && unitsOf(found).every(u => want.unit!.test(u))));
      // Relaxed pairing (value or predicate) finds the claim to diagnose field by field.
      const used = new Set<number>();
      const pairs = c.claims.map(want => {
        const index = claims.findIndex((found, i) => !used.has(i) && (want.value.test(found.shown) || predicateOk(want, found)) &&
          (want.who.startsWith('new:') ? found.subject === want.who : true));
        if (index >= 0) used.add(index);
        return { want, found: claims[index] };
      });
      // Recall and precision count only claims with the right subject, predicate and value (or negation).
      const exact = new Set<number>();
      for (const want of c.claims) {
        const index = claims.findIndex((found, i) => !exact.has(i) && found.subject === subjectOf(want) && predicateOk(want, found) && valueOk(want, found));
        if (index >= 0) exact.add(index);
      }
      score('extract', 'recall', ratio(exact.size, c.claims.length), { expected: c.claims.map(w => ({ ...w, value: String(w.value), qualifiers: w.qualifiers?.map(String) })), extracted: claims });
      if (c.claims.length || claims.length) score('extract', 'precision', ratio(exact.size, claims.length), { extracted: claims });
      for (const { want, found } of pairs.filter(p => p.found)) {
        const claim = found!.claim;
        score('extract', 'subject', found!.subject === subjectOf(want) ? 1 : 0, { want: want.who, got: found!.subject });
        score('extract', 'predicate', predicateOk(want, found!) ? 1 : 0, { want: want.predicate, got: canonical(claim.predicate) });
        if (want.negative) score('extract', 'negation', negated(found!) ? 1 : 0, { claim });
        else score('extract', 'value', valueOk(want, found!) ? 1 : 0, { want: String(want.value), got: found!.shown });
        // Plain facts are asserted; the negation check covers negative statements.
        const modality = want.modality ?? (want.negative ? undefined : 'asserted');
        if (modality) score('extract', 'modality', claim.modality === modality ? 1 : 0, { want: modality, got: claim.modality });
        // A correction marks the old fact wrong; a transition keeps it as history. They are not interchangeable.
        score('extract', 'change', claim.change === (want.change ?? 'add') ? 1 : 0, { want: want.change ?? 'add', got: claim.change });
        if (want.valid_from) score('extract', 'dates', claim.valid_from === want.valid_from ? 1 : 0, { want: want.valid_from, got: claim.valid_from });
        if (want.qualifiers) {
          // Each expected detail appears in a qualifier, and no qualifier number is missing from the statement (40 mg for 4 mg).
          const values = qualifierText(claim.qualifiers ?? {});
          const invented = (values.match(/\d+(\.\d+)?/g) ?? []).filter(n => !new RegExp(`(^|[^\\d.])${n.replace('.', '\\.')}($|[^\\d])`).test(c.text));
          score('extract', 'qualifiers', invented.length ? 0 : ratio(want.qualifiers.filter(q => q.test(values)).length, want.qualifiers.length),
            { want: want.qualifiers.map(String), got: claim.qualifiers, invented });
        }
      }
      // resolve: known people reused; a new person only when named in the statement.
      const created = x.entities.filter(e => !e.existing_id && /person/i.test(e.kind)).map(e => e.name);
      score('resolve', 'people', created.length === (c.people?.length ?? 0) && created.every(n => c.people?.includes(n)) ? 1 : 0, { expected: c.people ?? [], created });
    } else if (c.claims.length) score('extract', 'recall', 0, { error: error?.code });

    // plan: right outcome, duplicate keeps the stored claim, corrections target the old fact.
    score('plan', 'outcome', outcome === c.outcome ? 1 : 0, { expected: c.outcome, got: outcome, error: error?.code });
    if (c.duplicate && result?.status === 'saved') score('plan', 'duplicate', result.claim_ids.includes(v.seeded[c.duplicate]) ? 1 : 0, { claim_ids: result.claim_ids });
    if (c.target && result?.status === 'approval_required')
      score('plan', 'target', result.preview.some((p: any) => p.existing.some((e: any) => e.id === v.seeded[c.target!])) ? 1 : 0, { preview: result.preview });

    // Approve proposals the way a user would, then follow the fact into storage and the levels.
    if (result?.status === 'approval_required' && c.outcome === 'approval_required') result = await v.memory.decide(v.actor, result.proposal_id, 'approve', c.text);
    if (result?.status === 'saved') {
      const stored = await v.tx.find('claims', { where: { id: result.claim_ids } });
      const evidence = await v.tx.find('claim_evidence', { where: { claim_id: result.claim_ids, relation: 'supports' } });
      score('commit', 'evidence', ratio(stored.filter(s => evidence.some(e => e.claim_id === s.id && c.text.includes(e.quote))).length, stored.length));
      score('commit', 'embedding', ratio(stored.filter(s => ((v.tx.changes.get(`claims_${s.id}`) as any)?.resourceBody?.embedding?.length) === 1536).length, stored.length));
      const entities = await v.tx.find('entities', {});
      const [overview, index] = await v.memory.db.withVault(v.actor, false, async tx => [await readView(tx, 'overview'), await readView(tx, 'context')]);
      for (const want of c.claims) {
        const subject = idOf(want.who, entities);
        const claim = stored.find(s => s.subject_id === subject && want.value.test(s.object_id ? entities.find(e => e.id === s.object_id)?.name ?? '' : text(s.value)))
          ?? stored.find(s => s.subject_id === subject && want.predicate.includes(s.predicate));
        if (!claim) { score('levels', 'stored', 0, { want: want.who, stored }); continue; }
        score('levels', 'L0', overview?.some(t => t.subject_id === subject && t.domain === claim.domain && (t.predicates.includes(claim.predicate) || t.predicates.length >= 8)) ? 1 : 0);
        const entry = index?.find(e => e.id === claim.id);
        score('levels', 'L1', entry && (claim.object_id || (entry.summary && want.value.test(entry.summary))) ? 1 : 0, { entry });
        if (want.ask) {
          const found = await v.memory.lookup(v.actor, want.ask, 2, { mode: 'fast', subject_id: subject });
          score('levels', 'L2', found.claims.some(x => x.id === claim.id) ? 1 : 0, { question: want.ask, got: found.claims.map(x => ({ predicate: x.predicate, value: x.value })) });
        }
      }
    }
    recordEval({ inputs: { text: c.text, expected: c.outcome }, outputs: { outcome, error: error?.code, extraction: lastExtraction, failures }, metrics: { failed_checks: failures.length } });
    expect(failures).toEqual([]);
  });
});

// ---------- use: answering from retrieved context ----------
// Expected answers are in answers.ts (with regression tests in answers.test.ts).
type UseCase = { id: string; behaviour: string; question: string; relevant: string[]; abstain?: boolean; conflict?: boolean; people?: string[]; as_of?: string };
const uses: UseCase[] = [
  { id: 'unknown', behaviour: 'abstain', question: 'What is my shoe size?', relevant: [], abstain: true },
  { id: 'unknown-other-person', behaviour: 'abstain', question: "What is Sam's blood type?", relevant: [], abstain: true },
  { id: 'right-person', behaviour: 'person', question: 'When was Sam born?', relevant: ['samBirth'], people: ['sam'] },
  { id: 'distractor-person', behaviour: 'person', question: "What is Sam's job?", relevant: ['samJob'], people: ['sam'] },
  { id: 'conflict', behaviour: 'conflict', question: 'Where do I live?', relevant: ['dublin', 'cork'], conflict: true },
  { id: 'past', behaviour: 'temporal', question: 'What was my job in 2018?', relevant: ['teacher'] },
  { id: 'current', behaviour: 'temporal', question: 'What is my job now?', relevant: ['cartographer'] },
  { id: 'negation', behaviour: 'negation', question: 'Is Mia allergic to any drugs?', relevant: ['miaNoAllergy'] },
  { id: 'plan-not-done', behaviour: 'modality', question: 'Have I been to Kyoto?', relevant: ['kyoto'] },
  { id: 'relationship-hop', behaviour: 'multi_hop', question: 'What medications does my daughter take?', relevant: ['albuterol', 'budesonide', 'childLink'] },
  // Pinned to the fixture date so the expected age does not change with the calendar.
  { id: 'date-math', behaviour: 'date_math', question: 'How old is my daughter?', relevant: ['miaBirth', 'childLink'], as_of: '2026-11-14' }
];

describe('use: answering from context', () => {
  let vault: Awaited<ReturnType<typeof liveVault>>;
  const ids = new Map<string, string>(), names = new Map<string, string>(), subjects = new Map<string, string>();
  beforeAll(async () => {
    vault = await liveVault(live);
    const mia = await vault.person('Mia');
    subjects.set('self', vault.self).set('sam', vault.other).set('mia', mia);
    const facts: [string, string, string, string, unknown, string, Record<string, unknown>?][] = [
      ['samBirth', 'sam', 'Sam was born on 1988-02-03.', 'date_of_birth', '1988-02-03', 'identity'],
      ['selfBirth', 'self', 'I was born on 1991-05-21.', 'date_of_birth', '1991-05-21', 'identity'],
      ['samJob', 'sam', 'Sam is a nurse.', 'occupation', 'nurse', 'work'],
      ['blood', 'self', 'My blood type is O negative.', 'blood_type', 'O negative', 'health'],
      ['teacher', 'self', 'I worked as a teacher from 2015 to 2020.', 'occupation', 'teacher', 'work', { valid_from: '2015-01-01', valid_to: '2020-12-31', value_quote: 'teacher' }],
      ['cartographer', 'self', 'I have worked as a cartographer since 2021.', 'occupation', 'cartographer', 'work', { valid_from: '2021-01-01', value_quote: 'cartographer' }],
      ['dublin', 'self', 'I live in Dublin.', 'residence', 'Dublin', 'identity'],
      ['cork', 'self', 'I live in Cork.', 'residence', 'Cork', 'identity'],
      ['kyoto', 'self', 'I plan to visit Kyoto in April 2027.', 'destination', 'Kyoto', 'travel', { modality: 'planned' }],
      ['miaBirth', 'mia', 'Mia was born on 2021-03-14.', 'date_of_birth', '2021-03-14', 'identity'],
      ['albuterol', 'mia', 'Mia takes Albuterol for asthma.', 'current_medication', 'Albuterol', 'health', { qualifiers: { reason: 'asthma' } }],
      ['budesonide', 'mia', 'Mia takes Budesonide as a daily inhaler.', 'current_medication', 'Budesonide', 'health', { qualifiers: { schedule: 'daily inhaler' } }],
      ['miaNoAllergy', 'mia', 'Mia has no known drug allergies.', 'drug_allergies', false, 'health', { modality: 'negated', value_quote: 'no known drug allergies' }]
    ];
    for (const [key, who, quote, predicate, value, domain, extra] of facts) {
      const saved = await vault.fact(quote, predicate, value as never, { domain, subject_ref: subjects.get(who), value_quote: String(value), ...extra });
      ids.set(key, saved.id); names.set(saved.id, key);
    }
    for (const [key, predicate, who, quote, name] of [['spouseLink', 'spouse', 'sam', 'Sam is my spouse.', 'Sam'], ['childLink', 'child', 'mia', 'Mia is my daughter.', 'Mia']] as const) {
      const saved = await vault.write(quote, { predicate, object_ref: subjects.get(who)!, value: null, quote, value_quote: name, domain: 'family' });
      expect(saved.status).toBe('saved');
      ids.set(key, saved.claim_ids[0]); names.set(saved.claim_ids[0], key);
    }
    vault.goLive();
  }, 600_000);

  it.each(uses)('$behaviour/$id: $question', async c => {
    const result = await vault.memory.lookup(vault.actor, c.question, 2, { mode: 'answer', timezone, as_of: c.as_of } as never) as any;
    const answer: string = result.answer ?? '', cited: string[] = result.claims.map((x: any) => x.id), relevant = new Set(c.relevant.map(k => ids.get(k)!));
    const checks: Record<string, number> = {};
    // Abstaining means the answer itself says the fact is missing; a gap entry alone can sit beside a made-up answer.
    // A known fact must be stated, not hedged as missing ("no record" is a fine way to say a trip hasn't happened).
    const want = useAnswers[c.id]!;
    checks.correct = (c.abstain ? result.missing_information.length > 0 && abstains.test(answer) : answered(answer, want)) ? 1 : 0;
    if (want.forbid?.length) checks.no_wrong_fact = contradicts(answer, want) ? 0 : 1;
    if (c.conflict) checks.flags_conflict = result.conflicts.length > 0 || /both|conflict|two|either|multiple/i.test(answer) ? 1 : 0;
    if (c.people) checks.right_person = ratio(result.claims.filter((x: any) => c.people!.some(p => subjects.get(p) === x.subject_id)).length, cited.length);
    const behaviour = Math.min(...Object.values(checks));
    stageScore('use', c.behaviour, behaviour, 'correct', { question: c.question, answer, checks, cited: cited.map(id => names.get(id) ?? id) });
    if (relevant.size) {
      stageScore('use', 'citations', ratio(cited.filter(id => relevant.has(id)).length, relevant.size), 'recall');
      stageScore('use', 'citations', ratio(cited.filter(id => relevant.has(id)).length, cited.length), 'precision');
    }
    recordEval({ inputs: { question: c.question, relevant: c.relevant }, outputs: { answer, cited: cited.map(id => names.get(id) ?? id), conflicts: result.conflicts, missing: result.missing_information, checks },
      metrics: checks, props: { behaviour: c.behaviour } });
    expect(checks).toEqual(Object.fromEntries(Object.keys(checks).map(k => [k, 1])));
  });
});
