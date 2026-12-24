/**
 * The `userInfo` row of a signed-in person: created for a new user, completed for an existing one. Called from
 * keycloak-migration.ts inside the per-user lock. Stored names are kept; the email is the one in the token.
 */
import { PairingClaims } from '@alea/utils';
import type { MigrationDb } from './keycloak-migration';

/** The verified token claims, which the email policy has already accepted. */
export type ProfileClaims = PairingClaims & { given_name?: unknown; family_name?: unknown };

function profile(claims: ProfileClaims) {
  const text = (v: unknown) => (typeof v === 'string' && v.trim()) || null;
  return {
    firstName: text(claims.given_name),
    lastName: text(claims.family_name),
    email: (claims.email ?? '').trim().toLowerCase(),
  };
}

export async function createAccount(db: MigrationDb, claims: ProfileClaims) {
  const { firstName, lastName, email } = profile(claims);
  await db.query(
    'INSERT INTO userInfo (userId, firstName, lastName, email, isVerified) VALUES (?, ?, ?, ?, 1)',
    [claims.sub, firstName, lastName, email]
  );
}

export async function completeAccount(db: MigrationDb, claims: ProfileClaims) {
  const { firstName, lastName, email } = profile(claims);
  await db.query(
    `UPDATE userInfo SET firstName = COALESCE(NULLIF(firstName, ''), ?), lastName = COALESCE(NULLIF(lastName, ''), ?)
     WHERE userId = ?`,
    [firstName, lastName, claims.sub]
  );
  // The stored email follows keycloak: a stale one would block whoever is given that address next.
  // IGNORE: the email is UNIQUE, and another row may hold it. That must not keep the person out.
  await db.query('UPDATE IGNORE userInfo SET email = ?, isVerified = 1 WHERE userId = ?', [email, claims.sub]);
  const [row] = await db.query<{ email: string | null }[]>('SELECT email FROM userInfo WHERE userId = ?', [
    claims.sub,
  ]);
  if (row?.email?.toLowerCase() !== email) console.warn('email not stored, another account holds it', claims.sub);
}
