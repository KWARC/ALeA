/** The two database steps of the Keycloak migration (see keycloak-migration.ts). */
import { rekeyCommentsUserId, rekeyGradingUserId, RunSql } from '@alea/utils';
import mysql from 'serverless-mysql';
import type { MigrationSteps } from './keycloak-migration';

export const rekeySteps: Pick<MigrationSteps, 'rekeyComments' | 'rekeyGrading'> = {
  async rekeyComments(oldId, sub, db) {
    const run: RunSql = <T>(sql: string, values?: unknown[]) => db.query<T>(sql, values);
    await rekeyCommentsUserId(run, oldId, sub);
  },

  async rekeyGrading(oldId, sub) {
    const db = mysql({
      manageConns: false,
      config: {
        host: process.env.MYSQL_HOST,
        port: +(process.env.MYSQL_PORT || 3306),
        database: process.env.MYSQL_GRADING_DATABASE,
        user: process.env.MYSQL_USER,
        password: process.env.MYSQL_PASSWORD,
      },
    });
    try {
      const run: RunSql = <T>(sql: string, values?: unknown[]) => db.query<T>(sql, values);
      await rekeyGradingUserId(run, oldId, sub);
    } finally {
      await db.quit();
    }
  },
};
