"""Tests for the packaged app. Run in a checkout with the runtime patch applied."""
from pathlib import Path
import json
import sys
from unittest.mock import patch

import pytest
import yaml

HERE = Path(__file__).parent.resolve()
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "smartbox"))
from byn_profile import configure
from runtime_byn import allowed_http, network_policy
import energy_balance
import homeassistant
import house_config
import nordpool
import shadow
import telemetry


@pytest.fixture
def options():
    return yaml.safe_load((HERE / "config.yaml").read_text(encoding="utf-8"))["options"]


def test_defaults_and_restarts(tmp_path, options):
    cfg, marker = tmp_path / "house.yaml", tmp_path / "inputs.json"
    assert configure(options, cfg, marker) == "sensor.f730_prisstyrning"
    data = house_config.load_house_config(cfg)
    assert data["pump_meter"] == ["sensor.varmepump_effekt"]
    data["pump_meter"] = ["sensor.my_meter"]
    data["manual"] = 25
    cfg.write_text(yaml.safe_dump(data))
    options["extra_meters"] = [{"name": "Tvätt", "entity": "sensor.tvatt"}]
    configure(options, cfg, marker)
    updated = house_config.load_house_config(cfg)
    assert updated["manual"] == 25
    assert updated["pump_meter"] == ["sensor.my_meter"]
    assert house_config.custom_loads(updated) == [{"name": "Tvätt", "entities": ["sensor.tvatt"]}]
    before = cfg.read_bytes()
    configure(options, cfg, marker)
    assert cfg.read_bytes() == before


def test_f730_profile(tmp_path, options, monkeypatch):
    cfg = tmp_path / "house.yaml"
    configure(options, cfg, tmp_path / "inputs.json")
    data = house_config.load_house_config(cfg)
    def sample(value, unit):
        return {"state": str(value), "attributes": {"unit_of_measurement": unit}}
    states = {"sensor.varmepump_effekt": sample(0.82, "kW"),
              "sensor.compressor_frequency_actual_43136": sample(31, "Hz"),
              "sensor.bt2_supply_temp_s1_40008": sample(35, "°C")}
    monkeypatch.setattr(homeassistant, "_states_cache", states)
    driver = house_config.build_heat_pump_driver(data)
    reading = driver.read_sensors()
    assert reading["compressor_running"] is True
    assert reading["compressor_frequency_hz"] == 31
    assert reading["forward_temp"] == 35
    assert driver.set_room_temp(21) is False
    ids = energy_balance.pump_meter_ids(data)
    assert energy_balance.pump_reading(reading, None, ids, states) == (820, "elmätare")
    states.pop("sensor.varmepump_effekt")
    assert energy_balance.pump_reading(reading, lambda _: 2500, ids, states) == (2500, "uppskattad")


@pytest.mark.parametrize("entity", ["sensor.byn_pump_el", "number.x", "sensor.smartbox_effekt_varmepump",
                                    "sensor.varmepump_effekt", "sensor.x\nother: y"])
def test_reject_duplicate_and_invalid(tmp_path, options, entity):
    options["extra_meters"] = [{"name": "Test", "entity": entity}]
    with pytest.raises(ValueError):
        configure(options, tmp_path / "house.yaml", tmp_path / "inputs.json")
    assert not (tmp_path / "house.yaml").exists()


def test_prices():
    rows = [{"start": "2026-01-05T05:30:00Z", "slut": "2026-01-05T05:45:00Z", "pris": -0.02},
            {"start": "2026-01-05T06:00:00Z", "slut": "2026-01-05T06:15:00Z", "pris": 1.37},
            {"start": "2026-01-05T06:15:00Z", "pris": 0.3}]
    parsed = nordpool.parse_price_attributes({"prisintervall": rows})
    assert [price for _, _, price in parsed] == [-0.02, 1.37]
    assert all((end-start).total_seconds() == 900 for start, end, _ in parsed)


def test_published_sensor_namespace(monkeypatch):
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    monkeypatch.setattr(homeassistant, "_BASE", "http://supervisor/core/api")
    with shadow.bypass():
        assert shadow.active()
    with patch.object(homeassistant.requests, "post") as send:
        homeassistant.publish_states({"sensor.smartbox_pump_el": (0, {"källa": "elmätare"}),
                                      "sensor.energywizard_kort": ("ok", {})})
        assert [c.args[0].split("/")[-1] for c in send.call_args_list] == ["sensor.byn_pump_el", "sensor.byn_kort"]
        assert send.call_args_list[0].kwargs["json"]["state"] == 0


def test_local_runtime(monkeypatch):
    monkeypatch.setenv("EW_LOCAL_ONLY", "1")
    with patch.object(telemetry.requests, "post") as send:
        telemetry.send_driver_snapshot({})
        telemetry.report_error({}, "test", "test")
        with pytest.raises(RuntimeError):
            telemetry.send_support_bundle("test")
        send.assert_not_called()
    with patch.object(nordpool, "fetch_ha_nordpool_and_save", return_value=False), \
         patch.object(nordpool, "fetch_api_and_save") as remote:
        assert not nordpool._fetch_and_save(None)
        remote.assert_not_called()
    assert allowed_http("GET", "http://supervisor/core/api/states")
    assert allowed_http("POST", "http://supervisor/core/api/states/sensor.byn_pump_el")
    assert not allowed_http("POST", "http://supervisor/core/api/services/number/set_value")
    assert not allowed_http("POST", "http://supervisor/core/api/states/sensor.smartbox_pump_el")
    assert not allowed_http("GET", "https://example.org/")
    network_policy("socket.getaddrinfo", ("supervisor", 80))
    network_policy("socket.connect", (None, ("172.30.32.2", 80)))
    network_policy("socket.connect", (None, ("127.0.0.1", 5432)))
    with pytest.raises(PermissionError):
        network_policy("socket.getaddrinfo", ("example.org", 443))
    with pytest.raises(PermissionError):
        network_policy("socket.connect", (None, ("203.0.113.1", 80)))


def test_dashboard(monkeypatch):
    monkeypatch.chdir(HERE.parent / "webdashboard")
    monkeypatch.syspath_prepend(str(Path.cwd()))
    import app
    assert app._pump_block({"avg_w_tot": 0, "pump_power_source": "elmätare"})["pump_el_w"] == 0
    assert app._pump_block({"avg_w_tot": 0, "pump_power_source": "okänd"})["pump_el_w"] is None
    data = yaml.safe_load(app._build_house_config_yaml({
        "pump_meter": ["sensor.hp", "sensor.hp", "sensor.byn_pump_el"],
        "loads": [{"power": "sensor.hp"}, {"name": "Tvätt", "power": "sensor.wash"}]}))
    assert data["pump_meter"] == ["sensor.hp"]
    assert [v["power"] for v in data["loads"]] == ["sensor.wash"]
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    monkeypatch.setenv("EW_LOCAL_ONLY", "1")
    monkeypatch.setenv("SUPERVISOR_TOKEN", "test")
    from fastapi.testclient import TestClient
    client = TestClient(app.app, client=("172.30.32.2", 1234))
    assert client.get("/").status_code == 403
    client.headers["x-ingress-path"] = "/ingress/test"
    assert client.get("/").status_code == 200
    assert client.get("/api/planner/status").json()["local_only"]
    assert client.post("/api/planner/register", json={}).status_code == 403
    assert client.post("/api/shadow", json={"active": False}).status_code == 403
