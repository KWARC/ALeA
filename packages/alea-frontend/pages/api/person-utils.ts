/** Looking people up in `userInfo`, for staff screens and exports. Callers check who may ask. */
import { isMemberOfAcl } from './acl-utils/acl-common-utils';
import { executeQuery } from './comment-utils';

export interface Person {
  userId: string;
  fullName: string;
  email: string;
  /** The old FAU login. Only known for accounts that existed before keycloak. */
  fauLogin: string;
}

type Row = Record<'userId' | 'idmId' | 'firstName' | 'lastName' | 'email', string | null>;
const COLUMNS = 'userId, idmId, firstName, lastName, email';

/** Throws on failure: a failed query must not look like "nobody". */
async function select<T>(sql: string, values: unknown[]): Promise<T[]> {
  const rows = await executeQuery<T[]>(sql, values);
  if (!Array.isArray(rows)) throw new Error('person lookup failed');
  return rows;
}

const toPerson = (r: Row): Person => ({
  userId: r.userId as string,
  fullName: [r.firstName, r.lastName].filter(Boolean).join(' '),
  email: r.email ?? '',
  fauLogin: r.idmId && !r.idmId.startsWith('fake_') ? r.idmId : '',
});

const placeholders = (values: unknown[]) => values.map(() => '?').join(',');

export async function getPeople(userIds: string[]): Promise<Map<string, Person>> {
  if (!userIds.length) return new Map();
  const rows = await select<Row>(
    `SELECT ${COLUMNS} FROM userInfo WHERE userId IN (${placeholders(userIds)})`,
    userIds
  );
  return new Map(rows.map((r) => [r.userId as string, toPerson(r)]));
}

export async function findByEmail(email: string): Promise<Person | undefined> {
  const value = email.trim().toLowerCase();
  if (!value) return undefined;
  const [row] = await select<Row>(`SELECT ${COLUMNS} FROM userInfo WHERE LOWER(TRIM(email)) = ?`, [value]);
  return row && toPerson(row);
}

/** By part of a name or email. For sys-admins only. */
export async function searchPeople(q: string): Promise<Person[]> {
  const like = `%${q.trim()}%`;
  const rows = await select<Row>(
    `SELECT ${COLUMNS} FROM userInfo
     WHERE CONCAT_WS(' ', firstName, lastName) LIKE ? OR email LIKE ?
     ORDER BY firstName ASC LIMIT 10`,
    [like, like]
  );
  return rows.map(toPerson);
}

/** Those of `userIds` that are not an account. */
export async function unknownUserIds(userIds: string[]): Promise<string[]> {
  const known = new Set([...(await getPeople(userIds)).keys()].map((id) => id.toLowerCase()));
  return userIds.filter((id) => !known.has(id.toLowerCase()));
}

export async function isUpdaterOfAnyAcl(userId: string) {
  const acls = await select<{ updaterACLId: string | null }>(
    'SELECT DISTINCT updaterACLId FROM AccessControlList',
    []
  );
  for (const { updaterACLId } of acls) {
    if (updaterACLId && (await isMemberOfAcl(updaterACLId, userId))) return true;
  }
  return false;
}
