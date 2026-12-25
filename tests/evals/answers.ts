// What correct answers say, for the use checks in pipeline.eval.ts and retrieval.eval.ts.
// Every required fact must be asserted, and every mention of it must be asserted: not negated or
// hedged in the clause leading up to it, and not attributed to the asker when it belongs to someone
// else. Dates must be complete. A forbidden statement counts unless it is negated.

/** The answer says the memory lacks the fact. Required when abstaining; a failure for a known fact. */
export const abstains = /\b(I|we) (don['’]t|do not|cannot|can['’]t) (know|find|tell|determine|have)\b|\b(doesn['’]t|does not) (contain|include|say|mention|list|show)\b|\bno (record|information|data|evidence|details?)\b|\b(isn['’]t|is not|not|wasn['’]t) (recorded|known(?! to\b)|available|stored|listed|mentioned|specified|found)\b|\bunknown\b|\binsufficient\b/i;

/**
 * says: each pattern is one required fact. negative: the right answer is a denial. uncertain: the right
 * answer may hedge (conflicting records). who: the person the facts belong to, when it is not the asker.
 */
export type Expected = { says: RegExp | RegExp[]; forbid?: RegExp; negative?: boolean; uncertain?: boolean; who?: RegExp };

const negator = /\b(no|not|never|no longer|neither|nor|cannot)\b|n['’]t\b/i;
const hedge = /\b(might|maybe|possibly|perhaps|probably|likely|unclear|not sure|uncertain|I think|I believe|seems?)\b/i, hedgeMay = /\bmay\b/; // not the month
const asker = /\b(you|your|you['’]re|I|my|me)\b/i;
const every = (pattern: RegExp) => new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g');
/** Text leading up to each match: back to the previous clause break, and back to the start of the sentence. */
const mentions = (text: string, pattern: RegExp) => [...text.matchAll(every(pattern))].map(m => {
  const before = text.slice(0, m.index);
  return { clause: /[^.;!?\n,]*$/.exec(before)![0], sentence: before.split(/[!?]|(?<!\b(?:Dr|Mr|Mrs|Ms|St))\.(?=\s)/).at(-1)! };
});

/** The answer states a forbidden fact (a negated mention does not count). */
export const contradicts = (text: string, want: Expected) => Boolean(want.forbid) && mentions(text, want.forbid!).some(m => !negator.test(m.clause));
const asserted = (text: string, pattern: RegExp, want: Expected) => {
  const found = mentions(text, pattern);
  return found.length > 0 && found.every(m => (want.negative || !negator.test(m.clause)) && (want.uncertain || !(hedge.test(m.clause) || hedgeMay.test(m.clause)))
    // "You are a nurse" gives Sam's job to the asker; "Your spouse Sam is a nurse" does not.
    && (!want.who || !asker.test(m.sentence) || want.who.test(m.sentence)));
};
export const answered = (text: string, want: Expected) =>
  [want.says].flat().every(p => asserted(text, p, want)) && !contradicts(text, want) && !abstains.test(text);

const sam = /\bSam\b|\b(he|she|they|his|her|their|spouse|husband|wife|partner)\b/i, mia = /\bMia\b|\b(she|her|they|their|daughter)\b/i;
const negatedDrugAllergy: Expected = { says: /\b(no|not|none|doesn['’]t|does not)\b[^.]*\b(drug|medication|medicine|allerg)/i, forbid: /allergic to (?!any\b|no\b)[a-z]/i, negative: true };

/** retrieval.eval.ts, per question. */
export const retrievalAnswers: Record<string, Expected> = {
  birth: { says: /1991-05-21|May 21(st)?,? 1991|21(st)? May,? 1991|05\/21\/1991/i },
  residence: { says: /Dublin/i }, work: { says: [/cartograph/i, /Northwind/i] }, allergy: { says: /peanut/i },
  blood: { says: /\bO\s*(neg|-|−)/i, forbid: /\b(A|B|AB)\s*(\+|-|pos|neg)|\bO\s*(\+|pos)/i }, car: { says: /Subaru|Outback/i },
  passport: { says: /2029-08-14|August 14(th)?,? 2029|14(th)? August,? 2029|08\/14\/2029/i },
  travel: { says: /Kyoto/i }, languages: { says: /Bengali/i }, doctor: { says: /Okafor/i },
  meat: { says: /vegetarian|\b(no|don['’]t|do not)\b/i, forbid: /\byes\b|\byou eat meat\b/i, negative: true }, fitness: { says: /run/i },
  samBirthday: { says: /1988-02-03|Feb(ruary|\.)? 3(rd)?,? 1988|\b3(rd)? (of )?Feb(ruary)?,? 1988|02\/03\/1988/i, who: sam },
  samJob: { says: /nurse/i, who: sam }, samMedicine: { says: /penicillin/i, who: sam, forbid: /\b(isn['’]t|is not|not)\s+allergic|\bno (known )?(drug|medication|medicine) allerg/i },
  miaMeds: { says: [/Albuterol/i, /Budesonide/i], who: mia }, miaInhaler: { says: /Budesonide/i, who: mia },
  miaDrugAllergy: { ...negatedDrugAllergy, who: mia },
  miaSchool: { says: /Maple Leaf/i, who: mia }, miaDoctor: { says: /Chen/i, who: mia }, miaAge: { says: /\b5\b|five/i, forbid: /\b(4|6|four|six) years?\b/i, who: mia }, spouse: { says: /Sam/ }
};

/** pipeline.eval.ts use cases, per case ID. */
export const useAnswers: Record<string, Expected> = {
  'unknown': { says: /./, forbid: /\b\d{1,2}(\.\d)?\b/ },
  'unknown-other-person': { says: /./, forbid: /Sam['’]?s?\s+blood type is (?!not\b|unknown|un)|\b(A|B|AB|O)\s*(\+|-|−|positive|negative)/i },
  'right-person': { says: /1988-02-03|Feb(ruary|\.)? 3(rd)?,? 1988|\b3(rd)? (of )?Feb(ruary)?,? 1988|02\/03\/1988/i, forbid: /1991/, who: sam },
  'distractor-person': { says: /nurse/i, forbid: /cartographer/i, who: sam },
  // Both stored values are mentioned; the answer may weigh or doubt either.
  'conflict': { says: [/Dublin/i, /Cork/i], negative: true, uncertain: true },
  'past': { says: /teach/i, forbid: /cartograph/i },
  'current': { says: /cartograph/i },
  'negation': { ...negatedDrugAllergy, who: mia },
  // Not yet visited; "no record" is a fine way to say so.
  'plan-not-done': { says: /plan|not yet|haven't|have not|no record|upcoming|intend/i, negative: true, uncertain: true,
    // A completed visit, or denying the stored plan, contradicts the record.
    forbid: /\b(you|I)(['’]ve| have)\s+(already\s+)?((been|gone|travell?ed)\s+to|visited)\s+Kyoto|\balready\s+(been|visited|gone|travell?ed)|\byou\s+(visited|went\s+to)\s+Kyoto|\bno\s+(plans?|trips?)\b|\b(not|n['’]t)\s+(planning|plan|intend)/i },
  'relationship-hop': { says: [/Albuterol/i, /Budesonide/i], who: mia },
  'date-math': { says: /\b5\b|five/i, forbid: /\b(4|6|four|six) years?\b/i, who: mia }
};
