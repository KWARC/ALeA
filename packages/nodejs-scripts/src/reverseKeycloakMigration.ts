/**
 * ROLLBACK: re-keys every migrated person from the keycloak id back to the old IdM id, using the
 * `userMigration` table as the map. See idm-to-keycloak-switchover.md (Rollback).
 *
 * Preconditions: ALeA is stopped (maintenance page) so nobody writes during the run.
 *
 *   pnpm exec nx build nodejs-scripts
 *   SCRIPT_NAME=reverseKeycloakMigration node dist/packages/nodejs-scripts/main.js            # dry run
 *   SCRIPT_NAME=reverseKeycloakMigration REVERSE_APPLY=1 node dist/packages/nodejs-scripts/main.js
 *
 * Per row of userMigration:
 *   - status `comments_rekeyed` / `grading_rekeyed` / `done`: rows may be under the keycloak id -> re-key back, status `reversed`.
 *   - status `started`: nothing was rewritten -> status `reversed`.
 *   - status `conflict` from `set-alias`: the data was already re-keyed -> re-key back, status `reversed`.
 *   - other `conflict` rows (pairing) and `reversed`: nothing to do.
 * Safety: a row is SKIPPED (and reported) if a userInfo row already exists under the old id while another
 * exists under the keycloak id (someone used both). Safe to re-run: every step matches on the keycloak id.
 *
 * NOT handled (listed at the end): users with a userInfo row that has no userMigration row
 * (accounts created after the cutover). They have no old id. Decide per case with support.
 * After the run: restart all ALeA processes (the ACL membership cache is in memory) and switch branch and config.
 */
import { createMigrationDb, loadMigrationEnv } from './keycloakMigrationDb';
import { query } from './idmUserIdRewrite';
import { rekeyUserId } from './userIdRekey';

type MigrationRow = { oldId: string; keycloakId: string; status: string };

export async function reverseKeycloakMigration() {
  loadMigrationEnv();
  const apply = process.env.REVERSE_APPLY === '1';
  const commentsDb = createMigrationDb(process.env.MYSQL_COMMENTS_DATABASE);
  const gradingDb = createMigrationDb(process.env.MYSQL_GRADING_DATABASE);
  console.log(apply ? 'REVERSE_APPLY=1: writing changes' : 'Dry run. Set REVERSE_APPLY=1 to apply.');
  let reversed = 0;
  const skipped: string[] = [];
  const failed: string[] = [];
  try {
    const rows = await query<MigrationRow[]>(
      commentsDb,
      `SELECT oldId, keycloakId, status FROM userMigration
       WHERE status IN ('started','comments_rekeyed','grading_rekeyed','done')
          OR (status = 'conflict' AND lastError LIKE 'set-alias%') ORDER BY updatedAt`
    );
    console.log(`Rows to reverse: ${rows.length}`);
    for (const r of rows) {
      try {
        if (r.status !== 'started') {
          const holders = await query<{ userId: string }[]>(
            commentsDb,
            `SELECT userId FROM userInfo WHERE userId IN (?, ?)`,
            [r.oldId, r.keycloakId]
          );
          const ids = new Set(holders.map((h) => h.userId));
          if (ids.has(r.oldId) && ids.has(r.keycloakId)) {
            skipped.push(`${r.oldId} <- ${r.keycloakId}: userInfo exists under BOTH ids`);
            continue;
          }
          if (apply) {
            await rekeyUserId({ commentsDb, gradingDb, fromId: r.keycloakId, toId: r.oldId });
          }
        }
        if (apply) {
          await query(
            commentsDb,
            `UPDATE userMigration SET status='reversed', lastError=NULL WHERE oldId=?`,
            [r.oldId]
          );
        }
        reversed++;
        console.log(`${apply ? 'reversed' : 'would reverse'} ${r.keycloakId} -> ${r.oldId} (was ${r.status})`);
      } catch (e) {
        failed.push(`${r.oldId} <- ${r.keycloakId}: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
      }
    }

    const orphans = await query<{ userId: string; email: string | null }[]>(
      commentsDb,
      `SELECT u.userId, u.email FROM userInfo u
       WHERE u.userId REGEXP '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         AND NOT EXISTS (SELECT 1 FROM userMigration m WHERE m.keycloakId = u.userId)`
    );
    console.log(`\nReversed${apply ? '' : ' (would)'}: ${reversed}`);
    console.log(`Skipped: ${skipped.length}`);
    skipped.forEach((s) => console.log(`  ${s}`));
    console.log(`Failed: ${failed.length}`);
    failed.forEach((s) => console.log(`  ${s}`));
    console.log(
      `\nAccounts with no userMigration row and a keycloak-style (uuid) id (created after the cutover; not reversible): ${orphans.length}`
    );
    orphans.slice(0, 200).forEach((o) => console.log(`  ${o.userId} ${o.email ?? ''}`));
    console.log('\nNext: restart all ALeA processes (ACL cache), switch branch and proxy/env config.');
  } finally {
    await commentsDb.quit();
    await gradingDb.quit();
  }
  if (failed.length || skipped.length) process.exitCode = 1;
}
