/**
 * The email policy for Keycloak accounts (see idm-to-keycloak-migration.md, "Email policy").
 * Pure functions on token claims: used by the middleware (to answer 403) and by the server's token
 * verification. Keycloak cannot enforce this, so ALeA is the only check.
 */
import { isFauDeEmail } from './utils';

export const SUPPORT_EMAIL = 'achugh@sophize.com';

/** Where users correct their email. Staging and production share the Keycloak realm, so there is one. */
export const EMAIL_CORRECTION_URL = 'https://keycloak.kwarc.info/realms/kwarc-alea/account/';

export const EMAIL_POLICY_CODES = [
  'EMAIL_UNVERIFIED',
  'EMAIL_MUST_BE_FAU',
  'EMAIL_MUST_NOT_BE_FAU',
] as const;

export type EmailPolicyCode = (typeof EMAIL_POLICY_CODES)[number];

/** Body of the 403 sent for a policy violation. */
export interface EmailPolicyError {
  code: EmailPolicyCode;
  message: string;
  email?: string;
  correctionUrl: string;
}

const MESSAGES: Record<EmailPolicyCode, string> = {
  EMAIL_UNVERIFIED: 'Your account needs a verified email address.',
  EMAIL_MUST_BE_FAU: 'FAU accounts must use an @fau.de email address.',
  EMAIL_MUST_NOT_BE_FAU: 'Only FAU single sign-on accounts may use an @fau.de email address.',
};

/** A FAU IdM user has an `eppn` claim ending with `@fau.de`. Any other `eppn` is a non-FAU account. */
export function isFauIdmEppn(eppn: unknown): boolean {
  return typeof eppn === 'string' && isFauDeEmail(eppn);
}

export function getEmailPolicyViolation(claims: {
  [claim: string]: unknown;
  email?: unknown;
  email_verified?: unknown;
  eppn?: unknown;
}): EmailPolicyCode | undefined {
  const email = typeof claims.email === 'string' ? claims.email.trim() : '';
  if (!email || claims.email_verified !== true) return 'EMAIL_UNVERIFIED';
  const isFauIdm = isFauIdmEppn(claims.eppn);
  if (isFauIdm && !isFauDeEmail(email)) return 'EMAIL_MUST_BE_FAU';
  if (!isFauIdm && isFauDeEmail(email)) return 'EMAIL_MUST_NOT_BE_FAU';
  return undefined;
}

export function emailPolicyError(code: EmailPolicyCode, email?: unknown): EmailPolicyError {
  return {
    code,
    message: MESSAGES[code],
    email: typeof email === 'string' ? email : undefined,
    correctionUrl: EMAIL_CORRECTION_URL,
  };
}
