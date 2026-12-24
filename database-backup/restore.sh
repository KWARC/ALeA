#!/bin/bash
# Replaces the data of the WHOLE MariaDB server with a backup. Stops and starts MariaDB.
# The current data directory is renamed, not deleted. Safe to run again if it fails part way.
source "$(dirname "$0")/lib.sh"
use_backup "${1:-}"
# The database names are those the backup was taken with.
{ read -r COMMENTS_DB && read -r GRADING_DB; } <"$BACKUP_DIR/databases"

if mountpoint -q "$DATADIR"; then
  echo "$DATADIR is its own disk and cannot be moved. Nothing was changed." >&2
  exit 1
fi
if sql -e "SELECT 1" >/dev/null 2>&1; then
  show_server
  require_no_writers
  running=$(sql -e "SELECT @@datadir")
  [ "${running%/}" = "$DATADIR" ] || { echo "The data is in $running. Set DATADIR to it." >&2; exit 1; }
else
  echo "MariaDB on $(hostname) is not running."
fi

echo "This replaces ALL databases on $(hostname) with $BACKUP_DIR."
read -rp "Type 'restore' to continue: " answer
[ "$answer" = restore ] || { echo "Nothing was changed."; exit 1; }

systemctl stop mariadb
if [ -d "$DATADIR" ]; then
  aside="$DATADIR.before-restore-$(date +%Y%m%d-%H%M%S)"
  mv "$DATADIR" "$aside"
  echo "Old data directory kept as $aside"
fi
mkdir "$DATADIR"
mariadb-backup --copy-back --target-dir="$BACKUP_DIR/physical" --datadir="$DATADIR"
chown -R mysql:mysql "$DATADIR"
chmod 755 "$DATADIR"
systemctl start mariadb

if diff "$BACKUP_DIR/fingerprint" <(fingerprint); then
  echo "MATCH: every table is as it was at the time of the backup."
else
  echo "DIFFERENT from the backup (see the lines above)." >&2
  exit 1
fi
