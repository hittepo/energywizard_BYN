"""gpm:s beslut får inte ändras av generaliseringen till N bilar (2026-11-04). Facit genererades med koden
före ombyggnaden (tests/gpm_golden_gen.py): 260 scenarier x 10 varv med Emils två bilar."""
import gzip, json, os
import pytest

import gpm_golden_gen as gen

FIX = os.path.join(os.path.dirname(__file__), "fixtures", "gpm_golden.json.gz")


def _avsiktligt_andrad(states, e_seq):
    """#174 (2026-11-06, avsiktlig ändring): en bil som INTE är inkopplad tvångsladdas inte (Prio 11.5) och hålls inte
    vid liv av kontaktorskyddet (Prio 3.5). Facit gjordes före den ändringen - scenarier där en ej inkopplad bil hade
    tvång eller laddström i facit jämförs inte. Allt annat måste stämma exakt som förut."""
    for car in ("nissan", "tesla"):
        for st, e in zip(states, e_seq):
            if not st.get(f"{car}_connected", True) and (st.get(f"{car}_force_amps", 0) > 0 or (e.get(f"{car}_limit_a") or 0) >= 6):
                return True
    return False


def _morgongolv(states):
    """#302: två inkopplade bilar under 50 % före kl 06 delar säkringen eller turas om.
    Facit gjordes före den ändringen, så de scenariona jämförs inte."""
    for st in states:
        now = st.get("now")
        if now is None or now.hour >= 6:
            continue
        needy = 0
        for car in ("nissan", "tesla"):
            if not st.get(f"{car}_connected", False):
                continue
            soc = st.get(f"{car}_soc")
            if soc is None or soc >= 50:
                continue
            if st.get(f"{car}_hold") or st.get(f"{car}_charge_completed"):
                continue
            if (st.get(f"{car}_force_amps") or 0) > 0:
                continue
            needy += 1
        if needy >= 2:
            return True
    return False


def _okänt_fasläge_först(states, k, diff):
    """1.2.101 (2026-11-15, avsiktlig ändring): okänt fasläge räknas som 3 faser för en bil som kan växla, så
    solladdningen växlar uttryckligen till 1 fas. Scenariot jämförs inte vidare om första avvikelsen är just ett sådant
    fasbyte i ett varv där fasläget var okänt (resten av scenariot följer av det)."""
    st = states[k] if k < len(states) else {}
    return "tesla_set_phases" in diff and diff["tesla_set_phases"][1] is None and not st.get("tesla_phases")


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


def _utan_borvarde(step):
    """#517 (2026-11-20, avsiktlig ändring): kompressorlåsets loggrad bär nu börvärdet som beställdes ("…, börvärde 22.0 °C").
    Facit gjordes före det, så den tillagda delen jämförs inte; resten av raden och allt annat måste stämma exakt."""
    import re
    if not isinstance(step.get("log"), list):
        return step
    out = dict(step)
    out["log"] = [re.sub(r", börvärde -?[\d.]+ °C\.$", ".", l) if isinstance(l, str) and "Anti-Short-Cycle" in l else l for l in step["log"]]
    return out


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


HEAT_KEYS = ("pump_mode", "pump_target_temp")


def _laset_respekterar(g_step, diff):
    """Granskningen 2026-12-08 (avsiktlig ändring, Emil: rätta alla): kompressorlåset skriver inte längre tillbaka ett fast
    börvärde när läget är detsamma, och släpper för bortaläge, sommarläge, överhettningsskydd och kallhus-räddning. Facit
    gjordes före det. Från första sådana avvikelse jämförs värmepumpens läge, börvärde och värmeraderna i loggen inte
    längre i scenariot (de följer av låset); allt annat (bilar, spa, varmvatten, batteri ...) måste fortfarande stämma."""
    if not set(diff) <= {"pump_target_temp", "pump_mode", "log"}:
        return False
    lines = [l for l in g_step.get("log") or [] if isinstance(l, str) and "Prio 8 (KOMPRESSOR)" in l]
    return any("Låset släpper" in l or ("Anti-Short-Cycle" in l and ", börvärde " not in l) for l in lines)


def _utan_varme(step):
    out = {k: v for k, v in step.items() if k not in HEAT_KEYS}
    if isinstance(step.get("log"), list):
        out["log"] = [l for l in step["log"] if not (isinstance(l, str) and any(t in l for t in ("Prio 5 (HUS)", "Prio 5b", "Prio 8", "Prio 9 (WATCHDOG)")))]
    return out

def _normaliserad_spa_859(g, e):
    """#859 (2026-12-11, avsiktlig ändring): spabadets normaldrift förvärmer nu +1 °C på dygnets billigaste kvartil
    och sänker / aktiverar Eco vid dyra pristoppar. Facit gjordes före det; vid sådant avsiktligt spabeslut
    normaliseras enbart spabadets mål/eco/Prio 4-loggrad, allt annat måste stämma exakt."""
    gl = g.get("log") or []
    spa_new = any(isinstance(l, str) and ("Förvärmer spabadet" in l or "och aktiverar Eco" in l or "Prio 4 (SPA): Prisspik" in l) for l in gl)
    if not spa_new:
        return g, e
    g2, e2 = dict(g), dict(e)
    for k in ("spa_target", "spa_eco"):
        g2.pop(k, None)
        e2.pop(k, None)
    if isinstance(g2.get("log"), list):
        g2["log"] = [l for l in g2["log"] if not (isinstance(l, str) and "Prio 4 (SPA):" in l)]
    if isinstance(e2.get("log"), list):
        e2["log"] = [l for l in e2["log"] if not (isinstance(l, str) and "Prio 4 (SPA):" in l)]
    return g2, e2


def test_samma_beslut_som_fore_ombyggnaden(monkeypatch):
    # Facit skrevs med låstider i UTC. Testet gäller besluten, så visningstiden låses till UTC (1.2.100 visar husets tid).
    import zoneinfo
    import nordpool
    monkeypatch.setattr(nordpool, "price_timezone", lambda: zoneinfo.ZoneInfo("UTC"))
    expected = json.load(gzip.open(FIX, "rt", encoding="utf-8"))
    got = gen.run()
    assert len(got) == len(expected)
    states = gen.scenarios()
    compared = 0
    for i, (g_seq, e_seq) in enumerate(zip(got, expected)):
        if _avsiktligt_andrad(states[i], e_seq) or _morgongolv(states[i]):
            continue
        compared += 1
        heat_free = False
        for k, (g, e) in enumerate(zip(g_seq, e_seq)):
            g = {kk: vv for kk, vv in g.items() if kk in e}         # nya nycklar får finnas, gamla måste stämma
            g, e = _normaliserad_solrad(_utan_borvarde(g)), _normaliserad_solrad(_utan_borvarde(e))
            g, e = _normaliserad_spa_859(g, e)
            g, e = _utan_fas_tillbaka_3fas(states[i][k] if k < len(states[i]) else {}, g, e)
            if g != e and not heat_free and _laset_respekterar(g, {kk for kk in set(g) | set(e) if g.get(kk) != e.get(kk)}):
                heat_free = True
            if heat_free:
                g, e = _utan_varme(g), _utan_varme(e)
            if g != e:
                diff = {kk: (g.get(kk), e.get(kk)) for kk in set(g) | set(e) if g.get(kk) != e.get(kk)}
                if _okänt_fasläge_först(states[i], k, diff):
                    compared -= 1
                    break
                pytest.fail(f"scenario {i} varv {k}: {json.dumps(diff, ensure_ascii=False)[:1500]}")
    # 105 före 1.2.101; okänt fasläge tar bort 39 (jämförs fram till fasbytet), 66 kvar som jämförs helt
    assert compared >= 60, f"för få jämförda scenarier: {compared}"
    print(f"jämförda scenarier: {compared}")
