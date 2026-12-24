# Keycloak migration: support runbook

For whoever answers `achugh@sophize.com` after the cutover. Background:
[idm-to-keycloak-migration.md](./idm-to-keycloak-migration.md). Cutover and rollback:
[idm-to-keycloak-switchover.md](./idm-to-keycloak-switchover.md).

All SQL below runs on the **comments** database.

## Find the problem

Run the check script (read only, exit code 1 if anything needs attention):

```sh
pnpm exec nx build nodejs-scripts
SCRIPT_NAME=checkKeycloakMigration node dist/packages/nodejs-scripts/main.js
```

Or look up one person:

```sql
SELECT userId, idmId, email, isVerified FROM userInfo WHERE LOWER(TRIM(email)) = '<email>';
SELECT * FROM userMigration WHERE oldId = '<userId from above>' OR keycloakId = '<userId from above>';
```

In `userMigration`, `oldId` is the old account and `keycloakId` is the person's Keycloak id (token `sub`).

## Pairing conflict (`status = 'conflict'`, `lastError` does not start with `set-alias`)

Nothing has been moved. The person is blocked. Confirm who they are, fix the data, then delete the row. Their next
request pairs again.

| `lastError` | Meaning | Before deleting the row |
| --- | --- | --- |
| `unverified_idm_account` | The old IdM account's email was never verified. | Confirm that the account is theirs, then set `isVerified = 1` on it. |
| `account_type_mismatch` | A FAU login met a password account, or a non-FAU login met an IdM account. | Find out which account is really theirs. A password account never has an `@fau.de` email. |
| `already_paired` | The old account is already linked to another Keycloak login. | Find out which login is the right one. Do not merge accounts by hand without checking both. |

```sql
DELETE FROM userMigration
 WHERE keycloakId = '<sub>' AND status = 'conflict' AND lastError NOT LIKE 'set-alias%';
```

There is one row per old account. If a second person is blocked on the same account, they are only in the server log
(`keycloak migration conflict not recorded`).

## Refused alias (`status = 'conflict'`, `lastError` starts with `set-alias`)

LMP refused the alias. **The person's ALeA data has already moved** to the Keycloak id.

**Do not delete this row.** The person would look like a returning user and the alias would never be set.

Resolve it in LMP with the LMP team, then send the row back one step. The next request retries the alias only.

```sql
UPDATE userMigration SET status = 'grading_rekeyed', lastError = NULL, updatedAt = NOW()
 WHERE keycloakId = '<sub>' AND status = 'conflict' AND lastError LIKE 'set-alias%';
```

## Stuck (`started`, `comments_rekeyed` or `grading_rekeyed`)

A step failed. `lastError` names it. The person stays blocked, and each new request from them retries (at most once
every 30 seconds). Fix the cause (for example LMP or the grading database being down). No database change is needed.

## "Your email is not accepted" (`EMAIL_MUST_BE_FAU`, `EMAIL_MUST_NOT_BE_FAU`, `EMAIL_UNVERIFIED`)

This is the [email policy](./idm-to-keycloak-migration.md#email-policy). No database change. The person corrects the
email in Keycloak, then **signs out and signs in again**.

## "My account is empty"

Usually their Keycloak email differs from the one ALeA had stored, so nothing was paired. **There is no procedure for
this yet.** Do not edit or delete rows by hand without deciding what happens to data already saved under the new id.
