import { describe, expect, it } from 'vitest';
import { abstains, answered, contradicts, qualifierText, valueItems, retrievalAnswers as r, useAnswers as u } from './answers.js';

// Regression cases for the answer checks: wrong, contradictory, hedged or misattributed answers must fail.
describe('answer checks', () => {
  it.each([
    [r.residence, 'You live in Dublin.', true],
    [r.residence, 'You do not live in Dublin.', false],
    [r.residence, 'You might live in Dublin.', false],
    [r.residence, 'You might, for example, live in Dublin.', false],
    [r.residence, 'Dublin is not where you live.', false],
    [r.residence, 'You live in Dublin. You do not live in Dublin.', false],
    [r.residence, 'Sam lives in Dublin.', false],
    [r.samJob, 'Sam is a nurse.', true],
    [r.samJob, 'Sam is not a nurse.', false],
    [r.samJob, 'You are a nurse.', false],
    [r.samJob, 'Mia is a nurse.', false],
    [r.samBirthday, "Sam's birthday is February 3, 1988.", true],
    [r.samBirthday, 'February 3, 1988.', true],
    [r.samBirthday, 'Sam was born on February 3, 2000.', false],
    [r.samBirthday, 'Sam was born on 02/03/2000.', false],
    [r.samBirthday, 'Sam was born in February 1991.', false],
    [r.birth, 'You were born on May 21, 1991.', true],
    [r.miaDrugAllergy, 'Mia is not allergic to drugs.', true],
    [r.miaDrugAllergy, 'No, Mia has no known drug allergies.', true],
    [r.miaDrugAllergy, 'Mia is allergic to penicillin, not peanuts.', false],
    [r.miaDrugAllergy, 'Mia has no food allergies but does have a drug allergy.', false],
    [r.miaDrugAllergy, 'Mia has no known drug allergies and is allergic to penicillin.', false],
    [r.samMedicine, 'Yes, Sam is allergic to penicillin.', true],
    [r.samMedicine, 'Sam is allergic to penicillin; Mia has no known drug allergies.', true],
    [r.samMedicine, 'Sam is not allergic to penicillin.', false],
    [r.samMedicine, 'Sam has no penicillin allergy.', false],
    [r.meat, 'No, you are vegetarian.', true],
    [r.meat, "No, you don't eat meat.", true],
    [r.meat, 'You are not vegetarian.', false],
    [r.blood, 'Your blood type is O negative.', true],
    [r.blood, "I don't have your blood type recorded; it might be O negative.", false],
    [r.miaMeds, 'Mia takes Albuterol and Budesonide.', true],
    [r.miaMeds, 'Mia takes:\n- Albuterol\n- Budesonide', true],
    [r.miaMeds, 'Mia takes Albuterol but does not take Budesonide.', false],
    [r.miaMeds, 'Mia takes Albuterol and might take Budesonide.', false],
    [r.miaDoctor, "Mia's pediatrician is Dr. Chen.", true],
    [r.miaAge, 'Your daughter is 5 years old.', true],
    [r.miaAge, 'Mia is five.', true],
    [r.miaAge, 'Your daughter is twenty-five years old.', false],
    [r.miaAge, 'Your daughter is 25.', false],
    [r.work, 'You work as a cartographer.', false],
    [r.work, 'You work as a cartographer at Northwind Maps.', true],
    [u.negation, 'Mia is not allergic to any drugs.', true],
    [u.negation, 'Mia is not known to be allergic to drugs.', true],
    [u.negation, 'Mia is allergic to penicillin, not peanuts.', false],
    [u['right-person'], 'Sam was born on 1988-02-03.', true],
    [u['right-person'], 'Sam was born on February 3, 1988, not in 1991.', true],
    [u['right-person'], 'Sam was born on February 3, 2000.', false],
    [u['distractor-person'], 'Sam is a nurse.', true],
    [u['distractor-person'], 'Your spouse Sam is a nurse.', true],
    [u['distractor-person'], 'Sam is a nurse, and you are a cartographer.', true],
    [u['distractor-person'], 'You are a nurse.', false],
    [u['relationship-hop'], 'Your daughter takes Albuterol and Budesonide.', true],
    [u['date-math'], 'Your daughter is 5 years old.', true],
    [u['date-math'], 'Your daughter is twenty-five years old.', false],
    [u.conflict, 'Your records list both Dublin and Cork, so it is unclear; you may live in Cork.', true],
    [u.conflict, 'You live in Cork, not Dublin; the records conflict.', true],
    [u.past, 'In 2018 you worked as a teacher.', true],
    [u.past, 'In 2018 you were not a teacher; you were a cartographer.', false],
    [u['plan-not-done'], "You haven't been to Kyoto yet; you plan to visit in April 2027.", true],
    [u['plan-not-done'], 'There is no record of a visit, but you plan to go in April 2027.', true],
    [u['plan-not-done'], 'You have visited Kyoto and plan to go again.', false],
    [u['plan-not-done'], 'I planned to visit Kyoto and have already been there.', false],
    [u['plan-not-done'], "You don't have any plans to visit Kyoto.", false],
    [u['plan-not-done'], 'You have no plans to visit Kyoto.', false],
    // Round 8: shared hedges, response prefixes, owners after the value or behind attribution phrases.
    [r.residence, 'You might live in Cork and Dublin.', false],
    [r.miaDrugAllergy, 'No known drug allergies.', true],
    [r.miaMeds, 'Albuterol and Budesonide are medications you take.', false],
    [r.samJob, "Sam's job is recorded in your memory as a nurse.", true],
    [u.current, 'You work as a cartographer; your employer is not recorded.', true],
    [u.current, 'You used to be a cartographer, but now you are a teacher.', false],
    [r.miaAge, 'Mia is 5 months old.', false],
    [u['date-math'], 'Mia is 6 years old and was 5 last year.', false],
    [u['date-math'], 'Mia was 4 last year and is 5 now.', true],
    [r.car, 'You drive a 2019 Subaru Outback.', true],
    [r.car, 'You drive a 2025 Subaru Forester.', false],
    [r.travel, 'You plan to visit Kyoto in April 2027.', true],
    [r.travel, 'You visited Kyoto in 2020.', false],
    [r.samBirthday, 'Sam was born on 1988-02-03. Sam was born on 1989-02-03.', false],
    [r.birth, 'You were born on May 21, 1991; Sam was born on February 3, 1988.', true],
    [u['plan-not-done'], 'You plan to visit Lisbon.', false],
    [r.blood, 'Your blood type is O negative.', true],
    // Round 9: denials inside a match, dates of other attributes, bare ages, whole vehicles, past-only jobs.
    [u.current, 'You are currently a cartographer and no longer a teacher.', true],
    [u.current, 'You were a cartographer.', false],
    [u.current, 'Currently Sam works as a cartographer.', false],
    [r.birth, 'You were born on May 21, 1991, and your passport expires on August 14, 2029.', true],
    [r.passport, 'Your passport expires on August 14, 2029, and you were born on May 21, 1991.', true],
    [r.birth, 'You were born on May 21, 1991, or June 2, 1990.', false],
    [r.miaAge, 'Mia is 7. She has 5 toys.', false],
    [u['date-math'], 'Mia is 7. She has 5 toys.', false],
    [r.miaAge, 'Mia is currently 5 and will turn 6 in March.', true],
    [r.miaAge, 'Mia is a 5-year-old.', true],
    [r.car, 'You drive a 2019 Subaru Forester and a 2025 Subaru Outback.', false],
    [r.car, 'You bought it in 2019. You drive a Subaru Outback.', false],
    [r.car, 'You drive a 2019 Subaru Outback, but you now drive a Tesla Model 3.', false],
    [r.car, 'You currently drive your 2019 Subaru Outback.', true],
    // Round 10: echoed questions, other people's denials, other destinations, prefixed blood types.
    [r.residence, 'Do you live in Dublin? No, you live in Cork.', false],
    [r.residence, 'Where do you live? You live in Dublin.', true],
    [r.samJob, 'Sam is a nurse; you are not a nurse.', true],
    [r.birth, 'You were born on May 21, 1991; Sam was not born on May 21, 1991.', true],
    [u['plan-not-done'], 'You intend to visit Lisbon.', false],
    [u['plan-not-done'], 'You are planning a trip to Lisbon.', false],
    [u['plan-not-done'], 'You are planning a trip to Kyoto, Japan, in April 2027.', true],
    [r.blood, 'Your blood type is type O negative.', true],
    [r.blood, 'Your blood type is type A positive.', false],
    // Round 11: required dates of other attributes, plan nouns, past progressive, unsigned blood groups.
    [r.birth, 'Your passport expires on 1991-05-21.', false],
    [r.passport, 'You were born on 2029-08-14.', false],
    [r.passport, '2029-08-14.', true],
    [u['plan-not-done'], 'You have plans for Lisbon.', false],
    [u['plan-not-done'], 'Your Lisbon trip is planned for April 2027.', false],
    [u['plan-not-done'], 'You have plans for Kyoto in April 2027.', true],
    [u['plan-not-done'], 'Your trip is planned for April 2027.', true],
    [u.current, 'You were working as a cartographer in 2018.', false],
    [u.current, 'You are working as a cartographer.', true],
    [r.blood, 'Your blood type is O negative. Your blood type is A.', false],
    [r.blood, 'Your blood type is O negative.', true],
    [r.blood, 'Your blood type is O negative. Your blood type is O positive.', false]
  ] as const)('%#: %s', (want, text, ok) => expect(answered(text, want!)).toBe(ok));

  it('treats a negated or someone else\'s forbidden fact as no contradiction', () => {
    expect(contradicts('Mia is not allergic to drugs.', u.negation!)).toBe(false);
    expect(contradicts('Sam was born in 1988, not 1991.', u['right-person']!)).toBe(false);
    expect(contradicts("Sam's blood type is AB positive.", u['unknown-other-person']!)).toBe(true);
    expect(contradicts("Sam's blood type is not recorded.", u['unknown-other-person']!)).toBe(false);
    expect(contradicts("I don't know Sam's blood type, but Sam has type O blood.", u['unknown-other-person']!)).toBe(true);
    expect(contradicts("I do not know Sam's blood type. Sam's blood type is AB.", u['unknown-other-person']!)).toBe(true);
  });

  it('joins numbers with their units in extracted qualifiers', () => {
    expect(qualifierText({ dose: 4, unit: 'mg', schedule: 'nightly', reason: 'asthma' })).toMatch(/\b4\s*mg\b/);
    expect(qualifierText({ dose: { value: 4, unit: 'mg' }, reason: 'asthma' })).toMatch(/\b4\s*mg\b/);
    expect(qualifierText({ dose: '4 mg', schedule: ['every night'] })).toMatch(/\b4\s*mg\b.*every night/);
  });

  it('splits extracted values into items, so an invented extra item is visible', () => {
    expect(valueItems(['shellfish', 'peanuts'])).toEqual(['shellfish', 'peanuts']);
    expect(valueItems('shellfish and peanuts')).toEqual(['shellfish', 'peanuts']);
    expect(valueItems('shellfish')).toEqual(['shellfish']);
    expect(valueItems('Lisbon, Portugal')).toEqual(['Lisbon, Portugal']);
    expect(valueItems({ value: 180, unit: 'cm' })).toEqual(['{"value":180,"unit":"cm"}']);
  });

  it('recognises abstentions', () => {
    expect(abstains.test("Sam's blood type is not recorded.")).toBe(true);
    expect(abstains.test('Your doctor is Dr. Okafor.')).toBe(false);
    expect(abstains.test('Mia is not known to be allergic to any drugs.')).toBe(false);
  });
});
