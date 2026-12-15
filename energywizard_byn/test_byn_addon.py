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
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    with patch.object(shadow, "record") as log:
        assert driver.set_room_temp(21)
        log.assert_called_once_with("Värmepump (HA, kurva)", "number.heat_offset_s1_47011=1")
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

    assert client.post("/api/shadow", json={"active": "false", "confirm_f730": True}).status_code == 403
    import byn_control as bc
    with patch.object(bc, "set_shadow") as switch:
        assert client.post("/api/shadow", json={"active": False, "confirm_f730": True}).status_code == 200
        switch.assert_called_once_with(False)
        assert client.post("/api/shadow", json={"active": True}).status_code == 200
        switch.assert_called_with(True)
        switch.side_effect = bc.Blocked("F730")
        assert client.post("/api/shadow", json={"active": False, "confirm_f730": True}).status_code == 409


@pytest.fixture
def pump(tmp_path, options, monkeypatch):
    import byn_control as bc
    cfg = tmp_path / "house.yaml"
    configure(options, cfg, tmp_path / "meter.json")
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    monkeypatch.setenv("HOUSE_CONFIG_PATH", str(cfg))
    monkeypatch.setenv("BYN_SESSION", "test1")
    monkeypatch.setattr(bc, "FILE", tmp_path / "control.json")
    monkeypatch.setattr(homeassistant, "_BASE", "http://supervisor/core/api")
    data = house_config.load_house_config(cfg)
    driver = house_config.build_heat_pump_driver(data)
    with patch.object(shadow, "record") as log, patch("requests.Session.send") as send:
        yield bc, data, driver, log, send


@pytest.mark.parametrize("chosen,offset", [(17,-5),(20,-1),(20.5,0),(21,1),(21.5,2),(22,3),(25,5)])
def test_original_driver_identical_in_shadow_and_live(pump, chosen, offset):
    import requests
    bc, data, driver, log, send = pump
    assert bc.set_room_temp(driver, chosen, data, bc.status())
    send.assert_not_called()
    log.assert_called_once_with("Värmepump (HA, kurva)", f"{bc.OFFSET}={offset}")
    bc.set_shadow(False)
    send.assert_not_called()
    def submit(request, **kwargs):
        response = requests.Response()
        response.status_code = 200
        if request.method == "GET":
            assert request.url.endswith("/states/" + bc.OFFSET)
            response._content = b'{"state":"-9"}'
        else:
            assert bc.permits(request)
            assert json.loads(request.body) == {"entity_id": bc.OFFSET, "value": str(offset)}
            response._content = b"[]"
        return response
    send.side_effect = submit
    assert bc.set_room_temp(driver, chosen, data, bc.status())
    assert send.call_count == 2
    assert not bc.permits(send.call_args.args[0])
    assert shadow.active()
    bc.set_shadow(True)
    assert bc.set_room_temp(driver, chosen, data, bc.status())
    assert send.call_count == 2
    assert log.call_count == 2


def test_switch_invalidates_old_plan_and_restart_resets(pump, monkeypatch):
    bc, data, driver, log, send = pump
    bc.set_shadow(False)
    before = bc.status()
    bc.set_shadow(True)
    assert not bc.set_room_temp(driver, 22, data, before)
    bc.set_shadow(False)
    assert not bc.set_room_temp(driver, 22, data, before)
    monkeypatch.setenv("BYN_SESSION", "test2")
    assert not bc.status()["live"]
    send.assert_not_called()


def test_only_f730_permitted_even_inside_driver(pump):
    import requests
    bc, data, driver, log, send = pump
    bc.set_shadow(False)
    def attempt(_):
        def command(entity=bc.OFFSET, value="3", url=bc.COMMAND):
            return requests.Request("POST", url, json={"entity_id": entity, "value": value}).prepare()
        assert bc.permits(command())
        assert not bc.permits(command(entity="number.heat_curve_s1_47007"))
        assert not bc.permits(command(value="nan"))
        assert not bc.permits(command(url=bc.COMMAND + "/other"))
        bc.set_shadow(True)
        assert not bc.permits(command())
        return False
    with patch.object(driver, "set_room_temp", side_effect=attempt):
        assert not bc.set_room_temp(driver, 22, data, bc.status())
    assert shadow.active()
    send.assert_not_called()


def test_existing_profile_upgrade_preserves_user_choices(tmp_path, options, monkeypatch):
    import byn_control as bc
    cfg, marker = tmp_path / "house.yaml", tmp_path / "inputs.json"
    configure(options, cfg, marker)
    data = yaml.safe_load(cfg.read_text(encoding="utf-8"))
    data["heat_pump"]["entities"].pop("curve_offset")
    data["pump_meter"] = ["sensor.my_meter"]
    cfg.write_text(yaml.safe_dump(data))
    configure(options, cfg, marker)
    upgraded = yaml.safe_load(cfg.read_text(encoding="utf-8"))
    assert upgraded["heat_pump"]["entities"]["curve_offset"] == bc.OFFSET
    assert upgraded["pump_meter"] == ["sensor.my_meter"]
    data["heat_pump"]["entities"]["room_target"] = "number.other_target"
    cfg.write_text(yaml.safe_dump(data))
    configure(options, cfg, marker)
    assert yaml.safe_load(cfg.read_text(encoding="utf-8")) == data
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    monkeypatch.setenv("HOUSE_CONFIG_PATH", str(cfg))
    monkeypatch.setenv("BYN_SESSION", "test1")
    monkeypatch.setattr(bc, "FILE", tmp_path / "control.json")
    with pytest.raises(bc.Blocked):
        bc.set_shadow(False)
    assert not bc.status()["live"]


@pytest.fixture
def meter_page(tmp_path, options, monkeypatch):
    monkeypatch.chdir(HERE.parent / "webdashboard")
    monkeypatch.syspath_prepend(str(Path.cwd()))
    import app
    import byn_meters
    from fastapi.testclient import TestClient
    cfg, marker = tmp_path / "house.yaml", tmp_path / "inputs.json"
    configure(options, cfg, marker)
    monkeypatch.setattr(app, "HOUSE_CONFIG_FILE", str(cfg))
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    monkeypatch.setenv("HOUSE_CONFIG_WRITABLE", "1")
    monkeypatch.setenv("SUPERVISOR_TOKEN", "test")
    client = TestClient(app.app, client=("172.30.32.2", 1234))
    client.headers["x-ingress-path"] = "/ingress/test"
    def sample(entity, value, unit):
        return {"entity_id": entity, "state": value, "attributes": {"unit_of_measurement": unit}}
    states = [sample("sensor.varmepump_effekt", "0", "W"), sample("sensor.load", "0.12", "kW"),
              sample("sensor.grid", "-150", "W"), sample("sensor.byn_pump_el", "45", "W"),
              sample("sensor.smartbox_effekt", "45", "W"), sample("sensor.energy", "3", "kWh"),
              sample("sensor.phase", "80", "W"), sample("sensor.offline", "unavailable", "W")]
    with patch.object(byn_meters.requests, "get") as get:
        get.return_value.json.return_value = states
        yield client, cfg, marker


def test_meter_editor_reads_stores_and_reloads(meter_page, options):
    client, cfg, marker = meter_page
    api = "/api/byn/meters"
    original = yaml.safe_load(cfg.read_bytes())
    response = client.get(api)
    assert response.status_code == 200
    view = response.json()
    sensors = view.pop("sensors")
    assert set(sensors) == {"sensor.varmepump_effekt", "sensor.load", "sensor.grid", "sensor.phase", "sensor.offline"}
    assert sensors["sensor.offline"]["value"] is None
    assert sensors["sensor.varmepump_effekt"]["value"] == 0
    assert view["pump"] == ["sensor.varmepump_effekt"]
    assert client.post(api, json=view).json()["changed"] is False
    view["loads"] = [{"name": "Tvätt", "power": ["sensor.load", "sensor.phase"]}]
    view["main"] = "sensor.grid"
    assert client.post(api, json=view).json()["changed"] is True
    assert client.post(api, json=view).status_code == 409
    configure(options, cfg, marker)
    saved = yaml.safe_load(cfg.read_bytes())
    assert saved["heat_pump"] == original["heat_pump"]
    assert saved["pump_meter"] == original["pump_meter"]
    assert house_config.custom_loads(saved) == [{"name": "Tvätt", "entities": ["sensor.load", "sensor.phase"]}]
    assert house_config.power_meter_entities(saved) == {"power_w":"sensor.grid"}
    latest = client.get(api).json()
    latest.pop("sensors")
    assert latest["loads"] == view["loads"]
    latest.update(loads=[], main="", pump=["sensor.load"])
    assert client.post(api, json=latest).status_code == 200
    assert yaml.safe_load(cfg.read_bytes())["pump_meter"] == ["sensor.load"]
    assert "power_meter" not in yaml.safe_load(cfg.read_bytes())
    assert "static/byn_meters.js?v=" in client.get("/").text


@pytest.mark.parametrize("change", [
    {"main":"sensor.varmepump_effekt"}, {"pump":["sensor.energy"]},
    {"pump":["sensor.unknown"]}, {"pump":["sensor.byn_pump_el"]}, {"pump":["sensor.load","sensor.load"]},
    {"loads":[{"name":"Tvätt", "power":["sensor.varmepump_effekt"]}]},
    {"loads":[{"name":" ", "power":["sensor.phase"]}]},
    {"loads":[{"name":"Tvätt", "power":["sensor.phase"]},{"name":"tvätt", "power":["sensor.load"]}]},
    {"loads":[],"heat_pump":{"enabled":False}},
])
def test_bad_meter_changes_cannot_overwrite_house(meter_page, change):
    client, cfg, _ = meter_page
    before = cfg.read_bytes()
    view = client.get("/api/byn/meters").json()
    view.pop("sensors")
    view.update(change)
    assert client.post("/api/byn/meters", json=view).status_code == 400
    assert cfg.read_bytes() == before


def test_meter_editor_preserves_advanced_main_and_limits_writes(meter_page, monkeypatch):
    client, cfg, _ = meter_page
    data = yaml.safe_load(cfg.read_bytes())
    data["power_meter"] = {"driver":"import_export","entities":{"import_w":"sensor.grid","export_w":"sensor.sale"}}
    cfg.write_text(yaml.safe_dump(data))
    view = client.get("/api/byn/meters").json()
    view.pop("sensors")
    assert view["main"] is None
    view["loads"] = [{"name":"Tvätt","power":["sensor.load"]}]
    assert client.post("/api/byn/meters", json=view).status_code == 200
    assert yaml.safe_load(cfg.read_bytes())["power_meter"] == data["power_meter"]
    monkeypatch.setenv("HOUSE_CONFIG_WRITABLE", "0")
    assert client.post("/api/byn/meters", json=view).status_code == 409
    monkeypatch.delenv("EW_BYN_ADDON")
    assert client.get("/api/byn/meters").status_code == 403


def test_byn_only_allows_the_fixed_discovery_read():
    import requests
    import discovery
    from runtime_byn import discovery_read
    def allowed(template, service="webdashboard"):
        request = requests.Request("POST","http://supervisor/core/api/template",json={"template":template}).prepare()
        return discovery_read(service, request)
    assert allowed(discovery._TEMPLATE)
    chunk = discovery._TEMPLATE.replace("{% for s in states %}", "{% for s in (states | list)[150:300] %}")
    assert allowed(chunk)
    assert not allowed(discovery._TEMPLATE, "smartbox")
    assert not allowed(chunk + "unexpected")
    assert not allowed("{{ states }}")
