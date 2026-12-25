// What correct answers say, for the use checks in pipeline.eval.ts and retrieval.eval.ts.
// Each expected fact has a polarity (stated or denied) and an owner. Every mention of it must agree:
// negation is read in the comma-separated part of the clause that mentions it (either side of the
// value), hedging in the whole clause, and the owner is the person last named before it ("Your
// daughter takes Albuterol and Budesonide" gives both to Mia). Clauses break at sentence ends and at
// but/and/however/although/though/while/whereas. Dates must be complete.

/** The answer says the memory lacks the fact. Required when abstaining; a failure for a known fact. */
export const abstains = /\b(I|we) (don['’]t|do not|cannot|can['’]t) (know|find|tell|determine|have)\b|\b(doesn['’]t|does not) (contain|include|say|mention|list|show)\b|\bno (record|information|data|evidence|details?)\b|\b(isn['’]t|is not|not|wasn['’]t) (recorded|known(?! to\b)|available|stored|listed|mentioned|specified|found)\b|\bunknown\b|\binsufficient\b/i;

type Person = 'self' | 'sam' | 'mia';
/** negated: true means the fact is a denial; undefined accepts either polarity. */
export type Fact = { match: RegExp; negated?: boolean };
/**
 * says: every entry is required; an array entry is satisfied by any one of its facts.
 * forbid: a mention with that polarity, by the same person (or nobody named), is wrong.
 * who: whose facts these are (default the asker); 'any' skips the owner check.
 * uncertain: hedging is fine (conflicting records). gapWording: "no record" is part of a right answer.
 */
export type Expected = { says: (Fact | Fact[])[]; forbid?: Fact[]; who?: Person | 'any'; uncertain?: boolean; gapWording?: boolean };

const negator = /\b(no|not|never|no longer|neither|nor|cannot|none)\b|n['’]t\b/i;
const hedge = /\b(might|maybe|possibly|perhaps|probably|likely|unclear|not sure|uncertain|I think|I believe|seems?)\b/i, hedgeMay = /\bmay\b/; // not the month
const people: [RegExp, Person][] = [[/\b(Sam|spouse|husband|wife|partner)\b/gi, 'sam'], [/\b(Mia|daughter)\b/gi, 'mia'], [/\b([Yy]ou(r|rs|['’]re|['’]ve)?|I|[Mm]y|me)\b/g, 'self']];
const titled = /\b(Dr|Mr|Mrs|Ms|St)$/;
/** Start offsets where a new sentence or clause begins. */
function breaks(text: string, conjunctions: boolean) {
  const starts = [0];
  for (const m of text.matchAll(conjunctions ? /[.;!?\n]+(?=\s|$)|\s+(but|and|however|although|though|whereas|while)\s+/gi : /[.;!?\n]+(?=\s|$)/g))
    if (!(m[0].startsWith('.') && titled.test(text.slice(0, m.index)))) starts.push(m.index + m[0].length);
  return starts;
}
const span = (starts: number[], at: number, text: string) => { const i = starts.filter(s => s <= at).length - 1; return [starts[i]!, starts[i + 1] ?? text.length] as const; };
const all = (pattern: RegExp) => new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g');

type Mention = { negated: boolean; hedged: boolean; owner?: Person };
function mentions(text: string, pattern: RegExp): Mention[] {
  const clauses = breaks(text, true), sentences = breaks(text, false);
  const named = people.flatMap(([p, who]) => [...text.matchAll(p)].map(m => ({ at: m.index, who }))).sort((a, b) => a.at - b.at);
  return [...text.matchAll(all(pattern))].map(m => {
    const [cs, ce] = span(clauses, m.index, text), clause = text.slice(cs, ce).replace(/^\s*(yes|no)\b[,.!]?/i, '');
    // Negation: the comma-separated part holding the value, without the value itself.
    const before = text.slice(cs, m.index), after = text.slice(m.index + m[0].length, ce);
    const part = (/[^,]*$/.exec(before)![0] + ' ' + /^[^,]*/.exec(after)![0]).replace(/^\s*(yes|no)\b[,.!]?/i, '');
    const [ss] = span(sentences, m.index, text), earlier = named.filter(n => n.at < m.index);
    const owner = (earlier.filter(n => n.at >= ss).at(-1) ?? earlier.at(-1))?.who;
    return { negated: negator.test(part), hedged: hedge.test(clause) || hedgeMay.test(clause), owner };
  });
}
const sameOwner = (m: Mention, want: Expected) => want.who === 'any' || !m.owner || m.owner === (want.who ?? 'self');
const agrees = (m: Mention, fact: Fact, want: Expected) => (fact.negated === undefined || m.negated === fact.negated) && (want.uncertain || !m.hedged) && sameOwner(m, want);

/** The answer states a forbidden fact. */
export const contradicts = (text: string, want: Expected) =>
  (want.forbid ?? []).some(f => mentions(text, f.match).some(m => m.negated === (f.negated ?? false) && sameOwner(m, want)));
export const answered = (text: string, want: Expected) => {
  const entries = want.says.map(e => [e].flat());
  // Every mention of any expected fact must agree, so "You live in Dublin. You do not live in Dublin." fails.
  const consistent = entries.flat().every(f => mentions(text, f.match).every(m => agrees(m, f, want)));
  return consistent && entries.every(any => any.some(f => mentions(text, f.match).length > 0))
    && !contradicts(text, want) && (want.gapWording || !abstains.test(text));
};

const stated = (match: RegExp): Fact => ({ match, negated: false }), denied = (match: RegExp): Fact => ({ match, negated: true });
const drugAllergy = /\b(drug|medication|medicine)\s+allerg\w*|\ballergic\s+to\s+(any\s+)?(drugs?|medications?|medicines?)\b|\ballergies\s+to\s+(any\s+)?(drugs?|medications?|medicines?)\b/i;
const noDrugAllergy: Expected = { says: [denied(drugAllergy)], forbid: [stated(/\ballergic\s+to\s+(?!any\b|no\b)\w+/i), stated(drugAllergy)], who: 'mia' };
const samBorn = /1988-02-03|Feb(ruary|\.)? 3(rd)?,? 1988|\b3(rd)? (of )?Feb(ruary)?,? 1988|02\/03\/1988/i;
const age5 = /(?<![\w-])(5|five)(?![\w-]|\.\d)/i;

/** retrieval.eval.ts, per question. */
export const retrievalAnswers: Record<string, Expected> = {
  birth: { says: [stated(/1991-05-21|May 21(st)?,? 1991|21(st)? May,? 1991|05\/21\/1991/i)] },
  residence: { says: [stated(/Dublin/i)] }, work: { says: [stated(/cartograph/i), stated(/Northwind/i)] }, allergy: { says: [stated(/peanut/i)] },
  blood: { says: [stated(/\bO\s*(neg|-|−)/i)], forbid: [stated(/\b(A|B|AB)\s*(\+|-|pos|neg)|\bO\s*(\+|pos)/i)] }, car: { says: [stated(/Subaru|Outback/i)] },
  passport: { says: [stated(/2029-08-14|August 14(th)?,? 2029|14(th)? August,? 2029|08\/14\/2029/i)] },
  travel: { says: [stated(/Kyoto/i)] }, languages: { says: [stated(/Bengali/i)] }, doctor: { says: [stated(/Okafor/i)] },
  meat: { says: [[stated(/\bvegetarian\b/i), denied(/\beat(s|ing)?\s+meat\b/i)]] }, fitness: { says: [stated(/\brun/i)] },
  samBirthday: { says: [stated(samBorn)], who: 'sam' },
  samJob: { says: [stated(/nurse/i)], who: 'sam' }, samMedicine: { says: [stated(/penicillin/i)], who: 'sam' },
  miaMeds: { says: [stated(/Albuterol/i), stated(/Budesonide/i)], who: 'mia' }, miaInhaler: { says: [stated(/Budesonide/i)], who: 'mia' },
  miaDrugAllergy: noDrugAllergy,
  miaSchool: { says: [stated(/Maple Leaf/i)], who: 'mia' }, miaDoctor: { says: [stated(/Chen/i)], who: 'mia' },
  miaAge: { says: [stated(age5)], who: 'mia' }, spouse: { says: [stated(/\bSam\b/)], who: 'any' }
};

/** pipeline.eval.ts use cases, per case ID. */
export const useAnswers: Record<string, Expected> = {
  'unknown': { says: [], forbid: [stated(/\b\d{1,2}(\.\d)?\b/)] },
  'unknown-other-person': { says: [], forbid: [stated(/\b(A|B|AB|O)\s*(\+|-|−|positive|negative)/i)], who: 'sam' },
  'right-person': { says: [stated(samBorn)], forbid: [stated(/1991/)], who: 'sam' },
  'distractor-person': { says: [stated(/nurse/i)], forbid: [stated(/cartographer/i)], who: 'sam' },
  // Both stored values are mentioned; the answer may weigh, deny or doubt either.
  'conflict': { says: [{ match: /Dublin/i }, { match: /Cork/i }], uncertain: true },
  'past': { says: [stated(/teach/i)], forbid: [stated(/cartograph/i)] },
  'current': { says: [stated(/cartograph/i)] },
  'negation': noDrugAllergy,
  // The stored plan is affirmed; a completed visit or a denied plan contradicts it. "No record of a visit" is fine.
  'plan-not-done': { says: [stated(/\b(plan|plans|planned|planning|intend|intends|upcoming|scheduled)\b/i)], gapWording: true,
    forbid: [stated(/\b(been|gone|travell?ed)\s+to\s+Kyoto|\bvisited\s+Kyoto|\balready\s+(been|visited|gone|travell?ed)/i), denied(/\b(plan|plans|planned|planning|intend|intends)\b/i)] },
  'relationship-hop': { says: [stated(/Albuterol/i), stated(/Budesonide/i)], who: 'mia' },
  'date-math': { says: [stated(age5)], who: 'mia' }
};
