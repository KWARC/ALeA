import type { NextApiRequest, NextApiResponse } from 'next';
import { getLocalJwks, localOauth2OrNotFound } from '../../local-oauth2-utils';

/** Local stand-in for keycloak's `.../protocol/openid-connect/certs` (JWKS). */
export default async function handler(_req: NextApiRequest, res: NextApiResponse) {
  if (!localOauth2OrNotFound(res)) return;
  res.status(200).json(await getLocalJwks());
}
