import { decidePairing, PairingClaims, PairingDecision } from '@alea/utils';
import { executeQuery, normalizeUserEmail } from './comment-utils';

/** A failed query must never look like "no row": that would create a second account. */
async function select<T>(sql: string, values: string[]): Promise<T[]> {
  const rows = await executeQuery<T[]>(sql, values);
  if (!Array.isArray(rows)) throw new Error('keycloak pairing: database query failed');
  return rows;
}

type EmailRow = {
  userId: string;
  idmId: string | null;
  isVerified: number | boolean | null;
  saltedPassword: string | null;
};

/** Loads what `decidePairing` needs. Reads only. Call it inside the per-user lock before acting on it. */
export async function resolvePairing(claims: PairingClaims): Promise<PairingDecision> {
  const { sub } = claims;
  const [migration] = await select<{ oldId: string; status: string }>(
    `SELECT oldId, status FROM userMigration WHERE keycloakId = ?`,
    [sub]
  );
  const own = await select(`SELECT userId FROM userInfo WHERE userId = ?`, [sub]);
  const email = normalizeUserEmail(claims.email ?? '');
  const [row] = email
    ? await select<EmailRow>(
        `SELECT userId, idmId, isVerified, saltedPassword FROM userInfo
         WHERE LOWER(TRIM(email)) = ? AND userId <> ?`,
        [email, sub]
      )
    : [];
  // Taken: another sub is migrating (or has migrated) it, or the row already is a Keycloak account.
  // Another sub's `conflict` row does not count: a blocked login must never lock out the rightful owner.
  const taken = row
    ? await select(
        `SELECT oldId FROM userMigration
         WHERE status NOT IN ('reversed', 'conflict') AND keycloakId <> ? AND (oldId = ? OR keycloakId = ?)`,
        [sub, row.userId, row.userId]
      )
    : [];
  const isKeycloakRow = !!row && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.userId);

  return decidePairing({
    claims,
    migration,
    hasOwnRow: own.length > 0,
    emailRow: row && {
      userId: row.userId,
      idmId: row.idmId,
      isVerified: Number(row.isVerified) === 1,
      hasPassword: !!row.saltedPassword?.trim(),
    },
    emailRowTaken: taken.length > 0 || isKeycloakRow,
  });
}
