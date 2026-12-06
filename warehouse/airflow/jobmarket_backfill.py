"""Replay the warehouse's seven synthetic ingestion intervals with Airflow."""
import subprocess
from datetime import timedelta
from pathlib import Path

import pendulum
from airflow.sdk import dag, get_current_context, task
from airflow.timetables.interval import CronDataIntervalTimetable

START = pendulum.datetime(2026, 8, 3, tz="UTC")
SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"


@dag(
    dag_id="jobmarket_warehouse_backfill",
    schedule=CronDataIntervalTimetable("0 0 * * *", timezone="UTC"),
    start_date=START,
    end_date=START.add(days=6),
    catchup=True,
    max_active_runs=1,
    default_args={"retries": 1, "retry_delay": timedelta(seconds=5)},
)
def jobmarket_warehouse_backfill():
    @task(depends_on_past=True)
    def land_interval():
        logical_date = get_current_context()["logical_date"].in_timezone("UTC")
        batch = (logical_date.date() - START.date()).days + 1
        if logical_date != logical_date.start_of("day") or not 1 <= batch <= 7:
            raise ValueError(f"Expected a UTC midnight in the fixture range, got {logical_date}")
        subprocess.run(["bash", str(SCRIPTS / "land.sh"), str(batch)], check=True)

    @task(depends_on_past=True)
    def build_and_test():
        subprocess.run(
            ["bash", str(SCRIPTS / "dbt.sh"), "build", "--target", "dev", "--quiet"],
            check=True,
        )

    land_interval() >> build_and_test()


warehouse_backfill = jobmarket_warehouse_backfill()
