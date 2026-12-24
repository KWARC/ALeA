# Shared by the scripts in this folder. Not run on its own.
set -euo pipefail
umask 077 # backup files hold personal data

[ "$(id -u)" = 0 ] || { echo "Run with sudo, on the database server." >&2; exit 1; }

BACKUP_ROOT=${BACKUP_ROOT:-/var/backups/alea}
DATADIR=${DATADIR:-/var/lib/mysql}
DATADIR=${DATADIR%/}
# Other names (staging): sudo COMMENTS_DB=comments_staging GRADING_DB=grading_staging ./check.sh
COMMENTS_DB=${COMMENTS_DB:-comments}
GRADING_DB=${GRADING_DB:-grading}

sql() {
  mariadb -N "$@"
}

show_server() {
  echo "Server: $(sql -e "SELECT CONCAT(@@hostname, ', MariaDB ', @@version, ', data in ', @@datadir)")"
}

# Without this a wrong name would make the writer check and the comparison pass on nothing.
require_databases() {
  local db
  for db in "$COMMENTS_DB" "$GRADING_DB"; do
    if [ "$(sql -e "SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name='$db'")" != 1 ]; then
      echo "There is no database '$db' here. Set the names: sudo COMMENTS_DB=... GRADING_DB=... $0" >&2
      exit 1
    fi
  done
}

# Connections of others that are using the ALeA databases.
writer_count() {
  sql -e "SELECT COUNT(*) FROM information_schema.processlist
          WHERE db IN ('$COMMENTS_DB','$GRADING_DB') AND id <> CONNECTION_ID()"
}

require_no_writers() {
  local count
  count=$(writer_count)
  if [ "$count" != 0 ]; then
    echo "$count connection(s) still use the databases. Stop ALeA and other writers first." >&2
    exit 1
  fi
}

# One line per table: name and checksum of its contents.
fingerprint() {
  sql -e "SELECT CONCAT('\`', table_schema, '\`.\`', table_name, '\`') FROM information_schema.tables
          WHERE table_schema IN ('$COMMENTS_DB','$GRADING_DB') AND table_type='BASE TABLE'
          ORDER BY table_schema, table_name" |
    while read -r t; do
      sql -e "CHECKSUM TABLE $t" </dev/null
    done
}

# Takes the backup folder from the first argument and verifies its files.
use_backup() {
  BACKUP_DIR=${1:?usage: $0 <backup folder>}
  BACKUP_DIR=$(cd "$BACKUP_DIR" && pwd)
  echo "Checking the backup files"
  (cd "$BACKUP_DIR" && sha256sum --quiet -c SHA256SUMS)
}
