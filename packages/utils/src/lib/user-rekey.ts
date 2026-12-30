/**
 * Moves everything keyed by one person id to another, in the comments DB and the grading DB. Used by the live
 * migration in the server (old id -> keycloak id) and by the rollback script (keycloak id -> old id).
 *
 * Idempotent: every statement matches on `fromId`, so a repeat completes a partial run and then changes nothing.
 * The caller supplies `run`, which executes on ONE connection and THROWS when a query fails.
 */
export type RunSql = <T = unknown>(sql: string, values?: unknown[]) => Promise<T>;

/** Columns of the comments DB that hold a person id. `userInfo.userId` is handled separately. */
export const COMMENT_PERSON_COLUMNS: { table: string; column: string }[] = [
  { table: 'Answer', column: 'userId' },
  { table: 'Grading', column: 'checkerId' },
  { table: 'comments', column: 'userId' },
  { table: 'StudyBuddyUsers', column: 'userId' },
  { table: 'StudyBuddyConnections', column: 'senderId' },
  { table: 'StudyBuddyConnections', column: 'receiverId' },
  { table: 'announcement', column: 'instructorId' },
  { table: 'excused', column: 'userId' },
  { table: 'homework', column: 'updaterId' },
  { table: 'homeworkHistory', column: 'updaterId' },
  { table: 'courseMetadata', column: 'updaterId' },
  { table: 'semesterInfo', column: 'userId' },
  { table: 'notifications', column: 'userId' },
  { table: 'points', column: 'userId' },
  { table: 'points', column: 'granterId' },
  { table: 'updateHistory', column: 'ownerId' },
  { table: 'updateHistory', column: 'updaterId' },
  { table: 'CheatSheet', column: 'userId' },
  { table: 'CheatSheet', column: 'uploadedByUserId' },
  { table: 'CheatSheetHistory', column: 'uploadedByUserId' },
  { table: 'CourseMaterials', column: 'uploadedBy' },
  { table: 'BlogPosts', column: 'authorId' },
  { table: 'studentProfile', column: 'userId' },
  { table: 'recruiterProfile', column: 'userId' },
  { table: 'jobApplication', column: 'applicantId' },
  { table: 'jobApplicationAction', column: 'userId' },
  { table: 'jobPost', column: 'createdByUserId' },
  { table: 'orgInvitations', column: 'inviteruserId' },
  { table: 'ACLMembership', column: 'memberUserId' },
];

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return 'unserializable error';
  }
}

export function isMissingTable(err: unknown): boolean {
  const msg = errorText(err);
  return msg.includes("doesn't exist") || msg.includes('ER_NO_SUCH_TABLE');
}

export function replaceInstructorId(
  instructors: unknown,
  fromId: string,
  toId: string
): { next: unknown; changed: boolean } {
  let value = instructors;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return { next: instructors, changed: false };
    }
  }
  if (!Array.isArray(value)) return { next: instructors, changed: false };
  let changed = false;
  const next = value.map((item) => {
    if (typeof item === 'string' && item.trim() === fromId) {
      changed = true;
      return toId;
    }
    if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
      const id = (item as { id: string }).id.trim();
      if (id === fromId) {
        changed = true;
        return { ...(item as object), id: toId };
      }
    }
    return item;
  });
  return { next, changed };
}

/**
 * One transaction. Throws, leaving the person to be retried, if the connection was replaced underneath us: the
 * rest of the statements would then run outside the transaction and without the caller's lock.
 */
export async function rekeyCommentsUserId(run: RunSql, fromId: string, toId: string) {
  const connectionId = async () =>
    (await run<{ id: number | bigint }[]>('SELECT CONNECTION_ID() AS id'))[0].id.toString();
  const startedOn = await connectionId();
  await run('SET FOREIGN_KEY_CHECKS=0');
  await run('START TRANSACTION');
  try {
    await run(`UPDATE userInfo SET userId=? WHERE userId=?`, [toId, fromId]);
    for (const { table, column } of COMMENT_PERSON_COLUMNS) {
      try {
        await run(`UPDATE \`${table}\` SET ${column}=? WHERE TRIM(${column})=?`, [toId, fromId]);
      } catch (e) {
        if (!isMissingTable(e)) throw e;
      }
    }
    // FOR UPDATE: two instructors of one course migrating together must not overwrite each other's change.
    const rows = await run<{ courseId: string; instanceId: string; instructors: unknown }[]>(
      `SELECT courseId, instanceId, instructors FROM courseMetadata WHERE instructors IS NOT NULL FOR UPDATE`
    );
    for (const row of rows) {
      const replaced = replaceInstructorId(row.instructors, fromId, toId);
      if (!replaced.changed) continue;
      await run(`UPDATE courseMetadata SET instructors=? WHERE courseId=? AND instanceId=?`, [
        JSON.stringify(replaced.next),
        row.courseId,
        row.instanceId,
      ]);
    }
    await run(`UPDATE comments SET userEmail=? WHERE TRIM(userEmail)=?`, [toId, fromId]);
    if ((await connectionId()) !== startedOn) {
      throw new Error('database connection was replaced during the re-key');
    }
    await run('COMMIT');
  } catch (e) {
    await run('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await run('SET FOREIGN_KEY_CHECKS=1');
  }
}

/**
 * The grading DB is a separate database, so it cannot join the comments transaction.
 * No TRIM on userId: it would stop MySQL from using the index and scan the whole table.
 */
export async function rekeyGradingUserId(run: RunSql, fromId: string, toId: string) {
  await run(`UPDATE grading SET userId=? WHERE userId=?`, [toId, fromId]);
}
