# Keycloak staging test: what it covers and what it does not

Scope: `courses-staging.kwarc.info` only (never `alea.education`). Goal: prove login via
oauth2-proxy + keycloak and server-side JWT verification. This is a test, not the production design
([idm-to-cdi-migration.md](idm-to-cdi-migration.md) is the target).

## What the test does

- Sign in: `loginUsingRedirect` goes to `/oauth2/start?rd=<current page>`. `/oauth2/callback` is handled
  entirely by oauth2-proxy (no app code).
- Only `/api/` is behind traefik ForwardAuth. Anonymous `/api/*` returns 401.
- `getJwtUserInfo` (`pages/api/comment-utils.ts`) verifies `X-Auth-Request-Access-Token` (or
  `Authorization: Bearer`) with `jose`: RS256 only, `iss` == `KEYCLOAK_ISSUER`, `aud` contains
  `KEYCLOAK_AUDIENCE`, signature via the realm JWKS, 60s clock skew.
- Login state in the browser: `GET /oauth2/userinfo`.
- Logout: `/oauth2/sign_out`.

Required env on the server: `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE` (optional `KEYCLOAK_JWKS_URL`).

## Limitations vs. the production target

| Area | This test | Production target |
| --- | --- | --- |
| Data key | `userId` = Keycloak `sub` (UUID). New `userInfo` rows are created with this id. | Email (see [idm-to-cdi-migration.md](idm-to-cdi-migration.md)), with `cdiId` lookup and `unverifiedUsers` hard gate. |
| Existing users | Nobody matches existing IdM or email-keyed rows; everyone starts with an empty account (no ACLs, grades, comments history). | Phase 6 re-keys existing data to email. |
| `idmId` column | `persistUserInfoFromJwt` copies the `sub` into `idmId` (id has no `@`). Wrong semantically. | `idmId` stays the old IdM id; `cdiId` is set at bind. |
| Names / email | Names from `given_name`/`family_name`. Email is not stored, not verified, no `/collect-email` flow. | Names supplied by the user; mail-verified `@fau.de`. |
| `NEXT_PUBLIC_CDI_AUTH` | Must stay off. The `cdi` / `unverifiedUsers` code paths are untested. | On at the switch. |
| Fake users | Do not work (fake-login sets the legacy cookie, which nothing reads). | Fake-login must work with a `fakeId` token (or a Keycloak replacement). |
| Email + password users | Do not work (login form, signup, reset password). | Unaffected by re-key; need a Keycloak local-account or kept path. |
| LMP / learner model | Broken. LMP no longer gets the old `access_token` cookie. `lmp-redirect`, `gpt-redirect`, `get-cards-with-smileys` and `spec` `getUserInfo()` return defaults or fail. LMP must accept the Keycloak token (`aud` `learner-model`). | LMP verifies Keycloak tokens. |
| Authorisation by `azp` | Not done. Any valid token for the audience is treated as a learner. Service-account tokens (doc 5.5) are not distinguished. | Authorise by `azp` / role. |
| Public routes and users | Public routes (`/api-public/*`) cannot see the user (no header). Mixed routes (`get-comments`, ...) always return the anonymous payload. | Decide per route: move behind the gate, or read the proxy session. |
| Cross-domain auth | `NEXT_PUBLIC_NON_FAU_DOMAIN`/`FAU_DOMAIN` flow is dead. The env vars must be unset on staging. | Re-evaluate. |
| `is_logged_in` cookie | Now a client-side cookie set by `IsLoggedInProvider` after `/oauth2/userinfo` succeeds, only to keep legacy `isLoggedInViaCookie()` checks working. First visit after login triggers one page reload. | Replace `isLoggedInViaCookie()` callers with the context. |
| Logout | Only clears the oauth2-proxy session. The keycloak SSO session survives, so the next sign-in is silent. | Redirect through keycloak end-session. |
| Unauthenticated 401 handling | `commentRequest` and `lmpRequest` call `logoutAndGetToLoginPage` on 401, which now goes `/oauth2/sign_out` then `/login`. Not tuned. | Clean 401 handling. |
| Routes without an in-handler auth check | 22 routes (see `api-public-split.md`) are protected only by the proxy. | Add in-handler checks. |
| Keys | JWKS is fetched lazily and cached by `jose`. No pinning, no explicit refresh policy. | Same, review. |

## How to verify

1. `curl -i https://courses-staging.kwarc.info/api/get-user-information` returns 401.
2. Sign in: `/oauth2/start` -> keycloak -> `/oauth2/callback` -> back; cookie `_oauth2_alea` set.
3. `/oauth2/userinfo` returns 200; `/api/get-user-information` returns `userId` equal to the token `sub`.
4. Get the raw token with the `/oauth2/auth` curl in the keycloak doc (5.4). Send it as
   `Authorization: Bearer` after changing `aud`, `iss` or the signature; the API must reject it.

## Infra still to be done (not in this repo)

- Keycloak: add redirect URI `https://courses-staging.kwarc.info/oauth2/callback` and post-logout URI to
  the oauth2-proxy client; check the `app-alea` audience mapper.
- oauth2-proxy / traefik: host `courses-staging.kwarc.info` with `/oauth2/` routed to the proxy and
  `/api/` protected (`write_oauth_api`). Anonymous `/api/*` must return 401, not 302.
- Set the env vars above in the staging `.env.local`; run `update-and-build.sh`.
