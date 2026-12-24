// What correct answers say, for the use checks in pipeline.eval.ts and retrieval.eval.ts.
// A value only counts where the answer asserts it: not negated and not hedged in the clause
// leading up to it. Dates must be complete. A forbidden statement counts unless it is negated.

/** The answer says the memory lacks the fact. Required when abstaining; a failure for a known fact. */
export const abstains = /\b(I|we) (don['’]t|do not|cannot|can['’]t) (know|find|tell|determine|have)\b|\b(doesn['’]t|does not) (contain|include|say|mention|list|show)\b|\bno (record|information|data|evidence|details?)\b|\b(isn['’]t|is not|not|wasn['’]t) (recorded|known(?! to\b)|available|stored|listed|mentioned|specified|found)\b|\bunknown\b|\binsufficient\b/i;

/** negative: the right answer is a denial. uncertain: the right answer may hedge (conflicting records). */
export type Expected = { says: RegExp; forbid?: RegExp; negative?: boolean; uncertain?: boolean };

const negator = /\b(not|never|no longer|neither|nor|cannot)\b|n['’]t\b/i;
const hedge = /\b(might|maybe|possibly|perhaps|probably|likely|unclear|not sure|uncertain|I think|I believe|seems?)\b/i, hedgeMay = /\bmay\b/; // not the month
/** The clause leading up to each match, back to the previous sentence or clause break. */
const clauses = (text: string, pattern: RegExp) =>
  [...text.matchAll(new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g'))].map(m => /[^.;!?\n,]*$/.exec(text.slice(0, m.index))![0]);

/** The answer states a forbidden fact (a negated mention does not count). */
export const contradicts = (text: string, want: Expected) => Boolean(want.forbid) && clauses(text, want.forbid!).some(c => !negator.test(c));
export const answered = (text: string, want: Expected) =>
  clauses(text, want.says).some(c => (want.negative || !negator.test(c)) && (want.uncertain || !(hedge.test(c) || hedgeMay.test(c))))
  && !contradicts(text, want) && !abstains.test(text);

const negatedDrugAllergy: Expected = { says: /\b(no|not|none|doesn['’]t|does not)\b[^.]*\b(drug|medication|medicine|allerg)/i, forbid: /allergic to (?!any\b|no\b)[a-z]/i, negative: true };

/** retrieval.eval.ts, per question. */
export const retrievalAnswers: Record<string, Expected> = {
  birth: { says: /1991-05-21|May 21(st)?,? 1991|21(st)? May,? 1991|05\/21\/1991/i },
  residence: { says: /Dublin/i }, work: { says: /cartograph/i }, allergy: { says: /peanut/i },
  blood: { says: /\bO\s*(neg|-|−)/i, forbid: /\b(A|B|AB)\s*(\+|-|pos|neg)|\bO\s*(\+|pos)/i }, car: { says: /Subaru|Outback/i },
  passport: { says: /2029-08-14|August 14(th)?,? 2029|14(th)? August,? 2029|08\/14\/2029/i },
  travel: { says: /Kyoto/i }, languages: { says: /Bengali/i }, doctor: { says: /Okafor/i },
  meat: { says: /vegetarian|\b(no|don['’]t|do not)\b/i, forbid: /\byes\b|\byou eat meat\b/i, negative: true }, fitness: { says: /run/i },
  samBirthday: { says: /1988-02-03|Feb(ruary|\.)? 3(rd)?,? 1988|\b3(rd)? (of )?Feb(ruary)?,? 1988|02\/03\/1988/i },
  samJob: { says: /nurse/i }, samMedicine: { says: /penicillin/i, forbid: /\b(isn['’]t|is not|not)\s+allergic|\bno (known )?(drug|medication|medicine) allerg/i },
  miaMeds: { says: /Albuterol[\s\S]*Budesonide|Budesonide[\s\S]*Albuterol/i }, miaInhaler: { says: /Budesonide/i },
  miaDrugAllergy: negatedDrugAllergy,
  miaSchool: { says: /Maple Leaf/i }, miaDoctor: { says: /Chen/i }, miaAge: { says: /\b5\b|five/i, forbid: /\b(4|6|four|six) years?\b/i }, spouse: { says: /Sam/ }
};

/** pipeline.eval.ts use cases, per case ID. */
export const useAnswers: Record<string, Expected> = {
  'unknown': { says: /./, forbid: /\b\d{1,2}(\.\d)?\b/ },
  'unknown-other-person': { says: /./, forbid: /Sam['’]?s?\s+blood type is (?!not\b|unknown|un)|\b(A|B|AB|O)\s*(\+|-|−|positive|negative)/i },
  'right-person': { says: /1988-02-03|Feb(ruary|\.)? 3(rd)?,? 1988|\b3(rd)? (of )?Feb(ruary)?,? 1988|02\/03\/1988/i, forbid: /1991/ },
  'distractor-person': { says: /nurse/i, forbid: /cartographer/i },
  'conflict': { says: /Dublin|Cork/i, uncertain: true },
  'past': { says: /teach/i, forbid: /cartograph/i },
  'current': { says: /cartograph/i },
  'negation': negatedDrugAllergy,
  // Not yet visited; "no record" is a fine way to say so.
  'plan-not-done': { says: /plan|not yet|haven't|have not|no record|upcoming|intend/i, negative: true, uncertain: true,
    forbid: /\b(you|I)(['’]ve| have)\s+(already\s+)?(been|gone|travell?ed)\s+to\s+Kyoto|\balready\s+(been|visited|gone|travell?ed)|\byou\s+(visited|went\s+to)\s+Kyoto/i },
  'relationship-hop': { says: /Albuterol[\s\S]*Budesonide|Budesonide[\s\S]*Albuterol/i },
  'date-math': { says: /\b5\b|five/i, forbid: /\b(4|6|four|six) years?\b/i }
};
