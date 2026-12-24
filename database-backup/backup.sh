#!/bin/bash
# Takes a mariadb-backup copy of the whole server and a dump of each ALeA database. Stop all writers first.
source "$(dirname "$0")/lib.sh"

show_server
require_databases
require_no_writers

BACKUP_DIR="$BACKUP_ROOT/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR/physical"
printf '%s\n' "$COMMENTS_DB" "$GRADING_DB" >"$BACKUP_DIR/databases"
fingerprint >"$BACKUP_DIR/fingerprint"

# Main backup: what restore.sh uses.
# One open file per table: the default limit of 1024 is too low for a server with many tables.
mariadb-backup --backup --open-files-limit=65535 --target-dir="$BACKUP_DIR/physical"
mariadb-backup --prepare --open-files-limit=65535 --target-dir="$BACKUP_DIR/physical"

# Fallback: what restore-from-dump.sh uses.
for db in "$COMMENTS_DB" "$GRADING_DB"; do
  echo "Dumping $db"
  mariadb-dump --single-transaction --quick --routines --triggers --events --hex-blob "$db" |
    gzip >"$BACKUP_DIR/$db.sql.gz"
done

(cd "$BACKUP_DIR" && find . -type f ! -name SHA256SUMS -exec sha256sum {} + >SHA256SUMS)
du -sh "$BACKUP_DIR"
echo "Backup folder: $BACKUP_DIR"
