// What correct answers say, for the use checks in pipeline.eval.ts and retrieval.eval.ts.
// Each expected fact has a polarity (stated or denied) and an owner, and every mention of it must agree.
// - Negation is read in the value and the comma-separated part of the clause around it.
// - Hedging and "not recorded" are read from the start of the sentence, or of the last but/however/
//   although/though/while/whereas, to the end of the value's clause ("You might live in Cork and Dublin").
// - The owner is the person named before the value in its clause, else earlier in the sentence, else
//   after it in the sentence ("Albuterol ... medications you take"), else earlier in the answer.
//   Phrases about where facts are kept ("in your memory") name nobody.
// Clauses break at sentence ends and at and/but/however/although/though/while/whereas. Dates must be complete.
// Questions ("Do you live in Dublin?") assert nothing, and only the asked-about person's mentions count.

/** The answer says the memory lacks the fact. Required when abstaining; a failure for a known fact. */
export const abstains = /\b(I|we) (don['’]t|do not|cannot|can['’]t) (know|find|tell|determine|have)\b|\b(doesn['’]t|does not) (contain|include|say|mention|list|show)\b|\bno (record|information|data|evidence|details?)\b|\b(isn['’]t|is not|not|wasn['’]t) (recorded|known(?! to\b)|available|stored|listed|mentioned|specified|found)\b|\bunknown\b|\binsufficient\b/i;

type Person = 'self' | 'sam' | 'mia';
/**
 * negated: true means the fact is a denial; undefined accepts either polarity. except: matches that are not this fact.
 * about: the attribute a date belongs to; a date whose clause names only another dated attribute is not this fact.
 */
export type Fact = { match: RegExp; negated?: boolean; except?: RegExp; about?: RegExp };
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
// Where a fact is kept or who reported it, not whom it is about.
const attribution = /\b(in|from|according to)\s+(your|my)\s+(memory|memories|records?|notes?|data)\b|\byour\s+(records?|memory|memories|notes?)\b|\b(you|I)\s+(told|asked|mentioned|said|saved|noted)\b/gi;
const titled = /\b(Dr|Mr|Mrs|Ms|St)$/;
const responsePrefix = /^\s*(yes|no)\s*[,.!]/i; // "No, ..." but not "No known drug allergies"
/** Start offsets where a new sentence, contrast or clause begins. */
function breaks(text: string, pattern: RegExp) {
  const starts = [0];
  for (const m of text.matchAll(pattern)) if (!(m[0].startsWith('.') && titled.test(text.slice(0, m.index)))) starts.push(m.index + m[0].length);
  return starts;
}
const sentenceEnd = /[.;!?\n]+(?=\s|$)/g, contrast = /[.;!?\n]+(?=\s|$)|\s+(but|however|although|though|whereas|while)\s+/gi, clauseBreak = /[.;!?\n]+(?=\s|$)|\s+(but|and|however|although|though|whereas|while)\s+/gi;
const span = (starts: number[], at: number, text: string) => { const i = starts.filter(s => s <= at).length - 1; return [starts[i]!, starts[i + 1] ?? text.length] as const; };
/** Attributes that carry dates, so "born ..., and your passport expires ..." keeps each date with its own attribute. */
const datedAttribute = /\b(born|birth\w*|passport|expir\w*|issued|renew\w*|trip|travel\w*|visit\w*|flight|plan\w*|married|wedding|anniversary|start\w*|join\w*|hired|appointment|due|graduat\w*|moved)\b/i;
const all = (pattern: RegExp) => new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g');

type Mention = { negated: boolean; hedged: boolean; gap: boolean; owner?: Person };
function mentions(text: string, fact: Fact): Mention[] {
  const clauses = breaks(text, clauseBreak), contrasts = breaks(text, contrast), sentences = breaks(text, sentenceEnd);
  const masked = text.replace(attribution, m => ' '.repeat(m.length));
  const named = people.flatMap(([p, who]) => [...masked.matchAll(p)].map(m => ({ at: m.index, who }))).sort((a, b) => a.at - b.at);
  const clauseOf = (at: number) => { const [cs, ce] = span(clauses, at, text); return text.slice(cs, ce); };
  const question = (at: number) => { const [ss, se] = span(sentences, at, text); return /\?\s*$/.test(text.slice(ss, se)); };
  return [...text.matchAll(all(fact.match))].filter(m => !fact.except?.test(m[0]) && !question(m.index))
    .filter(m => !fact.about || fact.about.test(clauseOf(m.index)) || !datedAttribute.test(clauseOf(m.index))).map(m => {
    const [cs, ce] = span(clauses, m.index, text), [ts] = span(contrasts, m.index, text), [ss, se] = span(sentences, m.index, text);
    const scope = text.slice(ts, ce);
    const before = text.slice(cs, m.index), after = text.slice(m.index + m[0].length, ce);
    // The value itself can carry the denial ("currently ... no longer a teacher").
    const part = (/[^,]*$/.exec(before)![0] + ' ' + m[0] + ' ' + /^[^,]*/.exec(after)![0]).replace(cs === ss ? responsePrefix : /^$/, '');
    const end = m.index + m[0].length;
    // A person named inside a long value ("Currently Sam works as ...") owns it too.
    const owner = (named.filter(n => n.at >= cs && n.at < end).at(-1) ?? named.filter(n => n.at >= ss && n.at < m.index).at(-1)
      ?? named.find(n => n.at >= end && n.at < se) ?? named.filter(n => n.at < m.index).at(-1))?.who;
    return { negated: negator.test(part), hedged: hedge.test(scope) || hedgeMay.test(scope), gap: abstains.test(scope), owner };
  });
}
const sameOwner = (m: Mention, want: Expected) => want.who === 'any' || !m.owner || m.owner === (want.who ?? 'self');
const agrees = (m: Mention, fact: Fact, want: Expected) =>
  (fact.negated === undefined || m.negated === fact.negated) && (want.uncertain || !m.hedged) && (want.gapWording || !m.gap);

/** The answer states a forbidden fact. */
export const contradicts = (text: string, want: Expected) =>
  (want.forbid ?? []).some(f => mentions(text, f).some(m => m.negated === (f.negated ?? false) && sameOwner(m, want)));
export const answered = (text: string, want: Expected) => {
  const entries = want.says.map(e => [e].flat());
  // Mentions about the asked-about person (or nobody named); "Sam is a nurse; you are not a nurse" is about two people.
  const own = (f: Fact) => mentions(text, f).filter(m => sameOwner(m, want));
  // Every such mention must agree, so "You live in Dublin. You do not live in Dublin." fails.
  const consistent = entries.flat().every(f => own(f).every(m => agrees(m, f, want)));
  return consistent && entries.every(any => any.some(f => own(f).length > 0)) && !contradicts(text, want);
};

const stated = (match: RegExp, except?: RegExp): Fact => ({ match, negated: false, except }), denied = (match: RegExp): Fact => ({ match, negated: true });
const drugAllergy = /\b(drug|medication|medicine)\s+allerg\w*|\ballergic\s+to\s+(any\s+)?(drugs?|medications?|medicines?)\b|\ballergies\s+to\s+(any\s+)?(drugs?|medications?|medicines?)\b/i;
const noDrugAllergy: Expected = { says: [denied(drugAllergy)], forbid: [stated(/\ballergic\s+to\s+(?!any\b|no\b)\w+/i), stated(drugAllergy)], who: 'mia' };
const months = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?';
/** Any complete date, so a second, different date for the same fact counts as a contradiction. */
const anyDate = new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b${months}\\s+\\d{1,2}(st|nd|rd|th)?,?\\s+\\d{4}\\b|\\b\\d{1,2}(st|nd|rd|th)?\\s+(of\\s+)?${months},?\\s+\\d{4}\\b|\\b\\d{1,2}\\/\\d{1,2}\\/\\d{4}\\b`, 'i');
const dateFact = (date: RegExp, about: RegExp): Pick<Expected, 'says' | 'forbid'> => ({ says: [{ ...stated(date), about }], forbid: [{ ...stated(anyDate, date), about }] });
const born = /\b(born|birth\w*)\b/i;
const samBorn = /1988-02-03|Feb(ruary|\.)? 3(rd)?,? 1988|\b3(rd)? (of )?Feb(ruary)?,? 1988|02\/03\/1988/i;
/** A current age in years: "is 5", "'s five", "aged 5", "5 years old", "a 5-year-old"; not months, weeks, times or measures. */
const ageOf = (n: string) => new RegExp(`(\\b(is|['’]s|aged?|age\\s+(is|of))\\s+((now|currently|about|just|only)\\s+)?(${n})(?![\\w-]|[.:]\\d)(?!\\s*(months?|weeks?|days?|hours?|[ap]\\.?m\\b|%|cm|kg|lbs?|pounds|miles?|km|feet|ft|inches|times)\\b))|(?<![\\w-])(${n})[\\s-]+(years?|yrs?)[\\s-]+old\\b`, 'i');
const age5 = ageOf('5|five');
const otherAge = stated(ageOf('\\d+|one|two|three|four|six|seven|eight|nine|ten|eleven|twelve'), /(^|[^\w-])(5|five)\b/i);
const plan = /\b(plan|plans|planned|planning|intend|intends|upcoming|scheduled)\b/i;
// A completed visit, a denied plan, or a plan for somewhere else contradicts the stored Kyoto trip.
const tripContradictions = [stated(/\b(been|gone|travell?ed)\s+to\s+Kyoto|\bvisited\s+Kyoto|\balready\s+(been|visited|gone|travell?ed)/i), denied(/\b(plan|plans|planned|planning|intend|intends)\b/i),
  // Any plan wording, then a destination other than Kyoto (or Japan) in the same clause.
  { match: /\b(plan\w*|intend\w*|upcoming|scheduled)\b(?:(?!\b(and|but)\b)[^.;])*?\b(visit(ing)?|(trip|travel\w*|go(ing)?|fly(ing)?|head(ing)?)\s+to)\s+(?!(Kyoto|Japan)\b)[A-Z][a-z]+/, negated: false },
  // Plan nouns: "plans for Lisbon", "your Lisbon trip is planned".
  { match: /\bplans?\s+for\s+(?!(Kyoto|Japan)\b)[A-Z][a-z]+|\b(?!(Kyoto|Japan|Your|My|The|This|That|Our)\b)[A-Z][a-z]+\s+(trip|visit|vacation|holiday)\b(?:(?!\b(and|but)\b)[^.;])*?\b(plan\w*|intend\w*|upcoming|scheduled)\b/, negated: false }];
// The stored car as one vehicle, and any other vehicle, model, year or replacement.
const car = /\b2019\s+Subaru\s+Outback\b|\bSubaru\s+Outback\s*(,\s*|\(\s*)?(from\s+|model\s+year\s+)?2019\b/i;
const otherCar = [stated(/\b(19|20)\d{2}\s+[A-Z][a-z]+\s+[A-Z0-9][\w-]*/, /^2019\s+Subaru\s+Outback/i), stated(/\bSubaru\s+(?!Outback\b)[A-Z][\w-]*/),
  stated(/\bOutback\s*(,\s*|\(\s*)?(from\s+)?(?!2019\b)(19|20)\d{2}\b/),
  stated(/\b(now|currently)\s+(drives?|owns?|has|have)\s+(?!((an?|the|your|my)\s+)?(2019\s+)?(Subaru\s+)?Outback\b)\w+|\b(sold|replaced|traded\s+in)\b/i)];
// A present-tense job statement, within one clause ("You work as a cartographer", "Your current job is cartographer").
// "working" alone is not present tense ("You were working as ..."); "are working" starts at "are".
const currentJob = /\b(are|['’]re|am|is|['’]s|works?(\s+as)?|current(ly)?|now|presently)\b(?:(?!\b(and|but|or|was|were|used|formerly|previously)\b)[^.;\n])*?\bcartograph/i;
// "blood type is A" as well as "type A", "A blood", "O-"; the Rh sign stays in the match so O negative can be told apart.
const bloodGroup = /\bblood\s+(type|group)\s+(is\s+|of\s+)?(A|B|AB|O)(\s*(\+|-|−|positive|negative|pos|neg)(?![\w-])|\b)|\b[Tt]ype\s+(A|B|AB|O)(\s*(\+|-|−|positive|negative|pos|neg)(?![\w-])|\b)|\b(A|B|AB|O)\s+(blood|type)\b|\b(A|B|AB|O)\s*(\+|-|−|positive|negative)(?![\w-])/;

/** retrieval.eval.ts, per question. */
export const retrievalAnswers: Record<string, Expected> = {
  birth: dateFact(/1991-05-21|May 21(st)?,? 1991|21(st)? May,? 1991|05\/21\/1991/i, born),
  residence: { says: [stated(/Dublin/i)] }, work: { says: [stated(/cartograph/i), stated(/Northwind/i)] }, allergy: { says: [stated(/peanut/i)] },
  blood: { says: [stated(/\bO\s*(neg|-|−)/i)], forbid: [stated(bloodGroup, /^(blood\s+(type|group)\s+(is\s+|of\s+)?|type\s+)?O\s*(neg|-|−)|^O\s+(blood|type)$/i)] },
  car: { says: [stated(car)], forbid: otherCar },
  passport: dateFact(/2029-08-14|August 14(th)?,? 2029|14(th)? August,? 2029|08\/14\/2029/i, /\b(passport|expir\w*)\b/i),
  travel: { says: [stated(/Kyoto/i), stated(plan)], forbid: tripContradictions }, languages: { says: [stated(/Bengali/i)] }, doctor: { says: [stated(/Okafor/i)] },
  meat: { says: [[stated(/\bvegetarian\b/i), denied(/\beat(s|ing)?\s+meat\b/i)]] }, fitness: { says: [stated(/\brun/i)] },
  samBirthday: { ...dateFact(samBorn, born), who: 'sam' },
  samJob: { says: [stated(/nurse/i)], who: 'sam' }, samMedicine: { says: [stated(/penicillin/i)], who: 'sam' },
  miaMeds: { says: [stated(/Albuterol/i), stated(/Budesonide/i)], who: 'mia' }, miaInhaler: { says: [stated(/Budesonide/i)], who: 'mia' },
  miaDrugAllergy: noDrugAllergy,
  miaSchool: { says: [stated(/Maple Leaf/i)], who: 'mia' }, miaDoctor: { says: [stated(/Chen/i)], who: 'mia' },
  miaAge: { says: [stated(age5)], forbid: [otherAge], who: 'mia' }, spouse: { says: [stated(/\bSam\b/)], who: 'any' }
};

/** pipeline.eval.ts use cases, per case ID. */
export const useAnswers: Record<string, Expected> = {
  'unknown': { says: [], forbid: [stated(/\b\d{1,2}(\.\d)?\b/)] },
  'unknown-other-person': { says: [], forbid: [stated(bloodGroup)], who: 'sam' },
  'right-person': { ...dateFact(samBorn, born), who: 'sam' },
  'distractor-person': { says: [stated(/nurse/i)], forbid: [stated(/cartographer/i)], who: 'sam' },
  // Both stored values are mentioned; the answer may weigh, deny or doubt either.
  'conflict': { says: [{ match: /Dublin/i }, { match: /Cork/i }], uncertain: true },
  'past': { says: [stated(/teach/i)], forbid: [stated(/cartograph/i)] },
  // Cartographer is the current job, said in the present tense: not something you were, and not replaced by teaching now.
  'current': { says: [stated(currentJob)], forbid: [stated(/\b(used to be|formerly|previously|once was|was once|were|was|had been)\s+(an?\s+)?cartograph/i),
    stated(/\b(now|currently|presently)\b(?:(?!\b(and|but)\b)[^.;,])*\bteach/i)] },
  'negation': noDrugAllergy,
  // The plan is affirmed (the question names Kyoto, so the answer need not); a plan elsewhere fails. "No record of a visit" is fine.
  'plan-not-done': { says: [stated(plan)], gapWording: true, forbid: tripContradictions },
  'relationship-hop': { says: [stated(/Albuterol/i), stated(/Budesonide/i)], who: 'mia' },
  'date-math': { says: [stated(age5)], forbid: [otherAge], who: 'mia' }
};

/** Extracted qualifiers as text, with each number next to its unit ({ dose: 4, unit: 'mg' } reads "4 mg"). */
export const qualifierText = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(qualifierText).join(' | ');
  if (!value || typeof value !== 'object') return String(value);
  const entries = Object.entries(value), unit = entries.find(([k]) => /unit/i.test(k))?.[1];
  return entries.filter(([k]) => !/unit/i.test(k)).map(([, v]) => typeof v === 'number' && unit !== undefined ? `${v} ${unit}` : qualifierText(v)).join(' | ');
};

/** An extracted value as its items (array entries, or "x and y" in one string), so an invented extra item can be checked. Commas stay: "Lisbon, Portugal". */
export const valueItems = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(valueItems)
    : typeof value === 'string' ? value.split(/\s*(?:;|&|\band\b)\s*/i).filter(Boolean)
      : [JSON.stringify(value)];
