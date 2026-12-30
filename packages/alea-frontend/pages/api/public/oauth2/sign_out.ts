import type { NextApiRequest, NextApiResponse } from 'next';
import { clearLocalSession, localOauth2OrNotFound, safeRd } from '../../local-oauth2-utils';

/** Local stand-in for /oauth2/sign_out?rd=... */
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!localOauth2OrNotFound(res)) return;
  clearLocalSession(res);
  res.redirect(302, safeRd(req.query.rd));
}
