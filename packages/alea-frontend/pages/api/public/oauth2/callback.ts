import type { NextApiRequest, NextApiResponse } from 'next';
import { localOauth2OrNotFound, safeRd } from '../../local-oauth2-utils';

/** Local stand-in for /oauth2/callback. No code exchange locally; `start` already set the session. */
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!localOauth2OrNotFound(res)) return;
  res.redirect(302, safeRd(req.query.rd));
}
