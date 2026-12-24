/**
 * Rehearsal of the rollback: the real re-key forward, then the real rollback script, against a REAL MySQL
 * database. Writes and deletes rows marked `kcv`, so it is skipped unless KEYCLOAK_DB_TEST=1. The script reverses
 * EVERY migrated person, so the test refuses to run on a database that has migrations of its own.
 */
import { COMMENT_PERSON_COLUMNS, rekeyCommentsUserId, rekeyGradingUserId, RunSql } from '@alea/utils';
import { config } from 'dotenv';
import { join } from 'node:path';
import mysql from 'serverless-mysql';
import { reverseKeycloakMigration } from './reverseKeycloakMigration';

config({ path: join(__dirname, '../../alea-frontend/.env.local'), quiet: true });
const run = process.env.KEYCLOAK_DB_TEST === '1' ? describe : describe.skip;

type Db = ReturnType<typeof mysql>;
const OLD = 'kcv00001';
const SUB = '00000000-0000-4000-a000-000000000001';
const BOTH_OLD = 'kcv00002';
const BOTH_SUB = '00000000-0000-4000-a000-000000000002';
const UNTOUCHED_OLD = 'kcv00003';
const UNTOUCHED_SUB = '00000000-0000-4000-a000-000000000003';
const NEW_SUB = '00000000-0000-4000-a000-000000000004';
const IDS = [OLD, SUB, BOTH_OLD, BOTH_SUB, UNTOUCHED_OLD, UNTOUCHED_SUB, NEW_SUB];

const PERSON_COLUMNS = [
  ...COMMENT_PERSON_COLUMNS,
  { table: 'comments', column: 'userEmail' },
  { table: 'userInfo', column: 'userId' },
];
const tables = [...new Set(COMMENT_PERSON_COLUMNS.map((c) => c.table))];

run('keycloak rollback rehearsal (real database)', () => {
  let db: Db;
  let grading: Db;
  const open = (database: string | undefined) =>
    mysql({
      manageConns: false,
      config: {
        host: process.env.MYSQL_HOST,
        port: +(process.env.MYSQL_PORT || 3306),
        database,
        user: process.env.MYSQL_USER,
        password: process.env.MYSQL_PASSWORD,
      },
    });
  const runOn =
    (conn: Db): RunSql =>
    <T>(sql: string, values?: unknown[]) =>
      conn.query<T>(sql, values);

  /** A value the column accepts, for the columns a test row can not leave out. */
  const filler = (type: string, columnType: string, length: number | null) => {
    if (type === 'enum') return columnType.split("'")[1];
    if (type === 'json') return '[]';
    if (/date|time/.test(type)) return new Date('2026-01-01');
    if (/int|decimal|float|double|bit/.test(type)) return /tinyint/.test(type) ? 0 : 987654;
    return 'kcv'.slice(0, length ?? 3);
  };

  /** One row in `table` with every person column set to `id`, whatever else the table requires. */
  const insertRow = async (table: string, id: string) => {
    const columns = await db.query<
      { name: string; type: string; columnType: string; length: number | null; required: number }[]
    >(
      `SELECT COLUMN_NAME AS name, DATA_TYPE AS type, COLUMN_TYPE AS columnType,
         CHARACTER_MAXIMUM_LENGTH AS length,
         (IS_NULLABLE = 'NO' AND COLUMN_DEFAULT IS NULL AND EXTRA NOT LIKE '%auto_increment%'
           AND EXTRA NOT LIKE '%GENERATED%') AS required
       FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table]
    );
    const person = PERSON_COLUMNS.filter((c) => c.table === table).map((c) => c.column);
    const used = columns.filter((c) => person.includes(c.name) || Number(c.required));
    await db.query(
      `INSERT INTO \`${table}\` (${used.map((c) => `\`${c.name}\``).join(',')}) VALUES (${used.map(() => '?').join(',')})`,
      used.map((c) => (person.includes(c.name) ? id : filler(c.type, c.columnType, c.length)))
    );
  };

  const count = async (conn: Db, table: string, column: string, id: string) =>
    Number(
      (await conn.query<{ n: number }[]>(`SELECT COUNT(*) AS n FROM \`${table}\` WHERE \`${column}\` = ?`, [id]))[0].n
    );
  const snapshot = async (id: string) => {
    const out: Record<string, number> = {};
    for (const { table, column } of PERSON_COLUMNS) out[`${table}.${column}`] = await count(db, table, column, id);
    out['grading.userId'] = await count(grading, 'grading', 'userId', id);
    return out;
  };
  const totals = async () => {
    const out: Record<string, number> = {};
    for (const table of [...tables, 'userInfo']) {
      out[table] = Number((await db.query<{ n: number }[]>(`SELECT COUNT(*) AS n FROM \`${table}\``))[0].n);
    }
    return out;
  };
  const instructorIds = async () => {
    const [row] = await db.query<{ v: unknown }[]>(
      `SELECT instructors AS v FROM courseMetadata WHERE courseId = 'kcv-course'`
    );
    const list = typeof row.v === 'string' ? JSON.parse(row.v) : row.v;
    return (list as { id: string }[]).map((i) => i.id);
  };
  const statuses = async () =>
    Object.fromEntries(
      (
        await db.query<{ oldId: string; status: string }[]>(
          `SELECT oldId, status FROM userMigration WHERE oldId LIKE 'kcv%'`
        )
      ).map((r) => [r.oldId, r.status])
    );

  const cleanUp = async () => {
    await db.query('SET FOREIGN_KEY_CHECKS=0');
    for (const { table, column } of PERSON_COLUMNS) {
      await db.query(`DELETE FROM \`${table}\` WHERE \`${column}\` IN (?)`, [IDS]);
    }
    await db.query(`DELETE FROM courseMetadata WHERE courseId = 'kcv-course'`);
    await db.query(`DELETE FROM userMigration WHERE oldId LIKE 'kcv%'`);
    await db.query('SET FOREIGN_KEY_CHECKS=1');
    await grading.query(`DELETE FROM grading WHERE quizId = 'kcv'`);
  };

  const rollback = async (apply: boolean) => {
    const lines: string[] = [];
    const log = jest.spyOn(console, 'log').mockImplementation((...args) => void lines.push(args.join(' ')));
    process.env.REVERSE_APPLY = apply ? '1' : '0';
    try {
      await reverseKeycloakMigration();
      return { report: lines.join('\n'), failed: !!process.exitCode };
    } finally {
      process.exitCode = 0;
      delete process.env.REVERSE_APPLY;
      log.mockRestore();
    }
  };

  beforeAll(async () => {
    db = open(process.env.MYSQL_COMMENTS_DATABASE);
    grading = open(process.env.MYSQL_GRADING_DATABASE);
    const others = await db.query<unknown[]>(`SELECT 1 FROM userMigration WHERE oldId NOT LIKE 'kcv%' LIMIT 1`);
    if (others.length) throw new Error('this database has its own migrations: the rehearsal would reverse them');
    await cleanUp();
  });
  afterAll(async () => {
    await cleanUp();
    await db.quit();
    await grading.quit();
  });

  test('every column that holds a person id is re-keyed', async () => {
    const columns = await db.query<{ name: string }[]>(
      `SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME) AS name FROM information_schema.columns
       WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE IN ('varchar', 'char', 'text') AND COLUMN_NAME REGEXP
         'user|checker|sender|receiver|instructor|updater|uploader|uploaded|granter|owner|author|applicant|member|createdby|inviter|creator|student|reviewer|grader'`
    );
    // Names of people and of ACLs, not person ids.
    const notIds = [
      'AccessControlList.updaterACLId',
      'ACLMembership.memberACLId',
      'BlogPosts.authorName',
      'CheatSheet.studentName',
      'comments.userName',
      'StudyBuddyUsers.userName',
    ];
    const known = PERSON_COLUMNS.map((c) => `${c.table}.${c.column}`);
    expect(columns.map((c) => c.name).filter((c) => !known.includes(c) && !notIds.includes(c))).toEqual([]);
  });

  test('migrate a sample, roll it back, and every table is as it was', async () => {
    await db.query('SET FOREIGN_KEY_CHECKS=0');
    for (const table of [...tables, 'userInfo']) await insertRow(table, OLD);
    await db.query(`UPDATE userInfo SET idmId = ?, email = 'kcv-1@fau.de' WHERE userId = ?`, [OLD, OLD]);
    await db.query(
      `INSERT INTO courseMetadata (courseId, instanceId, lectureSchedule, universityId, courseName, notes, landing, slides, instructors)
       VALUES ('kcv-course', 'x', '[]', 'FAU', 'kcv', '', '', '', ?)`,
      [JSON.stringify([{ id: OLD, name: 'A' }])]
    );
    await db.query('SET FOREIGN_KEY_CHECKS=1');
    await grading.query(
      `INSERT INTO grading (userId, quizId, problemId, universityId, courseId, instanceId) VALUES (?, 'kcv', 'p', 'FAU', 'kcv', 'x')`,
      [OLD]
    );
    const before = await snapshot(OLD);
    const beforeTotals = await totals();
    expect(Object.entries(before).filter(([, n]) => n === 0)).toEqual([]);

    await db.query(`INSERT INTO userMigration (oldId, keycloakId, status) VALUES (?, ?, 'done')`, [OLD, SUB]);
    await rekeyCommentsUserId(runOn(db), OLD, SUB);
    await rekeyGradingUserId(runOn(grading), OLD, SUB);
    expect(await snapshot(SUB)).toEqual(before);
    expect(Object.values(await snapshot(OLD)).filter(Boolean)).toEqual([]);

    // Someone who used both accounts, someone blocked at pairing, and someone new after the cutover.
    await db.query(`INSERT INTO userInfo (userId) VALUES (?), (?), (?), (?)`, [BOTH_OLD, BOTH_SUB, UNTOUCHED_OLD, NEW_SUB]);
    await db.query(
      `INSERT INTO userMigration (oldId, keycloakId, status, lastError) VALUES (?, ?, 'done', NULL), (?, ?, 'conflict', 'unverified_idm_account')`,
      [BOTH_OLD, BOTH_SUB, UNTOUCHED_OLD, UNTOUCHED_SUB]
    );

    const dryRun = await rollback(false);
    expect(dryRun.report).toContain(`would reverse ${SUB} -> ${OLD}`);
    expect(await snapshot(SUB)).toEqual(before);
    expect((await statuses())[OLD]).toBe('done');

    const applied = await rollback(true);
    expect(applied.failed).toBe(true); // the person with both accounts is left for support
    expect(applied.report).toContain('userInfo exists under BOTH ids');
    expect(applied.report).toContain(NEW_SUB);
    expect(await snapshot(OLD)).toEqual(before);
    expect(Object.values(await snapshot(SUB)).filter(Boolean)).toEqual([]);
    expect(await instructorIds()).toEqual([OLD]);
    const after = await totals();
    expect(after).toEqual({ ...beforeTotals, userInfo: beforeTotals['userInfo'] + 4 });
    expect(await statuses()).toEqual({ [OLD]: 'reversed', [BOTH_OLD]: 'done', [UNTOUCHED_OLD]: 'conflict' });

    // Running it again changes nothing.
    await rollback(true);
    expect(await snapshot(OLD)).toEqual(before);
  });
});
