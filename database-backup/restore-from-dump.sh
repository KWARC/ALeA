#!/bin/bash
# Fallback. Loads one database's dump into a NEW database; it never overwrites an existing one.
source "$(dirname "$0")/lib.sh"
use_backup "${1:-}"

db=${2:?usage: $0 <backup folder> comments|grading [new database name]}
target=${3:-${db}_from_dump}

sql -e "CREATE DATABASE \`$target\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
gunzip -c "$BACKUP_DIR/$db.sql.gz" | sql "$target"
echo "Loaded $db into the database $target."
