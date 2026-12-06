#!/usr/bin/env bash
# Exercise the actual DAG in a disposable Airflow home and warehouse.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AIRFLOW="$(command -v "${AIRFLOW_BIN:-airflow}")"
STATE="$(mktemp -d)"
export AIRFLOW_HOME="$STATE/airflow"
export AIRFLOW__CORE__DAGS_FOLDER="$ROOT/airflow"
export AIRFLOW__CORE__LOAD_EXAMPLES=False
export AIRFLOW__DATABASE__SQL_ALCHEMY_CONN="sqlite:///$AIRFLOW_HOME/airflow.db"
export WH_CONTAINER="jobmarket-airflow-${STATE##*.}"
export WH_HOST=127.0.0.1 WH_PORT=0 WH_DB=jobmarket_wh WH_USER=warehouse WH_PASSWORD=warehouse
export DBT_BIN="${DBT_BIN:-$ROOT/.venv/bin/dbt}"
export DBT_LOG_PATH="$STATE/dbt-logs" DBT_TARGET_PATH="$STATE/dbt-target"

cleanup() {
  docker rm -f "$WH_CONTAINER" >/dev/null 2>&1 || true
  if [ -n "${VERIFY_LOG_DIR:-}" ]; then
    mkdir -p "$VERIFY_LOG_DIR"
    cp "$STATE"/*.log "$VERIFY_LOG_DIR/" 2>/dev/null || true
  fi
  rm -rf "$STATE"
}
trap cleanup EXIT

bash "$ROOT/scripts/up.sh"
WH_PORT="$(docker port "$WH_CONTAINER" 5432/tcp)"
export WH_PORT="${WH_PORT##*:}"
bash "$ROOT/scripts/bootstrap.sh"
"$AIRFLOW" db migrate >"$STATE/migrate.log" 2>&1 || { cat "$STATE/migrate.log"; exit 1; }

run_interval() {
  "$AIRFLOW" dags test jobmarket_warehouse_backfill "2026-08-$1T00:00:00+00:00" \
    --dagfile-path "$ROOT/airflow/jobmarket_backfill.py"
}
assert_counts() {
  docker exec "$WH_CONTAINER" psql -v ON_ERROR_STOP=1 -tA -U "$WH_USER" -d "$WH_DB" -c "
    SELECT
      (SELECT count(*) FROM raw.source_observations),
      (SELECT count(*) FROM raw.application_status_events),
      (SELECT count(*) FROM raw.source_observations WHERE corrects_observation_id <> '');"
}
for day in 03 04 05 06 07 08; do
  run_interval "$day" >"$STATE/$day.log" 2>&1 || { tail -80 "$STATE/$day.log"; exit 1; }
  echo "Completed UTC interval August $day."
done
before="$(assert_counts)"
if DBT_BIN="$(command -v false)" run_interval 09 >"$STATE/09-failed.log" 2>&1; then
  echo "Expected model build failure after landing August 09" >&2
  exit 1
fi
after_failure="$(assert_counts)"
test "$after_failure" != "$before"
grep -q 'CalledProcessError' "$STATE/09-failed.log"
for attempt in recovery repeated; do
  run_interval 09 >"$STATE/09-$attempt.log" 2>&1 || { tail -80 "$STATE/09-$attempt.log"; exit 1; }
  test "$(assert_counts)" = "$after_failure"
done
echo "Interrupted interval recovered and replayed with unchanged counts: $after_failure."
bash "$ROOT/scripts/full_rebuild.sh"
bash "$ROOT/scripts/parity_check.sh"
