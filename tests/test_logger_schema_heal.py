"""Saknad kolumn i sensor_log (migreringen vid start föll, t.ex. på låskonkurrens): log_status kör om migreringen
i stället för att fallera varje minut med UndefinedColumn. Ingen riktig databas, felet simuleras."""
from unittest.mock import patch

import psycopg

import logger


def _log():
    logger.log_status(
        price=1.0, indoor=20, water=40, target_room=21, water_mode=0,
        forward=30, retur=25, calc_forward=30, outdoor=5,
        avg_l1=0, avg_l2=0, avg_l3=0, avg_tot=0,
        consumed_kwh=0, total_kwh=0,
        cloud_cover=0, wind_speed=0, net_power=0, wind_dir=0,
        solar_forecast_w=0, pump={},
    )


def test_undefined_column_reruns_migration_once_per_window(monkeypatch, capsys):
    err = psycopg.errors.UndefinedColumn('column "hgw_running" of relation "sensor_log" does not exist')
    calls = []
    monkeypatch.setattr(logger, "_schema_retry_at", 0.0)
    monkeypatch.setattr(logger, "init_log_db", lambda: calls.append(1))
    with patch("logger.get_db", side_effect=err):
        _log()
        out = capsys.readouterr().out
        assert calls == [1] and "⚠️" in out and "❌" not in out
        _log()                                           # inom 10 min: inget nytt försök, riktigt fel
        out = capsys.readouterr().out
        assert calls == [1] and "❌" in out


def test_init_log_db_lock_contention_is_warning(monkeypatch, capsys):
    with patch("logger.get_db", side_effect=psycopg.errors.LockNotAvailable("lock timeout")):
        logger.init_log_db()
    out = capsys.readouterr().out
    assert "⚠️ sensor_log" in out and "Kunde inte initiera sensor_log" not in out
