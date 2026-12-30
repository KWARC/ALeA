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

**Accepted loss:** of 1850 old FAU accounts (24 Dec 2026), 183 have no email and 4 an unverified one. It is fine for
these to lose access: students were told repeatedly for over two months. The procedure below is for other cases,
such as a verified email that differs from the Keycloak one.

Usually their Keycloak email differs from the one ALeA had stored (or ALeA had none), so nothing was paired and they
got a new, empty account. Their old data is still there under the old id.

**1. Find both accounts.** The new one has a UUID as `userId` (this is `<sub>`), no `idmId`, and no row in
`userMigration`. Ask for their old FAU login name, which is the `userId` of the old account. If either account does
not look like that, stop.

```sql
SELECT userId, idmId, firstName, lastName, email FROM userInfo
 WHERE userId = '<old login>' OR LOWER(TRIM(email)) = '<keycloak email>';
SELECT * FROM userMigration WHERE oldId = '<old login>' OR keycloakId = '<sub>';
```

**2. Confirm that the old account is theirs.** This hands over all of its data.

**3. Remove duplicates.** These can exist only once per person. If `<sub>` has a row and the old account has one for
the same thing, delete the `<sub>` row (tell the person first):

```sql
SELECT * FROM studentProfile WHERE userId IN ('<sub>', '<old login>');
SELECT * FROM recruiterProfile WHERE userId IN ('<sub>', '<old login>');
SELECT * FROM StudyBuddyUsers WHERE userId IN ('<sub>', '<old login>');
SELECT * FROM StudyBuddyConnections WHERE senderId IN ('<sub>', '<old login>') OR receiverId IN ('<sub>', '<old login>');
```

**4. Move the email to the old account.** Run all of it in one session. The foreign key checks are off because a
profile saved under `<sub>` still points at the row being deleted; the migration brings that id back.

```sql
SET FOREIGN_KEY_CHECKS=0;
START TRANSACTION;
DELETE FROM userInfo WHERE userId = '<sub>' AND idmId IS NULL;
UPDATE userInfo SET email = '<keycloak email>', isVerified = 1 WHERE userId = '<old login>';
COMMIT;
SET FOREIGN_KEY_CHECKS=1;
```

**5. Restart the server immediately.** It remembers that this person was already checked.

**6. Ask them to reload, then check** that their `userMigration` row says `done`. If it is stuck, `lastError` says
why (`Duplicate entry` means step 3 was missed). If there is no row, repeat from step 1.

Not yet known: whether LMP refuses the alias when the person already has learner data under the new id. If it does,
see "Refused alias".
