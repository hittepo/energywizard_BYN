"""Utökat facit för gpm (steg 4a): värmeåterkoppling, bortaläge, varmvattnets ML, spaextra och elbilens laddtak, de nycklar de 2 600 ursprungliga
scenarierna aldrig gav planeringen. Se tests/gpm_ext_gen.py. Facit fångar beteendet så som det var när täckningen lades till."""
import ast
import collections
import gzip
import json
import os
from pathlib import Path

import pytest

import contracts
import gpm_ext_gen as ext
import gpm_golden_gen as base

FIX = os.path.join(os.path.dirname(__file__), "fixtures", "gpm_golden_ext.json.gz")
ROOT = Path(__file__).resolve().parents[1]


def _normaliserad_solrad(step):
    """#734 (2026-12-08, avsiktlig ändring): solraden säger nu "Soligt väder väntas och solen värmer huset genom
    fönstren, så lagrar 0,5 °C mindre." i stället för "Sol väntas (X kWh), lagrar 0,5 °C mindre." - ingen påhittad
    solel för hus utan solceller. Facit gjordes före det, så båda formuleringarna jämförs i gemensam form; resten
    av raden och allt annat måste stämma exakt."""
    import re
    if not isinstance(step.get("log"), list):
        return step
    out = dict(step)
    out["log"] = [re.sub(r" (?:Sol väntas \(-?[\d.]+ kWh\), lagrar|Soligt väder väntas och solen värmer huset genom fönstren, så lagrar) 0,5 °C mindre\.$",
                         " Sol väntas, lagrar 0,5 °C mindre.", l) if isinstance(l, str) else l for l in step["log"]]
    return out


def _utan_fas_tillbaka_3fas(st, g, w):
    """2026-12-13 (avsiktlig ändring, Emil: rätta det): en bil som kan växla fas ställs tillbaka till 3-fas så fort ingen
    solladdning pågår, även när den är inkopplad och vill ladda (förut bara när ingen bil ville ladda, så Carport blev kvar
    på 1-fas hela natten). Facit gjordes före det. I ett varv där Teslan stod på 1-fas och nu får ett byte till 3-fas tas
    just bytet och dess loggrad bort ur jämförelsen; motorn minns inget av bytet, så allt annat måste stämma exakt."""
    import ev_power
    if not (g.get("tesla_set_phases") == 3 and w.get("tesla_set_phases") is None and ev_power.phase_count(st.get("tesla_phases")) == 1):
        return g, w
    g = dict(g)
    g["tesla_set_phases"] = None
    if isinstance(g.get("ev"), dict) and isinstance(g["ev"].get("tesla"), dict):
        g["ev"] = {**g["ev"], "tesla": {**g["ev"]["tesla"], "set_phases": None}}
    if isinstance(g.get("log"), list):
        g["log"] = [l for l in g["log"] if not (isinstance(l, str) and "Återställer Tesla till 3-fas" in l)]
    return g, w


@pytest.fixture(scope="module")
def decisions():
    return ext.run()


def _normaliserad_spa_859(g, w):
    """#859 (2026-12-11, avsiktlig ändring): spabadets normaldrift förvärmer nu +1 °C på dygnets billigaste kvartil
    och sänker / aktiverar Eco vid dyra pristoppar. Facit gjordes före det; vid sådant avsiktligt spabeslut
    normaliseras enbart spabadets mål/eco/Prio 4-loggrad, allt annat måste stämma exakt."""
    gl = g.get("log") or []
    diff_keys = {k for k in set(g) | set(w) if g.get(k) != w.get(k)}
    spa_new = (
        any(isinstance(l, str) and ("Förvärmer spabadet" in l or "och aktiverar Eco" in l or "Prio 4 (SPA): Prisspik" in l) for l in gl)
        or (diff_keys and diff_keys <= {"spa_target", "spa_eco"})
    )
    if not spa_new:
        return g, w
    g2, w2 = dict(g), dict(w)
    for k in ("spa_target", "spa_eco"):
        g2.pop(k, None)
        w2.pop(k, None)
    if isinstance(g2.get("log"), list):
        g2["log"] = [l for l in g2["log"] if not (isinstance(l, str) and "Prio 4 (SPA):" in l)]
    if isinstance(w2.get("log"), list):
        w2["log"] = [l for l in w2["log"] if not (isinstance(l, str) and "Prio 4 (SPA):" in l)]
    return g2, w2


def test_the_decisions_are_exactly_the_recorded_ones(decisions):
    with gzip.open(FIX, "rt", encoding="utf-8") as f:
        want = json.load(f)
    assert len(decisions) == len(want) == ext.N
    states = ext.scenarios()
    for si, (got_seq, want_seq) in enumerate(zip(decisions, want)):
        for k, (g, w) in enumerate(zip(got_seq, want_seq)):
            # Private space-heating metadata is covered by the lab threshold tests.
            decision = _normaliserad_solrad({key: value for key, value in g.items() if key != "space_heat_price_high"})
            w = _normaliserad_solrad(w)
            decision, w = _normaliserad_spa_859(decision, w)
            decision, w = _utan_fas_tillbaka_3fas(states[si][k] if k < len(states[si]) else {}, decision, w)
            assert decision == w, f"scenario {si} steg {k}: {sorted(set(decision) ^ set(w)) or [x for x in decision if decision[x] != w.get(x)][:3]}"


def test_every_key_gpm_reads_is_now_exercised_except_the_documented_one():
    tree = ast.parse((ROOT / "smartbox" / "gpm.py").read_text(encoding="utf-8"))
    reads = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "get" and isinstance(n.func.value, ast.Name) \
                and n.func.value.id == "state" and n.args and isinstance(n.args[0], ast.Constant):
            reads.add(n.args[0].value)
    seen = {k for s in ext.scenarios() for st in s for k in st} | {k for s in base.scenarios() for st in s for k in st}
    assert reads - seen == {"heat_glide_hours"}, f"gpm läser nycklar som ingen scenario ger den: {sorted(reads - seen)}"
    flagged = {k for k, v in contracts.schema("planner-input")["properties"].items() if v.get("x-covered-by-scenarios")}
    assert flagged == seen & set(contracts.schema("planner-input")["properties"])


def test_the_extended_scenarios_reach_the_branches_they_were_made_for(decisions):
    logs = collections.Counter()
    for s in decisions:
        for a in s:
            for line in a["log"]:
                for kw in ("Rumsåterkoppling", "BORTA", "VARMVATTEN, ML", "LEGIONELLA", "SPA", "Återgång", "glida"):
                    if kw.lower() in line.lower():
                        logs[kw] += 1
    assert min(logs[k] for k in ("Rumsåterkoppling", "BORTA", "VARMVATTEN, ML", "SPA", "Återgång")) >= 100, dict(logs)
    assert logs["glida"] >= 1                                     # golvvaktens glidning nås också
    modes = {a["pump_mode"] for s in decisions for a in s}
    assert modes == {"CHEAP", "EXPENSIVE"}


def test_decisions_and_inputs_of_the_extended_scenarios_follow_the_contracts(decisions):
    import jsonschema
    dv = jsonschema.Draft202012Validator(contracts.schema("planner-decision"))
    iv = jsonschema.Draft202012Validator(contracts.schema("planner-input"), format_checker=jsonschema.FormatChecker())
    for seq, dec in zip(ext.scenarios(n=40), decisions[:40]):
        for st, a in zip(seq, dec):
            assert dv.is_valid(contracts.decision_to_wire(a)), [e.message for e in dv.iter_errors(contracts.decision_to_wire(a))][:1]
            errs = list(iv.iter_errors(contracts.planner_input_to_wire(st)))
            assert not errs, f"{errs[0].message[:150]} @ {list(errs[0].path)}"
