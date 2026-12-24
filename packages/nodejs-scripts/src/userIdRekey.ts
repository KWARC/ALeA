import { rekeyCommentsUserId, rekeyGradingUserId, RunSql } from '@alea/utils';
import { query, type SqlDb } from './idmUserIdRewrite';

const runOn =
  (db: SqlDb): RunSql =>
  <T>(sql: string, values: unknown[] = []) =>
    query<T>(db, sql, values);

/** Re-keys one person in both databases (see `@alea/utils`, user-rekey). Used by the rollback script. */
export async function rekeyUserId(params: {
  commentsDb: SqlDb;
  gradingDb: SqlDb;
  fromId: string;
  toId: string;
}) {
  const { commentsDb, gradingDb, fromId, toId } = params;
  await rekeyCommentsUserId(runOn(commentsDb), fromId, toId);
  await rekeyGradingUserId(runOn(gradingDb), fromId, toId);
}
