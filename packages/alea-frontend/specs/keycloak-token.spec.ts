/**
 * @jest-environment node
 *
 * ALeA's check of the Keycloak access token (`getJwtUserInfo`), with real signatures. The test makes its own key
 * pair and publishes the public key on 127.0.0.1, the way Keycloak's `certs` address does.
 */
import { exportJWK, exportSPKI, generateKeyPair, SignJWT } from 'jose';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { NextApiRequest } from 'next';
import { getJwtUserInfo } from '../pages/api/comment-utils';

// The account migration behind a good token is not the subject here.
jest.mock('../pages/api/keycloak-gate', () => ({ checkAccount: async () => undefined }));
jest.mock('../pages/api/prisma-comments', () => ({ commentsDb: {} }));
// ESM dependencies behind it can not load here.
jest.mock('@alea/spec', () => ({ NotificationType: {} }));

const ISSUER = 'https://keycloak.test/realms/alea';
const AUDIENCE = 'app-alea';
const SUB = '11111111-2222-3333-4444-555555555555';
const KID = 'test-key';

type Key = Parameters<SignJWT['sign']>[0];
const now = () => Math.floor(Date.now() / 1000);
const claims = (over: Record<string, unknown> = {}) => ({
  iss: ISSUER,
  aud: AUDIENCE,
  sub: SUB,
  exp: now() + 300,
  email: 'jane@fau.de',
  email_verified: true,
  eppn: 'x@fau.de',
  ...over,
});
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('Keycloak token verification', () => {
  let server: Server;
  let privateKey: Key;
  let publicPem: string;
  let strangerKey: Key;
  const savedEnv = { ...process.env };

  const sign = (payload: Record<string, unknown>, key: Key = privateKey, alg = 'RS256') =>
    new SignJWT(payload).setProtectedHeader({ alg, kid: KID }).sign(key);
  const userFor = (headers: Record<string, string>) =>
    getJwtUserInfo({ headers, cookies: {} } as unknown as NextApiRequest);
  const userOfToken = (token: string) => userFor({ 'x-auth-request-access-token': token });

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    publicPem = await exportSPKI(pair.publicKey);
    strangerKey = (await generateKeyPair('RS256')).privateKey;
    const jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' }] };
    server = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(jwks));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.KEYCLOAK_ISSUER = ISSUER;
    process.env.KEYCLOAK_AUDIENCE = AUDIENCE;
    process.env.KEYCLOAK_JWKS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/certs`;
    // Rejections are logged; the log is not the subject.
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    process.env = savedEnv;
    await new Promise((resolve) => server.close(resolve));
  });

  test('a correct token is accepted, from the proxy header and as a Bearer token', async () => {
    const token = await sign(claims());
    expect(await userOfToken(token)).toMatchObject({ userId: SUB, email: 'jane@fau.de', isFauIdm: true });
    expect(await userFor({ authorization: `Bearer ${token}` })).toMatchObject({ userId: SUB });
  });

  test('one audience among several, and a clock a few seconds off, are accepted', async () => {
    expect(await userOfToken(await sign(claims({ aud: ['learner-model', AUDIENCE] })))).toBeDefined();
    expect(await userOfToken(await sign(claims({ exp: now() - 30 })))).toBeDefined();
  });

  test('the proxy header wins over an Authorization header', async () => {
    const forged = await sign(claims(), strangerKey);
    const good = await sign(claims());
    expect(
      await userFor({ 'x-auth-request-access-token': forged, authorization: `Bearer ${good}` })
    ).toBeUndefined();
  });

  test.each([
    ['another issuer', { iss: 'https://evil.test/realms/alea' }],
    ['another audience', { aud: 'app-alea-staging' }],
    ['no audience', { aud: undefined }],
    ['expired over a minute ago', { exp: now() - 120 }],
    ['no expiry date', { exp: undefined }],
    ['not valid yet', { nbf: now() + 300 }],
    ['no sub', { sub: undefined }],
    ['unverified email', { email_verified: false }],
    ['an @fau.de email without FAU sign-in', { eppn: undefined }],
  ])('rejects a properly signed token with %s', async (_name, over) => {
    expect(await userOfToken(await sign(claims(over)))).toBeUndefined();
  });

  test('rejects a token signed with another key', async () => {
    expect(await userOfToken(await sign(claims(), strangerKey))).toBeUndefined();
  });

  test('rejects contents changed after signing', async () => {
    const [header, , signature] = (await sign(claims())).split('.');
    const other = b64(claims({ sub: '99999999-2222-3333-4444-555555555555' }));
    expect(await userOfToken(`${header}.${other}.${signature}`)).toBeUndefined();
  });

  test('rejects an unsigned token', async () => {
    expect(await userOfToken(`${b64({ alg: 'none', kid: KID })}.${b64(claims())}.`)).toBeUndefined();
  });

  test('rejects a token signed with the public key as a shared secret', async () => {
    const secret = new TextEncoder().encode(publicPem);
    expect(await userOfToken(await sign(claims(), secret, 'HS256'))).toBeUndefined();
  });

  test('rejects everything when issuer or audience is not configured', async () => {
    const token = await sign(claims());
    for (const name of ['KEYCLOAK_ISSUER', 'KEYCLOAK_AUDIENCE']) {
      const value = process.env[name];
      delete process.env[name];
      expect(await userOfToken(token)).toBeUndefined();
      process.env[name] = value;
    }
  });
});
