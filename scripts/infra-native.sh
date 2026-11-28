#!/usr/bin/env bash
# Local infra without Docker (Linux): Postgres 16 on :5432, Redis cache :6379, Redis bus :6380 (AOF).
set -e
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}; DATA=${DATA:-/var/lib/sp}
sudo mkdir -p $DATA && id postgres >/dev/null 2>&1 || sudo useradd -m postgres
sudo chown postgres $DATA
[ -d $DATA/pg ] || sudo -u postgres $PGBIN/initdb -D $DATA/pg -U postgres --auth=trust >/dev/null
sudo -u postgres $PGBIN/pg_ctl -D $DATA/pg status >/dev/null 2>&1 || sudo -u postgres $PGBIN/pg_ctl -D $DATA/pg -l $DATA/pg.log -o "-p 5432 -k /tmp -c max_connections=300" start >/dev/null
redis-cli -p 6379 ping >/dev/null 2>&1 || redis-server --port 6379 --daemonize yes --save "" --appendonly no >/dev/null
redis-cli -p 6380 ping >/dev/null 2>&1 || (sudo mkdir -p $DATA/bus && sudo chmod 777 $DATA/bus && redis-server --port 6380 --daemonize yes --appendonly yes --dir $DATA/bus >/dev/null)
echo "infra up: postgres :5432, redis cache :6379, redis bus :6380"
