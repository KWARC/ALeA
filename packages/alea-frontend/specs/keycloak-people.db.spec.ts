/**
 * @jest-environment node
 *
 * Finding people by name or email through the real API handlers and a REAL MySQL database. Writes and deletes rows
 * marked `kcp`, so it is skipped unless KEYCLOAK_DB_TEST=1 (see keycloak-migration.db.spec.ts).
 */
import { config } from 'dotenv';
import { join } from 'node:path';

// Token signatures are not the subject here: the "token" is the claims as JSON.
jest.mock('jose', () => ({
  createRemoteJWKSet: () => undefined,
  jwtVerify: async (token: string) => ({ payload: JSON.parse(token) }),
}));
jest.mock('@alea/spec', () => ({ AuthProvider: {}, NotificationType: {} }));
// Who may excuse students of a course is not the subject either.
jest.mock('../pages/api/access-control/resource-utils', () => ({
  getUserIdIfAuthorizedOrSetError: async () => 'kcp-instructor',
}));

config({ path: join(__dirname, '../.env.local'), quiet: true });
const run = process.env.KEYCLOAK_DB_TEST === '1' ? describe : describe.skip;

const sub = (n: number) => `00000000-0000-4000-c000-00000000000${n}`;
const [ADMIN, UPDATER, NOBODY] = [1, 2, 3];

run('finding people (real database)', () => {
  /* eslint-disable @typescript-eslint/no-var-requires */
  type Handler = (req: unknown, res: unknown) => Promise<unknown>;
  const handlers: Record<string, Handler> = {};
  let db: import('../pages/api/keycloak-migration').MigrationDb;
  const savedEnv = { ...process.env };

  const call = async (name: string, as: number, { query = {}, body = {}, method = 'POST' }) => {
    const out: { status?: number; body?: any } = {};
    const res = {
      status(code: number) {
        out.status = code;
        return res;
      },
      send(value: unknown) {
        out.body = value;
        return res;
      },
      json: (value: unknown) => res.send(value),
      end: () => res,
      setHeader: () => res,
    };
    const token = JSON.stringify({ sub: sub(as), email: `kcp-${as}@x.de`, email_verified: true });
    await handlers[name]({ method, headers: { 'x-auth-request-access-token': token }, query, body }, res);
    return out;
  };
  const find = async (as: number, q: string) => {
    const result = await call('suggest', as, { query: { q }, method: 'GET' });
    return result.status === 200 ? result.body.map((p: { email: string }) => p.email) : result.status;
  };
  const sql = <T>(query: string, values?: unknown[]) => db.query<T>(query, values);
  const cleanUp = async () => {
    await sql(`DELETE FROM excused WHERE quizId = 'kcp'`);
    await sql(`DELETE FROM ACLMembership WHERE parentACLId LIKE 'kcp%' OR memberUserId LIKE '00000000-0000-4000-c000-%'`);
    await sql(`DELETE FROM AccessControlList WHERE id LIKE 'kcp%'`);
    await sql(`DELETE FROM userInfo WHERE idmId LIKE 'kcp%' OR userId LIKE '00000000-0000-4000-c000-%'`);
  };

  beforeAll(async () => {
    process.env.KEYCLOAK_ISSUER = 'test-issuer';
    process.env.KEYCLOAK_AUDIENCE = 'test-audience';
    handlers['suggest'] = require('../pages/api/access-control/get-user-suggestions').default;
    handlers['add'] = require('../pages/api/access-control/add-remove-member').default;
    handlers['update'] = require('../pages/api/access-control/update-acl').default;
    handlers['excuse'] = require('../pages/api/quiz/create-excused').default;
    handlers['excused'] = require('../pages/api/quiz/get-excused-students').default;
    db = require('../pages/api/keycloak-migration').connectCommentsDb();
    await cleanUp();
    for (const n of [ADMIN, UPDATER, NOBODY]) {
      await sql('INSERT INTO userInfo (userId, email, isVerified) VALUES (?, ?, 1)', [sub(n), `kcp-${n}@x.de`]);
    }
    await sql(
      `INSERT INTO userInfo (userId, idmId, firstName, lastName, email, isVerified)
       VALUES ('kcp00001', 'kcp00001', 'Kcpanna', 'Berg', 'kcp-anna@fau.de', 1)`
    );
    await sql(`INSERT INTO AccessControlList (id, updaterACLId, isOpen) VALUES ('kcp-acl', 'kcp-acl', 0)`);
    await sql(
      `INSERT INTO ACLMembership (parentACLId, memberUserId) VALUES
       ('kcp-acl', ?), ('kcp-acl', 'kcp-no-account'), ('sys-admin', ?)`,
      [sub(UPDATER), sub(ADMIN)]
    );
    await require('../pages/api/access-control/recompute-memberships').recomputeMemberships();
  });
  afterAll(async () => {
    await cleanUp();
    await db.quit();
    process.env = savedEnv;
  });

  test('sys-admins search, other managers need the exact email, others get nothing', async () => {
    expect(await find(ADMIN, 'kcpanna b')).toEqual(['kcp-anna@fau.de']);
    expect(await find(UPDATER, 'kcpanna')).toEqual([]);
    expect(await find(UPDATER, 'kcp00001')).toEqual([]);
    expect(await find(UPDATER, ' KCP-Anna@fau.de ')).toEqual(['kcp-anna@fau.de']);
    expect(await find(NOBODY, 'kcp-anna@fau.de')).toBe(403);
  });

  test('only an existing account can be added', async () => {
    const add = (memberId: string) =>
      call('add', UPDATER, { body: { memberId, aclId: 'kcp-acl', isAclMember: false, toBeAdded: true } });
    expect((await add('kcp-typo')).status).toBe(422);
    expect((await add('kcp00001')).status).toBe(200);
  });

  test('an old member without an account does not block an edit, a new one is refused', async () => {
    const update = (memberUserIds: string[]) =>
      call('update', UPDATER, {
        body: { id: 'kcp-acl', isOpen: false, updaterACLId: 'kcp-acl', memberUserIds, memberACLIds: [] },
      });
    expect((await update([sub(UPDATER), 'kcp-no-account'])).status).toBe(204);
    expect((await update([sub(UPDATER), 'kcp-no-account', 'kcp-typo'])).status).toBe(422);
  });

  test('a student is excused by email, under the id their answers have', async () => {
    const body = { quizId: 'kcp', courseId: 'kcp', courseInstance: 'x', institutionId: 'FAU' };
    expect((await call('excuse', UPDATER, { body: { ...body, email: 'kcp00001' } })).status).toBe(404);
    expect((await call('excuse', UPDATER, { body: { ...body, email: 'kcp-anna@fau.de' } })).status).toBe(200);
    const list = await call('excused', UPDATER, { query: body, method: 'GET' });
    expect(list.body).toEqual([{ userId: 'kcp00001', fullName: 'Kcpanna Berg', email: 'kcp-anna@fau.de' }]);
  });
});
