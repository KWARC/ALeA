#!/bin/bash
# Shows whether this server is ready for a backup and restore. Changes nothing.
source "$(dirname "$0")/lib.sh"

show_server
mariadb-backup --version
echo "Databases:"
sql -e "SHOW DATABASES"
echo "Other connections using comments or grading: $(writer_count)"
echo "Size of the data directory, then free space (you need at least twice the size):"
du -sh "$DATADIR"
mkdir -p "$BACKUP_ROOT"
df -h "$DATADIR" "$BACKUP_ROOT"
if mountpoint -q "$DATADIR"; then
  echo "WARNING: $DATADIR is its own disk. restore.sh cannot move it."
fi
