import { Comment, NotificationType, PointsGrant, UserInfo } from '@alea/spec';
import { isCdiAuthEnabled, isFauDeEmail, isFauId, isFakeXxxId } from '@alea/utils';
import { randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { NextApiRequest, NextApiResponse } from 'next';
import { logJwtConfigMissing, logJwtNoSub, logJwtVerifyFailure, logNoUserId } from './auth-debug'; // AUTH-DEBUG-LOG
import { commentsDb } from './prisma-comments';

function isReadOnlyQuery(query: string): boolean {
  const trimmed = query.trim().toUpperCase();
  return /^(SELECT|SHOW|DESCRIBE|EXPLAIN|CALL\b)/.test(trimmed);
}

export async function executeQuery<T>(query: string, values: any[]) {
  try {
    if (isReadOnlyQuery(query)) {
      const results = await commentsDb.$queryRawUnsafe<T>(query, ...values);
      return results;
    }
    const affectedRows = await commentsDb.$executeRawUnsafe(query, ...values);
    return { affectedRows } as T;
  } catch (error) {
    return { error } as T;
  }
}

export async function executeQueryAndEnd<T>(query: string, values: any[]) {
  try {
    if (isReadOnlyQuery(query)) {
      const results = await commentsDb.$queryRawUnsafe<T>(query, ...values);
      return results;
    }
    const affectedRows = await commentsDb.$executeRawUnsafe(query, ...values);
    return { affectedRows } as T;
  } catch (error) {
    return { error } as T;
  }
}

export async function executeAndEndSet500OnError<T = any>(
  query: string,
  values: any[],
  res
): Promise<T> {
  const results = await executeQueryAndEnd<T>(query, values);
  if (results['error']) {
    res.status(500).send(results);
    console.log(results['error']);
    return undefined;
  }
  return results as T;
}

export async function executeDontEndSet500OnError<T>(
  query: string,
  values: any[],
  res
): Promise<T> {
  const results = await executeQuery<T>(query, values);
  if (results['error']) {
    if (res) res.status(500).send(results);
    console.error(results['error']);
    return undefined;
  }
  return results as T;
}

export async function executeTxnAndEnd(
  query1: string,
  values1: any[],
  query2: string,
  values2: any[],
  query3?: string,
  values3?: any[]
) {
  try {
    const results = await commentsDb.$transaction(async (tx) => {
      const out: unknown[] = [];
      out.push(
        isReadOnlyQuery(query1)
          ? await tx.$queryRawUnsafe(query1, ...values1)
          : await tx.$executeRawUnsafe(query1, ...values1)
      );
      out.push(
        isReadOnlyQuery(query2)
          ? await tx.$queryRawUnsafe(query2, ...values2)
          : await tx.$executeRawUnsafe(query2, ...values2)
      );
      if (query3 && values3) {
        out.push(
          isReadOnlyQuery(query3)
            ? await tx.$queryRawUnsafe(query3, ...values3)
            : await tx.$executeRawUnsafe(query3, ...values3)
        );
      }
      return out;
    });
    return results;
  } catch (error) {
    return { error };
  }
}

export async function executeTxnAndEndSet500OnError(
  res,
  query1: string,
  values1: any[],
  query2: string,
  values2: any[],
  query3?: string,
  values3?: any[]
) {
  const results = await executeTxnAndEnd(query1, values1, query2, values2, query3, values3);
  if (results['error']) {
    res.status(500).send(results);
    return undefined;
  }
  return results;
}

let keycloakJwks: ReturnType<typeof createRemoteJWKSet> | undefined;
function getKeycloakJwks(jwksUrl: string) {
  if (!keycloakJwks) keycloakJwks = createRemoteJWKSet(new URL(jwksUrl));
  return keycloakJwks;
}

function getAccessTokenFromRequest(req: NextApiRequest): string | undefined {
  const proxied = req.headers['x-auth-request-access-token'];
  const proxiedToken = Array.isArray(proxied) ? proxied[0] : proxied;
  if (proxiedToken) return proxiedToken;
  // Requests with Authorization: Bearer skip oauth2-proxy, so they must be verified the same way.
  const auth = req.headers['authorization'];
  const m = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth) : null;
  return m?.[1];
}

/**
 * Verifies the Keycloak access token (X-Auth-Request-Access-Token or Bearer) and returns the user.
 * userId is the `sub` claim (test setup; see keycloak-test-limitations.md).
 */
function claimsToUserInfo(payload: JWTPayload): UserInfo | undefined {
  if (!payload.sub) return undefined;
  const givenName = String(payload['given_name'] ?? '');
  const sn = String(payload['family_name'] ?? '');
  return {
    userId: payload.sub,
    givenName,
    sn,
    fullName: String(payload['name'] || `${givenName} ${sn}`.trim()),
    issued: payload.iat ?? 0,
  };
}

export async function getJwtUserInfo(req: NextApiRequest): Promise<UserInfo | undefined> {
  const token = getAccessTokenFromRequest(req);
  if (!token) return undefined;
  const issuer = process.env.KEYCLOAK_ISSUER;
  const audience = process.env.KEYCLOAK_AUDIENCE;
  if (!issuer || !audience) {
    console.error('KEYCLOAK_ISSUER / KEYCLOAK_AUDIENCE not configured');
    logJwtConfigMissing(); // AUTH-DEBUG-LOG
    return undefined;
  }
  const jwksUrl = process.env.KEYCLOAK_JWKS_URL || `${issuer}/protocol/openid-connect/certs`;
  try {
    const { payload } = await jwtVerify(token, getKeycloakJwks(jwksUrl), {
      issuer,
      audience,
      algorithms: ['RS256'],
      clockTolerance: 60,
    });
    const info = claimsToUserInfo(payload);
    if (!info) logJwtNoSub(token); // AUTH-DEBUG-LOG
    return info;
  } catch (err) {
    console.error('JWT verification failed:', (err as Error)?.message);
    logJwtVerifyFailure(req, token, err, { issuer, audience, jwksUrl }); // AUTH-DEBUG-LOG
    return undefined;
  }
}

type UserInfoRow = {
  userId: string;
  idmId: string | null;
  cdiId: string | null;
  email: string | null;
  isVerified: number | boolean | null;
  saltedPassword: string | null;
};

export function rowHasPassword(saltedPassword: unknown): boolean {
  if (saltedPassword == null) return false;
  if (typeof saltedPassword === 'string') return saltedPassword.trim().length > 0;
  return true;
}

function isVerifiedFlag(v: number | boolean | null | undefined): boolean {
  return v === true || v === 1;
}

async function findUserInfoRows(sql: string, values: string[]): Promise<UserInfoRow[] | undefined> {
  const rows = await executeQuery<UserInfoRow[]>(sql, values);
  if (!Array.isArray(rows) || (rows as { error?: unknown }).error) return undefined;
  return rows;
}

export async function findUserInfoRowByJwtUserId(jwtUserId: string): Promise<UserInfoRow | undefined> {
  const rows = await findUserInfoRows(
    `SELECT userId, idmId, email, isVerified FROM userInfo WHERE idmId = ? OR userId = ?`,
    [jwtUserId, jwtUserId]
  );
  if (!rows || rows.length === 0) return undefined;
  return rows.find((r) => r.idmId === jwtUserId) ?? rows[0];
}

export async function findUserInfoRowForLms(jwtInfo: UserInfo): Promise<UserInfoRow | undefined> {
  if (jwtInfo.authKind === 'cdi' && jwtInfo.cdiId) {
    const rows = await findUserInfoRows(
      `SELECT userId, idmId, cdiId, email, isVerified, saltedPassword FROM userInfo WHERE cdiId = ?`,
      [jwtInfo.cdiId]
    );
    return rows?.find((r) => r.cdiId === jwtInfo.cdiId);
  }
  if (jwtInfo.authKind === 'email' && jwtInfo.userId) {
    const rows = await findUserInfoRows(
      `SELECT userId, idmId, cdiId, email, isVerified, saltedPassword FROM userInfo WHERE userId = ?`,
      [jwtInfo.userId]
    );
    return rows?.find((r) => r.userId === jwtInfo.userId);
  }
  if (jwtInfo.authKind === 'fake' && jwtInfo.userId) {
    return ensureFakeUserRow(jwtInfo.userId);
  }
  return undefined;
}

async function findFakeUserRow(fakeId: string): Promise<UserInfoRow | undefined> {
  const rows = await findUserInfoRows(
    `SELECT userId, idmId, cdiId, email, isVerified, saltedPassword FROM userInfo WHERE idmId = ? OR userId = ?`,
    [fakeId, fakeId]
  );
  return rows?.find((r) => r.idmId === fakeId) ?? rows?.find((r) => r.userId === fakeId);
}

async function ensureFakeUserRow(fakeId: string): Promise<UserInfoRow | undefined> {
  const existing = await findFakeUserRow(fakeId);
  if (existing) return existing;
  if (!isFakeXxxId(fakeId)) return undefined;
  await executeQuery(
    `INSERT INTO userInfo (userId, idmId) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE idmId = IFNULL(idmId, VALUES(idmId))`,
    [fakeId, fakeId]
  );
  return findFakeUserRow(fakeId);
}

export function isCdiCampusRowProvisioned(row: UserInfoRow | undefined, jwtUserId: string): boolean {
  if (!row) return false;
  if (row.cdiId === jwtUserId) return isVerifiedFlag(row.isVerified);
  return rowHasPassword(row.saltedPassword);
}

/** Canonical app userId: email after IdM rewrite, otherwise JWT / unre-written id. Cdi id is never the data key. */
export async function getUserInfo(req: NextApiRequest) {
  const jwtInfo = await getJwtUserInfo(req);
  if (!jwtInfo) return undefined;
  if (isCdiAuthEnabled()) {
    if (jwtInfo.authKind === 'email') return jwtInfo;
    const row = await findUserInfoRowForLms(jwtInfo);
    if (jwtInfo.authKind === 'cdi') {
      if (row && isCdiCampusRowProvisioned(row, jwtInfo.cdiId ?? '')) {
        return { ...jwtInfo, userId: row.userId };
      }
      return { ...jwtInfo, userId: '' };
    }
    if (jwtInfo.authKind === 'fake') {
      if (!row) return { ...jwtInfo, userId: '' };
      return { ...jwtInfo, userId: row.userId };
    }
    return undefined;
  }
  const row = await findUserInfoRowByJwtUserId(jwtInfo.userId);
  if (!row) return jwtInfo;
  return { ...jwtInfo, userId: row.userId };
}

export async function getUserId(req: NextApiRequest) {
  return (await getUserInfo(req))?.userId || undefined;
}

export async function getCdiJwtId(req: NextApiRequest): Promise<string | undefined> {
  const jwtInfo = await getJwtUserInfo(req);
  return jwtInfo?.authKind === 'cdi' ? jwtInfo.cdiId : undefined;
}

export async function upsertUnverifiedUserStub(cdiId: string, res?: NextApiResponse): Promise<boolean> {
  const result = await executeDontEndSet500OnError(
    `INSERT INTO unverifiedUsers (cdiId) VALUES (?) ON DUPLICATE KEY UPDATE cdiId = cdiId`,
    [cdiId],
    res
  );
  return !!result;
}

export function normalizeUserEmail(email: string): string {
  return String(email ?? '')
    .trim()
    .toLowerCase();
}

function idmIdOfUserInfoRow(row: { userId: string; idmId: string | null } | undefined): string {
  if (!row) return '';
  if (row.idmId) return row.idmId;
  if (isFauId(row.userId) || isFakeXxxId(row.userId)) return row.userId;
  return '';
}

function isRealIdmId(idmId: string): boolean {
  return !!idmId && !isFakeXxxId(idmId);
}

async function ensureEmailAvailableOrSetError(
  userId: string,
  email: string,
  res: NextApiResponse
): Promise<boolean> {
  const taken = await executeDontEndSet500OnError<{ userId: string }[]>(
    `SELECT userId FROM userInfo
     WHERE (LOWER(TRIM(email)) = ? OR LOWER(userId) = ?) AND userId <> ?`,
    [email, email, userId],
    res
  );
  if (!taken) return false;
  if (taken.length > 0) {
    res.status(409).json({
      message: 'This email is already used by another account. Contact support to resolve it.',
    });
    return false;
  }
  return true;
}

/**
 * Updates `userInfo.email`. Any actual address change sets `isVerified = 0`.
 * Real IdM users (idmId / FAU-shaped id, not fake_xxx) may only use @fau.de.
 */
export async function setUserInfoEmailOrSetError(params: {
  userId: string;
  email: string;
  res: NextApiResponse;
  verificationToken?: string | null;
}): Promise<{ email: string; verificationToken: string | null; unchanged: boolean } | undefined> {
  const { userId, res } = params;
  const email = normalizeUserEmail(params.email);
  if (!email.includes('@') || !email.includes('.')) {
    res.status(400).json({ message: 'Invalid email address' });
    return undefined;
  }

  const rows = await executeDontEndSet500OnError<
    { userId: string; email: string | null; idmId: string | null; verificationToken: string | null }[]
  >(`SELECT userId, email, idmId, verificationToken FROM userInfo WHERE userId=?`, [userId], res);
  if (!rows) return undefined;
  if (!rows[0]) {
    res.status(404).json({ message: 'User not found' });
    return undefined;
  }

  const token = params.verificationToken ?? randomUUID();
  const current = normalizeUserEmail(rows[0].email ?? '');
  if (current === email) {
    if (rows[0].verificationToken) {
      return { email, verificationToken: rows[0].verificationToken, unchanged: true };
    }
    const tokenUpdated = await executeDontEndSet500OnError(
      `UPDATE userInfo SET verificationToken=? WHERE userId=?`,
      [token, userId],
      res
    );
    if (!tokenUpdated) return undefined;
    return { email, verificationToken: token, unchanged: true };
  }

  if (isRealIdmId(idmIdOfUserInfoRow(rows[0])) && !isFauDeEmail(email)) {
    res.status(400).json({ message: 'Use a FAU email address (@fau.de)' });
    return undefined;
  }
  if (!(await ensureEmailAvailableOrSetError(userId, email, res))) return undefined;

  const updated = await executeDontEndSet500OnError(
    `UPDATE userInfo SET email=?, isVerified=0, verificationToken=? WHERE userId=?`,
    [email, token, userId],
    res
  );
  if (!updated) return undefined;
  return { email, verificationToken: token, unchanged: false };
}

export async function userHasIdmAccount(canonicalUserId: string): Promise<boolean> {
  if (!canonicalUserId) return false;
  const sql = isCdiAuthEnabled()
    ? `SELECT idmId, cdiId FROM userInfo WHERE userId = ? LIMIT 1`
    : `SELECT idmId FROM userInfo WHERE userId = ? LIMIT 1`;
  const rows = await executeQuery<{ idmId: string | null; cdiId?: string | null }[]>(sql, [
    canonicalUserId,
  ]);
  if (!Array.isArray(rows) || (rows as any).error) return isFauId(canonicalUserId);
  if (rows[0]?.idmId) return true;
  if (isCdiAuthEnabled() && rows[0]?.cdiId) return true;
  return isFauId(canonicalUserId);
}

export async function persistUserInfoFromJwt(
  req: NextApiRequest,
  extra: Record<string, unknown> = {}
) {
  const jwtInfo = await getJwtUserInfo(req);
  if (!jwtInfo) return undefined;
  const extraCols = Object.keys(extra);
  const extraVals = Object.values(extra);
  if (isCdiAuthEnabled()) {
    const row = await findUserInfoRowForLms(jwtInfo);
    const canonical =
      jwtInfo.authKind === 'email'
        ? jwtInfo.userId
        : jwtInfo.authKind === 'cdi'
          ? row && isCdiCampusRowProvisioned(row, jwtInfo.cdiId ?? '')
            ? row.userId
            : ''
          : row?.userId;
    if (!canonical || extraCols.length === 0) return undefined;
    const setExtra = extraCols.map((c) => `${c}=?`).join(', ');
    return {
      jwtInfo,
      sql: `UPDATE userInfo SET ${setExtra} WHERE userId=?`,
      values: [...extraVals, canonical],
    };
  }
  const row = await findUserInfoRowByJwtUserId(jwtInfo.userId);
  if (row) {
    const setExtra = extraCols.map((c) => `${c}=?`).join(', ');
    const sql = setExtra
      ? `UPDATE userInfo SET firstName=?, lastName=?, ${setExtra} WHERE userId=?`
      : `UPDATE userInfo SET firstName=?, lastName=? WHERE userId=?`;
    return {
      jwtInfo,
      sql,
      values: [jwtInfo.givenName, jwtInfo.sn, ...extraVals, row.userId],
    };
  }
  const idmId = jwtInfo.userId.includes('@') ? null : jwtInfo.userId;
  const cols = ['userId', 'firstName', 'lastName', 'idmId', ...extraCols];
  const sql = `INSERT INTO userInfo (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
  return {
    jwtInfo,
    sql,
    values: [jwtInfo.userId, jwtInfo.givenName, jwtInfo.sn, idmId, ...extraVals],
  };
}

export async function getUserIdOrSetError(req, res) {
  const userId = await getUserId(req);
  if (!userId) {
    logNoUserId(req, 'getUserIdOrSetError'); // AUTH-DEBUG-LOG
    const pending = isCdiAuthEnabled();
    res.status(403).send(
      pending
        ? { message: 'Email verification required', cdiEmailPending: true }
        : { message: 'Could not get userId' }
    );
  }
  return userId;
}

export async function getExistingCommentDontEnd(
  commentId: number
): Promise<{ existing: Comment; error?: number }> {
  const existingComments = await executeQuery(
    'SELECT * FROM comments WHERE commentId = ? AND (isDeleted IS NULL OR isDeleted !=1)',
    [commentId]
  );
  if (existingComments['error']) {
    console.error(existingComments['error']);
    return { existing: undefined, error: 500 };
  }

  if (existingComments['length'] !== 1) {
    return { existing: undefined, error: 404 };
  }
  return { existing: existingComments[0], error: undefined };
}

export async function getExistingPointsDontEnd(
  commentId: number
): Promise<{ existing: PointsGrant; error?: number }> {
  const existingGrant = await executeQuery('SELECT * FROM points WHERE commentId = ?', [commentId]);
  if (existingGrant['error']) {
    console.error(existingGrant['error']);
    return { existing: undefined, error: 500 };
  }

  if (existingGrant['length'] !== 1) {
    return { existing: undefined, error: 404 };
  }
  return { existing: existingGrant[0], error: undefined };
}
export function checkIfPostOrSetError(req, res) {
  return checkIfTypeOrSetError(req, res, 'POST');
}
export function checkIfGetOrSetError(req, res) {
  return checkIfTypeOrSetError(req, res, 'GET');
}
export function checkIfDeleteOrSetError(req, res) {
  return checkIfTypeOrSetError(req, res, 'DELETE');
}

function checkIfTypeOrSetError(req, res, type: 'POST' | 'DELETE' | 'GET') {
  if (req.method !== type) {
    res.status(405).send({ message: `Only ${type} requests allowed` });
    return false;
  }
  return true;
}

export async function sendNotification(
  userId: string,
  header: string,
  content: string,
  header_de: string,
  content_de: string,
  notificationType: NotificationType,
  link: string
): Promise<void> {
  const postNotification = await executeQuery(
    `INSERT INTO notifications (userId, header, content, header_de, content_de, notificationType, link) VALUES (?,?,?,?,?,?,?)`,
    [userId, header, content, header_de, content_de, notificationType, link]
  );
  if (postNotification['error']) {
    console.error(postNotification['error']);
  }
}

export function checkIfQueryParameterExistOrSetError(
  req: NextApiRequest,
  res: NextApiResponse,
  querys: string | string[]
): boolean {
  if (typeof querys === 'string') querys = [querys];
  for (const query of querys) {
    if (req.query[query]) continue;
    res.status(422).end();
    return false;
  }
  return true;
}
