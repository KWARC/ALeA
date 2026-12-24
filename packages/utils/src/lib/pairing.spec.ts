import { decidePairing, OldAccount } from './pairing';

const SUB = '11111111-2222-3333-4444-555555555555';
const fau = { sub: SUB, email: 'a@fau.de', email_verified: true, eppn: 'xy12@fau.de' };
const other = { sub: SUB, email: 'a@example.com', email_verified: true };
const idm: OldAccount = { userId: 'ab12cdef', idmId: 'ab12cdef', isVerified: true, hasPassword: false };
const pwd: OldAccount = { userId: 'a@example.com', idmId: null, isVerified: true, hasPassword: true };

function decide(over: Partial<Parameters<typeof decidePairing>[0]>) {
  return decidePairing({ claims: fau, hasOwnRow: false, emailRowTaken: false, ...over });
}

describe('decidePairing', () => {
  test('returning and new users', () => {
    expect(decide({ hasOwnRow: true })).toEqual({ kind: 'returning' });
    expect(decide({})).toEqual({ kind: 'new' });
  });

  test('an account already under the sub wins over another row with the same email', () => {
    expect(decide({ hasOwnRow: true, emailRow: idm })).toEqual({ kind: 'returning' });
  });

  test('pairs matching account types', () => {
    expect(decide({ emailRow: idm })).toEqual({ kind: 'pair', oldId: 'ab12cdef' });
    expect(decide({ claims: other, emailRow: pwd })).toEqual({ kind: 'pair', oldId: pwd.userId });
  });

  test('pairs an unverified password account but not an unverified IdM account', () => {
    expect(decide({ claims: other, emailRow: { ...pwd, isVerified: false } }).kind).toBe('pair');
    expect(decide({ emailRow: { ...idm, isVerified: false } })).toMatchObject({
      reason: 'unverified_idm_account',
    });
  });

  test.each([
    ['FAU user, password account', fau, pwd],
    ['non-FAU user, IdM account', other, idm],
    ['password account with an idmId', other, { ...pwd, idmId: 'ab12cdef' }],
  ])('type mismatch: %s', (_name, claims, emailRow) => {
    expect(decide({ claims, emailRow })).toMatchObject({ reason: 'account_type_mismatch' });
  });

  test('an email policy violation never pairs, even with a migration in progress', () => {
    for (const claims of [
      { ...fau, email: 'a@example.com' },
      { ...other, email: 'a@fau.de' },
      { ...fau, email_verified: false },
    ]) {
      const d = decide({ claims, emailRow: idm, migration: { oldId: 'ab12cdef', status: 'started' } });
      expect(d.kind).toBe('policy_violation');
    }
  });

  test('a taken account is a conflict', () => {
    expect(decide({ emailRow: idm, emailRowTaken: true })).toMatchObject({ reason: 'already_paired' });
  });

  test('the migration record decides, also when userInfo already has the sub', () => {
    const m = (status: string) => decide({ hasOwnRow: true, migration: { oldId: 'ab12cdef', status } });
    for (const s of ['started', 'comments_rekeyed', 'grading_rekeyed']) {
      expect(m(s)).toEqual({ kind: 'pair', oldId: 'ab12cdef' });
    }
    expect(m('done')).toEqual({ kind: 'returning' });
    expect(m('conflict')).toMatchObject({ reason: 'previous_conflict' });
    expect(decide({ emailRow: idm, migration: { oldId: 'ab12cdef', status: 'reversed' } }).kind).toBe('pair');
  });
});
