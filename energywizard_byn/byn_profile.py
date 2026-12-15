"""Initialise an independent F730 installation. No tokens or user files in the image."""
import json
import os
from pathlib import Path
import re
import yaml


def sensor(value):
    if (not isinstance(value, str) or not re.fullmatch(r"sensor\.[a-z0-9_]+", value)
            or value.startswith(("sensor.byn_", "sensor.smartbox_", "sensor.energywizard_"))):
        raise ValueError("Ange en fristående sensor, exempelvis sensor.varmepump_effekt")
    return value


def configure(options, house_file, previous_file):
    ids = list(dict.fromkeys(sensor(x.strip()) for x in options["pump_meter"].split(",")))
    price = sensor(options["price_sensor"].strip())
    used, names, extras = set(ids), set(), []
    for item in options.get("extra_meters", []):
        entity = sensor(item["entity"].strip())
        name = item["name"].strip()
        if not name or len(name) > 40 or name.casefold() in names or entity in used:
            raise ValueError("Varje undermätare behöver ett unikt namn på 1–40 tecken och en egen sensor")
        names.add(name.casefold())
        used.add(entity)
        extras.append({"name": name, "power": entity})
    initial = not house_file.exists()
    house = yaml.safe_load(house_file.read_text(encoding="utf-8")) if not initial else {
        "house_id": "byn-f730",
        "heat_pump": {
            "enabled": True, "driver": "ha_entities",
            "entities": {
                "indoor_temp": "sensor.bt50_room_temp_s1_40033",
                "outdoor_temp": "sensor.bt1_outdoor_temperature_40004",
                "forward_temp": "sensor.bt2_supply_temp_s1_40008",
                "return_temp": "sensor.eb100_ep14_bt3_return_temp_40012",
                "water_temp": "sensor.bt6_hw_load_40014",
                "compressor": "sensor.compressor_frequency_actual_43136",
            },
        },
    }
    # The dashboard can edit either list. Only a changed app option takes it back.
    previous = json.loads(previous_file.read_text()) if previous_file.exists() else {}
    new = {"pump_meter": ids, "loads": extras}
    changed = False
    # Upgrade only BYN's own F730 profile, leaving explicit mappings alone.
    hp = house.get("heat_pump") or {}
    entities = hp.get("entities") or {}
    if (house.get("house_id") == "byn-f730" and hp.get("driver") == "ha_entities"
            and entities.get("indoor_temp") == "sensor.bt50_room_temp_s1_40033"
            and "curve_offset" not in entities and not entities.get("room_target")):
        entities["curve_offset"] = "number.heat_offset_s1_47011"
        changed = True
    for key, value in new.items():
        if initial or previous.get(key) != value:
            house[key] = value
            changed = True
    if changed:
        overlap = set()
        pump = house.get("pump_meter") or []
        overlap.update([pump] if isinstance(pump, str) else pump)
        for row in house.get("loads") or []:
            entities = row.get("power") or []
            entities = [entities] if isinstance(entities, str) else entities
            if overlap.intersection(entities):
                raise ValueError("En sensor är redan vald för pumpen eller en annan last")
            overlap.update(entities)
        temp = house_file.with_suffix(".tmp")
        temp.write_text(yaml.safe_dump(house, allow_unicode=True, sort_keys=False), encoding="utf-8")
        temp.replace(house_file)
        previous_file.write_text(json.dumps(new), encoding="utf-8")
    return price


if __name__ == "__main__":
    print(configure(json.loads(Path("/data/options.json").read_text()),
                    Path(os.environ["HOUSE_CONFIG_PATH"]), Path("/data/byn-meters.json")))
