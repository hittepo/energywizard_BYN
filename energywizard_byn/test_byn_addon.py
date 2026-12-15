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


TARGET = "number.my_offset"


def mapped_profile(cfg):
    data = yaml.safe_load(cfg.read_bytes())
    data["heat_pump"]["entities"] = {"indoor_temp": "sensor.my_room", "compressor": "sensor.my_frequency",
                                    "forward_temp": "sensor.my_supply", "curve_offset": TARGET}
    cfg.write_text(yaml.safe_dump(data))
    return house_config.load_house_config(cfg)


@pytest.fixture
def options():
    return {"pump_meter":"sensor.my_power", "price_sensor":"sensor.my_price", "extra_meters":[]}


def test_defaults_and_restarts(tmp_path, options):
    cfg, marker = tmp_path / "house.yaml", tmp_path / "inputs.json"
    assert configure(options, cfg, marker) == "sensor.my_price"
    data = house_config.load_house_config(cfg)
    assert data["pump_meter"] == ["sensor.my_power"]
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
    data = mapped_profile(cfg)
    def sample(value, unit):
        return {"state": str(value), "attributes": {"unit_of_measurement": unit}}
    states = {"sensor.my_power": sample(0.82, "kW"),
              "sensor.my_frequency": sample(31, "Hz"),
              "sensor.my_supply": sample(35, "°C")}
    monkeypatch.setattr(homeassistant, "_states_cache", states)
    driver = house_config.build_heat_pump_driver(data)
    reading = driver.read_sensors()
    assert reading["compressor_running"] is True
    assert reading["compressor_frequency_hz"] == 31
    assert reading["forward_temp"] == 35
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    with patch.object(shadow, "record") as log:
        assert driver.set_room_temp(21)
        log.assert_called_once_with("Värmepump (HA, kurva)", "number.my_offset=1")
    ids = energy_balance.pump_meter_ids(data)
    assert energy_balance.pump_reading(reading, None, ids, states) == (820, "elmätare")
    states.pop("sensor.my_power")
    assert energy_balance.pump_reading(reading, lambda _: 2500, ids, states) == (2500, "uppskattad")


@pytest.mark.parametrize("entity", ["sensor.byn_pump_el", "number.x", "sensor.smartbox_effekt_varmepump",
                                    "sensor.my_power", "sensor.x\nother: y"])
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
        switch.assert_called_once_with(False, None)
        assert client.post("/api/shadow", json={"active": True}).status_code == 200
        switch.assert_called_with(True, None)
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
    data = mapped_profile(cfg)
    driver = house_config.build_heat_pump_driver(data)
    import requests
    get = requests.get
    def read(url, **kwargs):
        if not bc.in_driver_call():
            assert url.endswith("/states/" + TARGET)
            response = requests.Response()
            response.status_code = 200
            response._content = json.dumps({"entity_id": TARGET, "state":"0",
                "attributes":{"friendly_name":"Heat offset S1", "min":-10, "max":10, "step":1}}).encode()
            return response
        return get(url, **kwargs)
    monkeypatch.setattr(requests, "get", read)
    with patch.object(shadow, "record") as log, patch("requests.Session.send") as send:
        yield bc, data, driver, log, send


@pytest.mark.parametrize("chosen,offset", [(17,-5),(20,-1),(20.5,0),(21,1),(21.5,2),(22,3),(25,5)])
def test_original_driver_identical_in_shadow_and_live(pump, chosen, offset):
    import requests
    bc, data, driver, log, send = pump
    assert bc.set_room_temp(driver, chosen, data, bc.status())
    send.assert_not_called()
    log.assert_called_once_with("Värmepump (HA, kurva)", f"{TARGET}={offset}")
    bc.set_shadow(False, TARGET)
    send.assert_not_called()
    def submit(request, **kwargs):
        response = requests.Response()
        response.status_code = 200
        if request.method == "GET":
            assert request.url.endswith("/states/" + TARGET)
            response._content = b'{"state":"-9"}'
        else:
            assert bc.permits(request)
            assert json.loads(request.body) == {"entity_id": TARGET, "value": str(offset)}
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
    bc.set_shadow(False, TARGET)
    before = bc.status()
    bc.set_shadow(True)
    assert not bc.set_room_temp(driver, 22, data, before)
    bc.set_shadow(False, TARGET)
    assert not bc.set_room_temp(driver, 22, data, before)
    monkeypatch.setenv("BYN_SESSION", "test2")
    assert not bc.status()["live"]
    send.assert_not_called()


def test_only_f730_permitted_even_inside_driver(pump):
    import requests
    bc, data, driver, log, send = pump
    bc.set_shadow(False, TARGET)
    def attempt(_):
        def command(entity=TARGET, value="3", url=bc.COMMAND):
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
    data["heat_pump"]["entities"]["curve_offset"] = TARGET
    data["pump_meter"] = ["sensor.my_meter"]
    cfg.write_text(yaml.safe_dump(data))
    configure(options, cfg, marker)
    upgraded = yaml.safe_load(cfg.read_text(encoding="utf-8"))
    assert upgraded["heat_pump"]["entities"]["curve_offset"] == TARGET
    assert upgraded["pump_meter"] == ["sensor.my_meter"]
    data["heat_pump"]["entities"].pop("curve_offset")
    data["heat_pump"]["entities"]["room_target"] = "number.other_target"
    cfg.write_text(yaml.safe_dump(data))
    configure(options, cfg, marker)
    assert yaml.safe_load(cfg.read_text(encoding="utf-8")) == data
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    monkeypatch.setenv("HOUSE_CONFIG_PATH", str(cfg))
    monkeypatch.setenv("BYN_SESSION", "test1")
    monkeypatch.setattr(bc, "FILE", tmp_path / "control.json")
    with pytest.raises(bc.Blocked):
        bc.set_shadow(False, TARGET)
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
    monkeypatch.setenv("HOUSE_CONFIG_PATH", str(cfg))
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    monkeypatch.setenv("HOUSE_CONFIG_WRITABLE", "1")
    monkeypatch.setenv("SUPERVISOR_TOKEN", "test")
    client = TestClient(app.app, client=("172.30.32.2", 1234))
    client.headers["x-ingress-path"] = "/ingress/test"
    def sample(entity, value, unit):
        return {"entity_id": entity, "state": value, "attributes": {"unit_of_measurement": unit}}
    states = [sample("sensor.my_power", "0", "W"), sample("sensor.load", "0.12", "kW"),
              sample("sensor.grid", "-150", "W"), sample("sensor.byn_pump_el", "45", "W"),
              sample("sensor.smartbox_effekt", "45", "W"), sample("sensor.energy", "3", "kWh"),
              sample("sensor.phase", "80", "W"), sample("sensor.offline", "unavailable", "W"),
              sample("sensor.my_room", "21", "°C"), sample("sensor.my_supply", "32", "°C"),
              sample("sensor.my_frequency", "31", "Hz"), sample("binary_sensor.my_compressor", "on", ""),
              sample("sensor.byn_temp", "42", "°C"), sample("sensor.my_demand", "-12", "°min"),
              sample("number.heat_curve_s1_47007", "9", ""), sample("sensor.other_unit", "60", "°F"),
              {"entity_id":TARGET,"state":"0","attributes":{"friendly_name":"Värmeförskjutning", "min":-10, "max":10, "step":1}},
              {"entity_id":"sensor.my_price","state":"1","attributes":{"prisintervall":[
                  {"start":"2026-01-05T05:30:00Z","slut":"2026-01-05T05:45:00Z","pris":1.1}]}}]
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
    assert set(sensors) == {"sensor.my_power", "sensor.load", "sensor.grid", "sensor.phase", "sensor.offline"}
    assert sensors["sensor.offline"]["value"] is None
    assert sensors["sensor.my_power"]["value"] == 0
    assert view["pump"] == ["sensor.my_power"]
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
    {"main":"sensor.my_power"}, {"pump":["sensor.energy"]},
    {"pump":["sensor.unknown"]}, {"pump":["sensor.byn_pump_el"]}, {"pump":["sensor.load","sensor.load"]},
    {"loads":[{"name":"Tvätt", "power":["sensor.my_power"]}]},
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


def test_shareable_defaults_and_upgrade(tmp_path, options, monkeypatch):
    cfg, marker = tmp_path / "house.yaml", tmp_path / "inputs.json"
    default = yaml.safe_load((HERE / "config.yaml").read_bytes())["options"]
    assert configure(default, cfg, marker) == ""
    data = house_config.load_house_config(cfg)
    assert data["heat_pump"]["entities"] == {}
    assert data["pump_meter"] == [] and data["loads"] == []
    assert house_config.build_heat_pump_driver(data).read_sensors() == {}
    monkeypatch.setenv("EW_BYN_ADDON", "1")
    monkeypatch.setenv("NORDPOOL_HA_ENTITY", "")
    with patch.object(nordpool, "explicit_price_entity", return_value=None):
        assert nordpool._price_entities() == []
    configure(options, cfg, marker)
    mapped_profile(cfg)
    before = cfg.read_bytes()
    configure(default, cfg, marker)
    assert cfg.read_bytes() == before
    assert configure(options, cfg, marker) == "sensor.my_price"
    assert cfg.read_bytes() == before


def entity_draft(client):
    d = client.get("/api/byn/entities").json()
    return {k:d[k] for k in ("revision","entities")}


def test_read_write_and_clear_entities(meter_page, options):
    client, cfg, marker = meter_page
    api = "/api/byn/entities"
    before = yaml.safe_load(cfg.read_bytes())
    before["heat_pump"]["entities"]["duty"] = "sensor.custom"
    before["loads"] = [{"name":"Test","power":"sensor.load"}]
    cfg.write_text(yaml.safe_dump(before))
    assert "static/byn_entities.js?v=" in client.get("/").text
    assert "entiteter" in [p["id"] for p in client.get("/api/me").json()["pages"]]
    result = client.get(api).json()
    assert result["live"] is False
    assert set(result["catalog"]) == {"sensor.my_room", "sensor.my_frequency","sensor.my_supply",
                                      "binary_sensor.my_compressor","sensor.my_demand", TARGET}
    draft = entity_draft(client)
    assert client.post(api, json=draft).json()["changed"] is False
    draft["entities"].update(indoor_temp="sensor.my_room", forward_temp="sensor.my_supply",
                             compressor="sensor.my_frequency", degree_minutes="sensor.my_demand", curve_offset=TARGET)
    assert client.post(api, json=draft).json()["changed"] is True
    assert client.post(api, json=draft).status_code == 409
    configure(options, cfg, marker)
    saved = yaml.safe_load(cfg.read_bytes())
    assert saved["loads"] == before["loads"] and saved["pump_meter"] == before["pump_meter"]
    assert saved["heat_pump"]["entities"]["duty"] == "sensor.custom"
    draft = entity_draft(client)
    assert draft["entities"]["curve_offset"] == TARGET
    draft["entities"]["curve_offset"] = ""
    assert client.post(api, json=draft).status_code == 200
    configure(options, cfg, marker)
    assert "curve_offset" not in yaml.safe_load(cfg.read_bytes())["heat_pump"]["entities"]


def test_new_profile_and_price_source(meter_page, monkeypatch):
    client, cfg, marker = meter_page
    assert client.get("/api/me").json()["default_page"] == "entiteter"
    import ew_settings
    monkeypatch.setenv("NORDPOOL_HA_ENTITY", "sensor.my_price")
    with patch.object(ew_settings, "get", side_effect=lambda key, default=None: default):
        d = client.get("/api/price-entities").json()
        assert d["byn"] and d["selected"] == d["fallback"] == "sensor.my_price"
        assert [x["entity_id"] for x in d["entities"]] == ["sensor.my_price"]
        monkeypatch.setenv("NORDPOOL_HA_ENTITY", "")
        assert client.get("/api/price-entities").json()["selected"] == ""


@pytest.mark.parametrize("key,entity", [
    ("curve_offset", "number.heat_curve_s1_47007"), ("curve_offset", "number.not_a_pump"),
    ("curve_offset", "sensor.my_room"), ("indoor_temp", "sensor.byn_temp"),
    ("indoor_temp", "sensor.other_unit"), ("compressor", "sensor.my_power"),
    ("compressor", None), ("outdoor_temp", []), ("room_target","number.other")])
def test_entity_rejections(meter_page, key, entity):
    client, cfg, marker = meter_page
    before = cfg.read_bytes()
    draft = entity_draft(client)
    draft["entities"][key] = entity
    assert client.post("/api/byn/entities", json=draft).status_code == 400
    assert cfg.read_bytes() == before


def test_preserve_offline_and_lock_live(meter_page, monkeypatch):
    import byn_control as bc
    client, cfg, marker = meter_page
    before = yaml.safe_load(cfg.read_bytes())
    before["heat_pump"]["entities"]["outdoor_temp"] = "sensor.offline_temp"
    cfg.write_text(yaml.safe_dump(before))
    api = "/api/byn/entities"
    draft = entity_draft(client)
    draft["entities"]["indoor_temp"] = "sensor.my_room"
    with patch.object(bc, "status", return_value={"live":True}):
        assert client.post(api, json=draft).status_code == 409
    assert client.post(api, json=draft).status_code == 200
    assert entity_draft(client)["entities"]["outdoor_temp"] == "sensor.offline_temp"
    monkeypatch.setenv("HOUSE_CONFIG_WRITABLE","0")
    assert client.post(api, json=draft).status_code == 409
    monkeypatch.delenv("EW_BYN_ADDON")
    assert client.get(api).status_code == 403


def test_confirmation_bound_to_mapping(pump, monkeypatch):
    import os
    bc, data, driver, log, send = pump
    with pytest.raises(bc.Blocked):
        bc.set_shadow(False, "number.other")
    bc.set_shadow(False, TARGET)
    before = bc.status()
    assert before["live"] and before["entity"] == TARGET
    cfg = Path(os.environ["HOUSE_CONFIG_PATH"])
    current = yaml.safe_load(cfg.read_bytes())
    current["heat_pump"]["entities"]["curve_offset"] = "number.other"
    cfg.write_text(yaml.safe_dump(current))
    assert not bc.status()["live"]
    assert not bc.set_room_temp(driver, 22, data, before)
    send.assert_not_called()


def test_offset_metadata():
    import byn_control as bc
    assert bc.is_offset({"entity_id":"number.nibe_47011", "attributes":{"min":-10,"max":10,"step":1}})
    assert bc.is_offset({"entity_id":TARGET, "attributes":{"friendly_name":"Heating offset climate system 1"}})
    assert not bc.is_offset({"entity_id":"number.heat_curve_47007","attributes":{"max":15}})
    assert not bc.is_offset({"entity_id":TARGET,"attributes":{"friendly_name":"Heating offset","min":0}})
