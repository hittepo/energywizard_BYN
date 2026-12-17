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
        switch.assert_called_once_with(False, None, None)
        assert client.post("/api/shadow", json={"active": True}).status_code == 200
        switch.assert_called_with(True, None, None)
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
              {"entity_id":"switch.test_allow_heating", "state":"on", "attributes":{"friendly_name":"Allow Heating"}},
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
                                      "binary_sensor.my_compressor","sensor.my_demand", "switch.test_allow_heating", TARGET}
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

@pytest.fixture
def heat(tmp_path, monkeypatch):
    from datetime import datetime, timezone
    import byn_heat as bh
    import byn_prices as bp
    monkeypatch.setattr(bh,"OWNER",tmp_path / "live.json")
    monkeypatch.setattr(bh,"PREVIEW",tmp_path / "shadow.json")
    monkeypatch.setattr(bp,"DB",tmp_path / "decisions.db")
    s = dict(bh.DEFAULT, enabled=True, rooms=["sensor.a","sensor.b"], allow="switch.test_allow_heating")
    entities = dict(curve_offset=TARGET, degree_minutes="sensor.dm", compressor="sensor.hz",indoor_temp="sensor.a")
    house = {"heat_pump":{"enabled":True,"driver":"ha_entities","entities":entities,"byn":s}}
    now = datetime.now(timezone.utc)
    def row(entity, value, unit, **attrs):
        return {"entity_id":entity,"state":str(value),"last_reported":now.isoformat(),
                "last_changed":now.isoformat(),"attributes":{"unit_of_measurement":unit, **attrs}}
    states = {r["entity_id"]:r for r in (
        row(TARGET, -2, "°C", min=-10,max=10,step=1,friendly_name="Heat Offset S1"),
        row("sensor.a",23,"°C"),row("sensor.b",25,"°C"),row("sensor.dm",-60,"DM"),
        row("sensor.hz",25,"Hz"),row(s["allow"],"on",None))}
    return bh,s,house,states,now.timestamp()


def test_byn_stop_confirmations_release_and_recovery(heat):
    bh,s,house,states,t = heat
    calls=[]
    def tick():
        return bh.execute(house,{"live":True,"revision":"test"},states,t,
                          lambda op,val: calls.append((op,val)) or True)
    assert tick()[0] and calls == [("offset",-10)]
    assert tick()[0] and len(calls)==1
    states[TARGET]["state"]="-10"
    states["sensor.dm"]["state"]="0"
    assert tick()[0] and len(calls)==1
    states["sensor.dm"]["state"]="-5"
    states["sensor.hz"]["state"]="0"
    assert tick()[0] and len(calls)==1
    states["sensor.dm"]["state"]="1"
    assert tick()[0] and calls[-1]==("off",None)
    assert tick()[0] and len(calls)==2
    states[s["allow"]]["state"]="off"
    states["sensor.b"]["state"]="22"
    assert tick()[0] and len(calls)==2
    assert bh.pending()
    states["sensor.b"]["state"]="21"
    assert tick()[0] and calls[-1]==("offset",-2)
    states[TARGET]["state"]="-2"
    assert tick()[0] and calls[-1]==("on",None)
    states[s["allow"]]["state"]="on"
    assert not tick()[0] and not bh.pending()
    assert len(calls)==4


def test_byn_heat_shadow_never_sends_or_claims(heat):
    bh,s,house,states,t = heat
    def tick():
        return bh.execute(house,{"live":False,"revision":"test"},states,t,lambda *_:pytest.fail("write"))
    assert tick()[0]
    states["sensor.hz"]["state"]="0"
    states["sensor.dm"]["state"]="0"
    assert tick()[0] and bh.load(bh.PREVIEW)["phase"]=="blocked"
    assert not bh.pending()
    states["sensor.a"]["state"]="18"
    assert not tick()[0] and not bh.load(bh.PREVIEW)


def test_existing_external_block_not_released(heat):
    bh,s,house,states,t = heat
    states[s["allow"]]["state"]="off"
    states["sensor.a"]["state"]="17"
    hold,why=bh.execute(house,{"live":True,"revision":"x"},states,t,lambda *_:pytest.fail("external"))
    assert hold and "redan av" in why and not bh.pending()


def test_manual_switch_during_cooldown(heat):
    bh,s,house,states,t = heat
    calls=[]
    def tick():
        return bh.execute(house,{"live":True,"revision":"x"},states,t,lambda op,val:calls.append(op) or True)
    tick()
    states[TARGET]["state"]="-10"
    states[s["allow"]]["state"]="off"
    tick()
    states[TARGET]["state"]="-2"
    tick()
    assert calls==["offset","offset"] and not bh.pending()


@pytest.mark.parametrize("key,value", [("sensor.a","nan"),("sensor.dm","unknown"),("sensor.hz","unavailable"),
                                        ("sensor.a","0"),("sensor.b",None),("sensor.hz",-1)])
def test_bad_input_never_starts_block(heat,key,value):
    bh,s,house,states,t = heat
    states[key]["state"]=value
    bh.execute(house,{"live":True,"revision":"x"},states,t,lambda *_:pytest.fail("write"))
    assert not bh.pending()


def test_loss_of_room_or_crossing_restart_cancels_wait(heat):
    bh,s,house,states,t=heat
    assert bh.average(s,states,t)==24
    assert bh.average(s,states,t+7201) is None
    assert bh.decide(s,"lower",22,-5,20)=="release"
    assert bh.decide(s,"blocked",None,None,None)=="release"
    assert bh.decide(s,"blocked",22.01,0,0)=="blocked"
    assert bh.decide(s,None,23.99,0,0)=="idle"


def test_scope_and_opt_in_for_nibe(heat, tmp_path, monkeypatch):
    import byn_control as bc
    import requests
    bh,s,house,states,t=heat
    cfg=tmp_path/"house.yaml"
    cfg.write_text(yaml.safe_dump(house))
    monkeypatch.setenv("EW_BYN_ADDON","1")
    monkeypatch.setenv("BYN_SESSION","x")
    monkeypatch.setenv("HOUSE_CONFIG_PATH",str(cfg))
    monkeypatch.setattr(bc,"FILE",tmp_path/"mode")
    monkeypatch.setattr(bh,"snapshot",lambda:states)
    monkeypatch.setattr(bc,"_check_target",lambda *a:TARGET)
    with pytest.raises(bc.Blocked):
        bc.set_shadow(False,TARGET)
    bc.set_shadow(False,TARGET,s["allow"])
    mode=bc.status()
    def send(r,**kwargs):
        assert bc.permits(r)
        bad=requests.Request("POST",r.url,json={"entity_id":"switch.foreign"}).prepare()
        assert not bc.permits(bad)
        bad=requests.Request("POST",bc.COMMAND,json={"entity_id":"number.dm","value":"0"}).prepare()
        assert not bc.permits(bad)
        response=requests.Response()
        response.status_code=200
        return response
    with patch("requests.Session.send",side_effect=send) as sent:
        assert bh.tick(house,mode,states,t)[0]
        assert sent.call_count==1 and not bc.permits(sent.call_args.args[0])
        assert json.loads(sent.call_args.args[0].body)=={"entity_id":TARGET,"value":"-10"}
        states[TARGET]["state"]="-10"
        states["sensor.dm"]["state"]="100"
        states["sensor.hz"]["state"]="0"
        assert bh.tick(house,mode,states,t)[0]
        assert sent.call_count==2 and sent.call_args.args[0].url.endswith("/switch/turn_off")
        bc.set_shadow(True)
        assert not bc.heat_command(house,mode,"on",None)
        assert sent.call_count==2


def humidity_row(entity, value, device_class="humidity", unit="%"):
    from datetime import datetime, timezone
    return {"entity_id":entity, "state":str(value), "last_updated":datetime.now(timezone.utc).isoformat(),
            "attributes":{"device_class":device_class,"unit_of_measurement":unit,
                          "friendly_name":"Rummets fuktgivare"}}


def test_humidity_editor_ignores_legacy_choice_and_preserves_profile(meter_page, heat, options):
    import byn_meters
    client,cfg,marker=meter_page
    bh,s,_,_,_=heat
    mapped_profile(cfg)
    original=yaml.safe_load(cfg.read_bytes())
    old={k:v for k,v in s.items() if not k.startswith("humidity_")}
    old.update(rooms=["sensor.my_room"],strategy="mean",delta=23)
    original["heat_pump"]["byn"]=old
    original["heat_pump"]["entities"]["degree_minutes"]="sensor.my_demand"
    cfg.write_text(yaml.safe_dump(original))
    a,b="sensor.fuktgivare_humidity","sensor.unrelated_name"
    battery="sensor.fuktgivare_battery"
    invalid=[battery,"sensor.fuktgivare_procent","sensor.bad_unit","sensor.byn_humidity",
             "sensor.smartbox_hum","sensor.energywizard_hum","number.humidity"]
    rows=byn_meters.requests.get.return_value.json.return_value
    rows.extend([humidity_row(a,24),humidity_row(b,30),humidity_row(battery,100,"battery"),
                 humidity_row(invalid[1],100,None),humidity_row(invalid[2],33,unit="W"),
                 *(humidity_row(x,100) for x in invalid[3:])])
    with patch.object(homeassistant,"sensor_config",return_value={
            "indoor":[{"entity":"sensor.my_room","humidity":battery}]}):
        legacy=client.get("/api/sensors").json()
        assert not legacy["humidities"] and "humidity" not in legacy["selected"]["indoor"][0]
    api="/api/byn/heat"
    view=client.get(api).json()
    assert view["settings"]==dict(old,humidity_sensors=[],humidity_boost=False)
    assert view["humidity"] is None
    assert {k for k,v in view["catalog"].items() if "humidity" in v["fields"]}=={a,b}
    body=dict(revision=view["revision"],settings=dict(view["settings"],humidity_sensors=[a,b]),
              compressor="sensor.my_frequency",degree_minutes="sensor.my_demand")
    before=cfg.read_bytes()
    for bad in ([i] for i in [*invalid,"sensor.my_room","sensor.missing",None,{}]):
        assert client.post(api,json=dict(body,settings=dict(body["settings"],humidity_sensors=bad))).status_code==400
    for change in (dict(humidity_sensors=[a,a]),dict(humidity_sensors=a),dict(humidity_boost="on"),
                   dict(humidity_sensors=[],humidity_boost=True)):
        assert client.post(api,json=dict(body,settings=dict(body["settings"],**change))).status_code==400
    assert cfg.read_bytes()==before
    assert client.post(api,json=body).status_code==200
    assert configure(options,cfg,marker)==options["price_sensor"]
    assert client.get(api).json()["humidity"]==27
    after=yaml.safe_load(cfg.read_bytes())
    assert after["heat_pump"].pop("byn")==body["settings"]
    original["heat_pump"].pop("byn")
    assert after==original
    body["revision"]=client.get(api).json()["revision"]
    body["settings"]["humidity_boost"]=True
    assert client.post(api,json=body).status_code==200
    assert client.get(api).json()["settings"]["humidity_boost"]
    next(r for r in rows if r["entity_id"]==a)["attributes"]["device_class"]="battery"
    assert client.get(api).json()["humidity"] is None


def test_humidity_median_and_freshness(heat):
    import time
    bh,s,_,states,_=heat
    a,b,c="sensor.rh_a","sensor.rh_b","sensor.rh_c"
    for k,v in ((a,26),(b,34),(c,100)):
        states[k]=humidity_row(k,v)
    now=time.time()
    def rh(*ids):
        return bh.humidity(dict(s,humidity_sensors=list(ids)),states,now)
    assert rh() is None and rh(a)==26 and rh(a,b)==30 and rh(a,b,c)==34
    assert rh("sensor.missing",a) is None
    assert bh.humidity(dict(s,humidity_sensors=[a]),states,now+7201) is None
    for bad in ("unknown","unavailable","nan","inf",-1,101,True):
        states[b]["state"]=bad
        assert rh(a,b,c) is None
    states[b]=humidity_row(b,100,"battery")
    assert rh(b) is None
    assert bh.average(s,states,now)==24


@pytest.mark.parametrize("enabled,rh,cap,goal",[
    (False,100,24,20),(True,None,24,20),(True,55,24,20),(True,65,24,20.5),
    (True,75,24,21),(True,100,24,21),(True,80,20.5,20.5),(True,80,20,20)])
def test_humidity_opt_in_and_actual_boost(enabled,rh,cap,goal,monkeypatch):
    import byn_prices as bp
    from gpm import GlobalPriorityManager
    monkeypatch.setattr(GlobalPriorityManager,"_restore_compressor_lock",lambda self:None)
    d=GlobalPriorityManager().evaluate({"car_ids":[],"temp_cheap":23,"temp_expensive":20,
        "current_price":1.3,"indoor_temp":19.8,"outdoor_avg_5d":3,"indoor_max":cap,"indoor_min":18,
        "byn_info":{"strategy":"mean","normal":21.5,"price":1.3,"level":"dear"},
        "indoor_humidity":rh,"byn_humidity_boost":enabled})
    assert d["pump_target_temp"]==goal
    assert any("💧 Fukt:" in msg for msg in d["log"])==(goal>20)
    if goal>20:
        assert f"{goal-20:.1f} °C" in bp.reason(d,20,goal)


def test_heat_editor_validates_and_preserves(meter_page, heat):
    client,cfg,_=meter_page
    bh,s,house,states,t=heat
    data=mapped_profile(cfg)
    view=client.get("/api/byn/heat").json()
    assert not view["settings"]["enabled"] and view["settings"]["strategy"]=="ew"
    body=dict(revision=view["revision"],settings=dict(s,rooms=["sensor.my_room"]),
              compressor="sensor.my_frequency",degree_minutes="sensor.my_demand")
    before=cfg.read_bytes()
    for change in ({"restart":24},{"offset":-11},{"delta":0},{"allow":"switch.lamp"},
                   {"enabled":"true"},{"rooms":[]},{"rooms":["sensor.byn_temp"]},{"rooms":["sensor.my_room"]*2}):
        invalid=dict(body,settings=dict(body["settings"],**change))
        assert client.post("/api/byn/heat",json=invalid).status_code==400
        assert cfg.read_bytes()==before
    assert client.post("/api/byn/heat",json=body).status_code==200
    assert client.post("/api/byn/heat",json=body).status_code==409
    updated=house_config.load_house_config(cfg)
    assert updated["pump_meter"]==data["pump_meter"]
    assert bh.settings(updated)==body["settings"]
    assert "static/byn_heat.js?v=" in client.get("/").text


@pytest.mark.parametrize("value,level,goal",[(.8,"cheap",23.),(1.,"normal",21.5),(1.2,"dear",20.),(None,"missing",21.5)])
def test_mean_prices_feed_engine(value,level,goal,monkeypatch):
    import byn_prices as bp
    from gpm import GlobalPriorityManager
    monkeypatch.setattr(GlobalPriorityManager,"_restore_compressor_lock",lambda self:None)
    assert bp.classify(value,1.,20)==level
    d=GlobalPriorityManager().evaluate({"car_ids":[],"temp_cheap":23,"temp_expensive":20,
        "current_price":value,"indoor_temp":21,"outdoor_avg_5d":3,"indoor_max":24,
        "byn_info":{"strategy":"mean","normal":21.5,"price":value,"level":level}})
    assert d["byn_requested"]==goal and d["pump_target_temp"]==goal


def test_prices_weight_and_gap_and_record(heat):
    from datetime import datetime,timedelta,timezone
    import byn_prices as bp
    t=datetime(2026,1,1,tzinfo=timezone.utc)
    h=t+timedelta(hours=1)
    q,m=bp.profile([(t,t+timedelta(minutes=15),0),(t+timedelta(minutes=15),h,2)],t,h)
    assert m==1.5 and list(q.values())==[0,2,2,2]
    q,m=bp.profile([(t+timedelta(minutes=30),h,2)],t,h)
    assert m is None and list(q.values())==[None,None,2,2]
    attrs={"lagprisgrans":.8,"hogprisgrans":1.2,"prisintervall":[{"start":t.isoformat()}]}
    assert bp.source_mean({"attributes":attrs},t)==1
    assert bp.source_mean({"attributes":attrs},t+timedelta(days=1)) is None
    bp.record(t,{"indoor":20})
    bp.record(t+timedelta(minutes=10),{"indoor":21})
    assert list(bp.history(t,h).values())==[{"indoor":21}]

def test_byn_quarter_chart_and_local_plan(heat):
    from datetime import datetime, timedelta, timezone
    from unittest.mock import MagicMock
    import byn_prices as bp
    bh,s,house,states,t=heat
    day=datetime(2026,1,1,tzinfo=timezone.utc)
    end=day+timedelta(days=1)
    def row(i,p):
        return day+timedelta(minutes=i*15),day+timedelta(minutes=15*(i+1)),p
    rows=[row(i,0.5 if i==0 else 1.5 if i==95 else 1.) for i in range(96)]
    def query(stmt,*args):
        r=MagicMock()
        if "elpriser" in str(stmt):
            r.fetchall.return_value=rows
        elif "system_settings" in str(stmt):
            r.fetchone.return_value=(23,20,8,24)
        else:
            r.fetchall.return_value=[(day.timestamp(),23.6,4.,15,0,None)]
        return r
    db=MagicMock()
    db.execute.side_effect=query
    original=bp.curves(db,day,end,s)
    assert original["original"] and len(original["points"])==96
    assert original["points"][0]["target"]==15 and original["points"][0]["requested"] is None
    s["strategy"]="mean"
    info=dict(level="cheap",price=.5,mean=1.,strategy="mean")
    bp.report(day,info,dict(byn_requested=23),23,24,24,True,"Väntar på 0 Hz.",False)
    chart=bp.curves(db,day,end,s)
    assert (chart["low"],chart["high"])==(.8,1.2)
    assert chart["points"][0]["requested"]==23 and chart["points"][0]["target"] is None
    assert chart["points"][0]["reason"]=="Väntar på 0 Hz."
    assert chart["points"][-1]["level"]=="dear"
    assert bp.plan(db,day,s)[0]["mode"]=="CHEAP"


def test_byn_stockholm_time_and_dst_quarters(heat,monkeypatch):
    from datetime import datetime, timedelta, timezone
    from zoneinfo import ZoneInfo
    import byn_prices as bp
    import gpm
    tz=ZoneInfo("Europe/Stockholm")
    monkeypatch.setattr(nordpool,"price_timezone",lambda:tz)
    assert gpm._local_hm(datetime(2026,1,5,13,30,tzinfo=timezone.utc))=="14:30"
    for m,d,count in ((3,29,92),(10,25,100)):
        start=datetime(2026,m,d,tzinfo=tz)
        end=start+timedelta(days=1)
        q,mean=bp.profile([(start,end,1.)],start,end)
        assert len(q)==count and mean==1.


def test_byn_long_idle_offset_is_still_restorable(heat):
    bh,s,house,states,t=heat
    states[TARGET]["last_reported"]="2025-01-01T10:00:00+00:00"
    calls=[]
    def tick():
        return bh.execute(house,{"live":True,"revision":"a"},states,t,lambda op,v:calls.append((op,v)) or True)
    tick()
    assert calls==[("offset",-10)]
    states[TARGET]["state"]="-10"
    states["sensor.a"]["state"]="unavailable"
    tick()
    assert calls[-1]==("offset",-2)

@pytest.fixture
def curve(heat, tmp_path, monkeypatch):
    import byn_curve as curve
    import byn_control as bc
    bh,s,house,states,t=heat
    s.update(strategy="direct",enabled=False)
    states["sensor.b"]["state"]="22"
    states[TARGET]["state"]="0"
    monkeypatch.setattr(curve,"LIVE",tmp_path/"curve.json")
    monkeypatch.setattr(curve,"PREVIEW",tmp_path/"demo.json")
    monkeypatch.setattr(bh,"snapshot",lambda:states)
    monkeypatch.setattr(homeassistant,"last_update_ok",True)
    monkeypatch.setattr(shadow,"record",lambda *a:None)
    mode=dict(live=True,entity=TARGET,revision="test",binding=bc._binding(house))
    monkeypatch.setattr(bc,"status",lambda:mode)
    driver=house_config.build_heat_pump_driver(house)
    writes=[]
    def send(e,v):
        assert bc.in_driver_call() and e==TARGET
        writes.append(v)
        states[TARGET]["state"]=str(v)
        return True
    monkeypatch.setattr(homeassistant,"set_number_once",send)
    def run(level,dt=0,price=1,guard=None,chosen=23):
        info=dict(level=level,price=price,strategy=s["strategy"])
        held,note=curve.tick(house,mode,info,dict(byn_guard=guard),driver,chosen,"auto",states,t+dt)
        return info["curve"],held,note
    return run,writes,states,mode,s


@pytest.mark.parametrize("level,target", [("cheap",2),("normal",0),("dear",-2)])
def test_steps_match_price_and_readback(curve,level,target):
    run,writes,states,mode,s=curve
    trace,hold,note=run(level)
    assert not hold and trace["actual"]==trace["wanted"]==target
    if target:
        assert trace["sent"]==trace["confirmed"]==target
    else:
        assert "sent" not in trace and "confirmed" not in trace
    run(level,60)
    assert writes==([target] if target else [])


def test_steps_interval_and_normal_to_high(curve):
    run,writes,states,mode,s=curve
    states[TARGET]["state"]="2"
    assert run("normal")[0]["confirmed"]==0
    trace,hold,note=run("dear",900)
    assert hold and trace["wanted"]==-2 and trace["actual"]==0 and "15 min" in note
    assert run("dear",1799)[1] and writes==[0]
    assert run("dear",1800)[0]["confirmed"]==-2 and writes==[0,-2]


def test_simulation_never_suppresses_activation(curve):
    run,writes,states,mode,s=curve
    mode["live"]=False
    tr,held,_=run("dear")
    assert tr["wanted"]==-2 and tr["actual"]==0 and not held
    assert "sent" not in tr and "confirmed" not in tr and not writes
    assert run("cheap",60)[1]
    mode.update(live=True,revision="now-live")
    assert run("dear",61)[0]["confirmed"]==-2 and writes==[-2]


def test_no_retry_unconfirmed_or_external_change(curve,monkeypatch):
    run,writes,states,mode,s=curve
    monkeypatch.setattr(homeassistant,"set_number_once",lambda e,v:writes.append(v) or True)
    trace,held,note=run("cheap")
    assert trace["sent"]==2 and trace["actual"]==0 and "confirmed" not in trace and held
    assert "Inväntar" in run("cheap",60)[2]
    assert "avviker" in run("cheap",181)[2] and writes==[2]
    states[TARGET]["state"]="2"
    assert run("cheap",210)[0]["confirmed"]==2
    states[TARGET]["state"]="1"
    assert "avviker" in run("dear",2000)[2] and writes==[2]


def test_no_false_ack_on_timeout(curve,monkeypatch):
    run,writes,states,mode,s=curve
    monkeypatch.setattr(homeassistant,"set_number_once",lambda e,v:False)
    tr,hold,note=run("cheap")
    assert hold and "kvittens" in note and "sent" not in tr and "confirmed" not in tr


@pytest.mark.parametrize("strategy",["direct","mean","ew"])
def test_missing_price_does_not_buy_heat(curve,strategy):
    run,writes,states,mode,s=curve
    s["strategy"]=strategy
    assert run("missing",price=None)[1] and not writes


def test_temperature_protection_precedes_price_timer(curve):
    run,writes,states,mode,s=curve
    run("cheap")
    tr,hold,note=run("missing",60,price=None,guard="överhettningsskyddet",chosen=15)
    assert not hold and tr["wanted"]==tr["confirmed"]==-5 and writes==[2,-5]


def test_stale_rooms_and_bad_offset_never_write(curve):
    run,writes,states,mode,s=curve
    states[TARGET]["state"]="unavailable"
    assert run("cheap")[1]
    states[TARGET]["state"]="0"
    states["sensor.a"]["state"]="unknown"
    assert run("dear")[1] and not writes


def test_direct_settings_and_upgrade(meter_page):
    client,cfg,_=meter_page
    mapped_profile(cfg)
    api="/api/byn/heat"
    view=client.get(api).json()
    assert view["settings"]["strategy"]=="ew"
    s=dict(view["settings"],strategy="direct",cheap_offset=3,normal_offset=1,dear_offset=-3,interval=40)
    body=dict(revision=view["revision"],settings=s,degree_minutes="",compressor="sensor.my_frequency")
    for invalid in [dict(interval=0),dict(interval=True),dict(dear_offset=-6),dict(cheap_offset=0),
                    dict(normal_offset=.5),dict(cheap_offset=6),dict(strategy="other")]:
        assert client.post(api,json=dict(body,settings=dict(s,**invalid))).status_code==400
    assert client.post(api,json=body).status_code==200
    assert client.get(api).json()["settings"]==s


def test_mean_lock_never_increases_normal_when_price_rises(monkeypatch):
    from datetime import datetime,timezone,timedelta
    from gpm import GlobalPriorityManager
    monkeypatch.setattr(GlobalPriorityManager,"_restore_compressor_lock",lambda self:None)
    model=GlobalPriorityManager()
    start=datetime.now(timezone.utc)
    def run(level,mins):
        return model.evaluate(dict(car_ids=[],temp_cheap=23,temp_expensive=20,
            current_price=1.3,indoor_temp=21,outdoor_avg_5d=3,indoor_max=24,
            now=start+timedelta(minutes=mins),byn_info=dict(strategy="mean",normal=21.5,price=1.3,level=level)))
    assert run("normal",0)["pump_target_temp"]==21.5
    assert run("dear",15)["pump_target_temp"]==21.5
    assert run("dear",60)["pump_target_temp"]==20
