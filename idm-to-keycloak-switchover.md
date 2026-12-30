# IdM to Keycloak switchover

**Status:** proposal, updated 18 Dec 2026 with the product decisions. Design and reasons:
[idm-to-keycloak-migration.md](./idm-to-keycloak-migration.md). There are no open questions at the moment.

## Overview

All users log in through Keycloak (behind oauth2-proxy and Traefik). The person id becomes the token's `sub`
(the keycloak id). There is **one cutover deployment**: it turns the old IdM login **off** and the Keycloak
login **on** in the same step, with no overlap. A **maintenance window (downtime)** is acceptable for it.

ALeA's data is **not** rewritten in the window. Each person is paired and re-keyed live, the first time they
log in after the cutover (ALeA first, then LMP `set-alias`). While that runs, ALeA is blocked for that user and
their status is stored in the database. The only join between an old account and a new login is the person's
**verified email**.

Fake accounts do not exist any more. Email-password users get a Keycloak local account and set a new password
there (their old bcrypt hashes are never used).

## What the token looks like

Access token (header `x-auth-request-access-token`, set by Traefik after oauth2-proxy):

```
{
  sub: string;             // the keycloak id: the new userId
  email: string;           // forced and confirmed by Keycloak
  email_verified: true;
  given_name, family_name, name: string;
  eppn?: string;           // FAU IdM (SSO) logins only; ends with @fau.de for FAU IdM users
  iss, aud, azp, exp, ...  // verified by ALeA. aud: app-alea (prod), app-alea-staging (staging)
}
```

The old `user_id` (IdM id), the `access_token` cookie and the LMS `getuserinfo` are not used any more.

## Who can use ALeA after the cutover

| Token | Result |
| --- | --- |
| FAU IdM user (`eppn` ending in `@fau.de`) with an `@fau.de` email | Allowed. Paired and re-keyed if an old account with that verified email exists. |
| Any other user with an email that does **not** end in `@fau.de` | Allowed. Same pairing rule. |
| FAU IdM user without an `@fau.de` email, or any other user **with** an `@fau.de` email | **Blocked.** No account is created and nothing is paired. The user is shown the correction link and told to sign out and in again afterwards. |
| Email missing or unverified | Blocked (`EMAIL_UNVERIFIED`). |

## Data loss

Much smaller than in the earlier plan. Old rows stay in the database under the old id. They are paired when the
person logs in with an account whose **verified** email equals the **verified** email on the old row. Not
paired: old rows with no verified email, and people whose Keycloak email differs from the stored one. Those
start with an empty account. **Support only** (no self-service claim).

## Preparation (before the cutover)

Keycloak and infrastructure (owner: Keycloak admin):
1. Realm `kwarc-alea` settings from [Q8](./idm-to-keycloak-migration.md#decisions-18-dec-2026): duplicate emails off,
   names required, self-registration and password reset enabled, email verification on.
2. Audience mapper per environment (`app-alea` in production). Set `KEYCLOAK_AUDIENCE` accordingly.
3. `eppn` mapper in the token.
4. Traefik: `/api/` behind ForwardAuth, `X-Auth-Request-Access-Token` in `authResponseHeaders`, anonymous API
   calls answer 401 (not 302).
5. The **email correction link**: <https://keycloak.kwarc.info/realms/kwarc-alea/account/>. It is hard-coded in the app.

LMP:
6. LMP accepts Keycloak tokens (audience `learner-model`) and offers `set-mapping` (`oldId`, `newId`; idempotent; 4xx on conflict), called as the Keycloak client `alea-backend`. Its contract is
   [Q3](./idm-to-keycloak-migration.md#decisions-18-dec-2026).

ALeA (this repo):
7. The release contains: pairing and live re-key, the `userMigration` table with per-user blocking, ACL refresh,
   the [email policy](./idm-to-keycloak-migration.md#email-policy) with the correction link, forwarding of the
   Keycloak token to LMP, the failure check script `checkKeycloakMigration.ts` and the rollback script `reverseKeycloakMigration.ts` (both exist).
8. **Dry run on a production snapshot** of both databases. Pair a sample of real users (IdM and email-password).
   Measure the time per re-key, compare row counts per table before and after, and test failure and resume at
   each `userMigration` status (including LMP unreachable after `grading_rekeyed`).
9. **Email policy audit.** Run the queries in
   [problem 14](./idm-to-keycloak-migration.md#problems-and-risks). Tell affected users in advance: email-password
   users with `@fau.de` addresses must use FAU SSO, and everyone who used a password must set a new one in Keycloak.
10. Keep `/collect-email` and the CSV email fill running until the cutover. They are the only source of verified
    emails for old rows.
11. Check LMP availability. An LMP outage blocks every user who has not migrated yet.
12. Full backup of the comments DB and the grading DB.
13. Support: publish the support email address `achugh@sophize.com`
    ([Q15](./idm-to-keycloak-migration.md#decisions-18-dec-2026)).

## Cutover (maintenance window)

1. Maintenance page on. Final backup of both databases.
2. Deploy the release. In this single step IdM login stops being accepted and Keycloak login starts.
3. Smoke test with a staff account: sign in through Keycloak, observe the pairing (or creation), check
   `userMigration` reaches `done`, check LMP shows the aliased learner model.
4. Maintenance page off.
5. From now on every user is paired and re-keyed at their first login. There is no data rewrite in the window.

## After the cutover

- Run `checkKeycloakMigration.ts` regularly (`SCRIPT_NAME=checkKeycloakMigration node dist/packages/nodejs-scripts/main.js`; exit code 1 if anything is stuck or in conflict) (daily at first). It lists rows not `done` with their error,
  attempts and age, all `conflict` rows with the reason, and old accounts that have not migrated yet.
- Retry stuck migrations (background job, or the next request of that user resumes automatically).
- Support list: `conflict` rows, and people who report an empty account. See the [support runbook](./keycloak-support-runbook.md).
- Watch for spikes of `EMAIL_MUST_BE_FAU` / `EMAIL_MUST_NOT_BE_FAU` (people stuck behind the policy).
- Keep the old rows and `idmId`. Later pairing keeps working indefinitely.

## Cleanup

When nearly everyone has migrated, remove what is listed in
[What becomes obsolete](./idm-to-keycloak-migration.md#what-becomes-obsolete): old login routes, `cdiId`,
`unverifiedUsers`, password columns, the email-collect page, fake-login, and the old scripts. Delete `fake_*` rows if
wanted. Do the schema drops last and as a separate release.

## Branch strategy

- `main` keeps the IdM login. The `keycloak` branch has the Keycloak login. Merge `main` into `keycloak`
  regularly. A code freeze for unrelated changes starts before the cutover, so the merge stays small
  (`keycloak` deletes login routes and flags that `main` may still edit).
- **Cutover = build and deploy `keycloak` instead of `main`**, plus the proxy and env switch below.
- **Schema rule:** both branches run against the same database, so until `keycloak` is merged into `main`
  every migration must be **additive** (new tables or columns, like `userMigration`). Drops (`cdiId`,
  `unverifiedUsers`, password columns) wait for the permanent merge and are a separate release.
- **Dates:** cutover on **29 Dec 2026**. Rollback is offered until **6 Jan 2027**, then `keycloak` is merged into
  `main` and there is no way back.

## Rollback

Switching the branch back is **not enough** once people have logged in, because their data was re-keyed from the old
id to the keycloak id. `main` would find nothing under the old id and create empty accounts.

**Phase 1: the first hour (or before most people have logged in).** Restore the pre-cutover backup of both
databases and switch back. Simple, but it loses everything written since the cutover.

**Phase 2: afterwards.** Run the reverse script, then switch back:
1. Maintenance page on, stop all ALeA processes (nobody may write during the run).
2. Run `reverseKeycloakMigration.ts` as a dry run, read the report, then apply:
   ```sh
   pnpm exec nx build nodejs-scripts
   SCRIPT_NAME=reverseKeycloakMigration node dist/packages/nodejs-scripts/main.js               # dry run
   SCRIPT_NAME=reverseKeycloakMigration REVERSE_APPLY=1 node dist/packages/nodejs-scripts/main.js
   ```
   It re-keys every `userMigration` row in status `started`, `comments_rekeyed`, `grading_rekeyed` or `done` from the keycloak id
   back to the old id (same columns as the forward re-key, `userIdRekey.ts`) and sets the status `reversed`.
   Idempotent, so it can be run again after a failure.
3. Handle the report: rows **skipped** (a `userInfo` exists under both ids), rows **failed**, and **accounts
   created after the cutover** (uuid ids with no `userMigration` row). They have no old id and are not
   reversible. Decide with support (they start fresh on `main`, or stay untouched).
4. Switch the **config**, not only the branch: Traefik and oauth2-proxy back to the IdM setup, env vars
   (`KEYCLOAK_*`, `NEXT_PUBLIC_*` flags). Deploy `main`. Restart all processes (the ACL membership cache is
   in memory).
5. LMP keeps its aliases. They are harmless, and LMP must still accept the old tokens while rollback is possible
   (confirm with the LMP team).
6. Maintenance page off.

**Not rolled back:** data created under new rules, for example a grant to a person who never had an old
id, and `conflict` rows (nothing was rewritten for them).

**After the deadline** (the merge to `main`) there is no rollback.

**Rehearse** the reverse script in the dry run on the production snapshot (step 8 of the preparation): migrate a
sample, reverse it, and compare row counts per table with the start.
