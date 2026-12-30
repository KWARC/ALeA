/**
 * @jest-environment node
 *
 * Lock and status tracking of the Keycloak migration against a REAL MySQL database. It writes and deletes
 * rows with ids starting `kct`, so it is skipped unless asked for:
 *
 *   KEYCLOAK_DB_TEST=1 (and the MYSQL_* settings, or packages/alea-frontend/.env.local)
 */
import { config } from 'dotenv';
import { join } from 'node:path';
import { connectCommentsDb, migrateUser, MigrationDb, MigrationSteps } from '../pages/api/keycloak-migration';

config({ path: join(__dirname, '../.env.local'), quiet: true });
const run = process.env.KEYCLOAK_DB_TEST === '1' ? describe : describe.skip;

const sub = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;
const fau = (n: number, email: string) => ({ sub: sub(n), email, email_verified: true, eppn: 'x@fau.de' });
const EMAIL = 'kct-student@fau.de';
const OLD = 'kct00001';

run('keycloak migration (real database)', () => {
  let db: MigrationDb;
  const calls: string[] = [];
  let aliasResult: 'ok' | 'conflict' | 'down' = 'ok';
  /** Name of a step that fails until reset. */
  let failing: 'comments' | 'grading' | 'acl' | undefined;
  const record = (step: 'comments' | 'grading' | 'acl') => {
    calls.push(step);
    if (failing === step) throw new Error(`${step} failed`);
  };
  let delayMs = 0;

  const status = async (n: number) =>
    (await db.query<{ status: string }[]>('SELECT status FROM userMigration WHERE keycloakId=?', [sub(n)]))[0]
      ?.status;
  const idExists = async (id: string) =>
    (await db.query<unknown[]>('SELECT 1 FROM userInfo WHERE userId=?', [id])).length === 1;

  const steps: MigrationSteps = {
    async rekeyComments(oldId, to, lockDb) {
      record('comments');
      await new Promise((r) => setTimeout(r, delayMs));
      await lockDb.query('UPDATE userInfo SET userId=? WHERE userId=?', [to, oldId]);
    },
    async rekeyGrading() {
      record('grading');
    },
    async setAlias(aliasOldId) {
      calls.push(`alias ${aliasOldId}`);
      if (aliasResult === 'down') throw new Error('LMP unreachable');
      return aliasResult;
    },
    async refreshAcl() {
      record('acl');
    },
  };

  const cleanUp = async () => {
    await db.query(`DELETE FROM userMigration WHERE oldId LIKE 'kct%' OR keycloakId LIKE '00000000-0000-4000-8000-%'`);
    await db.query(`DELETE FROM userInfo WHERE idmId LIKE 'kct%' OR userId LIKE '00000000-0000-4000-8000-%'`);
  };
  const oldAccount = (verified: number) =>
    db.query('INSERT INTO userInfo (userId, idmId, email, isVerified) VALUES (?, ?, ?, ?)', [OLD, OLD, EMAIL, verified]);

  beforeAll(() => {
    db = connectCommentsDb();
  });
  beforeEach(async () => {
    await cleanUp();
    calls.length = 0;
    aliasResult = 'ok';
    failing = undefined;
    delayMs = 0;
  });
  afterAll(async () => {
    await cleanUp();
    await db.quit();
  });

  const profile = async (n: number) =>
    (await db.query<unknown[]>('SELECT firstName, lastName, email, isVerified FROM userInfo WHERE userId=?', [sub(n)]))[0];

  test('a new user gets an account from the token, once', async () => {
    const claims = { ...fau(1, ` ${EMAIL.toUpperCase()} `), given_name: 'New', family_name: '' };
    expect(await migrateUser(claims, steps)).toEqual({ state: 'new' });
    expect(await profile(1)).toMatchObject({ firstName: 'New', lastName: null, email: EMAIL, isVerified: 1 });
    expect(await migrateUser({ ...claims, given_name: 'Other', family_name: 'Name' }, steps)).toEqual({
      state: 'ready',
    });
    // Stored names are kept; only the empty one is filled.
    expect(await profile(1)).toMatchObject({ firstName: 'New', lastName: 'Name' });
    expect(calls).toEqual([]);
  });

  test('a row without an email is completed, unless another account holds it', async () => {
    await db.query('INSERT INTO userInfo (userId) VALUES (?), (?)', [sub(1), sub(2)]);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(await profile(1)).toMatchObject({ email: EMAIL, isVerified: 1 });
    expect(await migrateUser(fau(2, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(await profile(2)).toMatchObject({ email: null });
  });

  test('the stored email follows the token', async () => {
    await migrateUser(fau(1, EMAIL), steps);
    expect(await migrateUser(fau(1, 'kct-renamed@fau.de'), steps)).toEqual({ state: 'ready' });
    expect(await profile(1)).toMatchObject({ email: 'kct-renamed@fau.de' });
    // The old address is free for whoever gets it next.
    expect(await migrateUser(fau(2, EMAIL), steps)).toEqual({ state: 'new' });
  });

  test('migrates once, then is a returning user', async () => {
    await oldAccount(1);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(calls).toEqual(['comments', 'grading', `alias ${OLD}`, 'acl']);
    expect(await status(1)).toBe('done');
    expect(await idExists(sub(1))).toBe(true);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(calls).toHaveLength(4);
  });

  test('resumes after a failure, but not before the backoff', async () => {
    await oldAccount(1);
    aliasResult = 'down';
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'retry_later' });
    expect(await status(1)).toBe('grading_rekeyed');
    aliasResult = 'ok';
    calls.length = 0;
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'retry_later' });
    expect(calls).toEqual([]);
    await db.query('UPDATE userMigration SET updatedAt = NOW() - INTERVAL 1 MINUTE WHERE keycloakId=?', [sub(1)]);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(calls).toEqual([`alias ${OLD}`, 'acl']);
  });

  const endBackoff = () =>
    db.query('UPDATE userMigration SET updatedAt = NOW() - INTERVAL 1 MINUTE WHERE keycloakId=?', [sub(1)]);
  const migrationRow = async () =>
    (
      await db.query<{ status: string; attempts: number; lastError: string | null }[]>(
        'SELECT status, attempts, lastError FROM userMigration WHERE keycloakId=?',
        [sub(1)]
      )
    )[0];
  const all = ['comments', 'grading', `alias ${OLD}`, 'acl'];

  test.each([
    ['comments', 'started', 'comments re-key', all],
    ['grading', 'comments_rekeyed', 'grading re-key', all.slice(1)],
    // set-alias is repeated, which is why LMP must accept the same pair twice.
    ['acl', 'grading_rekeyed', 'permission refresh', all.slice(2)],
  ] as const)('resumes where it stopped when %s fails', async (step, stoppedAt, label, repeated) => {
    await oldAccount(1);
    failing = step;
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'retry_later' });
    expect(await migrationRow()).toMatchObject({
      status: stoppedAt,
      attempts: 1,
      lastError: `${label}: ${step} failed`,
    });
    failing = undefined;
    calls.length = 0;
    await endBackoff();
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(calls).toEqual(repeated);
    expect(await migrationRow()).toMatchObject({ status: 'done', lastError: null });
  });

  test('resumes at once after the process died, as no error was recorded', async () => {
    await oldAccount(1);
    await db.query(`INSERT INTO userMigration (oldId, keycloakId, status) VALUES (?, ?, 'comments_rekeyed')`, [
      OLD,
      sub(1),
    ]);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(calls).toEqual(all.slice(1));
  });

  test('parallel requests run the steps once', async () => {
    await oldAccount(1);
    delayMs = 300;
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => migrateUser(fau(1, EMAIL), steps)));
    expect(results.filter((r) => r.state === 'ready')).toHaveLength(1);
    expect(results.filter((r) => r.state === 'busy')).toHaveLength(4);
    expect(calls.filter((c) => c === 'comments')).toHaveLength(1);
  });

  test('a conflict stays after the data is fixed, until support deletes the row', async () => {
    await oldAccount(0);
    const blocked = { state: 'conflict', reason: 'unverified_idm_account' };
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual(blocked);
    await db.query('UPDATE userInfo SET isVerified=1 WHERE userId=?', [OLD]);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'conflict', reason: 'previous_conflict' });
    await db.query('DELETE FROM userMigration WHERE keycloakId=?', [sub(1)]);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
  });

  test("another person's conflict does not stop the rightful owner", async () => {
    await oldAccount(0);
    await migrateUser(fau(2, EMAIL), steps); // blocked, recorded on OLD
    await db.query('UPDATE userInfo SET isVerified=1 WHERE userId=?', [OLD]);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect((await migrateUser(fau(2, EMAIL), steps)).state).toBe('conflict');
  });

  test('a refused alias is a conflict', async () => {
    await oldAccount(1);
    aliasResult = 'conflict';
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'conflict', reason: 'alias_conflict' });
    expect(await status(1)).toBe('conflict');
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'conflict', reason: 'alias_conflict' });
    // The data has moved, so the account stays taken for anyone else with this email.
    expect((await migrateUser(fau(2, EMAIL), steps)).state).toBe('conflict');
    // Support fixes LMP and sends the row back one step.
    await db.query(`UPDATE userMigration SET status='grading_rekeyed', lastError=NULL WHERE keycloakId=?`, [sub(1)]);
    aliasResult = 'ok';
    calls.length = 0;
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(calls).toEqual([`alias ${OLD}`, 'acl']);
  });

  test('migrates again after a rollback', async () => {
    await oldAccount(1);
    await db.query(`INSERT INTO userMigration (oldId, keycloakId, status) VALUES (?, ?, 'reversed')`, [OLD, sub(1)]);
    expect(await migrateUser(fau(1, EMAIL), steps)).toEqual({ state: 'ready' });
    expect(await status(1)).toBe('done');
  });
});
