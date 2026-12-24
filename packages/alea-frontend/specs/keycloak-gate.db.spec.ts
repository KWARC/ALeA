/**
 * @jest-environment node
 *
 * The account gate through the real API handlers and a REAL MySQL database. Writes and deletes rows marked
 * `kcg`, so it is skipped unless KEYCLOAK_DB_TEST=1 (see keycloak-migration.db.spec.ts).
 */
import { config } from 'dotenv';
import { join } from 'node:path';

// Token signatures are not the subject here: the "token" is the claims as JSON.
jest.mock('jose', () => ({
  createRemoteJWKSet: () => undefined,
  jwtVerify: async (token: string) => ({ payload: JSON.parse(token) }),
}));

// ESM dependencies behind it can not load here; the handlers only need these constants.
jest.mock('@alea/spec', () => ({ AuthProvider: {}, NotificationType: {} }));

config({ path: join(__dirname, '../.env.local'), quiet: true });
const run = process.env.KEYCLOAK_DB_TEST === '1' ? describe : describe.skip;

const sub = (n: number) => `00000000-0000-4000-b000-${String(n).padStart(12, '0')}`;

run('keycloak account gate (real database)', () => {
  /* eslint-disable @typescript-eslint/no-var-requires */
  let info: (req: unknown, res: unknown) => Promise<unknown>;
  let traffic: (req: unknown, res: unknown) => Promise<unknown>;
  let db: import('../pages/api/keycloak-migration').MigrationDb;
  const savedEnv = { ...process.env };

  const call = async (handler: typeof info, n: number, email: string, body = {}) => {
    const out: { status?: number; body?: any; headers: Record<string, string> } = { headers: {} };
    const res = {
      status(code: number) {
        out.status = code;
        return res;
      },
      send(value: unknown) {
        out.body = value;
        return res;
      },
      end: () => res,
      setHeader: (k: string, v: string) => (out.headers[k] = v),
    };
    const token = JSON.stringify({ sub: sub(n), email, email_verified: true, eppn: 'x@fau.de' });
    await handler({ method: 'GET', headers: { 'x-auth-request-access-token': token }, body }, res);
    return out;
  };

  const query = <T>(sql: string, values?: unknown[]) => db.query<T>(sql, values);
  const cleanUp = async () => {
    await query(`DELETE FROM userMigration WHERE oldId LIKE 'kcg%'`);
    await query(`DELETE FROM userInfo WHERE idmId LIKE 'kcg%' OR userId LIKE '00000000-0000-4000-b000-%'`);
  };

  beforeAll(async () => {
    process.env.KEYCLOAK_ISSUER = 'test-issuer';
    process.env.KEYCLOAK_AUDIENCE = 'test-audience';
    process.env.NEXT_PUBLIC_SITE_VERSION = 'development';
    delete process.env.KEYCLOAK_SKIP_SET_ALIAS;
    info = require('../pages/api/get-user-information').default;
    traffic = require('../pages/api/update-trafficlight-status').default;
    db = require('../pages/api/keycloak-migration').connectCommentsDb();
    await cleanUp();
    await query(
      `INSERT INTO userInfo (userId, idmId, email, isVerified, firstName) VALUES
       ('kcg00001', 'kcg00001', 'kcg-1@fau.de', 1, 'Old'), ('kcg00002', 'kcg00002', 'kcg-2@fau.de', 0, 'Unverified')`
    );
  });
  afterAll(async () => {
    await cleanUp();
    await db.quit();
    process.env = savedEnv;
  });

  test('nothing is read or written until the migration has succeeded', async () => {
    const read = await call(info, 1, 'kcg-1@fau.de');
    expect(read).toMatchObject({ status: 503, body: { code: 'ACCOUNT_MIGRATION_PENDING' } });
    expect(read.headers['Retry-After']).toBe('30');

    expect((await call(traffic, 1, 'kcg-1@fau.de', { trafficStatus: 1 })).status).toBe(403);
    // No premature account under the new id.
    expect(await query('SELECT userId FROM userInfo WHERE userId = ?', [sub(1)])).toHaveLength(1);
    expect(await query('SELECT status FROM userMigration WHERE keycloakId = ?', [sub(1)])).toEqual([
      expect.objectContaining({ status: 'grading_rekeyed' }),
    ]);
  });

  test('parallel requests all wait for the migration and then succeed', async () => {
    process.env.KEYCLOAK_SKIP_SET_ALIAS = '1';
    await query('UPDATE userMigration SET updatedAt = NOW() - INTERVAL 1 MINUTE WHERE keycloakId = ?', [sub(1)]);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => call(info, 1, 'kcg-1@fau.de')));
    for (const r of results) expect(r).toMatchObject({ status: 200, body: { userId: sub(1), firstName: 'Old' } });
  });

  /** What a page load does: many calls at once, some reading and some writing. */
  const burst = (n: number, email: string) =>
    Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        i % 2 ? call(traffic, n, email, { trafficStatus: 1 }) : call(info, n, email)
      )
    );
  const expectedStatuses = Array.from({ length: 30 }, (_, i) => (i % 2 ? 204 : 200));
  const rows = (table: string, column: string, id: string) =>
    query<unknown[]>(`SELECT 1 FROM ${table} WHERE ${column} = ?`, [id]);

  test('many first requests of a new person create one account', async () => {
    const results = await burst(4, 'kcg-4@fau.de');
    expect(results.map((r) => r.status)).toEqual(expectedStatuses);
    expect(await rows('userInfo', 'userId', sub(4))).toHaveLength(1);
    expect(await rows('userMigration', 'keycloakId', sub(4))).toHaveLength(0);
  });

  test('many first requests of a returning person migrate them once', async () => {
    await query(
      `INSERT INTO userInfo (userId, idmId, email, isVerified) VALUES ('kcg00005', 'kcg00005', 'kcg-5@fau.de', 1)`
    );
    const skipped = jest.spyOn(console, 'warn');
    const results = await burst(5, 'kcg-5@fau.de');
    expect(results.map((r) => r.status)).toEqual(expectedStatuses);
    expect(skipped.mock.calls.filter(([message]) => String(message).startsWith('set-alias'))).toHaveLength(1);
    skipped.mockRestore();
    expect(await rows('userInfo', 'idmId', 'kcg00005')).toHaveLength(1);
    expect(await rows('userInfo', 'userId', sub(5))).toHaveLength(1);
  });

  test('more people at once than the gate checks in parallel all get in', async () => {
    const people = Array.from({ length: 25 }, (_, i) => 100 + i);
    const results = await Promise.all(people.map((n) => call(info, n, `kcg-${n}@fau.de`)));
    expect(results.map((r) => r.status)).toEqual(people.map(() => 200));
    expect(
      await query('SELECT userId FROM userInfo WHERE userId IN (?)', [people.map(sub)])
    ).toHaveLength(25);
  });

  test('a conflict is reported as blocked', async () => {
    const result = await call(info, 2, 'kcg-2@fau.de');
    expect(result).toMatchObject({ status: 403, body: { code: 'ACCOUNT_BLOCKED' } });
  });

  test('a person without an old account goes straight through', async () => {
    expect(await call(info, 3, 'kcg-3@fau.de')).toMatchObject({ status: 200, body: { userId: sub(3) } });
  });
});
