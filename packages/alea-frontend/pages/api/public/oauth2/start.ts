import type { NextApiRequest, NextApiResponse } from 'next';
import { localOauth2OrNotFound, safeRd, setLocalSession } from '../../local-oauth2-utils';

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Local stand-in for oauth2-proxy `/oauth2/start?rd=...` (served at /oauth2/start via a rewrite).
 * With ?sub=... it creates the session immediately; otherwise it shows a form for the claims.
 * Real keycloak would do the login here; locally there is none.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!localOauth2OrNotFound(res)) return;
  const rd = safeRd(req.query.rd);
  const q = (k: string) => {
    const v = req.query[k];
    return (Array.isArray(v) ? v[0] : v) as string | undefined;
  };
  const sub = q('sub')?.trim();
  if (!sub) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(`<!doctype html><meta charset="utf-8"><title>Local login (fake keycloak)</title>
<body style="font-family:sans-serif;max-width:480px;margin:40px auto">
<h3>Local fake login</h3><p>No real authentication. These become the token claims.</p>
<form method="GET" action="/oauth2/start">
<input type="hidden" name="rd" value="${esc(rd)}">
<p><label>sub (user id) <input name="sub" required value="local-user-1"></label></p>
<p><label>given_name <input name="given_name" value="Local"></label></p>
<p><label>family_name <input name="family_name" value="User"></label></p>
<p><label>email <input name="email" value="local.user@example.com"></label></p>
<p><label>eppn (set for FAU IdM, e.g. ab12cdef@fau.de) <input name="eppn"></label></p>
<p><label><input type="checkbox" name="email_verified" value="false"> email NOT verified</label></p>
<button type="submit">Sign in</button></form></body>`);
  }
  try {
    await setLocalSession(res, {
      sub,
      given_name: q('given_name'),
      family_name: q('family_name'),
      email: q('email'),
      eppn: q('eppn')?.trim(),
      email_verified: q('email_verified') !== 'false',
    });
  } catch (e) {
    return res.status(500).send((e as Error).message);
  }
  res.redirect(302, rd);
}
