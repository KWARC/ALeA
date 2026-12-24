import { Comment, NotificationType, PointsGrant, UserInfo } from '@alea/spec';
import {
  AccountBlock,
  getEmailPolicyViolation,
  isFauDeEmail,
  isFauId,
  isFauIdmEppn,
  isFakeXxxId,
} from '@alea/utils';
import { randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { NextApiRequest, NextApiResponse } from 'next';
import { checkAccount } from './keycloak-gate';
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
 * userId is the `sub` claim (the keycloak id), see idm-to-keycloak-migration.md.
 */
function claimsToUserInfo(payload: JWTPayload): UserInfo | undefined {
  if (!payload.sub) return undefined;
  const givenName = String(payload['given_name'] ?? '');
  const sn = String(payload['family_name'] ?? '');
  const eppn = typeof payload['eppn'] === 'string' ? (payload['eppn'] as string) : undefined;
  return {
    userId: payload.sub,
    givenName,
    sn,
    fullName: String(payload['name'] || `${givenName} ${sn}`.trim()),
    issued: payload.iat ?? 0,
    email: typeof payload['email'] === 'string' ? (payload['email'] as string) : undefined,
    emailVerified: payload['email_verified'] === true,
    eppn,
    isFauIdm: isFauIdmEppn(eppn),
  };
}

const accountBlocks = new WeakMap<NextApiRequest, AccountBlock>();

/**
 * Sends the reason if this request's user was turned away by the account gate. Call it when there is no user.
 */
export function sendIfAccountBlocked(req: NextApiRequest, res: NextApiResponse): boolean {
  const block = accountBlocks.get(req);
  if (!block) return false;
  if (block.status === 503) res.setHeader('Retry-After', '30');
  res.status(block.status).send(block.body);
  return true;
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
    // Email policy: a violating user is nobody to the server, so no row is ever created for them.
    // The middleware has already answered `/api/` calls with the reason; this also covers other routes.
    if (getEmailPolicyViolation(payload)) return undefined;
    const info = claimsToUserInfo(payload);
    if (!info) {
      logJwtNoSub(token); // AUTH-DEBUG-LOG
      return undefined;
    }
    // Migrates an old account on its first request. Until that has succeeded, the user is nobody to the server,
    // so nothing of theirs is read or written.
    const block = await checkAccount({ ...payload, sub: info.userId });
    if (block) {
      accountBlocks.set(req, block);
      return undefined;
    }
    return info;
  } catch (err) {
    console.error('JWT verification failed:', (err as Error)?.message);
    logJwtVerifyFailure(req, token, err, { issuer, audience, jwksUrl }); // AUTH-DEBUG-LOG
    return undefined;
  }
}

/**
 * The current user, from the verified Keycloak token. `userId` is the `sub` (the keycloak id) and is the
 * data key everywhere. Undefined also while the account is not migrated (see keycloak-gate.ts).
 */
export async function getUserInfo(req: NextApiRequest) {
  return getJwtUserInfo(req);
}

export async function getUserId(req: NextApiRequest) {
  return (await getUserInfo(req))?.userId || undefined;
}

/** True for FAU IdM users (token `eppn` ends with `@fau.de`). Replaces the old `idmId`-based checks. */
export async function isFauIdmUser(req: NextApiRequest): Promise<boolean> {
  return (await getJwtUserInfo(req))?.isFauIdm === true;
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

/**
 * Upsert helper for endpoints that write profile columns. The row is keyed by the token `sub`.
 * Names come from the token only when the stored ones are empty. Email is NOT written here: it is set
 * when the account is provisioned or paired (it is UNIQUE, and an unmigrated old row may hold it).
 */
export async function persistUserInfoFromJwt(
  req: NextApiRequest,
  extra: Record<string, unknown> = {}
) {
  const jwtInfo = await getJwtUserInfo(req);
  if (!jwtInfo) return undefined;
  const extraCols = Object.keys(extra);
  const extraVals = Object.values(extra);
  const cols = ['userId', 'firstName', 'lastName', ...extraCols];
  const updates = [
    `firstName=IF(COALESCE(firstName,'')='', VALUES(firstName), firstName)`,
    `lastName=IF(COALESCE(lastName,'')='', VALUES(lastName), lastName)`,
    ...extraCols.map((c) => `${c}=VALUES(${c})`),
  ];
  const sql = `INSERT INTO userInfo (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
    ON DUPLICATE KEY UPDATE ${updates.join(', ')}`;
  return {
    jwtInfo,
    sql,
    values: [jwtInfo.userId, jwtInfo.givenName, jwtInfo.sn, ...extraVals],
  };
}

export async function getUserIdOrSetError(req, res) {
  const userId = await getUserId(req);
  if (!userId) {
    if (sendIfAccountBlocked(req, res)) return userId;
    logNoUserId(req, 'getUserIdOrSetError'); // AUTH-DEBUG-LOG
    res.status(403).send({ message: 'Could not get userId' });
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
