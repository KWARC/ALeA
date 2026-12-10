import { jwtVerify, createLocalJWKSet } from 'jose';
import type { NextApiRequest, NextApiResponse } from 'next';
import { LOCAL_SESSION_COOKIE, getLocalJwks, localOauth2OrNotFound } from '../../local-oauth2-utils';

/** Local stand-in for /oauth2/auth (ForwardAuth check): 202 + X-Auth-Request-Access-Token, or 401. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!localOauth2OrNotFound(res)) return;
  const token = req.cookies?.[LOCAL_SESSION_COOKIE];
  try {
    if (!token) throw new Error('no session');
    await jwtVerify(token, createLocalJWKSet(await getLocalJwks()), { algorithms: ['RS256'] });
    res.setHeader('X-Auth-Request-Access-Token', token);
    return res.status(202).end();
  } catch {
    return res.status(401).end();
  }
}
