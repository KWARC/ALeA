import { personLabel, toCsvLine } from './people';

test('personLabel', () => {
  expect(personLabel({ userId: 'u', fullName: 'Anna B', email: 'a@x.de' })).toBe('Anna B (a@x.de)');
  expect(personLabel({ userId: 'u', fullName: ' ', email: 'a@x.de' })).toBe('a@x.de');
  expect(personLabel({ userId: 'u', fullName: 'Anna B' })).toBe('Anna B (u)');
  expect(personLabel({ userId: 'u' })).toBe('u');
});

test('toCsvLine quotes and defuses formulas, but leaves numbers', () => {
  expect(toCsvLine(['Doe, Jane', 'say "hi"', '=1+1', '-3.5', 0])).toBe(`"Doe, Jane","say ""hi""",'=1+1,-3.5,0`);
});
