#!/usr/bin/env bash
# Runs every service as a local process (no Docker) — used for development and by the test suite.
# Needs: Postgres on :5432, Redis cache on :6379, Redis bus on :6380, nginx installed.
set -euo pipefail
cd "$(dirname "$0")/.."
LOG=${LOG_DIR:-/tmp/skillpass-logs}; mkdir -p "$LOG" edge/data
export INTERNAL_TOKEN=${INTERNAL_TOKEN:-dev-internal-token} JWT_SECRET=${JWT_SECRET:-dev-only-secret-change-me}
export STAGE_SLA_SECONDS=${STAGE_SLA_SECONDS:-172800}

start() { # name, command...
  local name=$1; shift
  if [ -f "$LOG/$name.pid" ] && kill -0 "$(cat "$LOG/$name.pid")" 2>/dev/null; then echo "  $name already running"; return; fi
  ( setsid "$@" >>"$LOG/$name.log" 2>&1 & echo $! >"$LOG/$name.pid" )
  echo "  started $name (log: $LOG/$name.log)"
}
stop() { [ -f "$LOG/$1.pid" ] && kill -- -"$(cat "$LOG/$1.pid")" 2>/dev/null || true; rm -f "$LOG/$1.pid"; }  # kill the whole process group

case "${1:-up}" in
  up)
    start mocks           env SERVICE_NAME=mocks npx tsx mocks/src/main.ts
    start identity        env SERVICE_NAME=identity OTP_SEND_PER_IP=${OTP_SEND_PER_IP:-500} OTP_VERIFY_PER_IP=${OTP_VERIFY_PER_IP:-500} npx tsx services/identity/src/main.ts
    start batch-workflow  env SERVICE_NAME=batch-workflow npx tsx services/batch-workflow/src/main.ts
    start certificate     env SERVICE_NAME=certificate npx tsx services/certificate/src/main.ts
    start verify-api      env SERVICE_NAME=verify-api ROLE=api npx tsx services/verification/src/main.ts
    start verify-projector env SERVICE_NAME=verify-projector ROLE=projector npx tsx services/verification/src/main.ts
    start verify-webhooks env SERVICE_NAME=verify-webhooks ROLE=webhooks WEBHOOK_MAX_BACKOFF_SECONDS=${WEBHOOK_MAX_BACKOFF_SECONDS:-5} npx tsx services/verification/src/main.ts
    start edge-publisher  env SERVICE_NAME=edge-publisher npx tsx services/edge-publisher/src/main.ts
    start notification    env SERVICE_NAME=notification WA_RECEIPT_TIMEOUT_SECONDS=${WA_RECEIPT_TIMEOUT_SECONDS:-6} npx tsx services/notification/src/main.ts
    export NGINX_MIME=/etc/nginx/mime.types NGINX_LOG_DIR=$LOG EDGE_PORT=8080 EDGE_STATIC=$PWD/edge/static EDGE_DATA=$PWD/edge/data EDGE_APP=$PWD/web/dist \
      NGINX_RESOLVER=127.0.0.1 BATCH_UPSTREAM=127.0.0.1:4001 CERT_UPSTREAM=127.0.0.1:4002 VERIFY_UPSTREAM=127.0.0.1:4003 NOTIFY_UPSTREAM=127.0.0.1:4004 MOCKS_UPSTREAM=127.0.0.1:4100 IDENTITY_UPSTREAM=127.0.0.1:4005
    [ -f web/dist/index.html ] || (cd web && npm install --silent && npm run build >/dev/null)
    envsubst '${NGINX_MIME} ${NGINX_LOG_DIR} ${EDGE_PORT} ${EDGE_STATIC} ${EDGE_DATA} ${EDGE_APP} ${NGINX_RESOLVER} ${BATCH_UPSTREAM} ${CERT_UPSTREAM} ${VERIFY_UPSTREAM} ${NOTIFY_UPSTREAM} ${MOCKS_UPSTREAM} ${IDENTITY_UPSTREAM}' < edge/nginx.conf.template > "$LOG/nginx.conf"
    if [ -f /tmp/nginx-skillpass.pid ] && kill -0 "$(cat /tmp/nginx-skillpass.pid)" 2>/dev/null; then nginx -c "$LOG/nginx.conf" -s reload; else nginx -c "$LOG/nginx.conf"; fi
    echo "  edge (nginx) on http://localhost:8080/verify"
    ;;
  down)
    for s in mocks identity batch-workflow certificate verify-api verify-projector verify-webhooks edge-publisher notification; do stop $s; done
    [ -f /tmp/nginx-skillpass.pid ] && nginx -c "$LOG/nginx.conf" -s quit 2>/dev/null || true
    ;;
  stop) stop "$2" ;;
  start) "$0" up >/dev/null ;;
esac
