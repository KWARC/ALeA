/**
 * Moves one person from their old account to their keycloak id, once (see idm-to-keycloak-migration.md,
 * "Migration steps"). The work itself is passed in as `steps`; this file owns the lock and the status.
 *
 * Imports no Prisma client on purpose: GET_LOCK belongs to ONE connection, and a pooled client may run
 * consecutive queries on different ones. Every call opens its own connection.
 */
import { ConflictReason, EmailPolicyCode } from '@alea/utils';
import mysql from 'serverless-mysql';
import { resolvePairing, Select } from './keycloak-pairing';
import { completeAccount, createAccount, ProfileClaims } from './keycloak-provision';

export interface MigrationDb {
  query<T>(sql: string, values?: unknown[]): Promise<T>;
  quit(): unknown;
}

/** Each step must be idempotent: it is repeated after a crash or a failure. */
export interface MigrationSteps {
  /** `db` is the connection holding the lock; use it for the comments DB transaction. */
  rekeyComments(oldId: string, sub: string, db: MigrationDb): Promise<void>;
  rekeyGrading(oldId: string, sub: string): Promise<void>;
  /** Resolves `conflict` when LMP answers 4xx. Throws on anything temporary. */
  setAlias(aliasOldId: string, sub: string): Promise<'ok' | 'conflict'>;
  refreshAcl(sub: string): Promise<void>;
}

export type MigrationResult =
  /** Existing Keycloak account, or migrated just now. */
  | { state: 'ready' }
  /** A new user: there was no account to migrate, so one was created. */
  | { state: 'new' }
  /** Another request is migrating this user right now. */
  | { state: 'busy' }
  /** A step failed. A later request resumes. */
  | { state: 'retry_later' }
  /**
   * Blocked until support acts. Pairing conflict: fix the data and delete the `userMigration` row.
   * `alias_conflict`: the data has ALREADY moved, so do not delete the row (the alias would never be set);
   * fix it in LMP and set status = 'grading_rekeyed', lastError = NULL.
   */
  | { state: 'conflict'; reason: ConflictReason | 'alias_conflict' }
  | { state: 'policy_violation'; code: EmailPolicyCode };

export const RETRY_BACKOFF_SECONDS = 30;

export function connectCommentsDb(): MigrationDb {
  return mysql({
    // Do not let the library kill other connections of this database user.
    manageConns: false,
    config: {
      host: process.env.MYSQL_HOST,
      port: +(process.env.MYSQL_PORT || 3306),
      database: process.env.MYSQL_COMMENTS_DATABASE,
      user: process.env.MYSQL_USER,
      password: process.env.MYSQL_PASSWORD,
    },
  });
}

type Row = {
  oldId: string;
  status: string;
  lastError: string | null;
  secondsSinceUpdate: number;
};

export async function migrateUser(
  claims: ProfileClaims,
  steps: MigrationSteps,
  connect: () => MigrationDb = connectCommentsDb
): Promise<MigrationResult> {
  const db = connect();
  const lockName = `kcmig:${claims.sub}`;
  let locked = false;
  try {
    const [lock] = await db.query<{ ok: number }[]>('SELECT GET_LOCK(?, 0) AS ok', [lockName]);
    locked = Number(lock?.ok) === 1;
    if (!locked) return { state: 'busy' };
    return await migrateLocked(db, claims, steps);
  } catch (e) {
    console.error('keycloak migration failed', claims.sub, e);
    return { state: 'retry_later' };
  } finally {
    if (locked) await db.query('SELECT RELEASE_LOCK(?)', [lockName]).catch(() => undefined);
    await db.quit();
  }
}

async function migrateLocked(
  db: MigrationDb,
  claims: ProfileClaims,
  steps: MigrationSteps
): Promise<MigrationResult> {
  const { sub } = claims;
  const select: Select = <T>(sql: string, values: string[]) => db.query<T[]>(sql, values);

  const [row] = await select<Row>(
    `SELECT oldId, status, lastError, TIMESTAMPDIFF(SECOND, updatedAt, NOW()) AS secondsSinceUpdate
     FROM userMigration WHERE keycloakId = ?`,
    [sub]
  );
  // Checked again inside the lock: the data may have changed since any earlier look.
  const decision = await resolvePairing(select, claims);

  if (decision.kind === 'policy_violation') {
    return { state: 'policy_violation', code: decision.code };
  }
  if (decision.kind === 'returning') {
    await completeAccount(db, claims);
    return { state: 'ready' };
  }
  if (decision.kind === 'new') {
    await createAccount(db, claims);
    return { state: 'new' };
  }
  if (decision.kind === 'conflict') {
    if (decision.reason !== 'previous_conflict') await recordConflict(db, decision, sub);
    const isAlias = row?.lastError?.startsWith('set-alias');
    return { state: 'conflict', reason: isAlias ? 'alias_conflict' : decision.reason };
  }

  const { oldId } = decision;
  let status = row && row.status !== 'reversed' ? row.status : undefined;
  if (status && row.lastError && Number(row.secondsSinceUpdate) < RETRY_BACKOFF_SECONDS) {
    return { state: 'retry_later' };
  }
  if (!status) {
    // The rightful owner replaces rows that must not stand in the way: another person's `conflict` record
    // on this account, and leftovers of a rollback.
    await db.query(
      `DELETE FROM userMigration
       WHERE (oldId = ? AND keycloakId <> ? AND status IN ('conflict', 'reversed'))
          OR (keycloakId = ? AND status = 'reversed')`,
      [oldId, sub, sub]
    );
    await db.query(
      `INSERT INTO userMigration (oldId, keycloakId, status, updatedAt) VALUES (?, ?, 'started', NOW())`,
      [oldId, sub]
    );
    status = 'started';
  }

  const advance = async (next: string) => {
    await db.query(
      `UPDATE userMigration SET status = ?, lastError = NULL, updatedAt = NOW() WHERE keycloakId = ?`,
      [next, sub]
    );
    status = next;
  };

  let step = 'comments re-key';
  try {
    if (status === 'started') {
      await steps.rekeyComments(oldId, sub, db);
      await advance('comments_rekeyed');
    }
    if (status === 'comments_rekeyed') {
      step = 'grading re-key';
      await steps.rekeyGrading(oldId, sub);
      await advance('grading_rekeyed');
    }
    step = 'set-alias';
    // LMP knows IdM users by their IdM id, password users by the old userId (their email).
    const [account] = await select<{ idmId: string | null }>(
      `SELECT idmId FROM userInfo WHERE userId IN (?, ?)`,
      [sub, oldId]
    );
    if ((await steps.setAlias(account?.idmId || oldId, sub)) === 'conflict') {
      await db.query(
        `UPDATE userMigration SET status = 'conflict', lastError = 'set-alias: refused by LMP', updatedAt = NOW()
         WHERE keycloakId = ?`,
        [sub]
      );
      return { state: 'conflict', reason: 'alias_conflict' };
    }
    step = 'permission refresh';
    await steps.refreshAcl(sub);
    await advance('done');
    return { state: 'ready' };
  } catch (e) {
    const message = `${step}: ${e instanceof Error ? e.message : JSON.stringify(e)}`;
    console.error('keycloak migration step failed', sub, message);
    await db.query(
      `UPDATE userMigration SET attempts = attempts + 1, lastError = ?, updatedAt = NOW() WHERE keycloakId = ?`,
      [message.slice(0, 2000), sub]
    );
    return { state: 'retry_later' };
  }
}

/** One row per old account, so a second person blocked on the same account can only be logged. */
async function recordConflict(
  db: MigrationDb,
  { oldId, reason }: { oldId: string; reason: ConflictReason },
  sub: string
) {
  const result = await db.query<{ affectedRows: number }>(
    `INSERT IGNORE INTO userMigration (oldId, keycloakId, status, lastError, updatedAt)
     VALUES (?, ?, 'conflict', ?, NOW())`,
    [oldId, sub, reason]
  );
  if (!result.affectedRows) {
    console.error('keycloak migration conflict not recorded', { oldId, sub, reason });
  }
}
