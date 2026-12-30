/**
 * Decides, per signed-in person, whether requests may go ahead (see idm-to-keycloak-migration.md, "Blocking").
 * Requests that arrive while the person is being migrated WAIT for that migration. This relies on ALeA running as
 * ONE server process.
 */
import { EmailPolicyCode, emailPolicyError, SUPPORT_EMAIL } from './email-policy';
import { PairingClaims } from './pairing';

export const ACCOUNT_BLOCK_CODES = ['ACCOUNT_MIGRATION_PENDING', 'ACCOUNT_BLOCKED'] as const;
export type AccountBlockCode = (typeof ACCOUNT_BLOCK_CODES)[number];

export interface AccountBlock {
  status: 403 | 503;
  body: { code: AccountBlockCode | EmailPolicyCode; message: string; supportEmail: string };
}

export type AccountCheckResult =
  | { state: 'ready' | 'new' | 'busy' | 'retry_later' | 'conflict' }
  | { state: 'policy_violation'; code: EmailPolicyCode };

const PENDING: AccountBlock = {
  status: 503,
  body: {
    code: 'ACCOUNT_MIGRATION_PENDING',
    message: 'Your account is being migrated. Please try again in a minute.',
    supportEmail: SUPPORT_EMAIL,
  },
};
const BLOCKED: AccountBlock = {
  status: 403,
  body: {
    code: 'ACCOUNT_BLOCKED',
    message: `Your account could not be migrated. Please write to ${SUPPORT_EMAIL}.`,
    supportEmail: SUPPORT_EMAIL,
  },
};

/** At most `limit` tasks at once; the rest wait their turn. */
function limiter(limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running >= limit) await new Promise<void>((resume) => waiting.push(resume));
    else running++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next(); // hands the slot over
      else running--;
    }
  };
}

/**
 * `check` looks at the account and migrates it if needed. Returns a function that answers `undefined` when the
 * request may go ahead. Only good answers are remembered, and only for the same email, so that a changed email is
 * looked at again. A blocked person is checked again on the next request, so clearing the cause is enough.
 */
export function createAccountGate(
  check: (claims: PairingClaims) => Promise<AccountCheckResult>,
  limit = 10
) {
  const cleared = new Map<string, string | undefined>(); // sub -> email
  const inFlight = new Map<string, Promise<AccountBlock | undefined>>();
  const limited = limiter(limit);

  const run = async (claims: PairingClaims): Promise<AccountBlock | undefined> => {
    let result: AccountCheckResult;
    try {
      result = await limited(() => check(claims));
    } catch (e) {
      console.error('account check failed', claims.sub, e);
      return PENDING;
    }
    switch (result.state) {
      case 'ready':
      case 'new':
        cleared.set(claims.sub, claims.email);
        return undefined;
      case 'conflict':
        return BLOCKED;
      case 'policy_violation':
        return { status: 403, body: { ...emailPolicyError(result.code, claims.email), supportEmail: SUPPORT_EMAIL } };
      default:
        return PENDING;
    }
  };

  return async (claims: PairingClaims): Promise<AccountBlock | undefined> => {
    if (cleared.has(claims.sub) && cleared.get(claims.sub) === claims.email) return undefined;
    let pending = inFlight.get(claims.sub);
    if (!pending) {
      pending = run(claims).finally(() => inFlight.delete(claims.sub));
      inFlight.set(claims.sub, pending);
    }
    return pending;
  };
}
