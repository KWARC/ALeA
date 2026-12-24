import { emailPolicyError, getEmailPolicyViolation, isFauIdmEppn } from './email-policy';

const FAU = 'abc123@fau.de';

describe('email policy', () => {
  const check = (email: string | undefined, eppn?: string, email_verified: unknown = true) =>
    getEmailPolicyViolation({ email, eppn, email_verified });

  test('FAU IdM users need an @fau.de email', () => {
    expect(check('jane@fau.de', FAU)).toBeUndefined();
    expect(check(' Jane@FAU.de ', 'ABC@FAU.DE')).toBeUndefined();
    expect(check('jane@gmail.com', FAU)).toBe('EMAIL_MUST_BE_FAU');
    expect(check('jane@studium.fau.de', FAU)).toBe('EMAIL_MUST_BE_FAU');
  });

  test('everyone else must not use @fau.de', () => {
    expect(check('jane@gmail.com')).toBeUndefined();
    expect(check('jane@fau.de')).toBe('EMAIL_MUST_NOT_BE_FAU');
  });

  test('an eppn outside @fau.de is a non-FAU account', () => {
    expect(isFauIdmEppn('x@uni-bonn.de')).toBe(false);
    expect(check('jane@uni-bonn.de', 'x@uni-bonn.de')).toBeUndefined();
    expect(check('jane@fau.de', 'x@uni-bonn.de')).toBe('EMAIL_MUST_NOT_BE_FAU');
    expect(check('jane@fau.de', 'x@notfau.de')).toBe('EMAIL_MUST_NOT_BE_FAU');
  });

  test('email must be present and verified', () => {
    expect(check(undefined)).toBe('EMAIL_UNVERIFIED');
    expect(check('  ')).toBe('EMAIL_UNVERIFIED');
    expect(check('jane@gmail.com', undefined, false)).toBe('EMAIL_UNVERIFIED');
    expect(check('jane@gmail.com', undefined, 'true')).toBe('EMAIL_UNVERIFIED');
  });

  test('claims of an unexpected type are not trusted', () => {
    const claims = { email: 'jane@fau.de', email_verified: true };
    expect(getEmailPolicyViolation({ ...claims, eppn: ['abc@fau.de'] })).toBe('EMAIL_MUST_NOT_BE_FAU');
    expect(getEmailPolicyViolation({ ...claims, email: ['jane@fau.de'] })).toBe('EMAIL_UNVERIFIED');
  });

  test('error body carries the code and the email', () => {
    expect(emailPolicyError('EMAIL_UNVERIFIED', 'a@b.de')).toMatchObject({
      code: 'EMAIL_UNVERIFIED',
      email: 'a@b.de',
    });
  });
});
