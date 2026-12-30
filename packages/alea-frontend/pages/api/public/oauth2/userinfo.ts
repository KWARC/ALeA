import { jwtVerify, createLocalJWKSet } from 'jose';
import type { NextApiRequest, NextApiResponse } from 'next';
import { LOCAL_SESSION_COOKIE, getLocalJwks, localOauth2OrNotFound } from '../../local-oauth2-utils';

/** Local stand-in for /oauth2/userinfo: 200 + claims if logged in, 401 otherwise. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!localOauth2OrNotFound(res)) return;
  const token = req.cookies?.[LOCAL_SESSION_COOKIE];
  if (!token) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(await getLocalJwks()), {
      algorithms: ['RS256'],
    });
    return res.status(200).json({
      user: payload.sub,
      email: payload['email'],
      preferredUsername: payload['email'],
    });
  } catch {
    return res.status(401).json({ message: 'Unauthorized' });
  }
}
