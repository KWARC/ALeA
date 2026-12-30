/**
 * LOCAL DEVELOPMENT ONLY. Fake replacement for keycloak + oauth2-proxy.
 *
 * - Tokens are real RS256 JWTs with keycloak-like claims, signed with a throw-away key pair that is
 *   published at `/oauth2/certs` (JWKS). Point KEYCLOAK_ISSUER / KEYCLOAK_AUDIENCE / KEYCLOAK_JWKS_URL
 *   at this fake issuer and `getJwtUserInfo` verifies them exactly like keycloak tokens.
 * - `middleware.ts` plays traefik: it copies the session cookie into X-Auth-Request-Access-Token.
 * - Enabled only when NEXT_PUBLIC_SITE_VERSION === 'development'; 404 otherwise (staging/prod).
 */
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import type { NextApiResponse } from 'next';

export const LOCAL_SESSION_COOKIE = '_oauth2_local';
const SESSION_SECONDS = 24 * 60 * 60;
const KID = 'local-fake-key';

export function localOauth2OrNotFound(res: NextApiResponse): boolean {
  if (process.env.NEXT_PUBLIC_SITE_VERSION === 'development') return true;
  res.status(404).end();
  return false;
}

type KeyPair = { privateKey: CryptoKey; publicJwk: JWK };
const g = globalThis as unknown as { __localOauth2Keys?: Promise<KeyPair> };

function getKeys(): Promise<KeyPair> {
  g.__localOauth2Keys ??= (async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const publicJwk = { ...(await exportJWK(publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
    return { privateKey: privateKey as CryptoKey, publicJwk };
  })();
  return g.__localOauth2Keys;
}

export async function getLocalJwks() {
  return { keys: [(await getKeys()).publicJwk] };
}

/** Same-site relative path only (prevents open redirects). */
export function safeRd(rd: unknown): string {
  const v = Array.isArray(rd) ? rd[0] : rd;
  if (typeof v !== 'string' || !v) return '/';
  try {
    const u = new URL(v, 'http://local.invalid');
    return u.pathname + u.search + u.hash;
  } catch {
    return '/';
  }
}

export interface LocalClaims {
  sub: string;
  given_name?: string;
  family_name?: string;
  email?: string;
  eppn?: string;
  email_verified?: boolean;
}

export async function setLocalSession(res: NextApiResponse, claims: LocalClaims) {
  const issuer = process.env.KEYCLOAK_ISSUER;
  const audience = process.env.KEYCLOAK_AUDIENCE;
  if (!issuer || !audience) {
    throw new Error('Set KEYCLOAK_ISSUER and KEYCLOAK_AUDIENCE (see keycloak-test-limitations.md)');
  }
  const { privateKey } = await getKeys();
  const given = claims.given_name ?? '';
  const family = claims.family_name ?? '';
  const jwt = await new SignJWT({
    typ: 'Bearer',
    azp: 'oauth2-proxy-local',
    given_name: given,
    family_name: family,
    name: `${given} ${family}`.trim(),
    email: claims.email ?? '',
    email_verified: claims.email_verified ?? true,
    ...(claims.eppn ? { eppn: claims.eppn } : {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid: KID, typ: 'JWT' })
    .setSubject(claims.sub)
    .setIssuer(issuer)
    .setAudience([audience, 'account'])
    .setIssuedAt()
    .setExpirationTime(`${SESSION_SECONDS}s`)
    .sign(privateKey);
  res.setHeader(
    'Set-Cookie',
    `${LOCAL_SESSION_COOKIE}=${jwt}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_SECONDS}`
  );
  return jwt;
}

export function clearLocalSession(res: NextApiResponse) {
  res.setHeader('Set-Cookie', `${LOCAL_SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
}
