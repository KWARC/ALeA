/**
 * Pairing of a Keycloak login with an old account (see idm-to-keycloak-migration.md, "Pairing rule").
 * Pure decision: the caller loads the rows. The only join is the email. Anything doubtful is a
 * `conflict` (the user is blocked and told to contact support), never a merge or an empty account.
 */
import { EmailPolicyCode, getEmailPolicyViolation, isFauIdmEppn } from './email-policy';
import { isFauDeEmail } from './utils';

export interface PairingClaims {
  [claim: string]: unknown;
  sub: string;
  email?: string;
  email_verified?: boolean;
  eppn?: string;
}

export interface OldAccount {
  userId: string;
  idmId: string | null;
  isVerified: boolean;
  hasPassword: boolean;
}

export type ConflictReason =
  | 'account_type_mismatch'
  | 'unverified_idm_account'
  | 'already_paired'
  | 'previous_conflict';

export type PairingDecision =
  | { kind: 'returning' }
  | { kind: 'new' }
  | { kind: 'pair'; oldId: string }
  | { kind: 'conflict'; oldId: string; reason: ConflictReason }
  | { kind: 'policy_violation'; code: EmailPolicyCode };

export function decidePairing(input: {
  claims: PairingClaims;
  /** `userMigration` row for this `sub`, if any. */
  migration?: { oldId: string; status: string };
  /** True if `userInfo` has a row with `userId = sub`. */
  hasOwnRow: boolean;
  /** The `userInfo` row holding the token email, if any. */
  emailRow?: OldAccount;
  /** True if `emailRow` is already a Keycloak account or is being migrated for another `sub`. */
  emailRowTaken: boolean;
}): PairingDecision {
  const { claims, migration, hasOwnRow, emailRow, emailRowTaken } = input;

  // Checked again here (besides middleware and token verification): a violating user is never paired.
  const code = getEmailPolicyViolation(claims);
  if (code) return { kind: 'policy_violation', code };

  // The migration record wins over `userInfo`: in the middle of a re-key the row is already under `sub`.
  if (migration && migration.status !== 'reversed') {
    if (migration.status === 'done') return { kind: 'returning' };
    if (migration.status === 'conflict') {
      return { kind: 'conflict', oldId: migration.oldId, reason: 'previous_conflict' };
    }
    return { kind: 'pair', oldId: migration.oldId }; // resume
  }
  if (hasOwnRow) return { kind: 'returning' };
  if (!emailRow) return { kind: 'new' };

  const conflict = (reason: ConflictReason): PairingDecision => ({
    kind: 'conflict',
    oldId: emailRow.userId,
    reason,
  });
  if (emailRowTaken) return conflict('already_paired');

  const isFauUser = isFauIdmEppn(claims.eppn);
  if (emailRow.hasPassword) {
    // Password accounts are only for non-FAU people and never have an @fau.de address.
    const fauPasswordRow = isFauDeEmail(claims.email ?? '') || !!emailRow.idmId;
    if (isFauUser || fauPasswordRow) return conflict('account_type_mismatch');
    // Pairs even if never verified: Keycloak has verified the address now.
    return { kind: 'pair', oldId: emailRow.userId };
  }
  // IdM account. An unverified address may have been typed by someone else: never pair on it.
  if (!isFauUser) return conflict('account_type_mismatch');
  if (!emailRow.isVerified) return conflict('unverified_idm_account');
  return { kind: 'pair', oldId: emailRow.userId };
}
