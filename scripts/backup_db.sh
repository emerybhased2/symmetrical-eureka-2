#!/usr/bin/env bash
# Consistent online backup of the account DB (SQLite VACUUM INTO), keeps the newest $KEEP copies.
set -euo pipefail
DB="${DB_PATH:-./data/accounts.sqlite}"; OUT="${BACKUP_DIR:-./data/backups}"; KEEP="${KEEP:-14}"
mkdir -p "$OUT"; F="$OUT/accounts-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
bun -e "import {Database} from 'bun:sqlite'; new Database(process.argv[1]).exec(\"VACUUM INTO '\" + process.argv[2] + \"'\")" "$DB" "$F"
ls -1t "$OUT"/accounts-*.sqlite | tail -n +$((KEEP+1)) | xargs -r rm --
echo "backup: $F"
