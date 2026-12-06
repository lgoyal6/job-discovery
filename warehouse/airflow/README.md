# Airflow warehouse backfill

The DAG maps seven UTC daily intervals to the existing synthetic warehouse batches.
It lands each batch with the existing idempotent inserts, then runs and tests
the existing dbt models. Runs are serialized. Tasks wait for the previous
interval to help preserve ingestion order. The repository's operational
delivery workflow uses a separate scheduler and database.

Use Python 3.11 and Docker. Install Airflow and dbt in separate environments.

```bash
uv venv --python 3.11 /tmp/jobmarket-airflow-venv
uv pip install --python /tmp/jobmarket-airflow-venv/bin/python \
  apache-airflow==3.1.8 \
  --constraint https://raw.githubusercontent.com/apache/airflow/constraints-3.1.8/constraints-3.11.txt
uv venv --python 3.11 warehouse/.venv
uv pip install --python warehouse/.venv/bin/python -r warehouse/requirements.txt
AIRFLOW_BIN=/tmp/jobmarket-airflow-venv/bin/airflow bash warehouse/airflow/verify.sh
```

The verification uses Airflow's local DAG runner and a disposable PostgreSQL
container. It runs six intervals, then forces the model build to fail after
landing the seventh interval, which contains late corrections. It reruns that
interval twice, checks that landing counts are stable, and compares the
incremental models with a clean rebuild. Set `VERIFY_LOG_DIR` to keep the run logs.
