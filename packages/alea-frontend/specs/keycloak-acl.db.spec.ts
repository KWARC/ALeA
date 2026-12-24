/**
 * @jest-environment node
 *
 * Permissions after a migration, against a REAL MySQL database. Writes and deletes rows marked `kca`, so it is
 * skipped unless KEYCLOAK_DB_TEST=1 (see keycloak-migration.db.spec.ts).
 */
import { config } from 'dotenv';
import { join } from 'node:path';

config({ path: join(__dirname, '../.env.local'), quiet: true });
const run = process.env.KEYCLOAK_DB_TEST === '1' ? describe : describe.skip;

// Pulled in through comment-utils; ESM only, and token verification plays no part here.
jest.mock('jose', () => ({}));

const SUB = '00000000-0000-4000-a000-000000000001';
const OLD = 'kca00001';

run('keycloak ACL refresh (real database)', () => {
  // Loaded here: these modules open database and cache connections when imported.
  /* eslint-disable @typescript-eslint/no-var-requires */
  const load = () => ({
    migration: require('../pages/api/keycloak-migration'),
    rekey: require('../pages/api/keycloak-rekey-steps'),
    acl: require('../pages/api/keycloak-acl-step'),
    common: require('../pages/api/acl-utils/acl-common-utils'),
    memberships: require('../pages/api/access-control/recompute-memberships'),
  });
  let mods: ReturnType<typeof load>;
  let db: import('../pages/api/keycloak-migration').MigrationDb;

  const cleanUp = async () => {
    await db.query(`DELETE FROM userMigration WHERE oldId = ?`, [OLD]);
    await db.query(`DELETE FROM userInfo WHERE idmId = ?`, [OLD]);
    await db.query(`DELETE FROM ACLMembership WHERE parentACLId LIKE 'kca-%'`);
    await db.query(`DELETE FROM AccessControlList WHERE id LIKE 'kca-%'`);
  };

  beforeAll(async () => {
    mods = load();
    db = mods.migration.connectCommentsDb();
    await cleanUp();
  });
  afterAll(async () => {
    await cleanUp();
    await db.quit();
  });

  test('the new id has the permissions of the old one, also through a nested ACL', async () => {
    await db.query('INSERT INTO userInfo (userId, idmId, email, isVerified) VALUES (?, ?, ?, 1)', [
      OLD,
      OLD,
      'kca@fau.de',
    ]);
    await db.query(`INSERT INTO AccessControlList (id) VALUES ('kca-inner'), ('kca-outer')`);
    await db.query(`INSERT INTO ACLMembership (parentACLId, memberUserId) VALUES ('kca-inner', ?)`, [OLD]);
    await db.query(`INSERT INTO ACLMembership (parentACLId, memberACLId) VALUES ('kca-outer', 'kca-inner')`);
    await mods.memberships.recomputeMemberships();
    expect(await mods.common.isMemberOfAcl('kca-outer', OLD)).toBe(true);

    const result = await mods.migration.migrateUser(
      { sub: SUB, email: 'kca@fau.de', email_verified: true, eppn: 'x@fau.de' },
      { ...mods.rekey.rekeySteps, ...mods.acl.aclStep, setAlias: async () => 'ok' }
    );

    expect(result).toEqual({ state: 'ready' });
    for (const id of ['kca-inner', 'kca-outer']) {
      expect(await mods.common.isMemberOfAcl(id, SUB)).toBe(true);
      expect(await mods.common.isMemberOfAcl(id, OLD)).toBe(false);
    }
  });
});
