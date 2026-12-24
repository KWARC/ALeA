/**
 * @jest-environment node
 *
 * The real re-key against a REAL MySQL database. Writes and deletes rows marked `kcr`, so it is skipped unless
 * KEYCLOAK_DB_TEST=1 (see keycloak-migration.db.spec.ts).
 */
import { config } from 'dotenv';
import { join } from 'node:path';
import mysql from 'serverless-mysql';
import { connectCommentsDb, migrateUser, MigrationDb, MigrationSteps } from '../pages/api/keycloak-migration';
import { rekeySteps } from '../pages/api/keycloak-rekey-steps';

config({ path: join(__dirname, '../.env.local'), quiet: true });
const run = process.env.KEYCLOAK_DB_TEST === '1' ? describe : describe.skip;

const sub = (n: number) => `00000000-0000-4000-9000-00000000000${n}`;
const person = (n: number) => ({
  sub: sub(n),
  email: `kcr-${n}@fau.de`,
  email_verified: true,
  eppn: 'x@fau.de',
});
const old = (n: number) => `kcr0000${n}`;
const steps: MigrationSteps = {
  ...rekeySteps,
  setAlias: async () => 'ok',
  refreshAcl: async () => undefined,
};

run('keycloak re-key (real database)', () => {
  let db: MigrationDb;
  let grading: MigrationDb;

  const column = async (conn: MigrationDb, sql: string) =>
    (await conn.query<{ v: unknown }[]>(sql)).map((r) => r.v);
  const instructors = async () => {
    const [v] = await column(db, `SELECT instructors AS v FROM courseMetadata WHERE courseId='kcr-course'`);
    return typeof v === 'string' ? JSON.parse(v) : v;
  };

  const cleanUp = async () => {
    await db.query(`DELETE FROM userMigration WHERE oldId LIKE 'kcr%'`);
    await db.query(`DELETE FROM studentProfile WHERE name = 'kcr'`);
    await db.query(`DELETE FROM userInfo WHERE idmId LIKE 'kcr%' OR userId LIKE '00000000-0000-4000-9000-%'`);
    await db.query(`DELETE FROM notifications WHERE header = 'kcr'`);
    await db.query(`DELETE FROM courseMetadata WHERE courseId = 'kcr-course'`);
    await grading.query(`DELETE FROM grading WHERE quizId = 'kcr'`);
  };

  const seed = async (n: number) => {
    await db.query('INSERT INTO userInfo (userId, idmId, email, isVerified) VALUES (?, ?, ?, 1)', [
      old(n),
      old(n),
      person(n).email,
    ]);
    await db.query(`INSERT INTO notifications (userId, header) VALUES (?, 'kcr')`, [old(n)]);
    await grading.query(`INSERT INTO grading (userId, quizId, problemId, universityId, courseId, instanceId) VALUES (?, 'kcr', 'p', 'FAU', 'kcr', 'x')`, [old(n)]);
  };

  beforeAll(() => {
    db = connectCommentsDb();
    grading = mysql({
      manageConns: false,
      config: {
        host: process.env.MYSQL_HOST,
        port: +(process.env.MYSQL_PORT || 3306),
        database: process.env.MYSQL_GRADING_DATABASE,
        user: process.env.MYSQL_USER,
        password: process.env.MYSQL_PASSWORD,
      },
    });
  });
  beforeEach(async () => {
    await cleanUp();
    await seed(1);
    await seed(2);
    await db.query(
      `INSERT INTO courseMetadata (courseId, instanceId, lectureSchedule, universityId, courseName, notes, landing, slides, instructors) VALUES ('kcr-course', 'x', '[]', 'FAU', 'kcr', '', '', '', ?)`,
      [JSON.stringify([{ id: old(1), name: 'A' }, { id: old(2), name: 'B' }])]
    );
  });
  afterAll(async () => {
    await cleanUp();
    await db.quit();
    await grading.quit();
  });

  const notificationOwners = () =>
    column(db, `SELECT userId AS v FROM notifications WHERE header='kcr' ORDER BY userId`);
  const gradingOwners = () => column(grading, `SELECT userId AS v FROM grading WHERE quizId='kcr' ORDER BY userId`);

  test('moves one person and leaves the other alone', async () => {
    expect(await migrateUser(person(1), steps)).toEqual({ state: 'ready' });
    expect(await notificationOwners()).toEqual([sub(1), old(2)]);
    expect(await gradingOwners()).toEqual([sub(1), old(2)]);
    expect((await instructors()).map((i: { id: string }) => i.id)).toEqual([sub(1), old(2)]);
  });

  // The SQL of "My account is empty" in keycloak-support-runbook.md.
  const recover = async () => {
    await db.query('SET FOREIGN_KEY_CHECKS=0');
    await db.query(`DELETE FROM userInfo WHERE userId = ? AND idmId IS NULL`, [sub(1)]);
    await db.query(`UPDATE userInfo SET email = ?, isVerified = 1 WHERE userId = ?`, [person(1).email, old(1)]);
    await db.query('SET FOREIGN_KEY_CHECKS=1');
  };
  const emptyAccount = async () => {
    await db.query(`UPDATE userInfo SET email = 'kcr-former@fau.de' WHERE userId = ?`, [old(1)]);
    expect(await migrateUser(person(1), steps)).toEqual({ state: 'new' });
    await db.query(`INSERT INTO notifications (userId, header) VALUES (?, 'kcr')`, [sub(1)]);
  };

  test('support recovers an empty account; what was saved in it is kept', async () => {
    await emptyAccount();
    await recover();
    expect(await migrateUser(person(1), steps)).toEqual({ state: 'ready' });
    expect(await notificationOwners()).toEqual([sub(1), sub(1), old(2)]);
    expect(await gradingOwners()).toEqual([sub(1), old(2)]);
  });

  test('a profile in both accounts stops the recovery until one is removed', async () => {
    await emptyAccount();
    const profile = (id: string) =>
      db.query(`INSERT INTO studentProfile (userId, name, email) VALUES (?, 'kcr', 'x')`, [id]);
    await profile(old(1));
    await profile(sub(1));
    await recover();
    expect(await migrateUser(person(1), steps)).toEqual({ state: 'retry_later' });
    expect(await notificationOwners()).toEqual([sub(1), old(1), old(2)].sort());
    await db.query(`DELETE FROM studentProfile WHERE userId = ?`, [sub(1)]);
    await db.query('UPDATE userMigration SET updatedAt = NOW() - INTERVAL 1 MINUTE WHERE keycloakId=?', [sub(1)]);
    expect(await migrateUser(person(1), steps)).toEqual({ state: 'ready' });
  });

  test.each([
    ['a statement fails', /UPDATE comments SET userEmail/, undefined],
    ['the connection is replaced', /SELECT CONNECTION_ID/, [{ id: -1 }]],
  ])('rolls the comments DB back when %s', async (_name, pattern, fakeSecondResult) => {
    let seen = 0;
    const broken = () => {
      const real = connectCommentsDb();
      return {
        quit: () => real.quit(),
        query: <T>(sql: string, values?: unknown[]) => {
          if (pattern.test(sql)) {
            if (!fakeSecondResult) return Promise.reject(new Error('boom'));
            if (++seen === 2) return Promise.resolve(fakeSecondResult as T);
          }
          return real.query<T>(sql, values);
        },
      };
    };
    expect(await migrateUser(person(1), steps, broken)).toEqual({ state: 'retry_later' });
    expect(await notificationOwners()).toEqual([old(1), old(2)]);
    expect((await instructors())[0].id).toBe(old(1));
    expect(await column(db, `SELECT userId AS v FROM userInfo WHERE idmId='${old(1)}'`)).toEqual([old(1)]);
  });

  const endBackoff = () =>
    db.query('UPDATE userMigration SET updatedAt = NOW() - INTERVAL 1 MINUTE WHERE keycloakId=?', [sub(1)]);
  const state = async () =>
    (
      await db.query<{ status: string; lastError: string | null }[]>(
        'SELECT status, lastError FROM userMigration WHERE keycloakId=?',
        [sub(1)]
      )
    )[0];
  const expectAllMoved = async () => {
    expect(await notificationOwners()).toEqual([sub(1), old(2)]);
    expect(await gradingOwners()).toEqual([sub(1), old(2)]);
    expect((await instructors()).map((i: { id: string }) => i.id)).toEqual([sub(1), old(2)]);
    expect(await state()).toMatchObject({ status: 'done', lastError: null });
  };

  test('LMP unreachable: the data stays moved and the migration finishes later', async () => {
    const down: MigrationSteps = {
      ...steps,
      setAlias: async () => {
        throw new Error('LMP unreachable');
      },
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await migrateUser(person(1), down)).toEqual({ state: 'retry_later' });
      expect(await state()).toMatchObject({ status: 'grading_rekeyed', lastError: 'set-alias: LMP unreachable' });
      await endBackoff();
    }
    expect(await migrateUser(person(1), steps)).toEqual({ state: 'ready' });
    await expectAllMoved();
  });

  test('the grading DB failing after the comments DB was committed', async () => {
    const down: MigrationSteps = {
      ...steps,
      rekeyGrading: async () => {
        throw new Error('grading DB down');
      },
    };
    expect(await migrateUser(person(1), down)).toEqual({ state: 'retry_later' });
    expect(await notificationOwners()).toEqual([sub(1), old(2)]);
    expect(await gradingOwners()).toEqual([old(1), old(2)]);
    await endBackoff();
    expect(await migrateUser(person(1), steps)).toEqual({ state: 'ready' });
    await expectAllMoved();
  });

  // The connection dies right after a step's work, before its status is written: nothing later reaches the DB.
  test.each([
    ['the comments commit', 'comments_rekeyed', 'started'],
    ['the grading re-key', 'grading_rekeyed', 'comments_rekeyed'],
  ])('a crash after %s is resumed by repeating that step', async (_name, lost, leftAt) => {
    const dying = () => {
      const real = connectCommentsDb();
      let dead = false;
      return {
        quit: () => real.quit(),
        query: <T>(sql: string, values?: unknown[]) => {
          dead ||= !!values?.includes(lost);
          return dead ? Promise.reject(new Error('connection lost')) : real.query<T>(sql, values);
        },
      };
    };
    expect(await migrateUser(person(1), steps, dying)).toEqual({ state: 'retry_later' });
    expect(await state()).toMatchObject({ status: leftAt, lastError: null });
    expect(await migrateUser(person(1), steps)).toEqual({ state: 'ready' });
    await expectAllMoved();
  });

  test('two instructors of one course migrating together', async () => {
    let retries = 0;
    const migrate = async (n: number) => {
      for (let i = 0; i < 5; i++) {
        const result = await migrateUser(person(n), steps);
        if (result.state !== 'retry_later') return result.state;
        retries++;
        await db.query('UPDATE userMigration SET updatedAt = NOW() - INTERVAL 1 MINUTE WHERE keycloakId=?', [sub(n)]);
      }
      return 'gave up';
    };
    for (let round = 0; round < 10; round++) {
      if (round) {
        await cleanUp();
        await seed(1);
        await seed(2);
        await db.query(
          `INSERT INTO courseMetadata (courseId, instanceId, lectureSchedule, universityId, courseName, notes, landing, slides, instructors) VALUES ('kcr-course', 'x', '[]', 'FAU', 'kcr', '', '', '', ?)`,
          [JSON.stringify([{ id: old(1) }, { id: old(2) }])]
        );
      }
      expect(await Promise.all([migrate(1), migrate(2)])).toEqual(['ready', 'ready']);
      expect((await instructors()).map((i: { id: string }) => i.id)).toEqual([sub(1), sub(2)]);
      expect(await gradingOwners()).toEqual([sub(1), sub(2)]);
    }
    process.stdout.write(`\nretries caused by concurrent migrations in 10 rounds: ${retries}\n`);
  }, 60000);
});
