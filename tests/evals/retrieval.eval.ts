import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { telemetry, type TelemetryItem } from '../../src/telemetry.js';
import { recordEval, stageScore } from './record.js';
import { liveAI, timezone } from './live.js';
import { liveVault } from './vault.js';

// Compares every retrieval method on the same labelled questions over one
// synthetic family vault with real embeddings. Methods:
//   fast, keywords       model-free lookups (scoped to the question's subject)
//   auto                 what recall returns by default (fast view or semantic recall)
//   recall.keyword       Cosmos term match inside semantic recall
//   recall.semantic      vector search (exact cosine here; DiskANN in Cosmos)
//   recall.fused         reciprocal-rank fusion of keyword and semantic
//   recall.context       everything the answer model saw (fused seeds + graph neighbours)
//   answer               claims the answer model cited
type Who = 'self' | 'sam' | 'mia';
type Fact = { key: string; who: Who; quote: string; predicate: string; value: string | number | boolean | null; domain: string; extra?: Record<string, unknown> };
const facts: Fact[] = [
  { key: 'birth', who: 'self', quote: 'I was born on 1991-05-21.', predicate: 'date_of_birth', value: '1991-05-21', domain: 'identity' },
  { key: 'job', who: 'self', quote: 'I work as a cartographer.', predicate: 'occupation', value: 'cartographer', domain: 'work' },
  { key: 'employer', who: 'self', quote: 'I work at Northwind Maps.', predicate: 'employer', value: 'Northwind Maps', domain: 'work' },
  { key: 'residence', who: 'self', quote: 'I live in Dublin.', predicate: 'residence', value: 'Dublin', domain: 'identity' },
  { key: 'rust', who: 'self', quote: 'I use Rust at work.', predicate: 'programming_language', value: 'Rust', domain: 'work' },
  { key: 'spoken', who: 'self', quote: 'I speak Bengali.', predicate: 'spoken_language', value: 'Bengali', domain: 'identity' },
  { key: 'peanuts', who: 'self', quote: 'I am allergic to peanuts.', predicate: 'allergy', value: 'peanuts', domain: 'health' },
  { key: 'blood', who: 'self', quote: 'My blood type is O negative.', predicate: 'blood_type', value: 'O negative', domain: 'health' },
  { key: 'car', who: 'self', quote: 'I drive a 2019 Subaru Outback.', predicate: 'vehicle', value: '2019 Subaru Outback', domain: 'vehicles' },
  { key: 'kyoto', who: 'self', quote: 'I plan to visit Kyoto in April 2027.', predicate: 'destination', value: 'Kyoto', domain: 'travel', extra: { modality: 'planned' } },
  { key: 'passport', who: 'self', quote: 'My passport expires on 2029-08-14.', predicate: 'passport_expiry', value: '2029-08-14', domain: 'travel' },
  { key: 'diet', who: 'self', quote: 'I am vegetarian.', predicate: 'diet', value: 'vegetarian', domain: 'health' },
  { key: 'doctor', who: 'self', quote: 'My primary care doctor is Dr. Okafor.', predicate: 'primary_care_physician', value: 'Dr. Okafor', domain: 'health' },
  { key: 'running', who: 'self', quote: 'I go running three times a week.', predicate: 'exercise', value: 'running three times a week', domain: 'health' },
  { key: 'samBirth', who: 'sam', quote: 'Sam was born on 1988-02-03.', predicate: 'date_of_birth', value: '1988-02-03', domain: 'identity' },
  { key: 'samJob', who: 'sam', quote: 'Sam is a nurse.', predicate: 'occupation', value: 'nurse', domain: 'work' },
  { key: 'samPenicillin', who: 'sam', quote: 'Sam is allergic to penicillin.', predicate: 'allergy', value: 'penicillin', domain: 'health' },
  { key: 'miaBirth', who: 'mia', quote: 'Mia was born on 2021-03-14.', predicate: 'date_of_birth', value: '2021-03-14', domain: 'identity' },
  { key: 'albuterol', who: 'mia', quote: 'Mia takes Albuterol for asthma.', predicate: 'current_medication', value: 'Albuterol', domain: 'health', extra: { qualifiers: { reason: 'asthma' } } },
  { key: 'budesonide', who: 'mia', quote: 'Mia takes Budesonide as a daily inhaler.', predicate: 'current_medication', value: 'Budesonide', domain: 'health', extra: { qualifiers: { schedule: 'daily inhaler' } } },
  { key: 'vitamin', who: 'mia', quote: "Mia takes a children's multivitamin.", predicate: 'supplement', value: 'multivitamin', domain: 'health' },
  { key: 'school', who: 'mia', quote: 'Mia attends Maple Leaf Preschool.', predicate: 'school', value: 'Maple Leaf Preschool', domain: 'education' },
  { key: 'pediatrician', who: 'mia', quote: "Mia's pediatrician is Dr. Chen.", predicate: 'pediatrician', value: 'Dr. Chen', domain: 'health' },
  { key: 'miaNoAllergy', who: 'mia', quote: 'Mia has no known drug allergies.', predicate: 'drug_allergies', value: false, domain: 'health', extra: { modality: 'negated', value_quote: 'no known drug allergies' } }
];
type Case = { id: string; question: string; who: Who; relevant: string[] };
const cases: Case[] = [
  { id: 'birth', question: 'When was I born?', who: 'self', relevant: ['birth'] },
  { id: 'residence', question: 'Where do I live?', who: 'self', relevant: ['residence'] },
  { id: 'work', question: 'What do I do for work?', who: 'self', relevant: ['job', 'employer'] },
  { id: 'allergy', question: 'What am I allergic to?', who: 'self', relevant: ['peanuts'] },
  { id: 'blood', question: "What's my blood type?", who: 'self', relevant: ['blood'] },
  { id: 'car', question: 'What car do I drive?', who: 'self', relevant: ['car'] },
  { id: 'passport', question: 'When does my passport expire?', who: 'self', relevant: ['passport'] },
  { id: 'travel', question: 'Do I have any travel plans?', who: 'self', relevant: ['kyoto'] },
  { id: 'languages', question: 'What languages do I speak?', who: 'self', relevant: ['spoken'] },
  { id: 'doctor', question: 'Who is my doctor?', who: 'self', relevant: ['doctor'] },
  { id: 'meat', question: 'Do I eat meat?', who: 'self', relevant: ['diet'] },
  { id: 'fitness', question: 'How do I stay fit?', who: 'self', relevant: ['running'] },
  { id: 'samBirthday', question: "When is Sam's birthday?", who: 'sam', relevant: ['samBirth'] },
  { id: 'samJob', question: "What is Sam's job?", who: 'sam', relevant: ['samJob'] },
  { id: 'samMedicine', question: 'Is Sam allergic to any medicines?', who: 'sam', relevant: ['samPenicillin'] },
  { id: 'miaMeds', question: 'What medications does Mia take?', who: 'mia', relevant: ['albuterol', 'budesonide'] },
  { id: 'miaInhaler', question: 'What inhaler does Mia use?', who: 'mia', relevant: ['budesonide'] },
  { id: 'miaDrugAllergy', question: 'Does my daughter have any drug allergies?', who: 'mia', relevant: ['miaNoAllergy'] },
  { id: 'miaSchool', question: 'Where does my daughter go to school?', who: 'mia', relevant: ['school'] },
  { id: 'miaDoctor', question: "Who is Mia's pediatrician?", who: 'mia', relevant: ['pediatrician'] },
  { id: 'miaAge', question: 'How old is my daughter?', who: 'mia', relevant: ['miaBirth'] },
  { id: 'spouse', question: 'Who is my spouse?', who: 'self', relevant: ['spouseLink'] }
];
// What a correct answer must say, per question (checked against the answer model's text).
const answers: Record<string, RegExp> = {
  birth: /1991/, residence: /Dublin/i, work: /cartograph/i, allergy: /peanut/i, blood: /O\s*(neg|-)/i, car: /Subaru|Outback/i, passport: /2029/,
  travel: /Kyoto/i, languages: /Bengali/i, doctor: /Okafor/i, meat: /vegetarian|\b(no|don't|do not)\b/i, fitness: /run/i, samBirthday: /1988|Feb|02-03/i,
  samJob: /nurse/i, samMedicine: /penicillin/i, miaMeds: /Albuterol[\s\S]*Budesonide|Budesonide[\s\S]*Albuterol/i, miaInhaler: /Budesonide/i,
  miaDrugAllergy: /\b(no|not|none)\b/i, miaSchool: /Maple Leaf/i, miaDoctor: /Chen/i, miaAge: /\b5\b|five/i, spouse: /Sam/
};

const methods = ['fast', 'keywords', 'auto', 'recall.keyword', 'recall.semantic', 'recall.fused', 'recall.context', 'answer'] as const;
type Method = typeof methods[number];
type Score = { hit_at_1: number; recall_at_5: number; recall_at_10: number; mrr: number; recall_all: number; precision: number; returned: number; latency_ms: number };

function score(ranked: string[], relevant: Set<string>, latency: number): Score {
  const found = (k: number) => ranked.slice(0, k).filter(id => relevant.has(id)).length / relevant.size;
  const first = ranked.findIndex(id => relevant.has(id));
  const hits = ranked.filter(id => relevant.has(id)).length;
  return { hit_at_1: relevant.has(ranked[0] ?? '') ? 1 : 0, recall_at_5: found(5), recall_at_10: found(10), mrr: first < 0 ? 0 : 1 / (first + 1),
    recall_all: hits / relevant.size, precision: ranked.length ? hits / ranked.length : 0, returned: ranked.length, latency_ms: latency };
}

let vault: Awaited<ReturnType<typeof liveVault>>;
const ids = new Map<string, string>(), names = new Map<string, string>(), subjects = new Map<Who, string>();
const results: { case: string; method: Method; score: Score }[] = [];

beforeAll(async () => {
  vault = await liveVault(liveAI());
  const mia = await vault.person('Mia');
  subjects.set('self', vault.self).set('sam', vault.other).set('mia', mia);
  for (const f of facts) {
    const value_quote = (f.extra?.value_quote as string) ?? String(f.value);
    const seeded = await vault.fact(f.quote, f.predicate, f.value as never, { domain: f.domain, subject_ref: subjects.get(f.who), ...f.extra, value_quote });
    ids.set(f.key, seeded.id); names.set(seeded.id, f.key);
  }
  for (const [key, who, predicate, quote, name] of [['spouseLink', 'sam', 'spouse', 'Sam is my spouse.', 'Sam'], ['childLink', 'mia', 'child', 'Mia is my daughter.', 'Mia']] as const) {
    const saved = await vault.write(quote, { predicate, object_ref: subjects.get(who)!, value: null, quote, value_quote: name, domain: 'family' });
    expect(saved.status).toBe('saved');
    ids.set(key, saved.claim_ids[0]); names.set(saved.claim_ids[0], key);
  }
  vault.goLive();
}, 600_000);
afterAll(() => telemetry.flush());

async function capture<T>(run: () => Promise<T>) {
  const items: TelemetryItem[] = [], stop = telemetry.listen(item => items.push(item));
  const start = performance.now();
  try { return { result: await run(), items, latency: performance.now() - start }; } finally { stop(); }
}
const stage = (items: TelemetryItem[], method: string) => items.filter(i => i.name === 'search.stage' && i.properties.method === method).at(-1);
const stageIds = (item?: TelemetryItem): string[] => item ? JSON.parse(item.properties.candidate_ids ?? '[]') : [];

describe('retrieval methods', () => {
  it.each(cases)('$id: $question', async c => {
    const relevant = new Set(c.relevant.map(k => ids.get(k)!)), subject_id = subjects.get(c.who)!;
    const ranked: Partial<Record<Method, { ids: string[]; latency: number }>> = {};
    const fast = await capture(() => vault.memory.lookup(vault.actor, c.question, 2, { mode: 'fast', subject_id }));
    ranked.fast = { ids: fast.result.claims.map(x => x.id), latency: fast.latency };
    const keywords = await capture(() => vault.memory.lookup(vault.actor, c.question, 2, { mode: 'keywords', subject_id }));
    ranked.keywords = { ids: keywords.result.claims.map(x => x.id), latency: keywords.latency };
    const auto = await capture(() => vault.memory.lookup(vault.actor, c.question, 2, { timezone } as never));
    ranked.auto = { ids: auto.result.claims.map(x => x.id), latency: auto.latency };
    // miaAge is pinned to the fixture date so the expected age does not change with the calendar.
    const answer = await capture(() => vault.memory.lookup(vault.actor, c.question, 2, { mode: 'answer', timezone, as_of: c.id === 'miaAge' ? '2026-11-14' : undefined } as never));
    for (const method of ['recall.keyword', 'recall.semantic', 'recall.fused'] as const) {
      const item = stage(answer.items, method);
      ranked[method] = { ids: stageIds(item), latency: item?.measurements.duration_ms ?? 0 };
    }
    const fused = stage(answer.items, 'recall.fused'), graph = stage(answer.items, 'recall.graph');
    ranked['recall.context'] = { ids: [...stageIds(fused).slice(0, 80), ...stageIds(graph)], latency: (fused?.measurements.duration_ms ?? 0) + (graph?.measurements.duration_ms ?? 0) };
    ranked.answer = { ids: answer.result.claims.map(x => x.id), latency: answer.latency };

    const route = stage(auto.items, 'fast_view')?.properties.outcome === 'hit' ? 'fast_view' : 'recall';
    const scores = {} as Record<Method, Score>;
    for (const method of methods) {
      const r = ranked[method]!, s = scores[method] = score(r.ids, relevant, r.latency);
      results.push({ case: c.id, method, score: s });
      telemetry.event('eval.retrieval', { props: { question_id: c.id, method, route, relevant: c.relevant }, metrics: s,
        content: { question: c.question, ranked: r.ids.slice(0, 20).map(id => names.get(id) ?? id) } });
    }
    // read: each search step; route: when auto answers from its fast view, that answer must hold every labelled fact.
    // (Explicit fast mode is subject-scoped and lenient, so it cannot tell whether auto's strict view could have answered.)
    for (const method of ['fast', 'keywords', 'recall.keyword', 'recall.semantic', 'recall.fused', 'recall.context'] as const) {
      stageScore('read', method, scores[method].recall_at_10, 'recall_at_10');
      stageScore('read', method, scores[method].mrr, 'mrr');
    }
    if (route === 'fast_view') stageScore('read', 'route', scores.auto.recall_all === 1 ? 1 : 0, 'fast_answer_complete', { route, auto_recall: scores.auto.recall_all });
    // use: the answer says the right thing, cites the labelled facts, and uses the relevant facts it was given.
    const text = (answer.result as { answer?: string }).answer ?? '', cited = new Set(ranked.answer.ids);
    const seen = ranked['recall.context'].ids.filter(id => relevant.has(id));
    const correct = answers[c.id]!.test(text) ? 1 : 0;
    stageScore('use', 'answer', correct, 'correct', { question: c.question, answer: text });
    stageScore('use', 'citations', scores.answer.recall_all, 'recall');
    stageScore('use', 'citations', scores.answer.precision, 'precision');
    if (seen.length) stageScore('use', 'context_use', seen.filter(id => cited.has(id)).length / seen.length, 'relevant_used');
    recordEval({ inputs: { question: c.question, subject: c.who, relevant: c.relevant },
      outputs: { route, answer: (answer.result as { answer?: string }).answer, ...Object.fromEntries(methods.map(m => [m, ranked[m]!.ids.slice(0, 10).map(id => names.get(id) ?? id)])) },
      metrics: { ...Object.fromEntries(methods.flatMap(m => [[`${m}.recall_at_10`, scores[m].recall_at_10], [`${m}.mrr`, scores[m].mrr]])), answer_correct: correct },
      props: { route } });
    // End to end: the default recall must surface every labelled fact.
    expect(ranked.auto.ids).toEqual(expect.arrayContaining([...relevant]));
  });

  it('summary across questions', () => {
    const summary: Record<string, number> = {};
    for (const method of methods) {
      const rows = results.filter(r => r.method === method);
      for (const metric of ['hit_at_1', 'recall_at_5', 'recall_at_10', 'mrr', 'recall_all', 'precision', 'latency_ms'] as const)
        summary[`${method}.${metric}`] = rows.reduce((sum, r) => sum + r.score[metric], 0) / Math.max(rows.length, 1);
    }
    recordEval({ metrics: summary, outputs: summary });
    console.table(Object.fromEntries(methods.map(m => [m, Object.fromEntries(['hit_at_1', 'recall_at_10', 'mrr', 'precision', 'latency_ms'].map(k => [k, Math.round(summary[`${m}.${k}`]! * 100) / 100]))])));
    expect(results.length).toBe(cases.length * methods.length);
  });
});
