"""Initialise an independent F730 installation. No tokens or user files in the image."""
import json
import os
from pathlib import Path
import re
import yaml


def sensor(value):
    if (not isinstance(value, str) or not re.fullmatch(r"sensor\.[a-z0-9_]+", value)
            or value.startswith(("sensor.byn_", "sensor.smartbox_", "sensor.energywizard_"))):
        raise ValueError("Ange en fristående sensor, exempelvis sensor.min_matare")
    return value


def configure(options, house_file, previous_file):
    ids = list(dict.fromkeys(sensor(x.strip()) for x in (options.get("pump_meter") or "").split(",") if x.strip()))
    price = (options.get("price_sensor") or "").strip()
    if price:
        sensor(price)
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
            "entities": {},
        },
    }
    # The dashboard can edit either list. Only a changed app option takes it back.
    previous = json.loads(previous_file.read_text()) if previous_file.exists() else {}
    new = {"pump_meter": ids, "loads": extras}
    changed = False
    # Missing legacy options on upgrade must never clear the dashboard choices.
    if not initial:
        if not ids:
            new["pump_meter"] = previous.get("pump_meter", [])
        if "extra_meters" not in options:
            new["loads"] = previous.get("loads", [])
    for key, value in new.items():
        if initial or (key in previous and previous[key] != value):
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
    if changed or previous != new:
        previous_file.write_text(json.dumps(new), encoding="utf-8")
    return price


if __name__ == "__main__":
    print(configure(json.loads(Path("/data/options.json").read_text()),
                    Path(os.environ["HOUSE_CONFIG_PATH"]), Path("/data/byn-meters.json")))
