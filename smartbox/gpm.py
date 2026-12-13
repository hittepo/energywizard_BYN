"""
gpm.py – Global Priority Manager (Master Logic Tree)

MASTER HIERARCHY (Utvärderas kontinuerligt. Högre siffra överstyr alltid lägre siffra):
Prio 12: HÅRDKODAD SÄKERHET (Anti-Overheat) - Max 65°C VV, 40°C Spa. Failsafe 21°C för pump.
Prio 11: MANUELL TVÅNGSVÄRME - Överstyr allt. Värmer mot target omedelbart. Stängs ovillkorligen av kl 23:00.
Prio 10: PREDIKTIV PEAK SHAVING - Stryper EV och Spa omedelbart om E_prognos hotar gränsen.
Prio 9:  WATCHDOG & FAILSAFE - Tvingar 21°C om Modbus-kontakt tappas > 45 minuter.
Prio 8:  KOMPRESSORSKYDD (Dwell Time) - Låser AI:n i CHEAP (60m) / EXPENSIVE (45m).
Prio 7:  LEGIONELLA - Tvingande var 14:e dag till 60°C. Proaktiv start dag 12+ vid sol/minuspris.
Prio 6:  VARMVATTEN (Failsafe) - Tvingar produktion om beredaren sjunker under 38°C (Dusch-garanti).
Prio 5.8: PREDIKTIVT VARMVATTEN - Föruppvärmer om ML-modellen bedömer sannolikhet >40% för nära förestående dusch.
Prio 5:  HUSVÄRME (Adaptive Comfort) - Styrs av spot-spread och modifieras av husets termiska tröghet (ML).
Prio 4:  SPABAD (Smart Mode) - Max vid minuspris, dynamisk soltröskel, eller ML-optimerad uppvärmning mot tid.
Prio 3.8: PREDIKTIV ELBILSLADDNING (ML) - Tvingar laddning om bilen snart ska åka och batteriet är lågt.
Prio 3.5: EV BATTERISKYDD - Tvingar laddningen att fortsätta i minst 30 minuter efter start.
Prio 3:  ELBILSLADDNING - Laddar baserat på Spread-Scoring och tillgänglig hus-ström.
Prio 2:  SOLCELLSOPTIMERING - Vid minuspris används PI-regulator för att hålla nettoexport exakt på 0 W.
Prio 1:  NORMALDRIFT / DVALA - Spa dalar mot 15°C i ECO, pump på sparläge (20°C).
"""

from datetime import datetime, timedelta, timezone
import learning
import logger
import notifier
import ev_power
import nordpool
import electricity_support


def _percentile(values, pct):
    """Enkel percentil (nearest-rank) av en lista. Används för spread-adaptiva pris-trösklar
    i stället för magiska multiplikatorer (×1.4/×1.5/×2.0) som är blinda för dagens spridning."""
    if not values:
        return None
    s = sorted(values)
    k = max(0, min(len(s) - 1, int(round((pct / 100.0) * (len(s) - 1)))))
    return s[k]


SOLAR_EV_EXPENSIVE_IMPORT_W = 500.0   # solladdning som köper mer än så här från nätet vid dyr el justeras varje minut i stället för var 5:e
SOLAR_EV_FAST_EVAL_MIN = 1.0


def _is_expensive(price, all_prices):
    """Dyr = i dygnets dyraste tredjedel (samma definition som appens 'dyrt'); en platt dag eller minuspris räknas inte som dyr."""
    p67 = _percentile(all_prices, 67)
    return price is not None and price > 0 and p67 is not None and price >= p67


SPA_EV_PAUSE_MAX_DROP_C = 5.0      # badet pausas under bilens laddfönster så länge det är högst så här många grader under normaltemperaturen

def _ev_fuse_room(state, house_excluding_ev):
    """Ledig ström för bilarna mot huvudsäkringen. Med färsk mätdata kommer taket från den termiska
    säkringsmodellen (fuse_guard.py, satt av main.py som 'ev_fuse_cap_a') - den tål korta toppar
    och stryper på säkringens värme, inte på en enskild minut. Utan den (tester, Tibber nere):
    den tidigare formeln säkring - husets last (värsta fasen)."""
    cap = state.get('ev_fuse_cap_a')
    if cap is not None:
        return max(0, int(cap))
    return max(0, state.get('max_fuse_a', 16) - house_excluding_ev)



# Husvärme UTAN innegivare: motorn ser inte om huset kyls ut, så sänkningen vid dyr el får
# skydd i stället: kortare tid i sträck, och mindre (eller ingen) sänkning när det är kallt ute.
NO_SENSOR_MAX_LOWERED_S = 3 * 3600     # högst 3 h sänkt i sträck ...
NO_SENSOR_RECOVER_S = 3600             # ... sedan minst 1 h normal värme innan nästa sänkning
NO_SENSOR_COLD_LIMIT_C = -5.0          # kallare än så: högst 1 °C sänkning
NO_SENSOR_NO_DROP_C = -15.0            # kallare än så: ingen sänkning alls


def _car_specs(state, car_ids):
    """Varje bils egenskaper ur installationen (main.py bygger car_specs ur house_config: laddboxens faser och
    maxström). phases: "1" = alltid 1-fas, "3" = alltid 3-fas, "auto" = kan växla. Inga bilnamn i koden."""
    specs = state.get('car_specs') or {}
    out = {}
    for cid in car_ids:
        s = specs.get(cid) or {}
        ph = str(s.get('phases', 'auto')).lower()
        out[cid] = {"name": s.get("name") or cid.capitalize(), "max_a": int(s.get("max_a") or 16),
                    "phases": ph if ph in ("1", "3", "auto") else "auto", "max_charge_kw": s.get("max_charge_kw")}
    return out


def _primary_car(cars, prios):
    """Den prioriterade bilen: den första med prioritet 1, annars den sista bland dem med lägst siffra
    (samma val som förut med två bilar: Nissan bara om den har prio 1, annars Tesla)."""
    for cid in cars:
        if prios.get(cid) == 1:
            return cid
    low = min(prios.get(c, 9) for c in cars)
    return [c for c in cars if prios.get(c, 9) == low][-1]


def _split_amps(final, cars, prios, specs, min_a, other_share=None):
    """Fördelar final A mellan bilarna som ska laddas. Två bilar: exakt den gamla regeln (den prioriterade
    får 60 %, den andra other_share eller resten; når någon inte min_a får den andra allt). Fler: i prioritetsordning."""
    out = {c: 0 for c in cars}
    if not cars:
        return out
    cap = lambda c: specs[c]["max_a"]
    if len(cars) == 1:
        out[cars[0]] = min(final, cap(cars[0]))
        return out
    if len(cars) == 2:
        p = _primary_car(cars, prios)
        o = cars[1] if cars[0] == p else cars[0]
        out[p] = min(int(final * 0.6), cap(p))
        out[o] = min(final - out[p], cap(o)) if other_share is None else min(int(final * other_share), cap(o))
        if out[cars[0]] < min_a:
            out[cars[0]] = 0
            out[cars[1]] = min(final, cap(cars[1]))
        if out[cars[1]] < min_a:
            out[cars[1]] = 0
            out[cars[0]] = min(final, cap(cars[0]))
        for c in cars:
            out[c] = min(out[c], cap(c))
        return out
    left = final
    for c in sorted(cars, key=lambda c: (prios.get(c, 9), cars.index(c))):
        a = min(left, cap(c))
        if a >= min_a:
            out[c] = a
            left -= a
    return out


def _needy_morning_cars(state, car_ids, morning_soc, morning_hour, now):
    """Bilar under morgongolvet före deadline: inkopplade, inte pausade, inte fulla."""
    if now.hour >= morning_hour:
        return []
    out = []
    for c in car_ids:
        soc = state.get(f"{c}_soc")
        if not state.get(f"{c}_connected", False):
            continue
        _floor = state.get(f"{c}_floor_soc")
        _floor = morning_soc if _floor is None else float(_floor)      # #426: golvet per bil (0 = av)
        if soc is None or _floor <= 0 or soc >= _floor:
            continue
        if state.get(f"{c}_hold") or state.get(f"{c}_charge_completed"):
            continue
        if (state.get(f"{c}_force_amps") or 0) > 0:
            continue
        if state.get(f"{c}_grid_allowed", True) is False:
            continue                     # #427 bara sol: morgongolvet laddar inte från nätet
        out.append(c)
    return out


def ensure_morning_floor_share(actions, state, car_ids, specs, min_a, now, log=None):
    """När flera bilar ska nå 50 % före morgonen: ingen får 0 A medan en annan laddar,
    så länge säkringen räcker. Räcker den bara till en bil i taget växlar vi varje halvtimme
    till den hungrigaste (lägst SoC). Leaf-natten 11/12 nov 2026: Tesla (prio 1) fick 16 A
    medan Nissan stod på 0 A trots samma 50 %-mål."""
    try:
        import decisions as _dec
        morning_soc = float(getattr(_dec, "MORNING_MIN_SOC", 50))
        morning_hour = int(getattr(_dec, "MORNING_HOUR", 6))
    except Exception:
        morning_soc, morning_hour = 50.0, 6
    needy = _needy_morning_cars(state, car_ids, morning_soc, morning_hour, now)
    if len(needy) < 2:
        return False
    house_a = max(0, int(state.get("house_load_a", 0) or 0) - int(state.get("ev_actual_a", 0) or 0))
    if (state.get("avg_net_w") or 0) < -500:
        house_a = 0
    avail = int(_ev_fuse_room(state, house_a))
    if avail < min_a:
        return False

    caps = {c: int((specs.get(c) or {}).get("max_a") or 16) for c in needy}
    starved = [c for c in needy if int(actions.get(f"{c}_limit_a", 0) or 0) < min_a]
    if not starved:
        return False

    if avail >= min_a * len(needy):
        # Rättvist: minst min_a var, resten till den hungrigaste (lägst SoC).
        base = {c: min_a for c in needy}
        left = avail - min_a * len(needy)
        order = sorted(needy, key=lambda c: (state.get(f"{c}_soc") is None, state.get(f"{c}_soc") or 0))
        for c in order:
            extra = min(left, max(0, caps[c] - base[c]))
            base[c] += extra
            left -= extra
        for c in needy:
            actions[f"{c}_limit_a"] = min(caps[c], base[c])
        if log is not None:
            _set = ", ".join(f"{(specs.get(c) or {}).get('name', c)}: {actions[f'{c}_limit_a']}A" for c in needy)
            log.append(
                f"🚗 Prio 3.6 (MORGONGOLV): Båda under {morning_soc:.0f}% före kl {morning_hour:02d} — "
                f"delar säkringen så ingen blir utan ström. Sätter {_set}."
            )
        return True

    # Säkringen räcker bara till en bil: växla varje 30 min till lägst SoC (stabilt inom blocket).
    block = now.hour * 2 + (0 if now.minute < 30 else 1)
    order = sorted(
        needy,
        key=lambda c: (state.get(f"{c}_soc") is None, state.get(f"{c}_soc") or 0, c),
    )
    winner = order[block % len(order)]
    for c in needy:
        actions[f"{c}_limit_a"] = min(caps[c], avail) if c == winner else 0
    if log is not None:
        name = (specs.get(winner) or {}).get("name", winner)
        log.append(
            f"🚗 Prio 3.6 (MORGONGOLV): Säkringen räcker bara till en bil — "
            f"{name} laddar denna halvtimme (lägst SoC / turas om), övriga pausas."
        )
    return True


def no_sensor_heat(mode, outdoor_c, cheap_t, expensive_t, lowered_since, recover_until, now):
    """(läge, måltemp, lowered_since, recover_until, förklaring) för ett hus utan innegivare."""
    if mode != "EXPENSIVE":
        return mode, cheap_t, None, recover_until, None
    if recover_until is not None and now < recover_until:
        left = int((recover_until - now).total_seconds() // 60)
        return "CHEAP", cheap_t, None, recover_until, (
            f"Utan innegivare: huset har varit sänkt länge - normal värme ett tag till ({left} min) innan nästa sänkning.")
    out = 0.0 if outdoor_c is None else float(outdoor_c)
    drop = max(0.0, cheap_t - expensive_t)
    if out < NO_SENSOR_NO_DROP_C:
        drop = 0.0
    elif out < NO_SENSOR_COLD_LIMIT_C:
        drop = min(drop, 1.0)
    if drop <= 0:
        return "CHEAP", cheap_t, None, None, f"Utan innegivare: för kallt ute ({out:.0f}°C) för att sänka värmen - håller normal värme."
    lowered_since = lowered_since or now
    if (now - lowered_since).total_seconds() >= NO_SENSOR_MAX_LOWERED_S:
        return "CHEAP", cheap_t, None, now + timedelta(seconds=NO_SENSOR_RECOVER_S), (
            f"Utan innegivare: värmen har varit sänkt i {NO_SENSOR_MAX_LOWERED_S // 3600} h - höjer igen en timme så huset inte kyls ut.")
    since_min = int((now - lowered_since).total_seconds() // 60)
    return "EXPENSIVE", cheap_t - drop, lowered_since, None, (
        f"Utan innegivare: dyr el - sänker värmen {drop:.0f}°C (sänkt i {since_min} min, högst {NO_SENSOR_MAX_LOWERED_S // 3600} h i sträck).")


def _local_hm(t):
    """Klockslag i husets tid (prisområdets tidszon, svensk tid hos oss). Motorns now är UTC och containern kör UTC,
    så astimezone() utan zon räcker inte."""
    try:
        return t.astimezone(nordpool.price_timezone()).strftime('%H:%M') if t.tzinfo else t.strftime('%H:%M')
    except Exception:
        return str(t)


class GlobalPriorityManager:
    def __init__(self):
        self.pump_mode_lock_until = None
        self.current_pump_mode = "EXPENSIVE"
        # PI-regulator för solcellsexport
        self.pi_integral_error = 0.0
        self.last_pi_time = None
        self.kp = 0.005  # Proportional gain
        self.ki = 0.0005 # Integral gain
        
        self.ev_charging_since = {} # Per-car tracking for battery protection
       # Realtids-beräkning för EV Solcellsladdning
        self.ev_solar_last_eval_time = None
        self.ev_solar_target_amps = 0
        self.ev_solar_target_phases = 0
        self.ev_solar_charge_active = False
        self.ev_solar_phase_pause = False  # FIX #16: tillfällig 0A-paus under kontaktor-cooldown
        self.last_global_phase_switch = None
        self.avg_net_history = []
        self.spa_solar_since = None       # när spabadets solvärme startade (hysteres, se _spa_solar_hold)
        self.spa_cooldown_until = None
        self.prio5_hysteresis_active = False
        self.fb_ramp_sp = None            # rumsåterkopplingens senast satta börvärde och när (rampen uppåt, se Prio 5b)
        self.fb_ramp_at = None
        self.no_sensor_lowered_since = None   # husvärme utan innegivare: sänkt sedan
        self.no_sensor_recover_until = None   # ... och normal värme minst till
        # FIX: borttagen död variabel prio5_min_hysteresis_active (skrevs/lästes aldrig).

        # För larm om hög nettoeffekt (15 minuter)
        self.high_load_start_time = None
        self.high_load_notified = False

        # Återställ kompressorspärren om containern just startade om
        self._restore_compressor_lock()


    SPA_SOLAR_MIN_RUN = timedelta(minutes=10)

    @staticmethod
    def _spa_draw(state):
        """Vad spabadets värmare drar just nu (W), 0 om den inte värmer."""
        w = state.get('spa_measured_w')
        return float(w) if w is not None and w > 1000.0 else 0.0

    def _spa_solar_hold(self, avg_net, state, now, threshold):
        """Fortsätt solvärmen i spabadet: överskottet räknas UTAN badets egen värmare (annars stänger badet av sig
        självt när det börjar dra 3 kW, och slår på igen när det stängt - av/på med några minuters mellanrum,
        2026-11-04), och badet går minst SPA_SOLAR_MIN_RUN innan det får stängas."""
        if self.spa_solar_since is None:
            return False
        if now - self.spa_solar_since < self.SPA_SOLAR_MIN_RUN:
            return True
        if avg_net - self._spa_draw(state) < threshold:
            return True
        self.spa_solar_since = None
        return False
    def _cold_rescue_setpoint(self, state, now):
        """Börvärde för kallhus-räddningen (Prio 5, medianen under indoor_min i 30 min). Emil valde 2026-12-08 "Snabbramp +
        kapacitetstak": börvärdet går mot temp_cheap men höjs högst heat_ramp_step_cold (standard 2 x heat_ramp_step) per
        heat_ramp_minutes, och inte över det inlärda kapacitetstaket (heat_cap_sp) när elen kostar, så att ett hopp på flera
        grader inte drar in elpatronen. Gradminutvakten gäller inte här: huset är kallt på riktigt. Aldrig under indoor_min.
        Utan heat_ramp_minutes och utan kapacitetstak: temp_cheap direkt, som förut. (börvärde, förklaring för loggraden)."""
        target = float(state.get('temp_cheap', 22.0) or 22.0)
        why = ""
        try:
            lo = float(state.get('indoor_min', 19.0) or 19.0)
        except (TypeError, ValueError):
            lo = 19.0
        cap_sp = state.get('heat_cap_sp')
        paying = float(state.get('current_price') or 0) > 0
        try:
            if cap_sp is not None and paying and target > float(cap_sp):
                target = max(float(cap_sp), lo)
                why += f". Kapacitetstak {float(cap_sp):.0f} °C: högre börvärde ger bara elpatron"
        except (TypeError, ValueError):
            pass
        try:
            ramp_min = float(state.get('heat_ramp_minutes') or 0)
            ramp_step = float(state.get('heat_ramp_step') or 1.0)
            cold_step = float(state.get('heat_ramp_step_cold') or 2.0 * ramp_step)
        except (TypeError, ValueError):
            ramp_min, ramp_step, cold_step = 0.0, 1.0, 2.0
        if ramp_min > 0:
            try:
                prev = self.fb_ramp_sp if self.fb_ramp_sp is not None else (float(state['pump_setpoint']) if state.get('pump_setpoint') is not None else None)
            except (TypeError, ValueError):
                prev = None
            if prev is not None and target > prev:
                step_now = max(cold_step, ramp_step, 0.5)
                due = self.fb_ramp_at is None or (now - self.fb_ramp_at).total_seconds() / 60.0 >= ramp_min
                new_sp = min(target, prev + step_now) if due else prev
                new_sp = max(new_sp, min(lo, target))
                if new_sp < target:
                    why += f". Snabbramp: högst {step_now:g} °C per {ramp_min:g} min (nu {new_sp:.1f} °C på väg mot {target:.1f} °C)"
                if due or new_sp != prev:
                    self.fb_ramp_sp, self.fb_ramp_at = new_sp, now
                target = new_sp
            else:
                self.fb_ramp_sp, self.fb_ramp_at = target, now
        return target, why

    def _restore_compressor_lock(self):
        try:
            with logger.get_db() as conn, conn.cursor() as cur:
                cur.execute("SELECT active_mode, timestamp FROM sensor_log WHERE active_mode IS NOT NULL ORDER BY timestamp DESC LIMIT 1")
                row = cur.fetchone()
                if row:
                    last_mode, last_ts = row[0], row[1]
                    if (datetime.now(last_ts.tzinfo) - last_ts) < timedelta(minutes=45):
                        self.current_pump_mode = last_mode
                        # FIX: Återställ även kompressorspärren över omstart, annars kan pumpen
                        # korttidscyklas direkt efter omstart om priset just växlat läge.
                        # Behåll last_ts tidszon (tz-aware) så jämförelsen mot now (tz-aware) i Prio 8 funkar.
                        dwell_mins = 60 if last_mode == "CHEAP" else 45
                        lock_until = last_ts + timedelta(minutes=dwell_mins)
                        if lock_until > datetime.now(last_ts.tzinfo):
                            self.pump_mode_lock_until = lock_until
        except Exception as e:
            # FIX: Logga felet i stället för att svälja det helt tyst.
            print(f"GPM _restore_compressor_lock misslyckades: {e}")

    # Motorns tillstånd (det den minns mellan varven). Planeringen som egen process (steg 4d) får det med varje anrop, så att den fattar samma beslut
    # som motorn i Core oavsett när den startade. Listan är ALLA attribut som evaluate() och hjälpmetoderna skriver (kontrollerat med ast i
    # tests/test_planner_state.py). Fyra av dem skapas först när en gren körs (hasattr-mönstret): de exporteras bara om de finns.
    STATE_FIELDS = ("pump_mode_lock_until", "current_pump_mode", "pi_integral_error", "last_pi_time", "kp", "ki", "ev_charging_since",
                    "ev_solar_last_eval_time", "ev_solar_target_amps", "ev_solar_target_phases", "ev_solar_charge_active", "ev_solar_phase_pause",
                    "ev_solar_started_at", "last_global_phase_switch", "avg_net_history", "spa_solar_since", "spa_cooldown_until",
                    "prio5_hysteresis_active", "no_sensor_lowered_since", "no_sensor_recover_until", "high_load_start_time", "high_load_notified",
                    "hw_solar_since", "house_solar_since", "last_price_mode", "fb_ramp_sp", "fb_ramp_at")

    # De som INTE sätts i __init__ (skapas först när en gren körs): saknas de i en ögonblicksbild tas de bort vid import.
    DYNAMIC_STATE_FIELDS = ("ev_solar_started_at", "hw_solar_since", "house_solar_since", "last_price_mode")

    @staticmethod
    def _enc_state(v):
        if isinstance(v, datetime):
            return {"$dt": v.isoformat()}
        if isinstance(v, dict):
            return {str(k): GlobalPriorityManager._enc_state(x) for k, x in v.items()}
        if isinstance(v, tuple):
            return {"$tuple": [GlobalPriorityManager._enc_state(x) for x in v]}
        if isinstance(v, list):
            return [GlobalPriorityManager._enc_state(x) for x in v]
        if hasattr(v, "item") and not isinstance(v, (int, float, str, bool)):     # numpy-skalär
            return v.item()
        return v

    @staticmethod
    def _dec_state(v):
        if isinstance(v, dict):
            if set(v) == {"$dt"}:
                return datetime.fromisoformat(v["$dt"])
            if set(v) == {"$tuple"}:
                return tuple(GlobalPriorityManager._dec_state(x) for x in v["$tuple"])
            return {k: GlobalPriorityManager._dec_state(x) for k, x in v.items()}
        if isinstance(v, list):
            return [GlobalPriorityManager._dec_state(x) for x in v]
        return v

    def export_state(self) -> dict:
        """Motorns tillstånd som JSON-säker dict (tidpunkter och tupler som taggade värden), inför ett anrop till planeringens process."""
        return {k: self._enc_state(getattr(self, k)) for k in self.STATE_FIELDS if hasattr(self, k)}

    def import_state(self, snapshot: dict) -> None:
        """Gör den här motorns tillstånd identiskt med ett exporterat: fält som saknas i ögonblicksbilden tas bort (de skapas först när en gren körs)."""
        for k in self.STATE_FIELDS:
            if k in snapshot:
                setattr(self, k, self._dec_state(snapshot[k]))
            elif k in self.DYNAMIC_STATE_FIELDS and hasattr(self, k):
                delattr(self, k)

    def evaluate(self, state: dict) -> dict:
        now = state.get('now') or datetime.now(timezone.utc)
        # FIX: gör now tz-AWARE så jämförelsen mot tz-aware pump_mode_lock_until (Prio 8, från DB)
        # aldrig kraschar. Produktionen skickar alltid aware now; detta skyddar default/test-vägen.
        if now.tzinfo is None:
            now = now.replace(tzinfo=timezone.utc)
        # FIX: current_price kan vara explicit None i state (nordpool.get_price_info
        # returnerar None när det saknas pris i DB för aktuell kvart; main.py sätter
        # nyckeln oberoende av det). .get()'s default gäller bara vid SAKNAD nyckel,
        # så None når sig till jämförelser som `price < 0` nedan (#208) → TypeError.
        # Normalisera till det avsedda fallback-värdet 0.0.
        current_price = state.get('current_price')
        price = current_price if current_price is not None else 0.0
        # EKONOMISKT OPTIMUM vid minuspris: paid_to_import = djupt minuspris där den verkliga
        # köpkostnaden (nordpool.full_buy_cost - moms+nätavgift+skatt, källoberoende formel)
        # blir negativ → maxa nätuttag + strypa solen (importera allt → max betalning).
        paid_to_import = price is not None and nordpool.full_buy_cost(price, now) < 0
        pv_power = state.get('pv_power_w') or 0.0   # okänd solprognos (#800): ingen solboost antas
        # #787: avg_net_w är soltillskrivet (solar_net.py) - batteriexport räknas inte som
        # solöverskott, så alla solgrenar nedan läser det. grid_net_w är verkliga nätnettot,
        # för det som reglerar exporten i sig (PI:n vid minuspris). Saknas det (gamla state)
        # är de samma sak, som förut.
        # #800: avg_net_w=None betyder att elmätaren inte svarade - okänt, inte 0 W.
        # Solgrenarna nedan läser avg_net < tröskel som överskott; med okänt nät ska
        # ingen av dem starta, effektlarmet inte slå och PI:n inte reglera. Lokalt
        # räknas med 0 för aritmetikens skull, men varje beslut som skulle läsa 0
        # som ett verkligt värde grindas av net_known/grid_known.
        _avg_net_raw = state.get('avg_net_w', 0.0)
        net_known = isinstance(_avg_net_raw, (int, float)) and _avg_net_raw == _avg_net_raw
        avg_net = float(_avg_net_raw) if net_known else 0.0
        _grid_raw = state.get('grid_net_w', _avg_net_raw)
        grid_known = isinstance(_grid_raw, (int, float)) and _grid_raw == _grid_raw
        grid_net = float(_grid_raw) if grid_known else avg_net
        
        _dyn_raw = state.get('dynamic_limit')
        dyn_limit = float(_dyn_raw) if _dyn_raw is not None else 99.0
        _hyst_raw = state.get('hysteresis')
        hysteresis = float(_hyst_raw) if _hyst_raw is not None else 0.10
        _cool_raw = state.get('predicted_cooling_rate')
        cooling_rate = float(_cool_raw) if _cool_raw is not None else 0.0
        
        # --- 1. TVILLING-JUSTERAD PRISGRÄNS ---
        _scale = nordpool.price_scale()       # tilläggen är kalibrerade i kronor (granskningen 2026-12-08: skala per valuta)
        if cooling_rate > 0.15:
            dyn_limit += 0.30 * _scale
        elif cooling_rate > 0.05:
            dyn_limit += 0.10 * _scale

        # --- 2. HYSTERES & GRÅZON FÖR VÄRMEPUMPEN ---
        # Detta garanterar att pumpen inte stänger av och på hela tiden.
        # Den "kustar" bekvämt i gråzonen.
        if not hasattr(self, 'last_price_mode'):
            self.last_price_mode = "EXPENSIVE"
            
        # Tidstariffen räknas in (#179): dynamic_limit är rangordnad på spot + tariff, så priset jämförs likadant.
        # Utan tidstariff är tillägget 0 och allt är som förut.
        tou_now = nordpool.tou_spot_extra(now) if price is not None else 0.0
        price_cmp = nordpool.planning_buy_price(price, now) if price is not None else None
        if price_cmp is not None:
            if price_cmp <= (dyn_limit - hysteresis):
                self.last_price_mode = "CHEAP"
            elif price_cmp >= (dyn_limit + hysteresis):
                self.last_price_mode = "EXPENSIVE"
            
        base_pump_mode = self.last_price_mode
        
        # --- Bilarna: valfritt antal, egenskaper ur installationen (car_specs) ---
        car_ids = list(state['car_ids']) if 'car_ids' in state else []
        specs = _car_specs(state, car_ids)

        # --- 3. INITIERA MED RÄTT PRISLÄGE (Kostnadsoptimerat) ---
        # Elstödet (#606) sänker värdet av en sparad kWh med samma belopp varje timme. Börvärdet
        # på en redan dyr timme ger därför av mindre komfort. Vilken timme som är dyr bestäms
        # ovan, av de oförändrade timpriserna.
        cheap_t = float(state.get('temp_cheap', 22.0) or 22.0)
        save_t = float(state.get('temp_expensive', 20.0) or 20.0)
        if base_pump_mode == "CHEAP":
            pump_target = cheap_t
        else:
            pump_target = electricity_support.comfort_setpoint(cheap_t, save_t, price, state.get("support_rate"))
        actions = {
            "spa_target": state.get('spa_low_temp', 15.0),
            "spa_eco": True,
            "pump_target_temp": pump_target,
            "water_target_temp": state.get('water_target_normal', 50.0) if base_pump_mode == "CHEAP" else (state.get('water_target_normal', 50.0) - 10.0),
            "pump_mode": base_pump_mode,
            "space_heat_price_high": current_price is not None and price_cmp >= dyn_limit + hysteresis,
            "spa_solar_boost_active": False,
            "pump_run_water": False,
            "solar_limit_pct": 100,
            "log": []
        }
        for cid in car_ids:
            actions[f"{cid}_limit_a"] = 0
            actions[f"{cid}_set_phases"] = None
        
        symbol = nordpool.cost_settings().get("symbol", "kr")
        _pt = f"{price_cmp:.2f} {symbol}" + (f" inkl. tidstariff {tou_now:.2f}" if tou_now else "")
        if base_pump_mode == "CHEAP":
            actions["log"].append(f"🟢 Grundläge: Billig el ({_pt} <= {dyn_limit - hysteresis:.2f} {symbol}). Värmepump och Varmvatten i normaldrift.")
        elif price_cmp < (dyn_limit + hysteresis):
            actions["log"].append(f"⏸️ Grundläge: Gråzon ({_pt}). Ligger kvar i läge '{base_pump_mode}'.")
        else:
            note = ""
            if abs(pump_target - save_t) >= 0.05:
                note = (f" Elstödet gör en sparad kWh värd mindre, så börvärdet blir {pump_target:.1f} °C "
                        f"i stället för {save_t:.1f} °C. Timpriserna för schemat är desamma.")
            actions["log"].append(f"🔴 Grundläge: Dyr el ({_pt} >= {dyn_limit + hysteresis:.2f} {symbol}). Värmepump styrs ner till sparläge.{note}")

        if net_known:      # okända minuter hör inte hemma i rullande medelvärdet (#800)
            self.avg_net_history.append(avg_net)
            if len(self.avg_net_history) > 5:
                self.avg_net_history.pop(0)
        rolling_avg_net = (sum(self.avg_net_history) / len(self.avg_net_history)
                           if self.avg_net_history else avg_net)

        # --- 15-minuterslarm för hög nettoeffekt (bara relevant MED effekttariff) ---
        current_target_limit = state.get('current_target_limit', 10.0)
        power_limit_w = current_target_limit * 1000.0

        if net_known and state.get('peak_shaving_enabled', True) and avg_net > power_limit_w:
            if self.high_load_start_time is None:
                self.high_load_start_time = now
                self.high_load_notified = False
            else:
                time_above = now - self.high_load_start_time
                if time_above >= timedelta(minutes=15) and not self.high_load_notified:
                    notifier.alert_high_net_power(avg_net / 1000.0, current_target_limit, 15)
                    self.high_load_notified = True
                    actions["log"].append("🔔 LARM: Skickade notis om hög nettoförbrukning (>15 min).")
        else:
            self.high_load_start_time = None
            self.high_load_notified = False

        # --- Läs in och sanera EV-status (per bil) ---
        soc = {c: state.get(f'{c}_soc') for c in car_ids}
        completed = {c: state.get(f'{c}_charge_completed', False) for c in car_ids}
        prios = {c: state.get(f'{c}_prio', 2) for c in car_ids}
        connected = {c: state.get(f'{c}_connected', False) for c in car_ids}
        # Failsafe: Om SOC är tydligt under 95% men flaggan är satt, nollställ den.
        # Detta skyddar mot om `main.py` missar en uppdatering pga en tillfälligt otillgänglig sensor.
        for c in car_ids:
            if soc[c] is not None and soc[c] < 95 and completed[c]:
                completed[c] = False
                actions["log"].append(f"🔋 GPM Failsafe: {specs[c]['name']} SOC < 95%, återställer 'charge_completed' flaggan.")

        needs = {c: connected[c] and not completed[c] and (soc[c] is None or soc[c] < 98) for c in car_ids}
        any_ev_needs_charge = any(needs.values())

        for c in car_ids:
            if connected[c] and soc[c] is None:
                actions["log"].append(f"⚠️ GPM Failsafe: {specs[c]['name']} API offline (SOC saknas). Antar att laddning behövs.")

        EV_MIN_CHARGE_AMPS = 6
        EV_MAX_CHARGE_AMPS = 16

        # --- Prio 3.5: REAL-TIME SOLAR EV CHARGING (5-min intervall) ---
        THREE_PHASE_MIN_SURPLUS_W = -4200 # ~6A 3-fas
        ONE_PHASE_MIN_SURPLUS_W   = -1400 # ~6A 1-fas
        # #428: per bil solmål, starttröskel och balanspunkt. En bil över sitt solmål solladdar inte. Starttröskeln och
        # balanspunkten tas från den prioriterade bilen bland dem som vill solladda.
        solar_needs = {c: needs[c] and (state.get(f"{c}_solar_soc") is None or soc[c] is None
                                        or soc[c] < float(state.get(f"{c}_solar_soc"))) for c in car_ids}
        _solar_cars = sorted([c for c in car_ids if solar_needs[c]], key=lambda c: prios.get(c, 9))
        _lead = _solar_cars[0] if _solar_cars else None
        _start_kw = state.get(f"{_lead}_solar_start_kw") if _lead else None
        if _start_kw:
            ONE_PHASE_MIN_SURPLUS_W = min(ONE_PHASE_MIN_SURPLUS_W, -1000.0 * float(_start_kw))
        solar_balance_w = float(state.get(f"{_lead}_solar_balance_w") or 0.0) if _lead else 0.0
        # #430: ordningen för solöverskottet. info per last: vill ha, går redan, sedan när, överskott som krävs.
        import solar_order
        s_order = solar_order.normalize(state.get('solar_order'))
        # Bara en egen ordning styr. Standard (ingen inställning) = det inbyggda beteendet, oförändrat.
        s_custom = bool(state.get('solar_order')) and s_order != solar_order.DEFAULT
        surplus_w = max(0.0, -avg_net) if net_known else 0.0
        _spa_t = state.get('spa_temp')
        _spa_mx = state.get('spa_max_temp', 40.0)
        _spa_w = state.get('spa_measured_w') if (state.get('spa_measured_w') or 0) > 1000 else 3000.0
        _in_cd = bool(self.spa_cooldown_until and now < self.spa_cooldown_until)
        _ind, _indmax = state.get('indoor_temp'), state.get('indoor_max', 22.5)
        _heat_stop = state.get('heat_stop_outdoor')
        _summer = state.get('outdoor_avg_5d') is not None and state['outdoor_avg_5d'] >= (_heat_stop if _heat_stop is not None else 17.0)
        s_info = {
            "ev": {"wants": any(solar_needs.values()), "active": bool(self.ev_solar_charge_active),
                   "since": getattr(self, 'ev_solar_started_at', None), "min_w": -ONE_PHASE_MIN_SURPLUS_W},
            "spa": {"wants": bool(state.get('has_spa', True)) and _spa_t is not None and _spa_t < _spa_mx - 0.2 and not _in_cd
                             and not state.get('away_mode_active', False),
                    "active": self.spa_solar_since is not None, "since": self.spa_solar_since,
                    "min_w": _spa_w * min(0.95, 0.33 + 0.09 * max(0.0, (_spa_mx - _spa_t) if _spa_t is not None else 0.0))},
            "hotwater": {"wants": state.get('water_temp') is not None and state.get('water_temp') < 58.0,
                         "active": getattr(self, 'hw_solar_since', None) is not None, "since": getattr(self, 'hw_solar_since', None),
                         "min_w": 2000.0},
            "house": {"wants": _ind is not None and _ind < _indmax - 0.5 and not _summer,
                      "active": getattr(self, 'house_solar_since', None) is not None, "since": getattr(self, 'house_solar_since', None),
                      "min_w": 1500.0},
        }
        def _so_blocker(*a, **k):
            return solar_order.blocker(*a, **k) if s_custom else None
        actions["solar_order"] = s_order if s_custom else None
        actions["solar_info"] = {k: {"wants": v["wants"], "active": v["active"], "min_w": v["min_w"]} for k, v in s_info.items()}

        max_possible_phases = 3 if any(needs[c] and specs[c]["phases"] != "1" for c in car_ids) else 1

        if not hasattr(self, 'ev_solar_last_eval_time'):
            self.ev_solar_last_eval_time = None
            self.ev_solar_target_amps = 0
            self.ev_solar_target_phases = 0
            
        if any(solar_needs.values()):
            time_since_eval = (now - self.ev_solar_last_eval_time).total_seconds() / 60.0 if self.ev_solar_last_eval_time else 999.0
            
            if not self.ev_solar_charge_active:
                # ANVÄNDARREGEL: Ladda ALLTID på solöverskott (oavsett schema/pris) så länge det inte
                # skapar import. ONE_PHASE_MIN_SURPLUS_W (~1400W) är minsta överskott för 6A 1-fas utan
                # att köpa nätström – under det kan vi inte ladda utan att skapa bruttolast.
                _blk = _so_blocker("ev", s_order, s_info, surplus_w, now) if avg_net < ONE_PHASE_MIN_SURPLUS_W else None
                if _blk:
                    actions["log"].append(f"☀️ Prio 3.5 (SOLAR EV): Överskottet går först till {solar_order.NAMES[_blk].lower()} (ordningen för överskott).")
                if avg_net < ONE_PHASE_MIN_SURPLUS_W and not _blk:
                    self.ev_solar_started_at = now
                    shaky = state.get('solar_is_shaky', False)
                    self.ev_solar_charge_active = True
                    self.ev_solar_last_eval_time = now

                    # Starta alltid med förra fasen om vi är inom 15 minuters spärren
                    locked_phase = None
                    if self.last_global_phase_switch and (now - self.last_global_phase_switch).total_seconds() < 15 * 60:
                        locked_phase = self.ev_solar_target_phases

                    # Vid skakig sol startar vi på 1-fas (mindre kontaktor-slitage vid moln-på/av);
                    # 3-fas bara när överskottet är stort OCH solen är stabil.
                    if avg_net < THREE_PHASE_MIN_SURPLUS_W and max_possible_phases == 3 and not shaky:
                        self.ev_solar_target_phases = locked_phase or 3
                        self.ev_solar_target_amps = min(16, int(-avg_net / 690.0))
                    else:
                        self.ev_solar_target_phases = locked_phase or 1
                        self.ev_solar_target_amps = min(20, int(-avg_net / 230.0))
                    _why = " (1-fas pga skakig sol)" if shaky else ""
                    actions["log"].append(f"☀️ Prio 3.5 (SOLAR EV): Startar sol-laddning{_why}! Mål: {self.ev_solar_target_amps}A på {self.ev_solar_target_phases}-fas (nollar {abs(avg_net):.0f}W överskott).")
            else:
                # Vi laddar redan. Uppdatera strömstyrkan var 5:e minut för att matcha överskottet.
                # 2026-10-30: köper vi el vid dyrt pris (solen försvann medan spabad/värmepump drog) justeras det varje minut, så att bilen inte laddar på dyr nätel i fem minuter.
                dyr_import = avg_net > SOLAR_EV_EXPENSIVE_IMPORT_W and _is_expensive(price, state.get('all_prices'))
                if time_since_eval >= 5.0 or (dyr_import and time_since_eval >= SOLAR_EV_FAST_EVAL_MIN):
                    self.ev_solar_last_eval_time = now
                    current_voltage = 690.0 if self.ev_solar_target_phases == 3 else 230.0
                    delta_amps = -(avg_net - solar_balance_w) / current_voltage          # #428: balanspunkt
                    
                    new_amps = self.ev_solar_target_amps + delta_amps

                    rolling_delta_amps = -(rolling_avg_net - solar_balance_w) / current_voltage
                    rolling_new_amps = self.ev_solar_target_amps + rolling_delta_amps

                    # FIX #16: Skilj på "tillfällig paus pga kontaktorspärr" och "slut på solöverskott".
                    phase_switch_blocked_pause = False

                    # Automatiskt fasbyte om vi går utanför gränserna
                    if self.ev_solar_target_phases == 1 and rolling_new_amps >= 18.0 and max_possible_phases == 3:
                        if not self.last_global_phase_switch or (now - self.last_global_phase_switch).total_seconds() >= 15 * 60:
                            self.ev_solar_target_phases = 3
                            new_amps = (new_amps * 230.0) / 690.0
                            self.last_global_phase_switch = now
                            actions["log"].append(f"⚡ Prio 3.5 (Fasväxling): Går upp till 3-fas.")
                        else:
                            new_amps = 16.0
                            actions["log"].append(f"⏳ Prio 3.5 (Fasväxling): Kontaktor-skydd aktivt. Ligger kvar på 1-fas tills cooldown (15m) passerat.")
                    elif self.ev_solar_target_phases == 3 and (rolling_new_amps < 5.5 or max_possible_phases == 1):
                        if not self.last_global_phase_switch or (now - self.last_global_phase_switch).total_seconds() >= 15 * 60:
                            self.ev_solar_target_phases = 1
                            new_amps = (new_amps * 690.0) / 230.0
                            self.last_global_phase_switch = now
                            actions["log"].append(f"⚡ Prio 3.5 (Fasväxling): Går ner till 1-fas.")
                        else:
                            # FIX #16: Endast tillfällig paus under cooldown – avsluta INTE hela sol-sessionen.
                            new_amps = 0
                            phase_switch_blocked_pause = True
                            if self.ev_solar_target_amps > 0:
                                actions["log"].append(f"⏳ Prio 3.5 (Fasväxling): Kontaktor-skydd aktivt. Tvingas pausa laddning tillfälligt.")

                    new_amps = int(round(new_amps))

                    if phase_switch_blocked_pause:
                        # FIX #16: Håll kvar sol-laddningen (charge_active=True) men kör 0A denna cykel.
                        # Efter cooldown (15m) återupptas/fasväxlas laddningen utan omstart från noll.
                        self.ev_solar_target_amps = 0
                        self.ev_solar_phase_pause = True
                        actions["log"].append("☀️ Prio 3.5 (SOLAR EV): Pausar 0A under kontaktor-cooldown men behåller sol-sessionen aktiv.")
                    elif new_amps < EV_MIN_CHARGE_AMPS:
                        # Solen räcker inte till minimum. Stäng av sol-laddningen.
                        self.ev_solar_target_amps = 0
                        self.ev_solar_charge_active = False
                        self.ev_solar_phase_pause = False  # FIX #16: sessionen avslutad -> rensa pausflaggan
                        actions["log"].append(f"☀️ Prio 3.5 (SOLAR EV): Solöverskott borta (Netto: {avg_net:.0f}W). Avslutar sol-laddning (Batteriskyddet tar över om < 30 min).")
                    else:
                        self.ev_solar_target_amps = min(new_amps, 16 if self.ev_solar_target_phases == 3 else 20)
                        self.ev_solar_phase_pause = False  # FIX #16: riktig ström satt -> ingen aktiv paus
                        actions["log"].append(f"☀️ Prio 3.5 (SOLAR EV): 5-min uppdatering. Nytt mål: {self.ev_solar_target_amps}A på {self.ev_solar_target_phases}-fas (Netto låg på {avg_net:.0f}W).")
                else:
                    actions["log"].append(f"☀️ Prio 3.5 (SOLAR EV): Håller {self.ev_solar_target_amps}A på {self.ev_solar_target_phases}-fas. (Nästa utvärdering om {5.0 - time_since_eval:.1f} min)")

            if self.ev_solar_charge_active:
                target_phases = self.ev_solar_target_phases
                
                phase_change_in_progress = False
                for car_id in car_ids:
                    phases_str = state.get(f'{car_id}_phases')
                    if solar_needs[car_id]:
                        fixed = specs[car_id]["phases"]
                        target_phases_for_car = 1 if fixed == "1" else 3 if fixed == "3" else target_phases
                        current_phases = ev_power.phase_count(phases_str)
                        if current_phases is None:
                            # Okänt fasläge (Easee går inte att läsa; minnet nollas vid omstart): räkna med 3 faser för en bil
                            # som kan ladda 3-fas, så att 1-fasström aldrig ges till en laddbox som i själva verket kör 3-fas.
                            # 2026-11-15: 19 A "1-fas" blev 11 A x 3 faser = 7,6 kW på 4,4 kW sol -> nätköp.
                            current_phases = 1 if fixed == "1" else 3
                        if current_phases != target_phases_for_car:
                            actions[f"{car_id}_set_phases"] = target_phases_for_car
                            actions["log"].append(f"⚡ Prio 3.5 (Fasväxling): Växlar {specs[car_id]['name']} till {target_phases_for_car}-fas.")
                            phase_change_in_progress = True

                if phase_change_in_progress:
                    for car_id in car_ids:
                        actions[f"{car_id}_limit_a"] = 0
                    # Pausa utvärderingstiden så vi inte tappar tid under bytet
                    self.ev_solar_last_eval_time = now
                else:
                    # Tilldela strömmen, skydda mot överbelastning
                    house_load_a = state.get('house_load_a', 0)
                    ev_actual_a = state.get('ev_actual_a', 0)
                    house_excluding_ev = max(0, int(house_load_a) - int(ev_actual_a))
                    # BUGFIX: Ignorera säkringsbegränsning om vi exporterar mycket solel
                    if avg_net < -500:
                        # Export = utgående solel: nätsidans tak behövs inte. Lastsidans tak (om en andra mätpunkt är
                        # konfigurerad) gäller ändå - exporten minskar inte strömmen genom en säkring bakom batteri/sol.
                        _load_cap = state.get('ev_load_cap_a')
                        available_amps_realtime = max(0, int(_load_cap)) if _load_cap is not None else max(0, state.get('max_fuse_a', 16))
                    else:
                        available_amps_realtime = _ev_fuse_room(state, house_excluding_ev)
                    final_ev_amps = min(self.ev_solar_target_amps, available_amps_realtime)

                    if final_ev_amps >= EV_MIN_CHARGE_AMPS:
                        # --- Prioritetslogik fördelar strömmen (den prioriterade 60 %, den andra 40 %) ---
                        # Solströmmen delas bara mellan bilar som sitter i laddaren (inte en som är på väg hem)
                        _cars = [c for c in car_ids if solar_needs[c] and state.get(f"{c}_plugged", True)] or [c for c in car_ids if solar_needs[c]]
                        for c, a in _split_amps(final_ev_amps, _cars, prios, specs, EV_MIN_CHARGE_AMPS, other_share=0.4).items():
                            actions[f"{c}_limit_a"] = a
                    else:
                        for c in car_ids:
                            actions[f"{c}_limit_a"] = 0
                        # FIX #16: Avsluta INTE sol-sessionen om vi bara pausar 0A under kontaktor-cooldown.
                        if getattr(self, 'ev_solar_phase_pause', False):
                            actions["log"].append("☀️ Prio 3.5 (SOLAR EV): 0A under kontaktor-cooldown. Behåller sol-sessionen aktiv.")
                        else:
                            self.ev_solar_charge_active = False
                            actions["log"].append(f"☀️ Prio 3.5 (SOLAR EV): Säkring begränsar, kan ej starta laddning.")
        else:
            # No significant surplus, or solar charging was active but no longer needed
            self.ev_solar_charge_active = False
            self.ev_solar_phase_pause = False  # FIX #16: ingen sol-laddning -> rensa pausflaggan

        # 1-fasbilar ska alltid vara på 1-fas; bilar som kan växla återställs till 3-fas så fort ingen solladdning pågår.
        # 2026-12-13: återställningen låg i else-grenen till "någon bil vill solladda", som är sann så fort en bil är inkopplad
        # och inte full - även på natten. Efter solladdningen 5 och 7 dec blev Carport därför kvar på 1-fas, nattens planerade
        # laddning fick ~2,3 kW i stället för 11 och resten laddades dagtid till dubbla priset. Fasläget läses nu också
        # skiftlägesokänsligt (Easee-sensorn säger "single"). Med en bil som vill ladda väntar 3-fas-återställningen ut
        # kontaktorskyddet (15 min efter solladdningens senaste fasbyte), så att ett moln inte ger fram-och-tillbaka-byten.
        if not self.ev_solar_charge_active:
            _switch_ok = not self.last_global_phase_switch or (now - self.last_global_phase_switch).total_seconds() >= 15 * 60
            for c in car_ids:
                if actions.get(f"{c}_set_phases"):
                    continue
                _ph = ev_power.phase_count(state.get(f'{c}_phases'))
                if specs[c]["phases"] == "1" and _ph == 3 and not any(solar_needs.values()):   # som förut
                    actions[f"{c}_set_phases"] = 1
                elif specs[c]["phases"] != "1" and _ph == 1 and (_switch_ok or not any(solar_needs.values())):
                    actions[f"{c}_set_phases"] = 3
                    actions["log"].append(f"☀️ Prio 3.5 (SOLAR EV): Ingen sol-laddning aktiv. Återställer {specs[c]['name']} till 3-fas.")

        # --- Prio 2: SOLCELLSOPTIMERING (PI-Regulator) ---
        current_solar_limit_pct = state.get('current_solar_limit_pct')
        solar_auto = state.get('solar_auto_export', True)     # Solceller -> Automatisk exportstyrning (av = användaren styr)
        if price < 0 and solar_auto and grid_known:   # ingen PI-reglering mot okänt nät (#800)
            # --- AI: Auto-Tuning av PI-parametrar ---
            self.kp, self.ki = learning.get_optimal_pi_params()
            
            # PI-regulator för att hålla nettoexporten på 0 W. #787: mot verkliga nätet
            # (grid_net), inte soltillskrivna avg_net - exporten ska strypas oavsett om
            # den kommer från solen eller batteriet.
            setpoint = 0.0
            error = setpoint - grid_net

            # Beräkna dt (tidsskillnad sedan senaste körning, antar 60s första gången)
            dt = (now - self.last_pi_time).total_seconds() if self.last_pi_time is not None else 60.0
            self.last_pi_time = now

            # Proportional-term
            p_term = self.kp * error

            # Integral-term med anti-windup
            self.pi_integral_error += error * dt
            # Begränsa integralen så den inte kan justera med mer än 10%
            self.pi_integral_error = max(min(self.pi_integral_error, 20000), -20000)
            i_term = self.ki * self.pi_integral_error

            # Total justering (output u(t))
            adjustment_pct = p_term + i_term

            current_limit = current_solar_limit_pct if current_solar_limit_pct is not None else 100.0
            new_limit = current_limit - adjustment_pct
            new_limit = int(max(0, min(100, new_limit)))

            actions["solar_limit_pct"] = new_limit
            actions["log"].append(f"☀️ Prio 2 (SOL-PI): Minuspris. Netto: {grid_net:.0f}W. Fel: {error:.0f}. Justering: {-adjustment_pct:.2f}%. Ny gräns: {new_limit}%.")
        elif price < 0 and solar_auto and not grid_known:
            # Okänt nät (#800): behåll nuvarande gräns. actions default är 100, och
            # main skriver den - det skulle släppa strypningen mitt i minuspris.
            if current_solar_limit_pct is not None:
                actions["solar_limit_pct"] = current_solar_limit_pct
            actions["log"].append("☀️ Prio 2 (SOL-PI): Minuspris men elmätaren svarar inte - solgränsen lämnas orörd.")
        elif solar_auto and price >= 0:
            # Återställ PI-regulatorn och gränsen när det inte är minuspris.
            # Minuspris med okänt nät (#800) lämnar gränsen orörd i stället för att släppa den.
            self.pi_integral_error = 0.0
            self.last_pi_time = None
            if current_solar_limit_pct is not None and current_solar_limit_pct < 100:
                actions["solar_limit_pct"] = 100
                actions["log"].append("☀️ Prio 2 (SOL-PI): Pris > 0 -> Återställer gräns till 100%.")

        # --- Prio 3: ELBILSLADDNING (Spread-Scoring) ---
        full = {c: soc[c] is not None and soc[c] >= 98 for c in car_ids}

        def _zero_all():
            for c in car_ids:
                actions[f"{c}_limit_a"] = 0

        # Hoppa över 15-minutersschemat helt om vi redan laddar för fullt på solenergi i realtid!
        if not self.ev_solar_charge_active:
            if not any_ev_needs_charge:
                _zero_all()
                for c in car_ids:
                    if completed[c] or full[c]:
                        actions["log"].append(f"🚗 Prio 3 (EV): {specs[c]['name']} är fulladdad ({soc[c]}%). Stoppar laddning (0A).")
                if all(soc[c] is None for c in car_ids):
                    actions["log"].append("🚗 Prio 3 (EV): Ingen bil ansluten som kräver laddning (0A).")
            else:
                ev_plan = state.get('ev_plan')
                if ev_plan is not None and not ev_plan.empty:
                    # Hitta aktuell 15-minuters-slot i planen
                    current_slot_minute = (now.minute // 15) * 15
                    current_slot_time_naive = now.replace(minute=current_slot_minute, second=0, microsecond=0, tzinfo=None)

                    # Hitta raden i planen som matchar nuvarande tidsslot
                    current_plan_row = ev_plan[ev_plan['t_slot'] == current_slot_time_naive]

                    if not current_plan_row.empty:
                        row = current_plan_row.iloc[0]
                        kw = {c: (row.get(f'{c}_kw', 0.0) if needs[c] else 0.0) for c in car_ids}
                        total_planned_kw = sum(kw.values())

                        if total_planned_kw > 0:
                            # Faser per bil: 1-fasbilar alltid 1, annars laddboxens nuvarande läge
                            def _ph(c):
                                if specs[c]["phases"] == "1":
                                    return 1
                                if specs[c]["phases"] == "3":
                                    return 3
                                return ev_power.phase_count(state.get(f'{c}_phases')) or 1   # okänt: som förut (1)
                            planned = {c: (ev_power.amps_for_kw(kw[c], specs[c].get("max_charge_kw"), specs[c]["max_a"], _ph(c)) if kw[c] > 0 else 0) for c in car_ids}
                            planned_amps = sum(planned.values())

                            panic = {c: (bool(row.get(f'{c}_panic', False)) if f'{c}_panic' in row else False) for c in car_ids}
                            for c in car_ids:
                                actions[f'{c}_panic'] = panic[c]

                            house_load_a = state.get('house_load_a', 0)
                            ev_actual_a = state.get('ev_actual_a', 0)
                            house_excluding_ev = max(0, int(house_load_a) - int(ev_actual_a))
                            # BUGFIX: Tibber mäter RMS-ström (positiv). Om vi exporterar stort
                            # är fasströmmen utgående solel. Elbilen minskar denna, så vi nollar begränsningen.
                            if avg_net < -500:
                                house_excluding_ev = 0
                            available_amps_realtime = _ev_fuse_room(state, house_excluding_ev)
                            final_amps = min(planned_amps, available_amps_realtime)
                            if final_amps < 6:
                                final_amps = 0

                            # --- Prioritetslogik fördelar strömmen (den prioriterade 60 %, den andra resten) ---
                            _cars = [c for c in car_ids if planned[c] > 0]
                            for c, a_ in _split_amps(final_amps, _cars, prios, specs, EV_MIN_CHARGE_AMPS).items():
                                actions[f'{c}_limit_a'] = a_

                            if final_amps == 0 and planned_amps > 0:
                                actions["log"].append(f"🚗 Prio 3 (EV Plan): Schemat vill ladda ({planned_amps}A), men huset och säkringen har 0A ledig kapacitet just nu. Pausar.")
                            else:
                                panic_str = " (PANIC MODE aktivt!)" if any(panic.values()) else ""
                                _set = ", ".join(f"{specs[c]['name']}: {actions[f'{c}_limit_a']}A" for c in car_ids)
                                actions["log"].append(f"🚗 Prio 3 (EV Plan): Laddar enligt schema{panic_str}. Husets säkring tillåter {available_amps_realtime}A. Sätter {_set}.")
                        else:
                            _zero_all()
                            actions["log"].append("🚗 Prio 3 (EV Plan): Pausar laddning enligt plan.")
                    else:
                        _zero_all()
                        actions["log"].append("🚗 Prio 3 (EV Plan): Utanför planerad laddningstid.")
                else:
                    _zero_all()
                    actions["log"].append("🚗 Prio 3 (EV): Väntar på att laddningsplan ska genereras.")
        else:
            actions["log"].append("🚗 Prio 3 (EV Plan): Schemalagd laddning ignoreras till förmån för Prio 3.5 (Sol-laddning aktiv).")

        # --- Prio 3.8: PREDIKTIV ELBILSLADDNING (AI Vanor) ---
        for car_id in car_ids:
            soc = state.get(f'{car_id}_soc')
            connected = state.get(f'{car_id}_connected', False)
            profile = state.get(f'{car_id}_habit_profile', {})
            # #427/#429: bara sol eller över maxpriset -> ingen underhållsladdning från nätet
            _mp = state.get(f'{car_id}_max_price')
            grid_ok = state.get(f'{car_id}_grid_allowed', True) is not False and not (
                _mp is not None and price is not None and price > float(_mp))
            
            if connected and soc is not None and soc < 40 and profile and grid_ok:
                current_hour = now.hour
                current_dow = now.weekday()
                prob_now = profile.get((current_dow, current_hour), 1.0)
                
                # Kolla sannolikheten att bilen är hemma de kommande 3 timmarna
                future_probs = [profile.get(((now + timedelta(hours=i)).weekday(), (now + timedelta(hours=i)).hour), 1.0) for i in range(1, 4)]
                min_future_prob = min(future_probs)
                
                # Om bilen är hemma nu (>60%) men sannolikheten droppar under 30% snart = avfärd närmar sig
                if prob_now > 0.60 and min_future_prob < 0.30:
                    current_limit = actions.get(f"{car_id}_limit_a", 0)
                    if current_limit < 10:
                        # FIX #39: Begränsa underhållsladdningen mot husets lediga säkringskapacitet
                        # så att 10A inte överskrider huvudsäkringen tillsammans med övrig last.
                        # Undanta rent solöverskott (samma -500W-konvention som Prio 3/3.5): då
                        # är fasströmmen utgående solel och bilen minskar bara exporten.
                        target_p38_amps = 10
                        if avg_net >= -500:
                            house_load_a = state.get('house_load_a', 0)
                            ev_actual_a = state.get('ev_actual_a', 0)
                            house_excluding_ev = max(0, int(house_load_a) - int(ev_actual_a))
                            available_amps_realtime = _ev_fuse_room(state, house_excluding_ev)
                            target_p38_amps = min(10, available_amps_realtime)
                        # Behåll redan beslutad ström om den är minst lika hög (boosta bara uppåt mot 10A).
                        target_p38_amps = max(target_p38_amps, current_limit)
                        if target_p38_amps >= EV_MIN_CHARGE_AMPS:
                            actions[f"{car_id}_limit_a"] = target_p38_amps
                            actions["log"].append(f"🔮 Prio 3.8 (AI EV-Vanor): {car_id.capitalize()} har lågt batteri ({soc}%) och ML-modellen förutspår avfärd inom kort. Tvingar underhållsladdning ({target_p38_amps}A, säkringsbegränsad).")
                        else:
                            actions["log"].append(f"🔮 Prio 3.8 (AI EV-Vanor): {car_id.capitalize()} har lågt batteri ({soc}%) och avfärd förutspås, men säkringen har för lite ledig kapacitet ({target_p38_amps}A) för underhållsladdning just nu.")

        # --- Prio 4: SPABAD (Smart Mode / Sol / Minuspris) ---
        spa_temp = state.get('spa_temp')
        spa_max_temp = state.get('spa_max_temp', 40.0)
        spa_normal_temp = state.get('spa_normal_temp', 34.0)
        spa_low_temp = state.get('spa_low_temp', 15.0)
        
        # ML/data-förbättring #2: kontinuerlig sol-tröskel förankrad i spabadets värmar­effekt
        # (~3 kW) i stället för en grov 3-stegstrappa. Kräver att en växande andel av värmarens
        # effekt kommer från solen ju kallare badet är (nära måltemp räcker lite sol, långt ifrån
        # kräver vi nästan hela värmar­effekten som överskott så vi inte köper nätström till badet).
        # Använd den 3-fas-MÄTTA spabads-effekten när värmaren faktiskt drar (>1000 W); annars
        # faller vi tillbaka på typvärdet 3000 W för planering.
        _spa_meas = state.get('spa_measured_w')
        SPA_HEATER_W = _spa_meas if (_spa_meas is not None and _spa_meas > 1000.0) else 3000.0
        diff = (spa_max_temp - spa_temp) if spa_temp is not None else 0.0
        _spa_solar_frac = min(0.95, 0.33 + 0.09 * max(0.0, diff))
        spa_solar_threshold = -SPA_HEATER_W * _spa_solar_frac

        if spa_temp is not None and spa_temp >= (spa_max_temp - 0.2) and not self.spa_cooldown_until:
            self.spa_cooldown_until = now + timedelta(hours=1)
            
        if self.spa_cooldown_until and now >= self.spa_cooldown_until:
            self.spa_cooldown_until = None
            
        in_cooldown = self.spa_cooldown_until is not None
        
        # Extremt säker kontroll: Laddar bilarna enligt GPM, Manuell överstyrning, eller drar de faktiskt ström från nätet?
        ev_is_charging = (
            any(actions.get(f'{c}_limit_a', 0) >= EV_MIN_CHARGE_AMPS for c in car_ids) or
            any(state.get(f'{c}_force_amps', 0) > 0 for c in car_ids) or
            state.get('ev_actual_a', 0) >= 6
        )
        # FIX #34: Använd en liten marginal (>300W) i stället för >0 så att mätbrus/svag baslast
        # inte räknas som "köper el". Undanta dessutom rent solöverskott (Prio 3.5 sol-laddning),
        # analogt med peak shaving-undantaget längre ned – då ska spabadet inte blockeras i onödan.
        buying_electricity = net_known and avg_net > 300
        ev_is_solar_only = getattr(self, 'ev_solar_charge_active', False) and avg_net <= 300
        is_away = state.get('away_mode_active', False)

        # NY REGEL: Om vi köper el och elbil laddar -> Spabadet får INTE värmas
        if buying_electricity and ev_is_charging and not ev_is_solar_only and state.get('peak_shaving_enabled', True):          # regeln skyddar effekttaket: gäller inte när effektvakten är avstängd
            actions["spa_target"] = spa_low_temp
            actions["spa_eco"] = True
            actions["log"].append("🛁 Prio 4 (SPA): Elbil laddas och el köps från nätet. Blockerar spabadsvärme för att skydda effekttaket.")
        elif ev_is_charging and not ev_is_solar_only and price >= 0 and (spa_temp is None or spa_temp >= spa_normal_temp - SPA_EV_PAUSE_MAX_DROP_C):
            # 2026-10-27: Tesla nådde inte 100 % före avresan eftersom säkringen bara gav 9-13 A (badet drog ~3 kW). Under bilens laddfönster pausas därför badets
            # uppvärmning (Economy), så att all ledig ström går till bilen. Gäller inte solöverskott/minuspris, och inte om badet redan svalnat mer än 5 °C under normaltemperaturen.
            actions["spa_target"] = spa_low_temp
            actions["spa_eco"] = True
            actions["log"].append("🛁 Prio 4 (SPA): Bilen laddas. Pausar badets uppvärmning under laddfönstret så att mer ström finns kvar till bilen.")
        elif is_away:
            actions["spa_target"] = spa_low_temp
            actions["spa_eco"] = True
            actions["log"].append("🛁 Prio 4 (SPA): Bortaläge är aktivt. Blockerar all Spabadsvärme även vid minuspris.")
        elif price < 0:
            if in_cooldown:
                actions["spa_target"] = spa_normal_temp
                actions["spa_eco"] = False
                actions["log"].append("🛁 Prio 4 (SPA): Minuspris, men badet vilar (cooldown) för att skydda reläer.")
            else:
                actions["spa_target"] = spa_max_temp
                actions["spa_eco"] = False
                actions["spa_solar_boost_active"] = True
                actions["log"].append("🛁 Prio 4 (SPA): Minuspris -> Värmer bad till max för termisk lagring.")
        
        elif (avg_net < spa_solar_threshold or self._spa_solar_hold(avg_net, state, now, spa_solar_threshold)) and \
                (self.spa_solar_since is not None or not _so_blocker("spa", s_order, s_info, surplus_w, now)):
            if in_cooldown:
                actions["spa_target"] = spa_normal_temp
                actions["spa_eco"] = False
                actions["log"].append("🛁 Prio 4 (SPA): Solöverskott, men badet vilar (cooldown) för att skydda reläer.")
            else:
                actions["spa_target"] = spa_max_temp
                actions["spa_eco"] = False
                actions["spa_solar_boost_active"] = True
                if self.spa_solar_since is None:
                    self.spa_solar_since = now
                actions["log"].append(f"🛁 Prio 4 (SPA): Solöverskott (netto {avg_net:.0f}W, utan badet {avg_net - self._spa_draw(state):.0f}W, "
                                      f"tröskel {spa_solar_threshold:.0f}W) -> Värmer spabadet på solel.")

        elif state.get('spa_target_scheduled_active'):
            _bn = state.get('spa_bath_note')
            if state.get('spa_should_heat_now'):
                actions["spa_target"] = state.get('spa_target_scheduled', 38.0)
                actions["spa_eco"] = False
                actions["log"].append(f"🛁 Prio 4 (SPA): {_bn} -> Värmer nu på billiga timmar så att badet är varmt i tid." if _bn else
                                      "🛁 Prio 4 (SPA): Schema aktivt -> Dags att värma! AI:n kör spabadet mot måltemperaturen.")
            else:
                actions["spa_target"] = state.get('spa_low_temp', 15.0)
                actions["spa_eco"] = True
                actions["log"].append(f"🛁 Prio 4 (SPA): {_bn} -> Badet vilar på eco-golvet tills det är dags att värma." if _bn else
                                      "🛁 Prio 4 (SPA): Schema aktivt -> Avvaktar billigare/mer soliga timmar. Badet vilar i Economy Mode för att spara el.")
        else:
            # Normaldrift med aktiv termisk buffert (#859): förvärm +1 °C på dygnets billigaste timmar
            # och sänk / vila i Eco under dygnets dyraste timmar när dagen har prisspridning.
            all_p = state.get('all_prices_tou') or state.get('all_prices')   # spot + tidstariff (#179)
            is_prisspik = False
            is_topp = False
            is_billig_spa = False
            if price is not None and price_cmp is not None and price > 0 and all_p:
                day_p25 = _percentile(all_p, 25)
                day_p50 = _percentile(all_p, 50)
                day_p75 = _percentile(all_p, 75)
                day_p85 = _percentile(all_p, 85)
                if day_p85 is not None and day_p50 is not None and price_cmp >= day_p85 and day_p85 > day_p50 * 1.10:
                    is_prisspik = True
                    is_topp = True
                elif day_p75 is not None and day_p50 is not None and price_cmp >= day_p75 and day_p75 > day_p50 * 1.10:
                    is_prisspik = True
                elif day_p25 is not None and day_p75 is not None and price_cmp <= day_p25 and day_p75 > day_p25 * 1.15:
                    is_billig_spa = True

            if is_prisspik:
                spa_save = spa_normal_temp - 2.0
                spa_hold = electricity_support.comfort_setpoint(
                    spa_normal_temp, spa_save, price, state.get("support_rate"))
                actions["spa_target"] = spa_hold
                actions["spa_eco"] = bool(is_topp)
                if abs(spa_hold - spa_save) >= 0.05:
                    actions["log"].append(
                        f"🛁 Prio 4 (SPA): Prisspik. Elstödet gör en sparad kWh värd mindre, "
                        f"så badet sänks till {spa_hold:.1f} °C i stället för {spa_save:.1f} °C. "
                        f"Timpriserna för schemat är desamma.")
                else:
                    actions["log"].append(f"🛁 Prio 4 (SPA): Prisspik! Elpriset är högt. Sänker badet 2°C{' och aktiverar Eco' if is_topp else ''} för att spara el.")
            elif is_billig_spa:
                spa_max = float(state.get('spa_max_temp', 40.0) or 40.0)
                spa_pre = min(spa_normal_temp + 1.0, spa_max)
                actions["spa_target"] = spa_pre
                actions["spa_eco"] = False
                actions["log"].append(f"🛁 Prio 4 (SPA): Billig timme -> Förvärmer spabadet till {spa_pre:.1f}°C (termisk buffert inför dyrare timmar).")
            else:
                # Standard Normaldrift - Håller badet varmt (inte Economy mode)
                actions["spa_target"] = spa_normal_temp
                actions["spa_eco"] = False
                actions["log"].append(f"🛁 Prio 4 (SPA): Normaldrift. Håller badet på {spa_normal_temp}°C.")

        # Inget spabad i installationen (has_spa=False från main.py): spabadsbesluten ovan gäller inget och ska varken
        # loggas eller påverka resten (issue #122/#123: användare utan spa såg spabeslut och fick spa-aviseringar).
        if not state.get('has_spa', True):
            actions["spa_solar_boost_active"] = False
            actions["log"] = [l for l in actions["log"] if "(SPA)" not in l and "spabad" not in l.lower()]

        # --- Prio 4.4: ML-STYRT VARMVATTEN (2026-11-15) ---
        # Startvärdet väljs efter inlärda varmvattenvanor och pris (hw_ml.py). Lägen av / skugga / på. Legionella,
        # felskydd, minuspris och solöverskott nedan går före.
        hw_mode = state.get('hw_ml') or "av"
        if hw_mode in ("skugga", "på") and actions["pump_mode"] in ("CHEAP", "EXPENSIVE"):
            import hw_ml
            _q = (now.hour * 4 + now.minute // 15) if hasattr(now, 'hour') else 0
            # Spot + tidstariff (#179), samma pris som värmepumpens läge, och morgondagens priser när de finns (granskningen 2026-12-08).
            hw_start, hw_why = hw_ml.choose_start(now, actions["pump_mode"], state.get('hw_profile') or {},
                                                  state.get('all_prices_tou') or state.get('all_prices') or [], _q,
                                                  state.get('prices_tomorrow_tou'))
            hw_target = hw_ml.target_for_start(hw_start)
            if hw_mode == "på":
                actions["water_target_temp"] = hw_target
                actions["log"].append(f"🚿 Prio 4.4 (VARMVATTEN, ML): Start {hw_start:.0f} °C - {hw_why}.")
            else:
                actions["log"].append(f"🧪 Prio 4.4 (VARMVATTEN, ML): I skugga skulle start bli {hw_start:.0f} °C (nu "
                                      f"{float(actions['water_target_temp']) - 5:.0f} °C) - {hw_why}.")
            actions["hw_ml_start"] = hw_start

        # --- Prio 4.5: TERMISKT BATTERI (Varmvatten 180L) ---
        _hw_solar = avg_net < -2000 and (getattr(self, 'hw_solar_since', None) is not None
                                          or not _so_blocker("hotwater", s_order, s_info, surplus_w, now))
        if _hw_solar and getattr(self, 'hw_solar_since', None) is None:
            self.hw_solar_since = now
        elif not _hw_solar:
            self.hw_solar_since = None
        if price < 0 or _hw_solar:
            actions["water_target_temp"] = 60.0
            actions["pump_run_water"] = True
            actions["log"].append("🔋 Prio 4.5 (TERMISKT BATTERI): Gratis el / Solöverskott! Maximerar varmvattenberedaren till 60°C.")

        if not actions.get("spa_solar_boost_active"):
            self.spa_solar_since = None   # en annan regel (bilen, bortaläge ...) tog över: solvärmen i badet räknas som avslutad

        # --- Prio 5: HUSVÄRME (Adaptive Comfort & Solöverskott) ---
        heat_override = None      # överordnat läge som kompressorlåset (Prio 8) inte får skriva över
        indoor_temp = state.get('indoor_temp')
        indoor_min = state.get('indoor_min', 19.0)
        indoor_max = state.get('indoor_max', 22.5)
        outdoor_avg_5d = state.get('outdoor_avg_5d', 10.0)
        if outdoor_avg_5d is None:
            outdoor_avg_5d = 10.0
        
        # SAMVERKAN MED THERMIA: använd pumpens EGEN värmestopp-tröskel (reg 19 "Heating
        # setpnt./start", utetemp där värmesäsongen slutar) i stället för en hårdkodad gräns.
        # Då blockerar GPM billig nattvärme exakt när pumpen ändå inte värmer huset. Fallback 14°C.
        heat_stop = state.get('heat_stop_outdoor')
        summer_threshold = heat_stop if (heat_stop is not None and heat_stop > 0) else 14.0
        is_summer = outdoor_avg_5d >= summer_threshold
        
        if indoor_temp is not None:
            # 1. Proaktiv avstängning (Derivata & Sol)
            is_heating_fast_by_sun = cooling_rate < -0.1 and pv_power > 500
            dynamic_indoor_max = indoor_max - 0.3 if is_heating_fast_by_sun else indoor_max      # var 22,2 fast (= 0,3 under 22,5)

            # 2. Aktivera Hysteres om vi når taket
            if indoor_temp >= dynamic_indoor_max:
                self.prio5_hysteresis_active = True
                
            # 3. Släpp Hysteres först när vi sjunkit under komfortgolvet (eller åtminstone 0.5 under max)
            release_temp = indoor_max - 0.5
            if indoor_temp <= release_temp:
                self.prio5_hysteresis_active = False

            if self.prio5_hysteresis_active:
                # Glidande skala för att undvika "knäppningar" i shunt/rör
                overtemp = indoor_temp - indoor_max
                if overtemp <= 0.1:
                    adjustment = -2.0
                elif overtemp <= 0.3:
                    adjustment = -3.5
                else:
                    adjustment = -5.0
                
                if indoor_temp < indoor_max:
                    adjustment = -2.0 # Mjuk start om vi klipper proaktivt
                    
                actions["pump_mode"] = "EXPENSIVE"
                actions["pump_target_temp"] = state.get('temp_expensive', 20.0) + adjustment
                heat_override = "överhettningsskyddet"
                
                reason_str = "Snabbt stigande sol-värme" if indoor_temp < indoor_max else f"För varmt inne ({indoor_temp:.1f}°C >= {indoor_max}°C)"
                actions["log"].append(f"🛑 Prio 5 (HUS): {reason_str}. Mjukt kompressor-stopp aktiverat ({adjustment}°C).")
                
            # Bara när kylan hållit i sig (main.py: 30 min i följd, sustained.py) - inte för en vädring.
            # Saknas nyckeln (tester, återuppspelning) gäller det gamla beteendet.
            elif indoor_temp < indoor_min and state.get('indoor_cold_confirmed', True):
                actions["pump_mode"] = "CHEAP"
                rescue_sp, rescue_why = self._cold_rescue_setpoint(state, now)
                actions["pump_target_temp"] = rescue_sp
                heat_override = "kallhus-räddningen"
                actions["log"].append(f"🏠 Prio 5 (HUS): Kallt inne! ({indoor_temp:.1f}°C < {indoor_min}°C). Tvingar värme oavsett elpris{rescue_why}.")
                
            # NYTT: Solöverskott driver värmen oavsett timpris!
            elif avg_net < -1500 and actions["pump_mode"] == "EXPENSIVE" and (
                    getattr(self, 'house_solar_since', None) is not None or not _so_blocker("house", s_order, s_info, surplus_w, now)):
                # Lagra solvärme bara om huset inte redan är varmt: högst 0,5 °C under taket, och 1 °C under när solen
                # väntas fortsätta - då värmer den huset genom fönstren av sig själv (2026-11-04: 23 °C en solig förmiddag).
                sun_soon = state.get('sun_soon') or {}
                store_max = indoor_max - (1.0 if sun_soon.get('sunny') else 0.5)
                if is_summer:
                    actions["log"].append(f"☀️ Prio 5 (HUS): Solöverskott ignoreras för husvärme pga sommarläge ({outdoor_avg_5d:.1f}°C).")
                elif indoor_temp >= store_max:
                    why = "sol väntas de närmaste timmarna och värmer huset ändå" if sun_soon.get('sunny') else "huset är redan varmt"
                    actions["log"].append(f"☀️ Prio 5 (HUS): Solöverskott, men {why} ({indoor_temp:.1f}°C >= {store_max:.1f}°C). "
                                          f"Lagrar ingen värme - överskottet går till bil, spabad eller försäljning.")
                else:
                    actions["pump_mode"] = "CHEAP"
                    actions["pump_target_temp"] = state.get('temp_cheap', 22.0)
                    if getattr(self, 'house_solar_since', None) is None:
                        self.house_solar_since = now
                    actions["house_solar_active"] = True
                    actions["log"].append(f"☀️ Prio 5 (HUS): Kraftigt solöverskott ({abs(avg_net):.0f} W). Tvingar värmepumpen att lagra gratis värme i husets golv/radiatorer!")
                
            elif actions["pump_mode"] == "CHEAP":
                target_t = state.get('temp_cheap', 22.0)
                
                if is_summer:
                    target_t = state.get('temp_expensive', 20.0)
                    actions["pump_mode"] = "EXPENSIVE"
                    actions["pump_target_temp"] = target_t
                    heat_override = "sommarläget"
                    actions["log"].append(f"☀️ Prio 5 (HUS): Sommar-läge aktivt (5-dygnsmedel ute: {outdoor_avg_5d:.1f}°C). Blockerar billig nattvärme för att inte kringgå Värmestoppet.")
                else:
                    # Sol väntas (nästa dagsljus): den värmer huset genom fönstren, så nattens/morgonens lagring blir mindre
                    # och ingen extra överladdning görs (2026-11-04: lagrat till 23,3 °C inför en solig dag).
                    sun_day = state.get('sun_day') or {}
                    sunny_ahead = bool(sun_day.get('sunny'))
                    if sunny_ahead:
                        target_t = target_t - 0.5
                    # PREDIKTIV ÖVERLADDNING: Om priset är billigt nu, men en extrem prisspik är på väg de närmaste 6 timmarna, 
                    # trycker vi in extra värme i huset (upp till max-gränsen) så kompressorn kan vila helt genom toppen.
                    all_p = state.get('all_prices_tou') or state.get('all_prices')   # spot + tidstariff (#179)
                    if all_p:
                        current_idx = now.hour * 4 + (now.minute // 15)
                        future_prices = all_p[current_idx : current_idx + 24] # Kommande 6 timmarna
                        if future_prices:
                            max_future_price = max(future_prices)
                            # ML/data-förbättring #1: spread-adaptiv överladdning. Boosta bara om
                            # en kommande timme ligger i dygnets dyra topp (>=85:e perc) MEDAN vi nu
                            # är billiga (<=medianen), och dagen har verklig spridning. Ersätter de
                            # spread-blinda +0.50 kr / ×1.5.
                            day_p85 = _percentile(all_p, 85)
                            day_p50 = _percentile(all_p, 50)
                            if (not sunny_ahead and day_p85 is not None and day_p50 is not None
                                    and max_future_price >= day_p85 and price_cmp <= day_p50
                                    and day_p85 > day_p50 * 1.10):
                                target_t = min(target_t + 1.0, indoor_max)
                                actions["log"].append(f"🔋 Prio 5 (HUS): Prediktiv överladdning! Priset stiger snart till {max_future_price:.2f} {symbol} (dygnets topp). Boostar innetempen (+1°C) i förväg för att bygga termiskt batteri.")
                    
                    actions["pump_mode"] = "CHEAP"
                    actions["pump_target_temp"] = target_t
                    if "Prediktiv överladdning" not in actions["log"][-1]:
                        # Solsken, inte solel (#734): även hus utan solceller värms genom fönstren.
                        # Ingen kWh-siffra - den lästes som väntad elproduktion från paneler som inte finns.
                        extra = " Soligt väder väntas och solen värmer huset genom fönstren, så lagrar 0,5 °C mindre." if sunny_ahead else ""
                        actions["log"].append(f"🏠 Prio 5 (HUS): Pris och villkor godkända -> Håller huset på {target_t}°C.{extra}")

        else:
            # Ingen innegivare: prisstyrningen ovan (grundläget) får skydd mot att huset kyls ut.
            if is_summer:
                self.no_sensor_lowered_since = None
            else:
                mode, target, self.no_sensor_lowered_since, self.no_sensor_recover_until, why = no_sensor_heat(
                    actions["pump_mode"], state.get('outdoor_temp'), state.get('temp_cheap', 22.0),
                    state.get('temp_expensive', 20.0), self.no_sensor_lowered_since, self.no_sensor_recover_until, now)
                if why:
                    actions["pump_mode"] = mode
                    asked = target
                    if mode == "EXPENSIVE":
                        target = electricity_support.comfort_setpoint(
                            state.get('temp_cheap', 22.0), target, price, state.get("support_rate"))
                    actions["pump_target_temp"] = target
                    milder = f" Elstödet gör sänkningen mindre: börvärdet blir {target:.1f} °C." if mode == "EXPENSIVE" and abs(target - asked) >= 0.05 else ""
                    actions["log"].append(f"🏠 Prio 5 (HUS): {why}{milder}")

        # --- Prio 5b: RUMSÅTERKOPPLING (2026-11-14) ---
        # En pump utan egen innegivare (t.ex. Thermia via Husdata) går på värmekurvan: börvärde 20 °C gav ~21,6-21,9 °C
        # inne och kompressorn värmde under dyra timmar fast huset hade värme att ge av. Med rumsgivarna väljs börvärdet
        # efter hur varmt huset faktiskt är (1 °C börvärde ≈ 3 °C framledning, uppmätt): dyrt + varmt hus -> golv - 1,
        # nära golvet -> golv + 1, billigt -> billig temp + 1 tills huset är 0,5 °C under maxgränsen. Över maxgränsen
        # tar den hårda stoppen ovan över. Backtest mars-nov 2026: ~270 kr, golvet hölls (lägst 19,8 °C kort).
        # Lägen: av (standard) / skugga (loggar bara) / på. Gäller inte vid hård stopp, kyla, solöverskott eller sommar.
        fb_mode = state.get('heat_feedback') or "av"
        if (fb_mode in ("skugga", "på") and indoor_temp is not None and not is_summer
                and not self.prio5_hysteresis_active and not (indoor_temp < indoor_min)
                and actions["pump_mode"] in ("CHEAP", "EXPENSIVE")
                and not any("Kraftigt solöverskott" in l for l in actions["log"][-2:])):
            fb_floor = float(state.get('temp_expensive', 20.0))
            fb_boost = float(state.get('heat_feedback_boost', 1.0))
            # Börvärdets intervall (inställning, 15-25 °C): lägst när det är dyrt och varmt, högst när det lagras billigt
            fb_lo = state.get('heat_feedback_min_sp')
            fb_hi = state.get('heat_feedback_max_sp')
            fb_lo = min(max(float(fb_lo), 15.0), 25.0) if fb_lo is not None else fb_floor - 1.0
            fb_hi = min(max(float(fb_hi), 15.0), 25.0) if fb_hi is not None else float(state.get('temp_cheap', 22.0)) + fb_boost
            # Saknade givare (2026-11-30, Emil): när en vald rumsgivare inte svarar är ett rum okänt. Den 30 nov såg motorn bara de
            # varma givarna (22 °C), lät huset glida i timmar mot 15 °C, och när två döda givare kom tillbaka låg rummen på 19,7 och
            # 20,1 °C: börvärdet hoppade till 21, gradminuterna rasade och elpatronen gick i över två timmar. Saknas givare
            # begränsas glidet därför till heat_missing_min_sp (standard 18 °C). Utan saknade givare: som förut.
            try:
                n_missing = int(state.get('indoor_sensors_missing') or 0)
                missing_lo = float(state.get('heat_missing_min_sp')) if state.get('heat_missing_min_sp') is not None else 18.0
            except (TypeError, ValueError):
                n_missing, missing_lo = 0, 18.0
            missing_note = ""
            if n_missing > 0 and fb_lo < missing_lo:
                fb_lo = min(missing_lo, fb_hi)
                missing_note = f". {n_missing} rumsgivare svarar inte: glidet begränsas till {fb_lo:.0f} °C tills de är tillbaka"
            # Golvvakten går på snittet av de två kallaste rummen (Emil 2026-11-15), inte på medianen: medianen låg på
            # 21,0 °C när två rum var nere på 20,4-20,7 och det kändes kallt.
            low2 = state.get('indoor_low2')
            low2 = float(low2) if low2 is not None else indoor_temp
            ml_w, ml_hz = state.get('heat_ml_w'), state.get('heat_horizon') or (None, None)
            ml_sp = None
            # Golvvakten (2026-11-20, Emil): i dyra timmar höjs börvärdet inte om det snart blir billigt och de två kallaste
            # rummen ännu ligger på eller över golvet. Då får huset glida (börvärde = golvet) och värmen tas igen på billig el.
            # Under golvet, eller när billig el är långt borta, gäller golvvakten som förut. Inställning: heat_glide_hours (standard 3 h).
            try:
                glide_h = float(state.get('heat_glide_hours') if state.get('heat_glide_hours') is not None else 3.0)
            except (TypeError, ValueError):
                glide_h = 3.0
            glide = (actions["pump_mode"] == "EXPENSIVE" and ml_hz[0] is not None and 0 <= float(ml_hz[0]) <= glide_h
                     and low2 >= fb_floor)
            # Ledtid (#689): värmepumpen styr på gradminuter och kompressorn svarar först en halvtimme till flera
            # timmar efter ett börvärdesbyte. heat_lead_minutes sänker börvärdet så många minuter före dyr el,
            # heat_lead_up_minutes höjer det före billig el. Båda är av när de saknas eller är 0. Golvvakten ovan
            # går före. Rampen, kapacitetstaket och tillsatsvakten nedan gäller även den tidiga höjningen. Okänd
            # horisont ger ingen ledtid, och CHEAP/EXPENSIVE följer fortfarande det verkliga priset.
            lead = None
            try:
                lead_dn = min(max(float(state.get('heat_lead_minutes') or 0.0), 0.0), 240.0) / 60.0
                lead_up = min(max(float(state.get('heat_lead_up_minutes') or 0.0), 0.0), 240.0) / 60.0
                if actions["pump_mode"] == "CHEAP" and lead_dn > 0 and ml_hz[1] is not None and 0 <= float(ml_hz[1]) <= lead_dn:
                    lead = ("ned", float(ml_hz[1]))
                elif actions["pump_mode"] == "EXPENSIVE" and lead_up > 0 and ml_hz[0] is not None and 0 <= float(ml_hz[0]) <= lead_up:
                    lead = ("upp", float(ml_hz[0]))
            except (TypeError, ValueError, IndexError):
                lead = None
            if low2 < fb_floor + 0.4 and glide:
                fb_sp = fb_floor
                fb_why = f"Nära golvet men billig el om {float(ml_hz[0]):.1f} h, huset får glida, de två kallaste rummen {low2:.1f} °C"
            elif low2 < fb_floor + 0.4:
                fb_sp, fb_why = fb_floor + 1.0, f"Nära golvet, de två kallaste rummen {low2:.1f} °C"
            elif lead and lead[0] == "ned" and indoor_temp >= fb_floor + 0.5:
                fb_sp, fb_why = fb_lo, f"Ledtid: dyrt om {lead[1] * 60:.0f} min, sänker i förväg (kompressorn släpar), {indoor_temp:.1f} °C inne"
            elif lead and lead[0] == "upp" and indoor_temp < indoor_max - 0.5:
                fb_sp, fb_why = fb_hi, f"Ledtid: billigt om {lead[1] * 60:.0f} min, höjer i förväg (kompressorn släpar), {indoor_temp:.1f} °C inne"
            elif ml_w and ml_hz[0] is not None:
                import heat_ml
                hours = ml_hz[1] if actions["pump_mode"] == "CHEAP" else ml_hz[0]
                # Dyrt och redan över golvet: choose höjer inte över sparläget (#517).
                ml_sp, ml_why = heat_ml.choose(ml_w, actions["pump_mode"], low2, indoor_temp, state.get('outdoor_temp') or 0.0,
                                               hours, fb_floor, indoor_max, fb_lo, fb_hi, float(state.get('heat_ml_bias') or 0.0))
                if ml_sp is None:
                    ml_sp = fb_floor + 1.0 if actions["pump_mode"] == "EXPENSIVE" else fb_floor
                fb_sp, fb_why = ml_sp, f"{ml_why}, de två kallaste rummen {low2:.1f} °C, median {indoor_temp:.1f} °C"
                actions["heat_ml_rate"] = heat_ml.rate(ml_w, fb_sp, fb_sp, indoor_temp, state.get('outdoor_temp') or 0.0,
                                                       float(state.get('heat_ml_bias') or 0.0))
            elif actions["pump_mode"] == "CHEAP" and indoor_temp < indoor_max - 0.5:
                fb_sp, fb_why = fb_hi, f"Billigt, lagrar värme, {indoor_temp:.1f} °C inne"
            elif actions["pump_mode"] == "CHEAP":
                fb_sp, fb_why = fb_floor, f"Billigt men huset är redan varmt, {indoor_temp:.1f} °C inne"
            elif indoor_temp >= fb_floor + 0.5:
                fb_sp, fb_why = fb_lo, f"Dyrt och huset har värme att ge av, {indoor_temp:.1f} °C inne"
            else:
                fb_sp, fb_why = fb_floor, f"Dyrt, {indoor_temp:.1f} °C inne"
            # Elstödet (#606) är lika många öre varje timme, så det flyttar inte vilka timmar som är dyra.
            # Det gör en sparad kWh värd mindre, och börvärdet ger därför av mindre komfort. Golvet,
            # tillsatsvakten och rampen nedan gäller fortfarande.
            if (actions["pump_mode"] == "EXPENSIVE" and low2 >= fb_floor + 0.4
                    and fb_sp < float(state.get("temp_cheap", 22.0) or 22.0)):
                relaxed = electricity_support.comfort_setpoint(
                    state.get("temp_cheap", 22.0), fb_sp, price, state.get("support_rate"))
                if relaxed > fb_sp + 0.05:
                    fb_why += (f". Elstöd: en sparad kWh är värd mindre, börvärdet blir {relaxed:.1f} °C "
                               f"i stället för {fb_sp:.1f} °C")
                    fb_sp = relaxed
            # Tillsatsvakt (2026-11-23, Emil: elpatronen gick i dyr el, ~150 kr på 9 dygn; utvidgad 2026-11-27 efter analys av
            # veckan: alla tillfällen hade börvärde 23-25 °C, beräknad framledning 50-55 mot verkliga 43-47 °C, gradminuter
            # mot -1190). Under golvet (hård stopp ovan) och vid solöverskott gäller den inte.
            try:
                aux_dm = float(state.get('heat_aux_guard_dm') if state.get('heat_aux_guard_dm') is not None else -600.0)
                dm_now = state.get('degree_minutes')
                dm_now = float(dm_now) if dm_now is not None else None
            except (TypeError, ValueError):
                aux_dm, dm_now = -600.0, None
            paying = float(state.get('current_price') or 0) > 0
            # 1) Lärt kapacitetstak (heat_capacity.py): högsta börvärde pumpen klarar utan tillsats vid den här utetemperaturen.
            #    Ett högre börvärde ger ingen mer värme från kompressorn, bara tillsats.
            cap_sp = state.get('heat_cap_sp')
            if cap_sp is not None and paying and fb_sp > float(cap_sp):
                fb_why += f". Kapacitetstak {float(cap_sp):.0f} °C (pumpen klarar inte mer utan elpatron vid {float(state.get('outdoor_temp') or 0):.0f} °C ute)"
                fb_sp = max(float(cap_sp), fb_lo)
            # 2) Gradminutvakt i alla lägen: djupa gradminuter betyder att pumpen redan hamnar efter. Sänk börvärdet så att den
            #    beräknade framledningen hamnar på vad pumpen faktiskt levererar (ca 2,5 °C framledning per grad börvärde), så
            #    hämtar den sig. Bara när de kallaste rummen har marginal till golvet.
            if dm_now is not None and dm_now <= aux_dm and paying and low2 >= fb_floor + 0.4:
                fw, cf, sp_pump = state.get('forward_temp'), state.get('calc_forward_temp'), state.get('pump_setpoint')
                try:
                    if fw is not None and cf is not None and sp_pump is not None:
                        sp_ok = float(sp_pump) - (float(cf) - float(fw)) / 2.5
                        target = max(fb_lo, int(sp_ok * 2) / 2.0 - 0.5)
                        if fb_sp > target:
                            fb_why += (f". Tillsatsvakt: gradminuter {dm_now:.0f} (gräns {aux_dm:.0f}), börvärdet sänks till {target:.1f} °C "
                                       f"så att pumpen hämtar sig utan elpatron")
                            fb_sp = target
                except (TypeError, ValueError):
                    pass
            if (actions["pump_mode"] == "EXPENSIVE" and dm_now is not None and dm_now <= aux_dm and paying and fb_sp > fb_floor):
                fb_why += f". Tillsatsvakt: gradminuter {dm_now:.0f}, börvärdet höjs inte över golvet i dyr el"
                fb_sp = fb_floor
            # Rampen uppåt (2026-11-30, Emil): efter ett djupt glid (börvärde 15-18) hoppade börvärdet direkt till golvet+1 (21 °C).
            # 1 °C börvärde ≈ 3 °C framledning, så beräknad framledning gick 27 -> 45 °C och gradminuterna rasade från -2 till
            # -1100 på 15 minuter: elpatronen (9 kW) gick in. Sju av nio tillsatsstarter 24-30 nov följde på ett sådant hopp.
            # Uppåt höjs börvärdet därför högst heat_ramp_step (standard 1 °C) per heat_ramp_minutes. Nedåt direkt. Under
            # golvet (de kallaste rummen) gäller ingen ramp: komforten går före. Utan heat_ramp_minutes: som förut.
            try:
                ramp_min = float(state.get('heat_ramp_minutes') or 0)
                ramp_step = float(state.get('heat_ramp_step') or 1.0)
            except (TypeError, ValueError):
                ramp_min, ramp_step = 0.0, 1.0
            # Under golvet (2026-12-01, Emil: "Ja. Såvida det inte blir kallt inne"): 30 nov kom två givare tillbaka med 19,7 och
            # 20,2 °C, huset räknades som under golvet, rampen gällde inte och börvärdet gick 15,5 -> 21 direkt: steg 2 i 2,5 h.
            # Nu rampar det även under golvet men snabbare (heat_ramp_step_cold, standard 2 x heat_ramp_step). Först när de två
            # kallaste rummen är nere vid komfortgränsen (indoor_min + 0,5 °C) gäller ingen ramp: där går komforten före.
            try:
                cold_step = float(state.get('heat_ramp_step_cold') or 2.0 * ramp_step)
                comfort_lo = float(state['indoor_min']) + 0.5 if state.get('indoor_min') is not None else fb_floor
            except (TypeError, ValueError):
                cold_step, comfort_lo = 2.0 * ramp_step, fb_floor
            if ramp_min > 0:
                try:
                    prev = self.fb_ramp_sp if self.fb_ramp_sp is not None else (float(state['pump_setpoint']) if state.get('pump_setpoint') is not None else None)
                except (TypeError, ValueError):
                    prev = None
                prev_at = self.fb_ramp_at
                if prev is not None and fb_sp > prev and low2 >= min(fb_floor, comfort_lo):
                    step_now = ramp_step if low2 >= fb_floor else max(cold_step, ramp_step)
                    due = prev_at is None or (now - prev_at).total_seconds() / 60.0 >= ramp_min
                    if due:
                        new_sp = min(fb_sp, prev + max(step_now, 0.5))
                    else:
                        new_sp = prev
                    if new_sp < fb_sp:
                        fb_why += (f". Rampen: börvärdet höjs högst {step_now:g} °C per {ramp_min:g} min (nu {new_sp:.1f} °C på väg mot {fb_sp:.1f} °C"
                                   + (f", under golvet men över komfortgränsen {comfort_lo:.1f} °C" if low2 < fb_floor else "") + ")")
                    fb_sp = new_sp
                    if due:
                        self.fb_ramp_sp, self.fb_ramp_at = fb_sp, now
                else:
                    self.fb_ramp_sp, self.fb_ramp_at = fb_sp, now
            if fb_mode == "på":
                actions["pump_target_temp"] = fb_sp
                actions["log"].append(f"🌡️ Prio 5b (HUS): Rumsåterkoppling sätter börvärdet till {fb_sp:.1f} °C. {fb_why}{missing_note if fb_sp <= fb_lo + 0.01 else ''}.")
            else:
                actions["log"].append(f"🧪 Prio 5b (HUS): Rumsåterkoppling i skugga skulle sätta {fb_sp:.1f} °C, nu "
                                      f"{float(actions['pump_target_temp']):.1f} °C. {fb_why}.")
            actions["heat_feedback_sp"] = fb_sp
            if fb_mode == "på":
                actions["heat_feedback_for_mode"] = actions["pump_mode"]

        if not actions.get("house_solar_active"):
            self.house_solar_since = None       # #430: husets solvärmelagring gick inte denna gång

        # --- Prio 5.5: BORTALÄGE (AWAY MODE) ---
        if state.get('away_mode_active'):
            actions["spa_target"] = state.get('spa_low_temp', 15.0)
            actions["spa_eco"] = True
            actions["pump_run_water"] = False
            actions["water_target_temp"] = 10.0
            
            if state.get('away_recovering'):
                actions["pump_mode"] = "CHEAP"
                actions["pump_target_temp"] = state.get('temp_cheap', 22.0)
                heat_override = "bortaläget"
                actions["log"].append("✈️ Prio 5.5 (BORTA): Återgångsfas aktiv! Värmer huset inför hemkomst. Spabad i dvala, varmvatten AV.")
            else:
                actions["pump_mode"] = "EXPENSIVE"
                actions["pump_target_temp"] = 15.0
                heat_override = "bortaläget"
                actions["log"].append("✈️ Prio 5.5 (BORTA): Bortaläge aktivt. Huset frostskyddas (15°C). Spabad i dvala, varmvatten AV.")

        # --- Prio 5.8: PREDIKTIVT VARMVATTEN (AI Dusch) ---
        hw_prob = state.get('hw_probability', 0.0)
        water_temp = state.get('water_temp')
        water_target_normal = state.get('water_target_normal', 50.0)
        
        # Tröskel 0.55 (kalibrerad mot 60 dygns data): kvällens verkliga uttag (kl 17-23) ligger
        # på 0.47-0.63, medan natt-standby ligger ~0.35 → 0.55 föruppvärmer bara inför verkliga uttag.
        if hw_prob > 0.55 and water_temp is not None and water_temp < (water_target_normal - 2.0):
            if price_cmp <= (dyn_limit + state.get('hysteresis', 0.10)): # Undvik om extremt dyrt (spot + tidstariff, som gränsen)
                actions["water_target_temp"] = water_target_normal + 2.0 # Boosta
                actions["pump_run_water"] = True
                actions["log"].append(f"🔮 Prio 5.8 (AI DUSCH): Hög sannolikhet ({hw_prob*100:.0f}%) för varmvattenuttag snart. Föruppvärmer beredaren proaktivt.")

        # --- Prio 6 & 7: VARMVATTEN & LEGIONELLA ---
        days_leg = state.get('days_since_legionella', 0)
        leg_max = state.get('legionella_max_days', 14)
        if days_leg >= leg_max:
            actions["water_target_temp"] = 60.0
            actions["log"].append(f"🦠 Prio 7 (LEGIONELLA): {leg_max} dagar passerade -> Tvingande körning till 60°C.")
        elif days_leg >= (leg_max - 2) and (price < 0 or avg_net < -2000):
            actions["water_target_temp"] = 60.0
            actions["log"].append(f"🦠 Prio 7 (LEGIONELLA): Proaktiv körning (Dag {leg_max - 2}+ och gynnsamt pris/sol) till 60°C.")
            
        if water_temp is not None and water_temp < 38.0:
            actions["water_target_temp"] = state.get('water_target_normal', 50.0)
            actions["log"].append(f"💧 Prio 6 (VV-FAILSAFE): Vattnet är kritiskt svalt ({water_temp:.1f}°C). Tvingar varmvatten oavsett elpris och effekttak!")

        # --- Prio 8: KOMPRESSORSKYDD (State Memory) ---
        # Låset hindrar att LÄGET växlar fram och tillbaka (kortcykling). Det skrev förut också tillbaka ett fast börvärde
        # (temp_cheap/temp_expensive) i 45-60 min och suddade då ut bortaläget (15 °C), sommarstoppet, överhettnings-
        # sänkningen, förvärmningen inför en prisspik och kallhus-räddningen (granskning 2026-12-08, Emil: rätta alla).
        # Nu: samma läge som det låsta -> börvärdet som reglerna ovan valde står kvar. Ett överordnat läge (heat_override:
        # bortaläge, sommarläge, överhettningsskydd, kallhus-räddning) vinner över låset och låser om i sitt eget läge.
        # Bara när prisläget ensamt vill byta läge håller låset kvar det gamla läget och dess börvärde.
        _override = heat_override
        if self.pump_mode_lock_until and now < self.pump_mode_lock_until and actions["pump_mode"] != self.current_pump_mode and _override:
            lock_mins = 60 if actions["pump_mode"] == "CHEAP" else 45
            self.pump_mode_lock_until = now + timedelta(minutes=lock_mins)
            self.current_pump_mode = actions["pump_mode"]
            actions["log"].append(f"⚙️ Prio 8 (KOMPRESSOR): Låset släpper för {_override}. Byter läge till {actions['pump_mode']}, "
                                  f"låser i {lock_mins} minuter.")
        elif self.pump_mode_lock_until and now < self.pump_mode_lock_until:
            _same = actions["pump_mode"] == self.current_pump_mode
            actions["pump_mode"] = self.current_pump_mode
            # Rumsåterkopplingen (Prio 5b, läge "på") har redan valt börvärde för just detta läge - behåll det.
            # Utan detta skrev låset över återkopplingen i 45-60 minuter efter varje lägesbyte (2026-11-15).
            _keep = _same or actions.get("heat_feedback_for_mode") == self.current_pump_mode
            if _keep:
                pass
            elif self.current_pump_mode == "CHEAP":
                actions["pump_target_temp"] = state.get('temp_cheap', 22.0)
            else:
                actions["pump_target_temp"] = state.get('temp_expensive', 20.0)
            _lock = f"Anti-Short-Cycle -> Låst i läge {self.current_pump_mode} till {_local_hm(self.pump_mode_lock_until)}"
            # När låset byter börvärde måste raden säga vilket. Annars vinner den över rumsåterkopplingen
            # och översikten säger "sparläge" eller bara att läget är låst (#517).
            if not _keep:
                _lock += f", börvärde {float(actions['pump_target_temp']):.1f} °C"
            elif _override:
                _lock += f", {_override} gäller"
            actions["log"].append(f"⚙️ Prio 8 (KOMPRESSOR): {_lock}.")
        else:
            if actions["pump_mode"] != self.current_pump_mode:
                lock_mins = 60 if actions["pump_mode"] == "CHEAP" else 45
                self.pump_mode_lock_until = now + timedelta(minutes=lock_mins)
                self.current_pump_mode = actions["pump_mode"]
                actions["log"].append(f"⚙️ Prio 8 (KOMPRESSOR): Byter läge till {actions['pump_mode']}, låser i {lock_mins} minuter.")

        # --- Prio 9: WATCHDOG & FAILSAFE ---
        seconds_since_hb = (now - state.get('last_heartbeat', now)).total_seconds()
        if seconds_since_hb > 45 * 60:
            outdoor = state.get('outdoor_temp')
            if outdoor is not None and outdoor > 16.0:
                actions["pump_target_temp"] = 15.0  # Värm inte huset i onödan på sommaren
                actions["log"].append("📡 Prio 9 (WATCHDOG): Tappat kontakt > 45 min (Sommar) -> Tvingar 15°C.")
            else:
                actions["pump_target_temp"] = 21.0
                actions["log"].append("📡 Prio 9 (WATCHDOG): Tappat kontakt > 45 min (Kallt ute) -> Tvingar 21°C.")
            
        brine_out = state.get('brine_out_temp')
        if brine_out is not None and brine_out <= -7.0:
            actions["log"].append(f"🥶 Prio 9 (FAILSAFE): Kritiskt låg köldbärartemperatur ({brine_out}°C). Risk för isbildning i borrhålet!")

        # --- EV 30-MINUTES BATTERY PROTECTION ---
        for car_id in car_ids:
            limit_key = f"{car_id}_limit_a"
            current_car_limit = actions.get(limit_key, 0)
            
            soc = state.get(f"{car_id}_soc")
            is_full = soc is not None and soc >= 98
            is_done = state.get(f"{car_id}_charge_completed", False)

            # Faktiskt inkopplad: "_connected" är sann även när bilen bara är på väg hem (GPS-förallokering). En bil som
            # inte sitter i laddaren har inga kontaktorer att skydda (#174, 2026-11-15: urkopplad Nissan tvingades till 6 A).
            if not state.get(f"{car_id}_plugged", state.get(f"{car_id}_connected", True)):
                self.ev_charging_since[car_id] = None
            elif current_car_limit >= EV_MIN_CHARGE_AMPS:
                if self.ev_charging_since.get(car_id) is None:
                    self.ev_charging_since[car_id] = now
            else: # Car is not charging or charging below min amps
                if self.ev_charging_since.get(car_id) is not None:
                    if is_full or is_done:
                        self.ev_charging_since[car_id] = None # Bilen är full, släpp spärren!
                    else:
                        minutes_run = (now - self.ev_charging_since[car_id]).total_seconds() / 60.0
                        if minutes_run < 30.0:
                            actions[limit_key] = EV_MIN_CHARGE_AMPS
                            actions["log"].append(f"🔋 Prio 3.5 (BATTERISKYDD): {specs[car_id]['name']} måste ladda 30 min i sträck för att skydda kontaktorerna. Tvingar fram {EV_MIN_CHARGE_AMPS}A. (Kört {minutes_run:.0f}/30 min).")
                        else:
                            self.ev_charging_since[car_id] = None # 30 minuter uppnått

        # --- Prio 3.6: MORGONGOLV — båda under 50% ska kunna ladda ---
        # Plan/prio kan ge den ena bilen 0 A hela natten (Leaf 11/12 nov). Dela eller turas om.
        try:
            ensure_morning_floor_share(
                actions, state, car_ids, specs, EV_MIN_CHARGE_AMPS, now, log=actions["log"],
            )
        except Exception as _mf_err:
            actions["log"].append(f"⚠️ Prio 3.6 (MORGONGOLV): kunde inte dela strömmen ({_mf_err}).")

        # --- Prio 11.5: MANUELL TVÅNGSLADDNING ELBIL ---
        for car_id in car_ids:
            force_amps = state.get(f'{car_id}_force_amps', 0)
            if force_amps > 0 and not state.get(f"{car_id}_connected", True):
                actions["log"].append(f"⚡ Prio 11.5 (MANUELL EV): {car_id.capitalize()} är inte inkopplad - tvångsladdningen väntar tills kabeln sitter i.")
            elif force_amps > 0:
                actions[f"{car_id}_limit_a"] = force_amps
                actions["log"].append(f"⚡ Prio 11.5 (MANUELL EV): {car_id.capitalize()} tvingas till {force_amps}A. Ignorerar effektvakt och scheman.")
                force_phase = state.get(f'{car_id}_force_phases', 0)
                if force_phase in [1, 3]:
                    _cur_ph = ev_power.phase_count(state.get(f'{car_id}_phases')) or 1
                    if _cur_ph != force_phase:  # begär fasbyte BARA om det faktiskt skiljer (annars loop → laddaren fastnar på 0A)
                        actions[f"{car_id}_set_phases"] = force_phase

        # --- Prio 11.6: MANUELL PAUS (EnergyWizard Mobil) --- stoppad av användaren: 0A tills Auto väljs. Manuell tvångsladdning (11.5) går före.
        for _car in car_ids:
            if state.get(f"{_car}_hold") and not (state.get(f"{_car}_force_amps", 0) or 0) > 0:
                actions[f"{_car}_limit_a"] = 0
                actions["log"].append(f"⏸️ Prio 11.6 (MANUELL PAUS): {_car.capitalize()} är stoppad av användaren. Håller 0A tills Auto väljs.")

        # --- Prio 11.2: MANUELL ECO ---
        if state.get('spa_force_eco', False):
            actions["spa_target"] = state.get('spa_low_temp', 15.0)
            actions["spa_eco"] = True
            actions["log"].append("💤 Prio 11.2 (MANUELL ECO): Economy Mode är tvingat PÅ från dashboarden. Blockerar all annan värme.")

        # --- Prio 11: MANUELL TVÅNGSVÄRME ---
        # FIX: borttaget meningslöst villkor 'not disable_spa_force_heat' (sattes aldrig till True).
        if state.get('spa_force_heat', False):
            actions["spa_target"] = state.get('spa_max_temp', 40.0)
            actions["spa_eco"] = False
            actions["log"].append("🔥 Prio 11 (TVÅNGSVÄRME): Manuell överstyrning -> Värmer bad omedelbart.")

        # --- Prio 10: PREDIKTIV PEAK SHAVING (Flyttad ner för att garantera huvudsäkringen!) ---
        if state.get('peak_shaving_enabled', True):
            consumed_kwh = state.get('consumed_kwh_this_hour', 0.0)
            minutes_left = 60 - now.minute
            
            current_target_limit = state.get('current_target_limit', 10.0)
            assumed_base_load_kw = state.get('predicted_base_load_kw', 2.5)
            reserve_kwh_needed = assumed_base_load_kw * (minutes_left / 60.0)
            allowed_kwh_now = current_target_limit - reserve_kwh_needed
            
            if consumed_kwh >= allowed_kwh_now and (consumed_kwh > 0.05 or minutes_left < 58):
                car_panic = {c: actions.get(f'{c}_panic', False) or state.get(f'{c}_force_amps', 0) > 0 for c in car_ids}
                
                # SÄKERHET: Om vi laddar på solöverskott drar vi inte ström från nätet.
                # Vi får därför inte strypa bilarna (eller badet) bara för att timbudgeten är full.
                is_importing = avg_net > 100
                ev_is_solar = self.ev_solar_charge_active and not is_importing
                spa_is_solar = actions.get("spa_solar_boost_active", False) and not is_importing
                
                for c in car_ids:
                    if not car_panic[c] and not ev_is_solar:
                        actions[f"{c}_limit_a"] = 0
                    
                # SKÖLD: Stryp spabadet (om den inte drivs av solen just nu).
                # Undantag: manuell tvångsvärme (Prio 11) vinner över peak shaving enligt
                # dokumenterad hierarki – användarens uttryckliga val respekteras.
                spa_force = state.get('spa_force_heat', False)
                if not spa_is_solar and not spa_force:
                    actions["spa_target"] = state.get('spa_low_temp', 15.0)
                    actions["spa_eco"] = True
                
                indoor_temp = state.get('indoor_temp')
                indoor_min = state.get('indoor_min', 19.0)
                
                ev_throttled = not ev_is_solar and not any(car_panic.values())
                ev_str = "EV & " if ev_throttled else ""
                
                panic_msg = ""
                if any(car_panic.values()):
                    panic_msg = " Låter elbil ladda pga Panic/Tvångsladdning!"
                elif ev_is_solar:
                    panic_msg = " Låter elbil ladda på solöverskott!"

                if indoor_temp is not None and indoor_temp < indoor_min:
                    actions["log"].append(f"🚨 Prio 10 (PEAK): Energibudget nådd! ({consumed_kwh:.2f}/{allowed_kwh_now:.2f} kWh). Stryper {ev_str}Spa (VP undantagen pga kyla).{panic_msg}")
                else:
                    if not is_importing:
                        actions["log"].append(f"💡 Prio 10 (PEAK): Energibudget nådd, men huset drivs av solöverskott. Undantar Värmepumpen från strypning.")
                    else:
                        # Tvinga kompressorn att stanna helt omedelbart genom att sätta börvärden långt under verkligheten
                        actions["pump_target_temp"] = min(state.get('indoor_min', 19.0) - 1.0, 15.0)
                        actions["water_target_temp"] = 10.0
                        actions["pump_run_water"] = False
                        actions["pump_mode"] = "EXPENSIVE"
                        actions["log"].append(f"🚨 Prio 10 (PEAK): Energibudget nådd! ({consumed_kwh:.2f}/{allowed_kwh_now:.2f} kWh). STRYPER VÄRMEPUMP, Varmvatten och {ev_str}Spa!{panic_msg}")
        else:
             actions["log"].append("💡 Prio 10 (PEAK): Peak Shaving är inaktiverat av användaren. Skyddar ej effekttak.")

        # --- Prio 12: HÅRDKODAD SÄKERHET ---
        if actions.get("spa_target", 0) > 40.0:
            actions["spa_target"] = 40.0
        if actions.get("water_target_temp", 0) > 65.0:
            actions["water_target_temp"] = 65.0

        # --- EKONOMISKT OPTIMUM: PAID TO IMPORT (djupt minuspris) ------------------------
        # Köp-priset är NEGATIVT → vi FÅR BETALT för varje importerad kWh. Optimalt:
        #  (1) strypa egen solproduktion till 0 (importera allt ger större betalning än egenförbruk),
        #  (2) maxa nätuttaget: ladda anslutna, ej fulla bilar på FUSE-medveten maxström (säkert).
        # Varmvatten/spa maxas redan av minuspris-grenarna ovan (termisk lagring).
        if paid_to_import:
            actions["solar_limit_pct"] = 0
            _house_a = max(0, int(state.get('house_load_a', 0)) - int(state.get('ev_actual_a', 0)))
            _avail   = _ev_fuse_room(state, _house_a)
            _ok = [c for c in car_ids if state.get(f'{c}_connected', False) and not (soc[c] is not None and soc[c] >= 98)]
            if _avail >= EV_MIN_CHARGE_AMPS and _ok:
                if len(_ok) == 1:
                    actions[f"{_ok[0]}_limit_a"] = min(specs[_ok[0]]["max_a"], _avail)
                else:                                   # lika delar, resten till den sista (två bilar: som förut)
                    _each = _avail // len(_ok)
                    for i_, c in enumerate(_ok):
                        _share = _avail - _each * (len(_ok) - 1) if i_ == len(_ok) - 1 else _each
                        actions[f"{c}_limit_a"] = max(EV_MIN_CHARGE_AMPS, min(specs[c]["max_a"], _share))
            actions["log"].append(f"💰 EKONOMISKT OPTIMUM: Betalt för att förbruka (spot {price:+.2f} {symbol}/kWh) → maxar nätuttag (bilar från nätet) + stryper solen till 0%.")

        # --- LUFTFUKTIGHET: fuktig luft känns kallare -> höj pumpens mål lite (upp till +1°C) ----------
        # 55% RH eller lägre: ingen ändring. 75% eller mer: +1.0°C. Linjärt däremellan.
        # Hoppar över bortaläge och när Prio 5 stoppar värmen för att det är för varmt inne.
        indoor_hum = state.get('indoor_humidity')
        if (indoor_hum is not None and not state.get('away_mode_active')
                and not getattr(self, 'prio5_hysteresis_active', False)
                and actions.get("pump_target_temp") is not None):
            hum_boost = round(max(0.0, min(1.0, (indoor_hum - 55.0) / 20.0)), 1)
            if hum_boost > 0:
                _cap = max(actions["pump_target_temp"], state.get('indoor_max', 22.5))
                actions["pump_target_temp"] = min(actions["pump_target_temp"] + hum_boost, _cap)
                actions["log"].append(f"💧 Fukt: Luftfuktigheten är {indoor_hum:.0f}% (fuktig luft känns kallare). Höjer måltemperaturen +{hum_boost}°C.")

        # --- GENERISK SPEGLING (EnergyWizard Open, Fas 2) ---
        # actions['<bil>_limit_a'] (Prio 3/3.5, satta ovan) är fortfarande
        # sanningskällan för SJÄLVA allokeringsmatematiken - den är inte generaliserad till N
        # bilar än (kräver att decisions.py:s <bil>_kw-kolumner också görs generiska,
        # ett eget steg). Det som ÄR generaliserat här är alla delar som redan var oberoende
        # per bil (Prio 3.8, 11.5, 11.6, batteriskyddet ovan) - de loopar nu över car_ids
        # istället för en hårdkodad lista. Detta speglar bara slutresultatet till en generisk
        # form (actions['ev'][car_id]) som Fas 3 kan börja konsumera.
        actions['ev'] = {
            cid: {
                'limit_a': actions.get(f'{cid}_limit_a', 0),
                'set_phases': actions.get(f'{cid}_set_phases'),
                'panic': bool(actions.get(f'{cid}_panic', False)),
            }
            for cid in car_ids
        }

        return actions
