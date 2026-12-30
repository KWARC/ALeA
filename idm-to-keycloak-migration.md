# IdM / email ids → Keycloak id

**Status:** design proposal, rewritten Dec 2026. It replaces the earlier "IdM id → Cdi id → email" plan
(`idm-to-cdi-migration.md`, see git history). That plan assumed ALeA would mint its own ids, key data by email,
and re-key everything in one downtime. None of that holds any more. The runbook is
[idm-to-keycloak-switchover.md](./idm-to-keycloak-switchover.md). Product answers of 18 Dec 2026 are recorded in
[Decisions](#decisions-18-dec-2026). [Open questions](#open-questions): none at the moment. Progress and blockers: [Task list](#task-list).

In this document, **keycloak id** means the `sub` claim of the Keycloak access token. oauth2-proxy also
exposes it as `x-auth-request-user` and in `/oauth2/userinfo` as `user`. It is a stable UUID.

---

## What changed (confirmed by the product owner)

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **All** users move to Keycloak, not only IdM users. That includes email-password users. **Fake users cease to exist.**                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2   | The new person id is the **keycloak id**. There is no "Cdi id" and ALeA does not create ids of its own. `userInfo.cdiId`, `unverifiedUsers`, and `NEXT_PUBLIC_CDI_AUTH` go away.                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3   | LMP is **not re-keyed** during the switch. When ALeA has confirmed a person's old id and keycloak id, it calls the LMP API `set-alias`. That tells LMP about the mapping between the old id (**IdM id** for IdM users, **email** for email-password users) and the keycloak id. After that ALeA keeps calling LMP as usual, with a token that carries the new id. LMP decodes the token and handles the rest.                                                                                                                                                                     |
| 4   | ALeA re-keys its **own** data **live, per user, at first login**, but only for users whose token passes the [email policy](#email-policy). Order: ALeA re-keys first, then calls `set-alias`. ALeA is **blocked for that user** until both are done, and each user's status is kept in the database. See [below](#what-alea-does-with-its-own-data-decision-4).                                                                                                                                                                                                                   |
| 5   | Keycloak forces the user to provide an email, and to confirm it. The token carries it (`email`, `email_verified`). ALeA no longer collects or verifies email. ALeA is not involved until Keycloak is done.                                                                                                                                                                                                                                                                                                                                                                        |
| 6   | ALeA enforces a **two-way email policy**. A **FAU IdM user** is a token whose `eppn` claim is present **and ends with** `@fau.de` (`eppn` is not an email address). A FAU IdM user's email **must** end with `@fau.de`. **Every other user** (no `eppn`, or an `eppn` that does not end with `@fau.de`) is a non-FAU user, and their email **must not** end with `@fau.de`. A token that breaks the policy is **not accepted at all**: no account is created, nothing is paired or aliased, and the user is told to correct their email at a link provided by the Keycloak owner. |

---

## What the token gives ALeA

From the token anatomy in `keycloak-docs/keycloak-docs.tex` (appendix 1) and the verified staging test:

| Claim | Use in ALeA |
| --- | --- |
| `sub` | **The user id** (`userInfo.userId`). Stable and unique. Any account type. |
| `email`, `email_verified` | Pairing with old accounts, mail to the user, display. Require `email_verified === true` (defence in depth, Keycloak already enforces it). Not unique across time: a user can change it in Keycloak. |
| `given_name`, `family_name`, `name` | Names for new `userInfo` rows (see [problem 8](#problems-and-risks)). Today only `sub`, the two names and `name` are read (`claimsToUserInfo`). |
| `eppn` | Present only for SSO (FAU IdM) logins. Present **and** ending in `@fau.de` means FAU IdM user, which selects the side of the [email policy](#email-policy) that applies. Hash-like, pseudonymous (`4d55…@fau.de` in the example). **Not** the old IdM id. |
| `preferred_username` | Same as the email for SSO users. Not used. |
| `aud`, `iss`, `azp` | Verified in `getJwtUserInfo`. `aud` is per environment (`app-alea-staging` on staging). |

There is **no way to derive the old IdM id from the token.** The only join between the old world and the
new one is the **email**.

---

## Identity model

- `userInfo.userId` = keycloak id, for every user after migration. New users get it from the start.
- `userInfo.idmId` stays as history (it is the LMP alias source). Do not use it for new lookups.
- `userInfo.email` becomes a **cache of the token email**, refreshed on login. It stays `UNIQUE`, which also
prevents two old rows sharing an email.
- `userInfo.cdiId`, table `unverifiedUsers`, `saltedPassword`, `verificationToken` and the password-reset
columns become unused. The old bcrypt password hashes are **never used again** after the cutover. Remove the
columns **after** all users have migrated, not before.
- Whether a user is a "campus" (FAU IdM) user is **derived from the token** (`eppn` present and ending in `@fau.de`). It is not stored.
`isCampusAccount`, the `authProvider` field and `isFauId(userId)` need to be reworked, because `userId` is
now a UUID.

---

## Flows

All of this runs inside one server-side function, called from `getUserInfo` the first time a `sub` is seen
(see [Where it runs](#where-it-runs)).

1. **Returning user** (`userInfo` row with `userId = sub` exists): nothing to do. Refresh `email`, and names if
policy says so.
2. **First login, old account exists:** find an old row whose **verified** email equals the token email (see
[Pairing rule](#pairing-rule)). If found, this is a **confirmed pair** `(oldId, sub)`. Run the
[migration steps](#migration-steps-decided-option-1).
3. **First login, no old account:** insert `userInfo(userId = sub, email, first/last name from the token)`.
4. **Email policy fails** (a FAU IdM user without an `@fau.de` email, or any other user with an `@fau.de`
email): do **nothing**: no row, no pairing, no re-key, no alias. Answer with a specific error and the
correction link. See [Email policy](#email-policy).

### Pairing rule

A pair is confirmed only if **all** of these hold (implemented in `decidePairing`, `packages/utils`):

1. The token passes the [email policy](#email-policy). Checked again here, besides the middleware and token verification.
2. A `userInfo` row has `email = token email` and is not already paired or being migrated for another `sub`.
3. The account types match:
   - **Password account** (non-FAU only, never `@fau.de`): pairs with a non-FAU user, **even if its email was
   never verified** (Keycloak has verified it now).
   - **IdM account:** pairs with a FAU IdM user, and only if `isVerified = 1`. An unverified address may have been
   typed by someone else.

Anything else that holds the email is a **conflict**: the user is **blocked** and told to contact support. No merge,
no empty account.

Old id for the re-key is `userInfo.userId`. For the alias call it is `idmId` for IdM rows and `userId` for password
rows. Fake users do not exist any more.

---

## What ALeA does with its own data (decision 4)

Once a pair is confirmed, what happens to the rows keyed by the old id?

| Option | What | Pros | Cons |
| --- | --- | --- | --- |
| **1. Live re-key at first login** (**chosen**) | Per user, inside the login: rewrite every person-id column (old → `sub`) in the comments DB and the grading DB, then call `set-alias`. | One key space for ever. No alias lookups in queries. The code already exists: `idmUserIdRewrite.ts` has the column list (29 columns, `ACLMembership`, the `courseMetadata.instructors` JSON, `grading.userId`). Small work per person. | Two databases, no distributed transaction, so it needs idempotent steps and a state record. Concurrent first requests need a lock. In-memory ACL cache must be refreshed. `userInfo.userId` is a primary key referenced by FKs with `NoAction`, so child rows move first or constraints must be handled. The scan of `courseMetadata.instructors` JSON per migration. |
| **2. Alias only, legacy id stays the data key** | Keep `userInfo.userId` = old id. Add a `keycloakId` column. `getUserId` returns the old id for paired users, `sub` for new ones. Call `set-alias`. | No data rewrite. Cannot corrupt anything. Trivially reversible. | Mixed key space for ever (8-char IdM ids, emails, UUIDs). `isFauId`-style code stays. Contradicts decision 2 ("the id is the sub"). Every new feature must remember which id to use. |
| **3. Alias now, batch re-key later** | Option 2 at the cutover. Run Option 1's rewrite as a batch in a maintenance window once most users have logged in. | Lowest risk at the cutover. Ends with one key space. | Two code paths and a mixed state for weeks. Users who never log in again stay on the old key. Still needs the batch to be written and tested. |
| **4. Eager batch before the cutover** | Re-key everyone in one downtime, like the old plan. | One moment, one state. | **Not possible**: the `sub` does not exist until a person has logged in. Only works if the Keycloak owner pre-creates (imports) every user, with email, before the cutover. |

**Decision (18 Dec 2026): Option 1**, live re-key at first login, **only for users whose email passes the policy**.
Option 3 stays the fallback if the dry run on a production snapshot shows problems. Reasons: the rewrite code
and column list already exist and were reviewed for the old plan; each user's rewrite is small and
independent; and a single key space is what decision 2 asks for.

### Migration steps (decided: option 1)

**Order: ALeA re-keys first, then `set-alias`. ALeA is blocked for that user until both have finished.**
Make every step idempotent and keep the progress of every user in a new table
`userMigration(oldId PK, keycloakId UNIQUE, status, attempts, lastError, startedAt, updatedAt)`.

| Status | Meaning |
| --- | --- |
| `started` | Pairing confirmed, nothing rewritten yet. |
| `comments_rekeyed` | The comments DB transaction committed. The grading DB is not rewritten yet. |
| `grading_rekeyed` | The grading DB is rewritten too. `set-alias` is not confirmed yet (it is idempotent, so a repeat call is harmless). |
| `done` | `set-alias` succeeded and the ACL cache is refreshed. The user is unblocked. |
| `conflict` | The pairing rule failed at step 2, or LMP refused `set-alias`. Not retried; see below. |
| `reversed` | Rolled back by `reverseKeycloakMigration.ts`. |

How support clears a `conflict` (the two kinds differ): [support runbook](./keycloak-support-runbook.md).

1. Take a per-user lock (MySQL `GET_LOCK('migrate:<sub>')` or a unique row).
2. Re-check the pairing rule inside the lock. On failure write `conflict` and stop. Otherwise insert or load the
`userMigration` row (`started`).
3. **ALeA:** rewrite the comments DB in one transaction (child columns first, `userInfo.userId` last), then the
grading DB. Set `comments_rekeyed` after the first and `grading_rekeyed` after the second.
4. **LMP:** call `set-alias(oldId → sub)`. On success set `done`.
5. Refresh the in-memory ACL membership for this user (recompute the affected ACLs).
6. Release the lock.

**Blocking.** (decided 24 Dec) Requests that arrive while a person is being migrated **wait** for the migration and
then run normally. If it does not succeed, the person stays blocked: the server treats them as signed out, so
nothing of theirs is read or written. `get-user-information` (and most other routes) answer **503**
`ACCOUNT_MIGRATION_PENDING`, or **403** `ACCOUNT_BLOCKED` for a conflict; a few routes answer a plain 403. The
frontend shows a matching screen. A later request resumes from the saved status.

This is done in the token check (`getJwtUserInfo`, via `keycloak-gate.ts`) and relies on **one** server process.

**LMP must have** `set-alias` **at the cutover**: without it, every existing user stays blocked. For local and staging
tests only, `KEYCLOAK_SKIP_SET_ALIAS=1` skips the call (ignored in production). A person migrated that way counts as
`done` and is never linked in LMP, so do not use it on a database whose data must be kept.

**Failure check script (written).** `packages/nodejs-scripts/src/checkKeycloakMigration.ts`, run any time. It reports: counts per status; every row not `done` with its
`lastError`, `attempts` and age; all `conflict` rows with the reason; and old rows (`idmId` set, `userId` still
equal to `idmId`) that have **not** yet migrated, so you can tell stragglers from failures. It only reads.

The `userMigration` rows are also the reverse map for a rollback: `reverseKeycloakMigration.ts` (dry run by default)
re-keys them back. The re-key itself (`packages/utils/src/lib/user-rekey.ts`) is direction-agnostic and shared by the server and the
rollback script. The table is added by migration
`20261218120000_add_user_migration`. See the [rollback](./idm-to-keycloak-switchover.md#rollback) and the
[branch strategy](./idm-to-keycloak-switchover.md#branch-strategy).

### Where it runs

`getUserInfo` (called by ~77 route handlers) already does one `userInfo` lookup per request. Put the
"first time we see this `sub`" logic there, so a first request that is not `get-user-information` (the client
fires many in parallel) still provisions the user. An in-process cache of known `sub`s avoids repeating the
lookup.

---

## Email policy

A **FAU IdM user** has an `eppn` claim that is present **and ends with** `@fau.de`. Everyone else (no `eppn`, or
an `eppn` that does not end with `@fau.de`) is a **non-FAU user**.

| User | Email must | If violated |
| --- | --- | --- |
| FAU IdM user | end with `@fau.de` (`isFauDeEmail`) | error `EMAIL_MUST_BE_FAU` |
| Non-FAU user | **not** end with `@fau.de` | error `EMAIL_MUST_NOT_BE_FAU` |

Plus the generic checks: `email` non-empty and `email_verified === true`. Otherwise `EMAIL_UNVERIFIED`.

**Behaviour on violation:**

- **Block the whole account, not just the pairing.** If a violating user were allowed to continue, ALeA would
create an empty `userInfo(userId = sub)` row for them. Once they fix the email, that row and the old row
would both exist for one `sub`, which is a merge case the design deliberately avoids. So nothing is created
until the policy passes.
- Every API call that needs a user answers **403** with a body like
`{ "code": "EMAIL_MUST_BE_FAU", "message": "...", "correctionUrl": "<link>" }`.
`get-user-information` returns the same, so the frontend can replace the page with a clear message and the
link. (This takes over the job of the old `EmailCollectGuard` and `/collect-email`.)
- **Enforce centrally** on every request, from token claims only (no database access): the middleware answers
`/api/` calls with the 403, and token verification (`getJwtUserInfo`) treats a violating user as nobody. A user cannot bypass it by changing the email in Keycloak after migration.
- **The correction link** is **one link for both error codes**: the Keycloak account page,
<https://keycloak.kwarc.info/realms/kwarc-alea/account/>. It is hard-coded (`EMAIL_CORRECTION_URL`), since staging and
production share the realm.
- **Message to the user:** after correcting the email at the link, ALeA tells the user to **sign out and sign in
again**. (The token keeps the old email until it is refreshed, and Keycloak may require re-verification.)

**Side effects worth knowing:**

- A local Keycloak account that uses someone's `@fau.de` mailbox cannot pair with that person's old IdM row.
The owner has to sign in through FAU SSO. That closes a takeover route (mailbox verification alone would
otherwise be enough).
- A federated account whose `eppn` does **not** end in `@fau.de` is a non-FAU user. It is blocked if its email
ends in `@fau.de`.
- FAU IdM users with a non-`@fau.de` email in Keycloak (for example a private address) are blocked until they
change it. Before the switch the app already forced IdM users to a `@fau.de` address, so this should be rare.
- Email-password users who registered with an `@fau.de` address (the flow before `2024-03-21` allowed it) cannot
be local accounts any more. The production audit found one such row and it was corrected, so there are none
now ([problem 14](#problems-and-risks)). The login page therefore no longer warns about `@fau.de` addresses.

---

## What becomes obsolete

Remove after the cutover, in this order. Do not delete before all affected users have migrated.

- **Schema:** `userInfo.cdiId`, table `unverifiedUsers` (migrations `20260921170000…`, `20260921180000…`,
`20260922163000…`), later `saltedPassword`, `verificationToken`, `passwordReset*`.
- **API routes:** `login`, `logout`, `signup`, `reset-password`, `send-forgot-email`,
`send-verification-email`, `verify-email`, `fake-login/[fakeIdSuffix]` (fake accounts cease to exist),
`cross-domain-auth/*`,
`idm-set-email`, `update-user-info-from-token`.
- **Frontend:** `/collect-email` (`collect-email.tsx`), `EmailCollectGuard`, the login and signup pages,
`EditProfileDialog` email editing for IdM users.
- **Code and flags:** `NEXT_PUBLIC_CDI_AUTH` and `isCdiAuthEnabled()`, the `cdi` and `fake` branches in
`getUserInfo` / `findUserInfoRowForLms`, `persistUserInfoFromJwt`, `isFauId`, `isFakeXxxId`.
- **Scripts (`packages/nodejs-scripts/src`):** `rewriteIdmUsersFromMapping.ts`,
`summarizeIdmRewriteReport.ts`, `checkIdmEmailMappingCoverage.ts`. The column list for the live re-key is
now in `packages/utils/src/lib/user-rekey.ts`.
- **Data:** existing `fake_*` rows are not migrated. They can be deleted after the cutover (a small script in the
style of `wipeAnonAccounts`). The fake issuer used for **local development only** (`/oauth2/*` fake) is a
developer tool and stays.
- **Docs:** the sections of `email-as-userid-migration.md` about Phase 6 (the old rewrite).

---

## Problems and risks

1. **Grants for people who have never logged in are impossible.** **Decided:** a person has no access until
they have logged in and their keycloak id exists. Wherever an IdM id was used before (ACL membership,
instructor lists, grading, ...), the keycloak id (`sub`) is needed. Consequences:
   - Existing grants on old ids are re-keyed with everything else at that person's first login.
   - A new grant can only be given to someone who already has a `userInfo` row. An admin finds the person by
   name or email and the UI stores the `sub`. For someone who has never logged in, the admin has to ask them
   to log in once first.
   - A person who has a grant on an old id but never logs in simply has no access. That is intended.
2. **Admin and grading UIs show ids.** Many screens show or accept `userId`. A UUID is unreadable. They need
name and email via a `userInfo` join, and search by email.
3. **Two databases, no atomicity.** The comments DB and the grading DB cannot be updated in one transaction.
Hence the idempotent steps and `userMigration`.
4. **Concurrency.** The browser fires several API calls in parallel on first load. Without a per-user lock they
race into the migration. Also, the ACL membership cache is in memory and per process (a multi-process
deployment would each need to refresh).
5. **Email uniqueness at Keycloak.** One person must not hold two Keycloak accounts with the same email
(for example one SSO and one local). Two `sub`s for one email would break the pairing rule. The Keycloak
owner has confirmed that duplicate emails are disallowed ([Q8](#decisions-18-dec-2026)).
6. **People whose Keycloak email differs from the stored one** do not pair. They would see an empty account.
**Decided: support only** (no self-service claim flow). The support email address is
`achugh@sophize.com` ([Q15](#decisions-18-dec-2026)).
7. **Lost accounts are no longer a cliff.** Old rows stay in the database under the old id. They can be paired
later (for example after CSV fill adds an email). So the fill script and the email-collect page remain
useful **until the cutover deployment**, which turns IdM login off and Keycloak login on in one step. After that,
no new emails can be collected from IdM users.
8. **Names.** Keycloak tokens carry names (the old plan assumed none). Keycloak puts the names in the token (confirmed, Q8). Open point: source of truth when the
token name and the stored name differ. Proposal: names come from
the token for **new** rows; existing rows keep their stored names unless empty.
9. **LMP and the Keycloak token.** LMP needs `Authorization: Bearer <token>` with audience `learner-model`.
`lmp-redirect` and `get-cards-with-smileys` pass on the user's token; `syncQuizResultsToLmp` has no user and
signs in as a Keycloak service account (C10).
10. **Public routes cannot see the user.** The `/api-public/` routes are outside the proxy gate and get no
token. That includes the "mixed" routes (`get-comments`, `get-course-info-metadata`, …) and anything
that talks to LMP on behalf of the user. See [api-public-split.md](./api-public-split.md).
**Fixed for the four routes that use our own database (C16):** each also answers at `/api/public/…`, which is
behind the gate, so a logged-in browser calls that address and anonymous visitors keep `/api-public/…`
(`publicRouteRequest` in `spec/src/lib/public-route.ts`). The LMP routes do the same (C10).
11. **Email-password users.** **Decided:** the existing bcrypt hashes are never used again. These users get a
Keycloak local account (self-registration with the same, verified email, or a password reset in Keycloak),
and are then paired by that email like everyone else. Keycloak must therefore allow self-registration and
password reset ([Q8](#decisions-18-dec-2026)). Tell these users in advance.
12. **Rollback.** Switching the branch back is not enough once people are re-keyed. Use the backup (first hour) or
`reverseKeycloakMigration.ts` ([runbook](./idm-to-keycloak-switchover.md#rollback)). Accounts created after the cutover cannot be reversed. Take a
full database backup of both databases before the cutover.
13. **Out of reach as before:** Matomo, interview files and anything outside the comments DB and the grading
DB keep the old ids.
14. **Existing data that breaks the email policy.** Check production **before the cutover** and decide what to
tell those people (the numbers decide whether a mail campaign is needed):
    ```sql
    -- email-password accounts with an @fau.de address (must now use FAU SSO)
    SELECT COUNT(*) FROM userInfo
     WHERE saltedPassword IS NOT NULL AND TRIM(saltedPassword) <> ''
       AND ( LOWER(TRIM(COALESCE(email, ''))) LIKE '%@fau.de'
          OR LOWER(TRIM(userId))             LIKE '%@fau.de' );
    -- real IdM accounts whose stored email is NOT @fau.de (should be 0 by the old rule)
    SELECT COUNT(*) FROM userInfo
     WHERE idmId IS NOT NULL AND idmId NOT LIKE 'fake\_%' AND email IS NOT NULL
       AND LOWER(email) NOT LIKE '%@fau.de';
    ```

    The first query reads **both** `email` and `userId`: signup before `2024-03-21` stored the address only in
    `userId`, so `email` is `NULL` on those rows, and `update-user-profile` could put an arbitrary address in
    `email` later. "Has a password" is `saltedPassword` non-empty, which is `hasPassword` in `decidePairing`.
    Fake users are not audited because they cease to exist.

    **Result (30 Dec 2026):** the first query found **one** row, `melika.moniri.m@gmail.com` with an unverified
    `melika.monir@fau.de`. It was corrected in place — `UPDATE userInfo SET email = userId WHERE userId =
    'melika.moniri.m@gmail.com' AND idmId IS NULL AND saltedPassword IS NOT NULL AND LOWER(TRIM(COALESCE(email,
    ''))) LIKE '%@fau.de'` — leaving `isVerified = 0`. That is fine for pairing: a password row pairs with a
    non-FAU user **even if never verified** ([pairing rule](#pairing-rule)). Left as it was, the row would have
    hit `account_type_mismatch` and become a `conflict` on that person's first SSO login. The re-run returns
    **0**, so no password account uses an `@fau.de` address any more, and the F4 dry run (24 Dec backup) was
    taken **before** this correction. The second query finds no accounts. Because of this result the login page
    no longer tells former password users that an `@fau.de` address must use the FAU login (C12).
15. **LMP down means users stay blocked.** Because a user is blocked until `set-alias` succeeds, an LMP
outage during the first days blocks every user who has not migrated yet. Check LMP availability before the
cutover, and watch `userMigration` for rows stuck in `comments_rekeyed` or `grading_rekeyed`.

---

## Decisions (18 Dec 2026)

| #   | Question                                  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Is a full downtime acceptable?            | **Yes**, if needed. The cutover deployment runs in a maintenance window (backup, release, smoke test, open). The per-user re-key itself still happens at each user's first login, because the `sub` does not exist before that.                                                                                                                                                                                                                                                                                                                   |
| Q2  | Which data option?                        | **Option 1**, live re-key at first login, for users with a valid email under the [email policy](#email-policy). A script reports re-key failures ([steps](#migration-steps-decided-option-1)).                                                                                                                                                                                                                                                                                                                                                    |
| Q4  | Order of re-key and alias?                | **ALeA re-keys first, then `set-alias`.** ALeA is blocked for that user during the whole process. The status per user is stored in the database (`userMigration`).                                                                                                                                                                                                                                                                                                                                                                            |
| Q5  | Self-service "claim my old account" flow? | **No. Support only.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Q6  | `eppn` present but not `@fau.de`?         | **Not a FAU IdM user.** Treated as a non-FAU account: the same rule as for accounts without `eppn` (email must not end in `@fau.de`).                                                                                                                                                                                                                                                                                                                                                                                                             |
| Q7  | Import bcrypt password users?             | **No. Password reset.** The old bcrypt hashes are never used after the migration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Q9  | Fake users?                               | **They cease to exist.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Q11 | Production audience?                      | **Not a question.** It is `app-alea` in production and `app-alea-staging` on staging, set through the `KEYCLOAK_AUDIENCE` env var. Nothing to decide.                                                                                                                                                                                                                                                                                                                                                                                             |
| Q12 | When does old IdM login stop?             | **In the same deployment** that starts Keycloak login. One shot, no overlap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Q13 | Email correction link?                    | **One link**: <https://keycloak.kwarc.info/realms/kwarc-alea/account/>, hard-coded as `EMAIL_CORRECTION_URL`.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Q14 | Token refresh after correction?           | **ALeA tells the user to sign out and sign in again.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Q3  | `set-alias` contract?                     | LMP calls it `set-mapping`, body `{ "oldId", "newId" }`, with a Bearer token of the Keycloak client `alea-backend`. It does not need to know whether the old id is an IdM id or an email. **Idempotent.** Conflicts return a **4xx error code**, which ALeA records as `conflict` and does not retry; 401, 403, 404, 405, 408 and 429 are retried, since they mean the call itself is wrong or must wait. LMP handles existing data under the new id **internally**. (This document keeps the name `set-alias`, as do the code's status records.) |
| Q8  | Keycloak realm guarantees?                | (a) Duplicate emails are **disallowed**. (b) The token **carries names**. (c) **Confirmed**: self-registration with email verification and password reset. (d) **No**, Keycloak cannot enforce the email policy. **ALeA's check is the only one.**                                                                                                                                                                                                                                                                                                |
| Q10 | Grants for people who never logged in?    | **They have no access until they log in** and their keycloak id exists. Wherever IdM ids were used, the keycloak id (uuid) is needed. See [problem 1](#problems-and-risks).                                                                                                                                                                                                                                                                                                                                                                       |
| Q15 | Support email address?                    | **achugh@sophize.com**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

---

## Open questions

None at the moment. Q3, Q8, Q10 and Q15 were answered on 18 Dec 2026 (see [Decisions](#decisions-18-dec-2026)).

---

## Task list

Status as of 24 Dec 2026. Each task has an ID (A1, B3, C2, ...). Refer to tasks by it. Legend: ✅ done, ⏳ in progress or written but untested, ⬜ to do (not started), ⛔ blocked (the
blocker is named in the row). "Owner" is who has to act.

### Key dates

| Date | Event |
| --- | --- |
| **29 Dec 2026** | Cutover (maintenance window, `keycloak` branch deployed) |
| **6 Jan 2027** | End of the rollback window. `keycloak` is merged into `main`. Cleanup release (schema drops) after that |

Code freeze for unrelated changes: until the merge on 6 Jan (start date to be confirmed).

### A. Decisions and documents

**Complete.**

| ID | Status | Task | Owner | Notes |
| --- | --- | --- | --- | --- |
| A1 | ✅ | Design: identity model, pairing rule, data option (live re-key), email policy | dev + product | This document |
| A2 | ✅ | All questions Q1 to Q15 answered | product | [Decisions](#decisions-18-dec-2026) |
| A3 | ✅ | Runbook with branch strategy and rollback | dev | [switchover](./idm-to-keycloak-switchover.md) |
| A4 | ✅ | Dates fixed: **cutover on 29 Dec 2026**, **no rollback after 6 Jan 2027** (merge `keycloak` into `main` then) | product | See [Key dates](#key-dates) |
| A5 | ✅ | Review of these documents | dev | Done |

### B. Already done in the code

A record of code written before section C. **Nothing here is a task of its own**; the last column says when each
piece is used.

| ID | Status | What exists | When it is used |
| --- | --- | --- | --- |
| B1 | ✅ | Verification of the Keycloak token (issuer, audience, JWKS). Env: `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `NEXT_PUBLIC_SITE_VERSION` | On every request, automatically |
| B2 | ✅ | Public routes split into `/api-public/*`. On `main` and `keycloak` | On every request, automatically |
| B3 | ✅ | Unused concept-position feature removed | Nothing to run |
| B4 | ✅ | `userMigration` table: migration `20261218120000_add_user_migration` | Applied to production (F9) |
| B5 | ✅ | Re-key of one person (`packages/utils/src/lib/user-rekey.ts`) | Automatically at a person's first login; also by the rollback script |
| B6 | ✅ | `checkKeycloakMigration.ts`: lists stuck and blocked users; only reads | By hand, daily after the cutover (G2) |
| B7 | ✅ | `reverseKeycloakMigration.ts`: rollback, dry run by default | By hand, **only** to roll back, until 6 Jan ([switchover](./idm-to-keycloak-switchover.md#rollback)) |

### C. ALeA code still to write (branch `keycloak`)

| ID | Status | Task | Depends on |
| --- | --- | --- | --- |
| C1 | ✅ | Switch `userId` to the token `sub` in `getUserInfo` / `getJwtUserInfo` and drop the `cdi`/`fake` branches. Done and reviewed (also removed `idm-set-email.ts` and `public/verify-email.ts`) | |
| C2 | ✅ | Email policy, checked centrally on every request from token claims: `EMAIL_UNVERIFIED`, `EMAIL_MUST_BE_FAU`, `EMAIL_MUST_NOT_BE_FAU`, 403 body with `correctionUrl`, no row created on violation. Enforced in `middleware.ts` (all `/api/`) and in token verification; blocked screen `EmailPolicyGuard`. Done and reviewed | |
| C3 | ✅ | Pairing at first login: find the old row by verified email (old row must be `isVerified`), apply the checks in the [pairing rule](#pairing-rule) Done and reviewed (decision only, not called until C4) | C2 |
| C4 | ✅ | Per-user lock (`GET_LOCK`) and `userMigration` state machine (`started`, `comments_rekeyed`, `grading_rekeyed`, `done`, `conflict`, `reversed`; a MySQL enum, `userMigration_status`) Done and reviewed (not called until C8) | Migration applied |
| C5 | ✅ | Call `userIdRekey.ts` logic from the server (move the shared helper out of `nodejs-scripts` into a package both can import) Done and reviewed (not called until C8). Re-key locking left as is (decided 24 Dec, see G6) | C4 |
| C6 | ✅ | Call LMP `set-mapping` as `alea-backend`: a conflict is not retried, other failures keep the status and retry. **Code only:** the path `lmp/set-mapping` is assumed, and it answered 404 on both LMP hosts on 30 Dec | E1 to verify |
| C7 | ✅ | Refresh the in-memory ACL membership cache for the user after `done` Done and reviewed (not called until C8). Relies on production running ONE process with the in-memory cache (confirmed 24 Dec) | |
| C8 | ✅ | Run the migration on the first request, make parallel requests wait, block with a clear message if it fails. Done and reviewed. `set-alias` fails until C6, and the userMigration table (F9) must exist, or users are blocked | C4 |
| C9 | ✅ | Provision new users (no old row): create `userInfo(userId = sub)` from the token (names from token). Done | C2 |
| C10 | ✅ | Send the Keycloak token to LMP as `Bearer`: the user's own token from `lmp-redirect` and `get-cards-with-smileys`, a service account's in `syncQuizResultsToLmp`. **Code only, not yet tried against LMP** | E2, E9 to verify |
| C11 | ✅ | Frontend: replace the page with the policy message and correction link, "sign out and sign in again" prompt, "being migrated" message. The policy screen is done with C2 and the "being migrated" / "needs support" screens with C8. | C2, E5 |
| C12 | ✅ | Frontend: login/logout use the Keycloak proxy endpoints. `/login` is one button plus a note for former password users (no `@fau.de` warning any more, see [problem 14](#problems-and-risks)). Removed the signup, reset-password, forgot-password and verify pages and the old password routes. Logout is unchanged (see E8). Done and reviewed | |
| C13 | ✅ | People are added by name or email (sys-admins: part of either; other managers: the exact email; never a typed id), member and excused lists show name and email, and the end-of-semester CSV has `name`, `email`, `fau_login` columns (`fau_login` only for accounts from before the cutover). Done and reviewed | |
| C14 | ✅ | Names: take them from the token for new rows, keep stored names unless empty ([problem 8](#problems-and-risks)). Done with C9 | |
| C16 | ✅ | Public routes that need the user (comment reads, course info). Fixed on `keycloak` only: on `main` the IdM cookie reaches `/api-public/` | See [problem 10](#problems-and-risks) |
| C17 | ✅ | Replace every "is this an IdM user" check that uses `idmId` or the id shape with the token's `eppn`; `isFauId` is deleted. In ALeA the email is now read-only (keycloak owns it) and FAU users' names are locked | C1 |

### D. Tests

| ID | Status | Task |
| --- | --- | --- |
| D1 | ✅ | Unit tests: email policy, pairing rule, state machine transitions and resume. Run `npx nx test utils`, and for the database tests (local DB only) `cd packages/alea-frontend && KEYCLOAK_DB_TEST=1 npx jest -c jest.config.ts specs/keycloak --runInBand`. Not through `nx`, which loads other database settings. CI runs no tests |
| D2 | ✅ | Concurrency test: many parallel first requests for one `sub` provision exactly once |
| D3 | ✅ | Failure injection: LMP unreachable after `grading_rekeyed`, crash between the comments DB and the grading DB |
| D4 | ⬜ | Staging test with a real paired user end to end ([steps](#staging-test-d4)). Needs a Keycloak test user whose email matches a staging `userInfo` row |
| D5 | ✅ | Rehearse rollback on a local DB: `KEYCLOAK_DB_TEST=1 npx jest -c packages/nodejs-scripts/jest.config.ts`. It refuses to run on a DB with migrations of its own. Also rehearsed on production data ([F4](#dry-run-results-f4)) |
| D6 | ✅ | Token verification with real signatures (`keycloak-token.spec.ts`): forged, expired, wrong issuer or audience and unsigned tokens are rejected. A token must carry an expiry |

#### Staging test (D4)

Until LMP's `set-mapping` is deployed (E1), set `KEYCLOAK_SKIP_SET_ALIAS=1` on staging.

1. Pick an existing staging user with comments, notes and a course role, and note their old id.
2. Log in as them through Keycloak. Expect their comments, notes and role, and `done` in `userMigration`.
3. Post a private comment and reload. It is still there, with edit and delete (C16).
4. "Edit Profile": the email is read-only, and a FAU user's names are too (C17).
5. Log in as a person with no old account. Expect a new, empty account and no `userMigration` row.
6. Log in with an email that breaks the policy. Expect the correction message and no new `userInfo` row.
7. Open the flash cards and your learner data; the server log must show no `LMP request failed`.
8. With `set-alias` ready: unset the switch, repeat 2 with another user, and check their learner data.

### E. Other teams

| ID | Status | Task | Owner | Blocker / note |
| --- | --- | --- | --- | --- |
| E1 | ⬜ | `set-mapping` on LMP (idempotent, 4xx on conflict) | LMP team | Body and authentication received. **Confirm the full path and that it is deployed** |
| E2 | ⬜ | LMP accepts Keycloak tokens (audience `learner-model`) and, during the rollback window, the old ones | LMP team | The Keycloak docs say LMP expects `learner-model`. Verify with a real call on staging, and that `NEXT_PUBLIC_LMP_URL` points to that LMP |
| E3 | ⬜ | Realm `kwarc-alea` in production: duplicate emails off, names required, self-registration and password reset on, email verification on | Keycloak owner | Promised ([Q8](#decisions-18-dec-2026)). Verify on the production realm |
| E4 | ⬜ | Production audience mapper (`app-alea`) and the `eppn` mapper | Keycloak owner | |
| E5 | ✅ | The **email correction link** | Keycloak owner | Received 30 Dec: <https://keycloak.kwarc.info/realms/kwarc-alea/account/>. Hard-coded as `EMAIL_CORRECTION_URL` |
| E6 | ⬜ | Traefik: `/api/` behind ForwardAuth for production, anonymous API calls answer 401, `X-Auth-Request-Access-Token` forwarded, public prefix `/api-public/` unprotected | Admin | Verified on staging only |
| E7 | ⬜ | Production env vars: `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE`, `NEXT_PUBLIC_SITE_VERSION`, `ALEA_BACKEND_CLIENT_SECRET` (never commit it) | dev + admin | `_env.production` has no `KEYCLOAK_*` lines yet |
| E8 | ⬜ | **Logout:** `/oauth2/sign_out` leaves the Keycloak session alive, so the next "Log in" is silent (risk on shared computers; nobody can switch accounts). Ask about ending it, for example oauth2-proxy's `backend-logout-url` (7.6 or newer, untested) | Keycloak owner + admin | Decide before the cutover |
| E9 | ✅ | Service account for calls without a learner (`set-mapping`, quiz sync): client `alea-backend`. Set `ALEA_BACKEND_CLIENT_SECRET` on the servers and where the sync runs | Keycloak owner | Received 30 Dec |

### F. Before the cutover

| ID | Status | Task | Owner |
| --- | --- | --- | --- |
| F1 | ✅ | Run the email audit queries ([problem 14](#problems-and-risks)) on production. The second finds no accounts; the first found one `@fau.de` password account, corrected on 30 Dec, and finds none now | dev |
| F4 | ✅ | Dry run on the 24 Dec production backup, on a local MariaDB 11.8 with `set-mapping` faked (30 Dec, [results](#dry-run-results-f4)) | dev |
| F6 | ✅ | Backup and restore [rehearsed](./database-backup/database-backup-and-restore.md) on staging (25 Dec): the `mariadb-backup` restore matched every ALeA table. A backup of production was also taken (549 MB, not restored) | admin |
| F8 | ⏳ | Push `keycloak` and start the code freeze. (`/api-public` is on both branches and `main` is merged into `keycloak`) | dev |
| F9 | ✅ | Apply migration `20261218120000_add_user_migration` to production (additive, safe for `main`) | dev |

Until the cutover, keep `/collect-email` and the CSV email fill running. They are the only source of verified emails.

#### Dry run results (F4)

- 2085 accounts. Predicted first sign-in, assuming the Keycloak email is the stored one: 1870 pair, 206 have no email and would start empty (203 of them IdM), 9 are conflicts (5 account type mismatch, 4 unverified IdM account).
- All 1870 migrated and then reversed without errors. Row counts matched per account in 32 columns. After the reversal only `userMigration` and the JSON spacing of 7 `courseMetadata.instructors` values differed from the start.
- Failures injected at four steps all resumed on retry. Recovery from `conflict` was not tested.
- Local timings, before the `grading` query used the index: one first sign-in about 0.5 s (max 3.8 s), 30 at once up to 12.7 s, rollback of all 1870 14 minutes.
- Most of that time was `WHERE TRIM(userId)=?` scanning `grading`. It is now `WHERE userId=?` (no id in the backup had surrounding whitespace). On generated data of the same size the step fell from 266 ms to 4 ms (median), 30 at once from 9.8 s to 0.3 s. The full dry run was not repeated after this change.
- Some rows are under ids that have no account and never move, for example 26,888 `grading` rows under 185 ids.

### G. Cutover and after

| ID | Status | Task |
| --- | --- | --- |
| G1 | ⬜ | Cutover in the maintenance window ([switchover](./idm-to-keycloak-switchover.md#cutover-maintenance-window)). First check that LMP is up ([problem 15](#problems-and-risks)) and take a fresh backup with `backup.sh` ([how](./database-backup/database-backup-and-restore.md)) |
| G2 | ⬜ | Run `checkKeycloakMigration.ts` daily at first, retry stuck users, work through `conflict` rows with support |
| G3 | ⬜ | At the rollback deadline: merge `keycloak` into `main` |
| G4 | ⬜ | Cleanup release, only after the permanent merge (G3): remove obsolete code, routes, scripts and schema ([What becomes obsolete](#what-becomes-obsolete)), such as `cdiId`, `unverifiedUsers` and the password columns. Schema drops are a separate release. Delete `fake_*` rows |
| G5 | ⬜ | Remove the `AUTH-DEBUG-LOG` lines and `auth-debug.ts` (they log email and IP addresses, also in production until then) |
| G6 | ⬜ | Instructors announce after the winter break (after 7 Jan 2027), several times: sign in at least 2 days before a quiz, or you cannot take it. A first sign-in re-keys that user's data before they can continue |
| G7 | ⬜ | The other screens that still show ids (announcements, peer review, cheatsheets, quiz feedback, job portal, own profile header) |

### Critical path

The cutover is blocked by: confirming LMP's `set-mapping` endpoint, the
Keycloak production realm settings, and the forward migration code (section C, the biggest piece of work).
Everything in sections C and D can start now.

---

## Out of scope

- Merging two old accounts of one person (collision means support).
- Recovery for people who never had a verified email and do not log in with a matching email.
- Rewriting Matomo or interview files.
- Authorisation by `azp` or role (see `keycloak-test-limitations.md`).

---

## Relation to other documents

- [idm-to-keycloak-switchover.md](./idm-to-keycloak-switchover.md): the runbook.
- [keycloak-support-runbook.md](./keycloak-support-runbook.md): what support does for blocked users.
- [email-as-userid-migration.md](./email-as-userid-migration.md): done and in production. It put verified emails on
`userInfo`, which is the pairing source here. Its "Phase 6" is superseded by this document.
- [keycloak-test-limitations.md](./keycloak-test-limitations.md): what the staging test covered.
- [api-public-split.md](./api-public-split.md): proxy prefixes and which routes see the user.
