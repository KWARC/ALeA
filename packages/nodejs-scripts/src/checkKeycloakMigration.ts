/**
 * Read-only report on the live IdM -> Keycloak re-key (see idm-to-keycloak-migration.md).
 *
 *   pnpm exec nx build nodejs-scripts
 *   SCRIPT_NAME=checkKeycloakMigration node dist/packages/nodejs-scripts/main.js
 *
 * Optional: MIGRATION_STUCK_MINUTES (default 10): a row not `done` older than this counts as stuck.
 * Exit code 1 if there are stuck or conflict rows, so it can be used in cron / alerts.
 */
import { createMigrationDb, loadMigrationEnv } from './keycloakMigrationDb';
import { query } from './idmUserIdRewrite';

type Row = {
  oldId: string;
  keycloakId: string;
  status: string;
  attempts: number;
  lastError: string | null;
  ageMinutes: number;
};

export async function checkKeycloakMigration() {
  loadMigrationEnv();
  const stuckMinutes = +(process.env.MIGRATION_STUCK_MINUTES || 10);
  const db = createMigrationDb(process.env.MYSQL_COMMENTS_DATABASE);
  let problems = 0;
  try {
    const counts = await query<{ status: string; n: number | bigint }[]>(
      db,
      `SELECT status, COUNT(*) AS n FROM userMigration GROUP BY status ORDER BY status`
    );
    console.log('== userMigration rows per status ==');
    for (const c of counts) console.log(`  ${c.status.padEnd(14)} ${Number(c.n)}`);
    if (!counts.length) console.log('  (none)');

    const show = (r: Row) =>
      `  ${r.oldId} -> ${r.keycloakId}  status=${r.status} attempts=${r.attempts} age=${r.ageMinutes}min` +
      (r.lastError ? `\n      error: ${r.lastError.slice(0, 300)}` : '');

    const open = await query<Row[]>(
      db,
      `SELECT oldId, keycloakId, status, attempts, lastError,
              TIMESTAMPDIFF(MINUTE, updatedAt, NOW()) AS ageMinutes
       FROM userMigration WHERE status IN ('started','comments_rekeyed','grading_rekeyed') ORDER BY updatedAt`
    );
    const stuck = open.filter((r) => r.ageMinutes >= stuckMinutes);
    console.log(`\n== Not done, older than ${stuckMinutes} min (stuck, user is blocked): ${stuck.length} ==`);
    stuck.forEach((r) => console.log(show(r)));
    console.log(`In progress (younger than ${stuckMinutes} min): ${open.length - stuck.length}`);

    const conflicts = await query<Row[]>(
      db,
      `SELECT oldId, keycloakId, status, attempts, lastError,
              TIMESTAMPDIFF(MINUTE, updatedAt, NOW()) AS ageMinutes
       FROM userMigration WHERE status='conflict' ORDER BY updatedAt`
    );
    console.log(`\n== Conflicts (support, not retried): ${conflicts.length} ==`);
    conflicts.forEach((r) => console.log(show(r)));

    const [{ n: notMigrated }] = await query<{ n: number | bigint }[]>(
      db,
      `SELECT COUNT(*) AS n FROM userInfo u
       WHERE u.idmId IS NOT NULL AND u.userId = u.idmId
         AND NOT EXISTS (SELECT 1 FROM userMigration m WHERE m.oldId = u.idmId)`
    );
    console.log(`\n== Old IdM accounts not migrated yet (stragglers, not failures): ${Number(notMigrated)} ==`);

    const mismatched = await query<{ oldId: string; keycloakId: string }[]>(
      db,
      `SELECT m.oldId, m.keycloakId FROM userMigration m
       WHERE m.status='done'
         AND NOT EXISTS (SELECT 1 FROM userInfo u WHERE u.userId = m.keycloakId)`
    );
    console.log(`\n== 'done' rows without a userInfo row under the keycloak id (inconsistent): ${mismatched.length} ==`);
    mismatched.slice(0, 50).forEach((r) => console.log(`  ${r.oldId} -> ${r.keycloakId}`));

    problems = stuck.length + conflicts.length + mismatched.length;
    console.log(problems ? `\nPROBLEMS: ${problems}` : '\nOK: no stuck, conflict or inconsistent rows.');
  } finally {
    await db.quit();
  }
  if (problems) process.exitCode = 1;
}
