# Backup and restore of the ALeA databases (MariaDB)

For the rehearsal on staging, and for the production cutover.

| | Main: `mariadb-backup` | Fallback: dump |
| --- | --- | --- |
| Restores | The whole server, exactly | One database at a time, `FLOAT` values rounded at about the 7th digit |
| Use when | Rolling back the cutover | The main backup cannot be used, or you need to look up old rows |

One script takes both.

Restoring loses everything written after the backup. After the cutover, restore only in roughly the first
hour. Later, use the reverse script ([rollback](../idm-to-keycloak-switchover.md#rollback)).

## Before you start

- Run everything **on the database server**, with `sudo`. No database password is needed.
- The production server is `cortananew`. Rehearse on the staging server, which is a different one.
- The scripts assume MariaDB run by `systemd`, and the databases `comments` and `grading`. **Staging uses
  other names**, so there, put them in front of `check.sh` and `backup.sh`:
  `sudo COMMENTS_DB=comments_staging GRADING_DB=grading_staging ./check.sh`. A restore takes the names from
  the backup.
- Copy this folder to the server, then:

```bash
cd database-backup
sudo ./check.sh
```

`check.sh` must show the two ALeA databases, a working `mariadb-backup` (install the `mariadb-backup`
package in the same version as the server) and enough free space. A restore also rolls back any other
database on the server. If the data directory is not `/var/lib/mysql`, run the scripts with
`sudo DATADIR=/the/path ./restore.sh ...`.

## Back up

Turn the maintenance page on, and stop ALeA and any scripts or cron jobs that write to the databases.

```bash
sudo ./backup.sh
```

The last line shows the backup folder. Copy it to a second machine, and check the copy there with
`sha256sum -c SHA256SUMS`.

## Restore

With ALeA still stopped. It asks you to type `restore`, stops MariaDB, restores, starts it again and compares
every table with the backup. It must end with `MATCH`.

```bash
sudo ./restore.sh /var/backups/alea/<folder>
```

The old data directory is kept as `/var/lib/mysql.before-restore-<time>`. Delete it once ALeA works.

Restore with the same MariaDB version that took the backup.

## Fallback: restore from the dump

Loads one database into a new database (`comments_from_dump`), so nothing is overwritten:

```bash
sudo ./restore-from-dump.sh /var/backups/alea/<folder> comments
sudo ./restore-from-dump.sh /var/backups/alea/<folder> grading
```

To use it in place of the real database, stop ALeA, delete the real database and load the dump under its
name. **This deletes data**, so check the folder and the server first:

```bash
sudo mariadb -e "DROP DATABASE comments"
sudo ./restore-from-dump.sh /var/backups/alea/<folder> comments comments
```

## Rehearsal on staging

1. `sudo COMMENTS_DB=comments_staging GRADING_DB=grading_staging ./check.sh`
2. Stop ALeA, then run the same command with `./backup.sh`.
3. `sudo ./restore.sh <folder>`, which must say `MATCH`.
4. `sudo ./restore-from-dump.sh <folder> comments_staging`, then remove the copy:
   `sudo mariadb -e "DROP DATABASE comments_staging_from_dump"`.
5. Start ALeA, sign in, open a course with comments and a graded quiz.

Write down how long steps 2 and 3 took. That is the time to plan for in the maintenance window.
