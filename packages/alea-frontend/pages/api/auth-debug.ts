/**
 * TEMPORARY DIAGNOSTICS (AUTH-DEBUG-LOG) for the staging "403 Could not get userId" problem
 * (Keycloak token not reaching or not verifying in the app).
 *
 * TO REMOVE once the issue is fixed:
 *   1. Delete this file.
 *   2. Delete every line marked `// AUTH-DEBUG-LOG` (find them with:
 *      `rg "AUTH-DEBUG-LOG" packages`). They are import lines and one-line calls only; no other code
 *      depends on this file, and the existing `console.error` lines next to them are the original ones.
 *
 * Never prints token or cookie values: only lengths, names and decoded (unverified) claims.
 * This file must not import from `comment-utils.ts` (it is imported by it).
 */
import { isCdiAuthEnabled } from '@alea/utils';
import type { NextApiRequest } from 'next';

/** Decodes JWT claims WITHOUT verifying. Diagnostics only; never use for authorization. */
function peekJwtClaims(token: string): Record<string, unknown> {
  try {
    const part = token.split('.')[1] ?? '';
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    return {
      iss: claims.iss,
      aud: claims.aud,
      azp: claims.azp,
      typ: claims.typ,
      sub: claims.sub,
      hasGivenName: !!claims.given_name,
      iat: claims.iat,
      exp: claims.exp,
      expiresInSeconds: typeof claims.exp === 'number' ? claims.exp - now : undefined,
    };
  } catch (e) {
    return { unparsable: true, reason: (e as Error)?.message };
  }
}

function firstHeader(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** Describes which auth-related inputs the request carried. Never includes secret values. */
function describeAuthInput(req: NextApiRequest) {
  const proxiedToken = firstHeader(req.headers['x-auth-request-access-token']);
  const auth = req.headers['authorization'];
  const cookieNames = Object.keys(req.cookies ?? {});
  return {
    method: req.method,
    url: req.url,
    host: req.headers['host'],
    xForwardedFor: req.headers['x-forwarded-for'],
    xForwardedHost: req.headers['x-forwarded-host'],
    xAuthRequestAccessToken: proxiedToken ? `present (length ${proxiedToken.length})` : 'MISSING',
    xAuthRequestUser: req.headers['x-auth-request-user'] ?? 'MISSING',
    xAuthRequestEmail: req.headers['x-auth-request-email'] ?? 'MISSING',
    authorizationHeader:
      typeof auth === 'string'
        ? `present (scheme ${auth.split(' ')[0]}, length ${auth.length})`
        : 'MISSING',
    cookieNames,
    hasOauth2ProxyCookie: cookieNames.some((n) => n.startsWith('_oauth2')),
    hasLegacyAccessTokenCookie: cookieNames.includes('access_token'),
    cdiAuthEnabled: isCdiAuthEnabled(),
    siteVersion: process.env['NEXT_PUBLIC_SITE_VERSION'],
  };
}

function configSummary() {
  const issuer = process.env.KEYCLOAK_ISSUER;
  return {
    KEYCLOAK_ISSUER: issuer ?? 'NOT SET',
    KEYCLOAK_AUDIENCE: process.env.KEYCLOAK_AUDIENCE ?? 'NOT SET',
    jwksUrl:
      process.env.KEYCLOAK_JWKS_URL ||
      (issuer ? `${issuer}/protocol/openid-connect/certs` : 'n/a'),
  };
}

/** Call right before answering 403 "Could not get userId". */
export function logNoUserId(req: NextApiRequest, where: string, extra?: Record<string, unknown>) {
  const input = describeAuthInput(req);
  const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers['authorization'] ?? ''))?.[1];
  const token = firstHeader(req.headers['x-auth-request-access-token']) ?? bearer;
  let hint: string;
  if (!token) {
    hint = input.hasOauth2ProxyCookie
      ? 'oauth2-proxy session cookie present but NO token header reached the app: check traefik forwardAuth authResponseHeaders (X-Auth-Request-Access-Token) and oauth2-proxy --set-xauthrequest/--pass-access-token'
      : 'no token and no oauth2-proxy cookie: user is not signed in, or the request bypassed the proxy';
  } else {
    hint =
      'token present but did not resolve to a user: see the preceding "[auth-debug] JWT verification failed" block, or the userInfo lookup';
  }
  console.error(
    `[auth-debug 403] Could not get userId at ${where}\n` +
      JSON.stringify(
        {
          hint,
          request: input,
          config: configSummary(),
          tokenClaims: token ? peekJwtClaims(token) : null,
          ...extra,
        },
        null,
        2
      )
  );
}

export function logJwtConfigMissing() {
  console.error('[auth-debug] KEYCLOAK_* not configured; every token is rejected.', configSummary());
}

export function logJwtNoSub(token: string) {
  console.error('[auth-debug] JWT verified but has no `sub` claim', { claims: peekJwtClaims(token) });
}

export function logJwtVerifyFailure(
  req: NextApiRequest,
  token: string,
  err: unknown,
  expected: { issuer: string; audience: string; jwksUrl: string }
) {
  const e = err as Error & { code?: string; claim?: string; reason?: string };
  console.error(
    `[auth-debug] JWT verification failed: ${e?.message}\n` +
      JSON.stringify(
        {
          errorName: e?.name,
          errorCode: e?.code,
          failedClaim: e?.claim,
          failedReason: e?.reason,
          expected: { ...expected, algorithms: ['RS256'], clockToleranceSeconds: 60 },
          tokenClaims: peekJwtClaims(token),
          request: { method: req.method, url: req.url },
        },
        null,
        2
      )
  );
}
