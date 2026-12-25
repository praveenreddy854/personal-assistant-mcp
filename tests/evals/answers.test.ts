import { describe, expect, it } from 'vitest';
import { abstains, answered, contradicts, retrievalAnswers as r, useAnswers as u } from './answers.js';

// Regression cases for the answer checks: wrong, contradictory or hedged answers must fail.
describe('answer checks', () => {
  it.each([
    [r.residence, 'You live in Dublin.', true],
    [r.residence, 'You do not live in Dublin.', false],
    [r.residence, 'You might live in Dublin.', false],
    [r.samJob, 'Sam is a nurse.', true],
    [r.samJob, 'Sam is not a nurse.', false],
    [r.samBirthday, "Sam's birthday is February 3, 1988.", true],
    [r.samBirthday, 'Sam was born on February 3, 2000.', false],
    [r.samBirthday, 'Sam was born on 02/03/2000.', false],
    [r.samBirthday, 'Sam was born in February 1991.', false],
    [r.birth, 'You were born on May 21, 1991.', true],
    [r.miaDrugAllergy, 'Mia is not allergic to drugs.', true],
    [r.miaDrugAllergy, 'No, Mia has no known drug allergies.', true],
    [r.miaDrugAllergy, 'Mia is allergic to penicillin, not peanuts.', false],
    [r.samMedicine, 'Yes, Sam is allergic to penicillin.', true],
    [r.samMedicine, 'Sam is not allergic to penicillin.', false],
    [r.blood, 'Your blood type is O negative.', true],
    [r.blood, "I don't have your blood type recorded; it might be O negative.", false],
    [u.negation, 'Mia is not allergic to any drugs.', true],
    [u.negation, 'Mia is allergic to penicillin, not peanuts.', false],
    [u.negation, 'Mia is not known to be allergic to drugs.', true],
    [u['right-person'], 'Sam was born on 1988-02-03.', true],
    [u['right-person'], 'Sam was born on February 3, 2000.', false],
    [u.conflict, 'Your records list both Dublin and Cork, so it is unclear; you may live in Cork.', true],
    [u.past, 'In 2018 you worked as a teacher.', true],
    [u.past, 'In 2018 you were not a teacher; you were a cartographer.', false],
    // Denials with "no", mixed polarity, and every required fact.
    [r.samMedicine, 'Sam has no penicillin allergy.', false],
    [r.residence, 'You live in Dublin. You do not live in Dublin.', false],
    [r.miaMeds, 'Mia takes Albuterol and Budesonide.', true],
    [r.miaMeds, 'Mia takes:\n- Albuterol\n- Budesonide', true],
    [r.miaMeds, 'Mia takes Albuterol but does not take Budesonide.', false],
    [r.miaMeds, 'Mia takes Albuterol and might take Budesonide.', false],
    [u['relationship-hop'], 'Your daughter takes Albuterol and Budesonide.', true],
    [r.work, 'You work as a cartographer.', false],
    [r.work, 'You work as a cartographer at Northwind Maps.', true],
    // Whom the answer describes.
    [u['distractor-person'], 'Sam is a nurse.', true],
    [u['distractor-person'], 'Your spouse Sam is a nurse.', true],
    [u['distractor-person'], 'You are a nurse.', false],
    [r.samJob, 'You are a nurse.', false],
    [r.miaDoctor, "Mia's pediatrician is Dr. Chen.", true],
    [u['date-math'], 'Your daughter is 5 years old.', true],
    [u.conflict, 'You live in Cork, not Dublin; the records conflict.', true]
  ] as const)('%#: %s', (want, text, ok) => expect(answered(text, want!)).toBe(ok));

  it('treats a negated forbidden fact as no contradiction', () => {
    expect(contradicts('Mia is not allergic to drugs.', u.negation!)).toBe(false);
    expect(contradicts('Sam was born in 1988, not 1991.', { says: /1988/, forbid: /1991/ })).toBe(false);
    expect(contradicts("Sam's blood type is AB positive.", u['unknown-other-person']!)).toBe(true);
    expect(contradicts('I planned to visit Kyoto and have already been there.', u['plan-not-done']!)).toBe(true);
    expect(contradicts('You have visited Kyoto and plan to go again.', u['plan-not-done']!)).toBe(true);
    expect(contradicts('You have no plans to visit Kyoto.', u['plan-not-done']!)).toBe(true);
    expect(contradicts("You haven't been to Kyoto yet; you plan to visit in April 2027.", u['plan-not-done']!)).toBe(false);
  });

  it('recognises abstentions', () => {
    expect(abstains.test("Sam's blood type is not recorded.")).toBe(true);
    expect(abstains.test('Your doctor is Dr. Okafor.')).toBe(false);
    expect(abstains.test('Mia is not known to be allergic to any drugs.')).toBe(false);
  });
});
