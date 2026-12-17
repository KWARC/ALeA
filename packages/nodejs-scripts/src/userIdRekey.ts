import {
  COMMENT_PERSON_COLUMNS,
  isMissingTable,
  query,
  replaceInstructorId,
  type SqlDb,
} from './idmUserIdRewrite';

/**
 * Moves everything that belongs to `fromId` to `toId` in the comments DB and the grading DB.
 * Direction-agnostic: the forward migration uses (oldId -> keycloakId), the rollback (keycloakId -> oldId).
 * Idempotent: every statement matches on `fromId`, so a second run changes nothing.
 * The comments DB part is one transaction. The grading DB cannot join it (separate database).
 */
export async function rekeyUserId(params: {
  commentsDb: SqlDb;
  gradingDb: SqlDb;
  fromId: string;
  toId: string;
}) {
  const { commentsDb, gradingDb, fromId, toId } = params;
  await query(commentsDb, 'SET FOREIGN_KEY_CHECKS=0', []);
  await query(commentsDb, 'START TRANSACTION', []);
  try {
    await query(commentsDb, `UPDATE userInfo SET userId=? WHERE userId=?`, [toId, fromId]);
    for (const { table, column } of COMMENT_PERSON_COLUMNS) {
      try {
        await query(commentsDb, `UPDATE \`${table}\` SET ${column}=? WHERE TRIM(${column})=?`, [
          toId,
          fromId,
        ]);
      } catch (e) {
        if (!isMissingTable(e)) throw e;
      }
    }
    const rows = await query<{ courseId: string; instanceId: string; instructors: unknown }[]>(
      commentsDb,
      `SELECT courseId, instanceId, instructors FROM courseMetadata WHERE instructors IS NOT NULL`
    );
    for (const row of rows || []) {
      const replaced = replaceInstructorId(row.instructors, fromId, toId);
      if (!replaced.changed) continue;
      await query(
        commentsDb,
        `UPDATE courseMetadata SET instructors=? WHERE courseId=? AND instanceId=?`,
        [JSON.stringify(replaced.next), row.courseId, row.instanceId]
      );
    }
    await query(commentsDb, `UPDATE comments SET userEmail=? WHERE TRIM(userEmail)=?`, [toId, fromId]);
    await query(commentsDb, 'COMMIT', []);
  } catch (e) {
    try {
      await query(commentsDb, 'ROLLBACK', []);
    } catch {
      /* ignore */
    }
    throw e;
  } finally {
    await query(commentsDb, 'SET FOREIGN_KEY_CHECKS=1', []);
  }
  await query(gradingDb, `UPDATE grading SET userId=? WHERE TRIM(userId)=?`, [toId, fromId]);
}
