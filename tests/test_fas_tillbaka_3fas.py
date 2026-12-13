"""2026-12-13: Carport blev kvar på 1-fas efter solladdningen (5 och 7 dec). Två orsaker:
(1) jämförelsen av fasläget var skiftlägeskänslig, så Easee-sensorns "single" lästes aldrig som 1-fas, och
(2) drivrutinens minne av senast satta fasläge nollades vid varje omstart av Core, så läget blev okänt.
Motorn ställde då aldrig tillbaka 3-fas, och nattens planerade laddning gick på ~2,3 kW i stället för 11 kW.
Resten laddades dagtid till högre pris (8 dec kl 12-15, 2,41 kr/kWh mot 0,34-0,68 på natten)."""
import json
import zoneinfo
from datetime import datetime

import contract_guard  # noqa: F401  (testmiljön)
import pytest

import ev_power
from drivers import host, ha_easee
from test_ha_brands import FakeHA
from test_marginal_spapaus import _state

SWE = zoneinfo.ZoneInfo("Europe/Stockholm")
NATT = datetime(2026, 12, 8, 1, 0, tzinfo=SWE)


@pytest.mark.parametrize("value,expected", [
    ("single", 1), ("Single", 1), ("SinglePhase", 1), ("1", 1), (1, 1), ("1_phase", 1),
    ("three", 3), ("ThreePhase", 3), ("3", 3), (3, 3), ("auto", 3), ("Auto", 3), ("3_phase", 3),
    (None, None), ("", None), ("unknown", None), ("unavailable", None),
])
def test_phase_count_tolererar_alla_former(value, expected):
    assert ev_power.phase_count(value) == expected


@pytest.mark.parametrize("ph", ["single", "SinglePhase", "1"])
def test_utan_sol_ställs_3_fasbil_tillbaka_till_3_fas(ph):
    from gpm import GlobalPriorityManager
    a = GlobalPriorityManager().evaluate(_state(NATT, tesla_phases=ph, avg_net_w=6000.0))
    assert a.get("tesla_set_phases") == 3, a.get("tesla_set_phases")


def test_ingen_återställning_inom_kontaktorskyddet():
    from datetime import timedelta
    from gpm import GlobalPriorityManager
    g = GlobalPriorityManager()
    g.last_global_phase_switch = NATT - timedelta(minutes=5)
    assert g.evaluate(_state(NATT, tesla_phases="single", avg_net_w=6000.0)).get("tesla_set_phases") is None
    g.last_global_phase_switch = NATT - timedelta(minutes=16)
    assert g.evaluate(_state(NATT, tesla_phases="single", avg_net_w=6000.0)).get("tesla_set_phases") == 3


@pytest.mark.parametrize("ph", ["three", "ThreePhase", "auto", None])
def test_utan_sol_inget_fasbyte_när_redan_3_fas_eller_okänt(ph):
    from gpm import GlobalPriorityManager
    a = GlobalPriorityManager().evaluate(_state(NATT, tesla_phases=ph, avg_net_w=6000.0))
    assert a.get("tesla_set_phases") is None


def test_1_fasbil_ställs_till_1_fas_även_med_sensorns_små_bokstäver():
    from gpm import GlobalPriorityManager
    a = GlobalPriorityManager().evaluate(_state(NATT, nissan_phases="three", nissan_connected=False, tesla_connected=False, avg_net_w=6000.0))
    assert a.get("nissan_set_phases") == 1


@pytest.fixture
def easee(tmp_path, monkeypatch):
    path = tmp_path / "easee-phase-state.json"
    monkeypatch.setenv("EW_EASEE_PHASE_STATE_PATH", str(path))
    monkeypatch.setattr(ha_easee, "_PHASE_STATE", {})
    monkeypatch.setattr(ha_easee, "_PHASE_LOADED", False)
    f = FakeHA(states={"sensor.s": "charging"})
    host.bind(homeassistant=f)
    yield f, path
    host.unbind()


def test_fasminnet_överlever_omstart(easee, monkeypatch):
    f, path = easee
    assert ha_easee.set_phases("EH1", 1) is True
    assert json.loads(path.read_text()) == {"EH1": "SinglePhase"}
    # "omstart": RAM-minnet tomt, filen kvar
    monkeypatch.setattr(ha_easee, "_PHASE_STATE", {})
    monkeypatch.setattr(ha_easee, "_PHASE_LOADED", False)
    assert ha_easee.read_charger({"status": "sensor.s"}, "EH1")["phases"] == "SinglePhase"


def test_fassensorn_går_före_minnet(easee):
    f, path = easee
    ha_easee.set_phases("EH1", 3)
    f.states["sensor.fas"] = "single"
    assert ha_easee.read_charger({"status": "sensor.s", "phases": "sensor.fas"}, "EH1")["phases"] == "single"


def test_obegriplig_sensor_faller_tillbaka_på_minnet(easee):
    f, path = easee
    ha_easee.set_phases("EH1", 1)
    f.states["sensor.fas"] = "unknown 7"
    assert ha_easee.read_charger({"status": "sensor.s", "phases": "sensor.fas"}, "EH1")["phases"] == "SinglePhase"


def test_trasig_fil_ger_okänt_läge(easee):
    f, path = easee
    path.write_text("{inte json")
    assert ha_easee.read_charger({"status": "sensor.s"}, "EH1")["phases"] is None
