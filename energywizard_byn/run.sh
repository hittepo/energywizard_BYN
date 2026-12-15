#!/bin/bash
set -euo pipefail
: "${SUPERVISOR_TOKEN:?Starta BYN som en app i Home Assistant}"
mkdir -p /config /data /run/postgresql
chown postgres:postgres /run/postgresql
export PGDATA=/config/pgdata
NORDPOOL_HA_ENTITY="$(python /byn/byn_profile.py)"
export NORDPOOL_HA_ENTITY
# Ingress provides identity. No external ports, login credentials or shared sessions.
DASHBOARD_PASSWORD="$(python -c 'import secrets; print(secrets.token_hex(32))')"
BYN_SESSION="$(python -c 'import secrets; print(secrets.token_hex(32))')"
export DASHBOARD_PASSWORD BYN_SESSION
export POSTGRES_PASSWORD=smartbox
pgbin=(/usr/lib/postgresql/*/bin)
pg() { local cmd="$1"; shift; env -u SUPERVISOR_TOKEN -u DASHBOARD_PASSWORD runuser -u postgres -- "${pgbin[0]}/$cmd" "$@"; }
if [ ! -s "$PGDATA/PG_VERSION" ]; then
    install -d -m 700 -o postgres -g postgres "$PGDATA"
    pg initdb -D "$PGDATA" -E UTF8 --auth-local=trust --auth-host=scram-sha-256
fi
pg pg_ctl -D "$PGDATA" -o "-c listen_addresses=127.0.0.1" -l /tmp/byn-postgres.log -w start
stop() {
    trap - EXIT INT TERM
    for pid in "${children[@]}"; do kill "$pid" 2>/dev/null || true; done
    pg pg_ctl -D "$PGDATA" -m fast -w stop || true
}
children=()
trap stop EXIT
trap 'exit 0' INT TERM
pg psql -v ON_ERROR_STOP=1 -d postgres <<'SQL'
SELECT 'CREATE ROLE smartbox LOGIN PASSWORD ''smartbox''' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='smartbox')\gexec
SELECT 'CREATE DATABASE smartbox OWNER smartbox' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='smartbox')\gexec
SQL
echo "EnergyWizard BYN · NIBE F730 · lokal planering i skuggläge"
for service in webdashboard ewapp; do
    python /byn/runtime_byn.py "$service" &
    children+=("$!")
done
# config_watch stops the engine cleanly when the entity picker saves a new file.
while true; do
    python /byn/runtime_byn.py smartbox &
    engine="$!"
    children[2]="$engine"
    status=0
    wait -n -p stopped || status=$?
    if [[ "$stopped" != "$engine" || "$status" != 0 ]]; then
        echo "En BYN-process har avslutats. Kontrollera loggen."
        exit 1
    fi
    sleep 2
done
