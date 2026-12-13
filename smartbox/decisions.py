"""
decisions.py – Beslutslogik för värmepump och spabad

Separerad från main.py för att hålla styrlogiken samlad och testbar.

Regler:
 - Sol-överskott ger antingen värme ELLER varmvatten, aldrig båda.
 - Det som ligger sämst till (längst från sitt börvärde) väljs.
 - Valt läge låses i minst PUMP_MIN_MINUTES för att skydda kompressorn.
"""

from local_sql import local_sql, installation_timezone
from datetime import datetime, timedelta
import math
import learning
import pandas as pd
import logger
import weather
import settings
import ev_heating  # temperaturberoende baslast (ev_planning.heating_adjustment)
import ev_power   # bilens maxeffekt (evs[].max_charge_kw)
import ev_block   # enkelblock-laddning (evs[].charge_block: single)
import capacity_tariff  # månadens effekttariff-gräns + nattvikt (#781)

# Lastbalansering – Easee elbilsladdare
MAX_FUSE_A  = 25    # Huvudsäkring (A)
EV_MIN_A    = 6     # Easees lägsta laddström
EV_MARGIN_A = 1     # Säkerhetsmarginal mot säkringen

# Prisvarningar
PRICE_HIGH_MULTIPLIER = 2.0   # Notis om priset är >2× dagens snitt
PRICE_LOW_THRESHOLD   = 0.05  # Notis om priset är under 5 öre

# Varmvattenlägen som skickas till pumpen
WATER_ON  = 2
WATER_OFF = 0

def safe_get_smart_solar_w(cloud_cover, dt):
    """Säkerhetsfunktion ifall weather.py i containern inte är synkad."""
    import weather
    if hasattr(weather, 'get_smart_solar_w'):
        return weather.get_smart_solar_w(cloud_cover, dt)
    import learning
    solar_profile = learning.get_solar_profile()
    roof_max = solar_profile.get((dt.month, dt.hour)) if solar_profile else None
    if roof_max is not None:
        return max(0.0, roof_max * (1.0 - (cloud_cover / 100.0) * 0.85))
    return weather.estimate_solar_w(cloud_cover, dt)


def is_price_high(current_price, all_prices):
    """Returnerar True om priset är >2× dagens snitt."""
    if not all_prices:
        return False
    return current_price >= (sum(all_prices) / len(all_prices)) * PRICE_HIGH_MULTIPLIER


def is_price_low(current_price):
    """Returnerar True om priset är under 5 öre."""
    return current_price <= PRICE_LOW_THRESHOLD


def check_spa_schedule_plan(now, target_dt, curr_temp, target_temp, model_intercept, model_slope_out, model_slope_spa, cooling_k, spa_max_temp, outdoor_temp, spa_low_temp=15.0, peak_shaving=True, has_solar=True):  # FIX: tog bort oanvänd param spa_normal_temp
    """Kollar om nuvarande timme är vald för uppvärmning baserat på pris och framtida solprognos."""
    heat_now, solar_now, _quarters = spa_schedule_plan(
        now, target_dt, curr_temp, target_temp, model_intercept, model_slope_out, model_slope_spa,
        cooling_k, spa_max_temp, outdoor_temp, spa_low_temp, peak_shaving, has_solar)
    return heat_now, solar_now


def spa_schedule_plan(now, target_dt, curr_temp, target_temp, model_intercept, model_slope_out, model_slope_spa, cooling_k, spa_max_temp, outdoor_temp, spa_low_temp=15.0, peak_shaving=True, has_solar=True):
    """Som check_spa_schedule_plan, men returnerar också planens värmekvartar (#782):
    (värma nu, sol nu, [kvartstart (naiv väggtid), ...]) för den gemensamma
    flexlastprognosen (flex_load_forecast.py), så elbilen kan spridas runt spabadet
    i stället för att krocka med det i samma billiga kvartar."""
    # Spa drivers return None while the water-temperature sensor is unavailable (#230).
    # A schedule needs a measured starting temperature; wait for the next valid reading.
    try:
        curr_temp = float(curr_temp)
    except (TypeError, ValueError):
        return False, False, []
    if not math.isfinite(curr_temp):
        return False, False, []

    try:
        import pandas as pd
        import logger as sm_logger
        import weather

        now_hour = now.replace(minute=0, second=0, microsecond=0)
        now_slot = now.replace(minute=(now.minute // 15) * 15, second=0, microsecond=0)
        target_dt_naive = target_dt.replace(tzinfo=None)
        now_dt_naive = now_slot.replace(tzinfo=None)

        with sm_logger.get_db() as conn:
            df_p = pd.read_sql(local_sql("""
                SELECT time_start AT TIME ZONE __EW_TIMEZONE__ AS t, sek_per_kwh as price
                FROM elpriser
                WHERE time_start >= %s AND time_start <= %s
            """), conn, params=(now_hour, target_dt + timedelta(hours=1)))

            df_w = pd.read_sql(local_sql("""
                SELECT timestamp AT TIME ZONE __EW_TIMEZONE__ AS t, cloud_cover, temp
                FROM weather_forecast
                WHERE timestamp >= %s AND timestamp <= %s
            """), conn, params=(now_hour, target_dt + timedelta(hours=1)))

        full_idx = pd.date_range(start=now_dt_naive, end=target_dt_naive + timedelta(hours=1), freq='15min')
        
        if not df_p.empty: # Prisdata
            df_p['t'] = pd.to_datetime(df_p['t']).dt.tz_localize(None)
            df_p.set_index('t', inplace=True)
            # Sommartid -> normaltid (sista söndagen i oktober): klockan 02 finns två gånger i lokal tid. Behåll första så indexet blir unikt.
            df_p = df_p[~df_p.index.duplicated(keep='first')]
            _res = df_p.index.to_series().diff().median() if len(df_p) > 1 else pd.Timedelta(hours=1)
            _known_end = df_p.index.max() + (_res if pd.notna(_res) else pd.Timedelta(hours=1))
            df_plan = df_p.reindex(full_idx).ffill().bfill().reset_index().rename(columns={'index': 't_slot'})
            # 2026-11-20: tider efter sista kända pris (morgondagens priser publiceras först vid ~13) fylldes förut med
            # SISTA kända priset, ofta kvällens lägsta, och planen jämförde då dyra timmar idag mot ett påhittat billigt
            # imorgon. Okänd framtid får i stället genomsnittet av de kända priserna, så en känd dyr timme inte
            # väljs bara för att okänd framtid ser billig ut, och inte heller bortväljs av ett påhittat lågt pris.
            _unknown = df_plan['t_slot'] >= _known_end
            if _unknown.any() and (~_unknown).any():
                df_plan.loc[_unknown, 'price'] = float(df_plan.loc[~_unknown, 'price'].mean())
        else:
            df_plan = pd.DataFrame({'t_slot': full_idx, 'price': 0.5})

        if not df_w.empty: # Väderdata
            df_w['t_hour'] = pd.to_datetime(df_w['t']).dt.floor('h').dt.tz_localize(None)
            df_w['solar_w'] = 0.0 if not has_solar else df_w.apply(lambda r: safe_get_smart_solar_w(r['cloud_cover'], r['t_hour'].replace(tzinfo=installation_timezone())), axis=1)  # #734
            hourly_solar = df_w.groupby('t_hour')['solar_w'].mean().reset_index()
            df_plan['t_hour'] = df_plan['t_slot'].dt.floor('h')
            df_plan = pd.merge(df_plan, hourly_solar, on='t_hour', how='left').fillna({'solar_w': 0})
            hourly_temp = df_w.groupby('t_hour')['temp'].mean().reset_index()
            df_plan = pd.merge(df_plan, hourly_temp, on='t_hour', how='left')
            df_plan['temp'] = df_plan['temp'].ffill().bfill().fillna(outdoor_temp or 10.0)
        else:
            df_plan['solar_w'] = 0
            df_plan['temp'] = outdoor_temp

        # Granskningen 2026-12-08: kvartarna jämförs på vad man betalar (spot + tidstariff, nordpool.planning_buy_price), som
        # värmepumpen och elbilen, och effekttariffens höglasttid undviks när effektvakten är på (samma straff som elbilen:
        # en ny månadstopp kostar mer än nästan alla prisskillnader inom ett dygn). Utan tidstariff och höglast: som förut.
        import nordpool
        _cost = nordpool.cost_settings()
        _tz = installation_timezone()
        _aware = [t.to_pydatetime().replace(tzinfo=_tz) for t in df_plan['t_slot']]
        df_plan['score'] = [nordpool.planning_buy_price(float(p), t, _cost) if p == p else p
                            for p, t in zip(df_plan['price'], _aware)]
        if peak_shaving:
            _hl = nordpool.high_load_window()
            _high = [nordpool.is_high_load_time(t, _hl) for t in _aware]
            df_plan.loc[_high, 'score'] += HIGH_LOAD_EV_PENALTY * nordpool.price_scale(_cost)
        df_plan['hours_from_target'] = (target_dt_naive - df_plan['t_slot']).dt.total_seconds() / 3600.0
        # Tidstillägget (+0,05 kr/h före badtiden) är borttaget 2026-11-20: det gjorde en dyr timme nära badtiden
        # "billigare" än en billig timme långt före. Valet ska bara gå på pris (och sol).

        # Ge soltimmar en stor bonus, och gynna TIDIGA soltimmar (så vi fångar överskottet direkt och buffrar)
        df_plan.loc[df_plan['solar_w'] > 1500, 'score'] -= (10.0 + df_plan['hours_from_target'] * 0.1)

        df_plan['is_heating'] = False
        valid_mask = (df_plan['t_slot'] >= now_dt_naive) & (df_plan['t_slot'] < target_dt_naive)
        available_idx = df_plan[valid_mask].sort_values('score').index.tolist()
        # FIX: avrunda deadline till 15-min-slot (inte hel timme) och läs av temp_at_target
        # EFTER att den sloten simulerats, så uppvärmning mellan :00 och deadline räknas med.
        target_slot = target_dt_naive.replace(minute=(target_dt_naive.minute // 15) * 15, second=0, microsecond=0)

        ct_initial = float(curr_temp)
        temp_at_target_initial = ct_initial
        for _, r in df_plan.iterrows():
            T_env = r['temp']
            T_old = ct_initial
            T_new = T_env + (T_old - T_env) * math.exp(-cooling_k * 0.25) # 15 minuter
            ct_initial = T_new
            if ct_initial < float(spa_low_temp):
                ct_initial = float(spa_low_temp)
            if r['t_slot'] == target_slot:
                temp_at_target_initial = ct_initial

        if temp_at_target_initial < float(target_temp):
            for idx in available_idx:
                df_plan.at[idx, 'is_heating'] = True

                ct = float(curr_temp)
                temp_at_target = ct
                for i, r in df_plan.iterrows():
                    if r['is_heating']:
                        # Prognosens utetemperatur för just den kvarten (granskningen 2026-12-08): med nuvarande temperatur
                        # underskattades uppvärmningstiden en varm dag inför en kall natt. Saknas prognos: nuvarande, som förut.
                        t_out = r['temp'] if r['temp'] == r['temp'] and r['temp'] is not None else outdoor_temp
                        current_heating_rate = learning.predict_heating_rate(t_out, ct, model_intercept, model_slope_out, model_slope_spa)
                        ct += (current_heating_rate * 0.25)
                        max_t = float(spa_max_temp) if r['solar_w'] > 1500 else float(target_temp)
                        if ct > max_t:
                            ct = max_t
                    else:
                        T_env = df_plan.loc[i, 'temp']
                        T_old = ct
                        T_new = T_env + (T_old - T_env) * math.exp(-cooling_k * 0.25)
                        ct = T_new
                        if ct < float(spa_low_temp):
                            ct = float(spa_low_temp)
                    if r['t_slot'] == target_slot:
                        temp_at_target = ct

                if temp_at_target >= float(target_temp):
                    break

        quarters = [t.to_pydatetime() for t in df_plan.loc[df_plan['is_heating'], 't_slot']]
        current_plan = df_plan[df_plan['t_slot'] == now_dt_naive]
        if not current_plan.empty:
            return bool(current_plan.iloc[0]['is_heating']), current_plan.iloc[0]['solar_w'] > 1500, quarters
        return False, False, quarters
    except Exception as e:
        # FIX: logga full traceback så tysta fel i spa-planen blir synliga i loggen.
        # Behåller den säkra fallbacken (False, False) och catch-all så att ett fel här
        # aldrig kraschar minut-tasken i main.py.
        import traceback
        print(f"❌ Fel i check_spa_schedule_plan: {e}\n{traceback.format_exc()}")
        return False, False, []

# --- EV Charging Plan ---
# Bilarnas batteristorlek, faser och maxström kommer från installationen (car_data["car_specs"], byggd av
# house_config.car_specs + evs[].battery_kwh) - inga bilnamn här (2026-11-04).
DEFAULT_BATTERY_KWH = 60

# ANVÄNDARREGEL (Emil, 2026-10-25): oavsett laddschema ska bilen alltid vara minst 50 % kl 06:00 varje morgon.
MORNING_MIN_SOC = 50
MORNING_HOUR = 6

UNKNOWN_SOC_ASSUMED = 20   # #204: bilen saknar batterinivå i HA (t.ex. Zeekr) men har ett schema - planera som om den stod på 20 %


def get_car_plan_details(now, car_id, schedule, current_soc, battery_kwh, ready_by=None, ready_soc=None,
                         floor_soc=None, open_goal=None):
    """Hjälpfunktion som beräknar nästa mål och energibehov för en bil. ready_by/ready_soc (#200): "klar senast" ur en
    HA-entitet - går före veckoschemat när den ligger framåt i tiden.
    Okänd batterinivå (#204): med ett påslaget schema eller "klar senast" planeras laddningen som om bilen stod på
    UNKNOWN_SOC_ASSUMED % (bilen slutar själv när den är full). Förut planerades ingenting, och bilen laddade bara tills
    EnergyWizard pausade laddboxen. Utan schema: som förut, ingen tvingad laddning."""
    # floor_soc: bilens morgongolv (#426, standard MORNING_MIN_SOC, 0 = av). open_goal = (mål %, planera t.o.m.):
    # laddmål utan klar-tid, gäller bara när veckoschemat inte har något påslaget mål.
    floor = MORNING_MIN_SOC if floor_soc is None else float(floor_soc)
    target_dt, target_soc, panic_mode = None, 100, False
    if ready_by is not None and ready_by > now and current_soc is None:
        current_soc = UNKNOWN_SOC_ASSUMED
    if ready_by is not None and ready_by > now:
        try:
            soc_goal = float(ready_soc) if ready_soc is not None else 100.0
        except (TypeError, ValueError):
            soc_goal = 100.0
        target_dt, target_soc = ready_by, max(min(soc_goal, 100.0), floor)
        if current_soc is None or current_soc >= target_soc:
            return None, target_soc, 0, False
        kwh_needed = max(0, (target_soc - current_soc) / 100.0 * battery_kwh) * 1.12
        return target_dt, target_soc, kwh_needed, False
    today_weekday = now.weekday()
    for i in range(7):
        day_offset = i
        check_day = (today_weekday + day_offset) % 7
        day_schedule = schedule.get(car_id, {}).get(check_day, {})
        if day_schedule.get('enabled'):
            t_str = day_schedule.get('target_time', '07:00')
            try:
                t_hour, t_min = map(int, str(t_str).split(':'))
            except (ValueError, AttributeError):
                t_hour, t_min = 7, 0
            test_dt = (now + timedelta(days=day_offset)).replace(hour=t_hour, minute=t_min, second=0, microsecond=0)
            if test_dt > now:
                target_dt = test_dt
                target_soc = day_schedule.get('target_soc', 100)
                panic_mode = day_schedule.get('panic_mode', False)

                break
    # Morgongolv: schemat får aldrig ge lägre mål än MORNING_MIN_SOC, och saknas aktivt schema
    # (avstängt/inget) gäller ändå nästa morgon kl MORNING_HOUR som deadline.
    if target_dt is not None and current_soc is None:
        current_soc = UNKNOWN_SOC_ASSUMED
    if target_dt is None and open_goal and open_goal[0] and open_goal[1] and open_goal[1] > now:
        target_dt, target_soc = open_goal[1], max(float(open_goal[0]), floor)      # #426: mål utan klar-tid
    elif target_dt is None:
        if floor <= 0:
            return None, 0, 0, False                                            # golvet avstängt och inget mål
        morning_dt = now.replace(hour=MORNING_HOUR, minute=0, second=0, microsecond=0)
        if morning_dt <= now:
            morning_dt += timedelta(days=1)
        target_dt, target_soc = morning_dt, floor
    else:
        target_soc = max(target_soc, floor)

    if current_soc is None or current_soc >= target_soc:
        return None, target_soc, 0, False
    
    # Beräkna hur mycket energi som krävs från nätet. Vi lägger på 12% för att täcka normala 
    # laddförluster (AC till DC-omvandling samt värmeförluster), annars når vi aldrig ända fram.
    kwh_needed = max(0, (target_soc - current_soc) / 100.0 * battery_kwh) * 1.12
    return target_dt, target_soc, kwh_needed, panic_mode

FULL_CHARGE_MARGIN_H = 1.0   # 2026-10-27: Tesla stod på 91 % kl 05:45 trots schema 100 % (säkringen gav 9-13 A, inte de 16 A planen räknade med)


def full_charge_deadline(now, target_dt, target_soc, margin_h=FULL_CHARGE_MARGIN_H):
    """Kräver schemat 100 % planeras laddningen klar en timme före avresan: det blir en timmes marginal mot att säkringen, badet eller värmepumpen
    ger mindre ström än planen räknade med. Ligger den tidigare tidpunkten redan bakom oss (mindre än en timme kvar) gäller avresetiden som förut."""
    if target_dt is None or target_soc is None or target_soc < 100:
        return target_dt
    early = target_dt - timedelta(hours=margin_h)
    return early if early > now else target_dt


def get_morning_floor(now, current_soc, battery_kwh, target_dt, floor_soc=None):
    """Golvet (MORNING_MIN_SOC kl MORNING_HOUR) som ett eget första delmål: (deadline, kWh från nätet) eller None.
    Behövs bara när bilen är under golvet och schemats tid ligger EFTER kl 06 - då ska golvet nås först och resten till schemats tid."""
    floor = MORNING_MIN_SOC if floor_soc is None else float(floor_soc)
    if current_soc is None or floor <= 0 or current_soc >= floor or target_dt is None:
        return None
    morning_dt = now.replace(hour=MORNING_HOUR, minute=0, second=0, microsecond=0)
    if morning_dt <= now:
        morning_dt += timedelta(days=1)
    if target_dt <= morning_dt:
        return None
    return morning_dt, max(0.0, (floor - current_soc) / 100.0 * battery_kwh) * 1.12

# Straff (kr/kWh i planens poäng) för att ladda under effekttariffens höglasttid med effektvakten på. Högt med avsikt:
# en ny månadstopp kostar mer än nästan alla prisskillnader inom ett dygn.
HIGH_LOAD_EV_PENALTY = 1.5


def calculate_ev_charge_plan(now, ev_schedule, car_data, cfg):
    """Skapar en "Spread & Smooth" laddningsplan för de kommande 48 timmarna."""
    # Användarens INSTÄLLDA huvudsäkring (Inställningar-fliken), fallback till modulkonstanten.
    fuse_a = cfg.get('fuse_size_a', MAX_FUSE_A) if cfg else MAX_FUSE_A
    car_ids = list(car_data.get('car_ids') or [])
    specs = car_data.get('car_specs') or {}
    # Temperaturberoende baslast (ev_heating.py): värme är en last som växer när det blir kallare, så det som blir kvar
    # åt bilen i en ruta (tak - baslast) krymper och fler rutor behövs. Energin är densamma. None = av (som förut).
    heating_model = car_data.get('heating_model')

    def _slot_base_kw(slot_dt, temp_c, profile):
        return ev_heating.adjust_base_load(learning.predict_base_load(slot_dt, profile), temp_c, heating_model)

    def _phases(cid):
        ph = str((specs.get(cid) or {}).get('phases', 'auto'))
        if ph == '1':
            return 1
        if ph == '3':
            return 3
        p_str = car_data.get(f'{cid}_phases')
        p = ev_power.phase_count(p_str)
        return 3 if p is None else p

    cars = {}
    for cid in car_ids:
        sp = specs.get(cid) or {}
        soc = car_data.get(f'{cid}_soc')
        bkwh = float(sp.get('battery_kwh') or DEFAULT_BATTERY_KWH)
        _open = (car_data.get(f'{cid}_open_soc'), car_data.get(f'{cid}_open_until'))
        t_dt, t_soc, kwh, panic = get_car_plan_details(now, cid, ev_schedule, soc, bkwh,
                                                       car_data.get(f'{cid}_ready_by'), car_data.get(f'{cid}_ready_soc'),
                                                       floor_soc=car_data.get(f'{cid}_floor_soc'),
                                                       open_goal=_open if _open[0] else None)
        cars[cid] = {"soc": soc, "plugged": car_data.get(f'{cid}_plugged_in', False), "phases": _phases(cid),
                     "max_a": int(sp.get('max_a') or 16), "battery_kwh": bkwh,
                     "kw_per_amp": ev_power.kw_per_amp(sp.get('max_charge_kw'), int(sp.get('max_a') or 16), _phases(cid)),
                     "target_dt": t_dt, "target_soc": t_soc, "kwh": kwh, "panic": panic,
                     "single_block": str(sp.get('charge_block', 'split')).lower() == 'single',
                     # #427/#429: bara sol (ingen planerad nätladdning) och maxpris, ur ev_rules via main
                     "grid": car_data.get(f'{cid}_grid_allowed', True) is not False,
                     "max_price": car_data.get(f'{cid}_max_price'), "floor_soc": car_data.get(f'{cid}_floor_soc')}

    max_dt = now
    for c in cars.values():
        if c["target_dt"] and c["target_dt"] > max_dt:
            max_dt = c["target_dt"]

    if max_dt == now: return pd.DataFrame()

    planning_window_end = max_dt + timedelta(hours=1)
    try:
        with logger.get_db() as conn:
            df_prices = pd.read_sql(local_sql("""
                SELECT time_start AT TIME ZONE __EW_TIMEZONE__ AS t, sek_per_kwh
                FROM elpriser
                WHERE time_start >= %s AND time_start < %s
                ORDER BY time_start ASC
            """), conn, params=(now.replace(minute=0, second=0), planning_window_end))
            df_weather = pd.read_sql(local_sql("""
                SELECT timestamp AT TIME ZONE __EW_TIMEZONE__ AS t, cloud_cover, temp
                FROM weather_forecast
                WHERE timestamp >= %s AND timestamp < %s
                ORDER BY timestamp ASC
            """), conn, params=(now.replace(minute=0, second=0, microsecond=0), planning_window_end))
    except Exception as e:
        print(f"❌ EV Plan: DB-fel: {e}")
        return pd.DataFrame()

    if df_prices.empty: return pd.DataFrame()

    df_prices['t'] = pd.to_datetime(df_prices['t']).dt.tz_localize(None)
    df_prices.set_index('t', inplace=True)
    # Samma sak här: den dubbla timmen vid övergången till normaltid ger dubbletter i indexet (reindex kraschar annars).
    df_prices = df_prices[~df_prices.index.duplicated(keep='first')]
    start_grid = now.replace(minute=0, second=0, microsecond=0, tzinfo=None)
    full_idx = pd.date_range(start=start_grid, end=planning_window_end.replace(tzinfo=None), freq='15min')
    df_plan = df_prices.reindex(full_idx).ffill().bfill().reset_index()
    df_plan.rename(columns={'index': 't_slot', 'sek_per_kwh': 'price'}, inplace=True)

    if not df_weather.empty:
        df_weather['t_hour'] = pd.to_datetime(df_weather['t']).dt.floor('h')
        weather_by_hour = df_weather.groupby('t_hour')[['cloud_cover', 'temp']].mean().reset_index()
        df_plan['t_hour'] = df_plan['t_slot'].dt.floor('h')
        df_plan = pd.merge(df_plan, weather_by_hour, on='t_hour', how='left')
        df_plan['cloud_cover'] = df_plan['cloud_cover'].ffill().bfill().fillna(50)
        df_plan['temp'] = df_plan['temp'].ffill().bfill()      # prognostemperatur per ruta (NaN = okänd -> ingen justering)
    else:
        df_plan['cloud_cover'] = 50
        df_plan['temp'] = float('nan')

    # FIX: låg tidigare felindenterad under else → solar_w saknades (KeyError) när väderdata fanns
    # Utan solceller ingen solbonus i planen (#734): modellen antar annars en anläggning som inte finns.
    df_plan['solar_w'] = 0.0 if car_data.get('has_solar') is False else df_plan.apply(lambda r: safe_get_smart_solar_w(r['cloud_cover'], r['t_slot']), axis=1)
    # ANVÄNDARPRIORITET: solladdning ska väga tungt. Tidigare (/10000) krävde det ~full sol (10kW)
    # för att ge en 1,0 kr-bonus – för svagt för att slå normala prisskillnader vid måttlig sol.
    # /4000 ger redan 3kW sol en bonus på 0,75 kr (slår de flesta vanliga prisskillnader), och
    # 8-10kW sol (~2-2,5 kr bonus) vinner även mot ovanligt dyra timmar. Skalar linjärt med solstyrka.
    # Jämförelsepriset tar med tidstariffen (#179) när en sådan är inställd, så kvartar jämförs på det man betalar.
    import nordpool
    _cost = nordpool.cost_settings()
    df_plan['score'] = [nordpool.planning_buy_price(float(p), t.to_pydatetime(), _cost) if p == p else p
                        for p, t in zip(df_plan['price'], df_plan['t_slot'])]
    # Vikterna (sol, höglast, 6 A-fällan) är kalibrerade i kronor: price_scale räknar om dem till installationens valuta.
    _scale = nordpool.price_scale(_cost)
    df_plan['score'] = df_plan['score'] - (df_plan['solar_w'] / 4000.0) * _scale

    # Prognoskolumner för VISNING (grafen) – ren tilläggsdata, påverkar inte allokeringen nedan.
    # husets_forbrukning = inlärd baslastprofil per kvart; sol = redan beräknad solprognos ovan.
    _display_base_load_profile = learning.get_base_load_profile()
    df_plan['house_load_kw'] = df_plan.apply(
        lambda r: _slot_base_kw(r['t_slot'], r['temp'], _display_base_load_profile), axis=1)
    df_plan['solar_kw'] = df_plan['solar_w'] / 1000.0
    df_plan['hour_val'] = df_plan['t_slot'].dt.hour
    # Gemensam effektbudget (#782): spabadets och varmvattenboostens planerade kvartar
    # (flex_load_forecast.reserved_by_quarter, {kvartstart naiv väggtid: kW}) prioriteras
    # före elbilen och räknas som baslast i budgeten nedan, så bilen sprids över de
    # billiga kvartar som blir kvar i stället för att krocka med dem. Tom/saknas = som förut.
    _flex_reserved = car_data.get('flex_reserved_kw') or {}
    df_plan['flex_kw'] = df_plan['t_slot'].apply(lambda t: float(_flex_reserved.get(t.to_pydatetime(), 0.0) or 0.0))
    # Budgeten är ett timmedelvärde: reserverad energi per klocktimme (kWh) dras av hela
    # timmen, även i kvartar där spa/varmvatten inte går - annars sprängs timmen ändå.
    _flex_kwh_per_hour = {}
    for _t, _kw in zip(df_plan['t_slot'], df_plan['flex_kw']):
        if _kw:
            _h = _t.strftime('%Y-%m-%d %H:00')
            _flex_kwh_per_hour[_h] = _flex_kwh_per_hour.get(_h, 0.0) + float(_kw) / 4.0
    # Effekttariffens höglasttid (inställd eller standard, nordpool.high_load_window) ska undvikas så länge effektvakten
    # är på - en laddning där sätter månadens topp. Tidigare fick ALLA kvartar 07-20 straffet, även helger och med
    # effektvakten avstängd: 2026-11-15 (söndag) valde planen natten för ~1,00 kr före 13:30 för 0,90 kr.
    if cfg.get("peak_shaving_enabled", True):
        _hl = nordpool.high_load_window()
        _high = [nordpool.is_high_load_time(t.to_pydatetime(), _hl) for t in df_plan['t_slot']]
        df_plan.loc[_high, 'score'] += HIGH_LOAD_EV_PENALTY * _scale

    for cid in car_ids:
        df_plan[f'{cid}_kw'] = 0.0
    for cid in car_ids:
        df_plan[f'{cid}_panic'] = False
    df_plan['allocated_kw'] = 0.0
    
    power_limit_bas = cfg.get("power_limit_kw_bas", 0.0)
    power_limit_hog = cfg.get("power_limit_kw_hog", 0.0)
    old_limit = cfg.get("power_limit_kw", 0.0)
    if power_limit_bas == 0 and power_limit_hog == 0 and old_limit > 0:
        power_limit_bas = old_limit
        power_limit_hog = old_limit
        
    if power_limit_bas == 0 or power_limit_hog == 0:
        # Hämta månadens faktiska toppar från databasen (samma logik som main.py)
        p_peaks = logger.get_monthly_power_peaks()
        bas_avg = (p_peaks.get('bas_p1', 0) + p_peaks.get('bas_p2', 0)) / 2.0
        hog_avg = (p_peaks.get('hog_p1', 0) + p_peaks.get('hog_p2', 0)) / 2.0
        
        if bas_avg == 0: bas_avg = 10.0
        if hog_avg == 0: hog_avg = bas_avg
        if power_limit_bas == 0: power_limit_bas = bas_avg
        if power_limit_hog == 0: power_limit_hog = hog_avg

    peak_shaving_enabled = cfg.get("peak_shaving_enabled", True)
    
    # Månadens effekttariff (#781): main skickar den viktade gränsen och nattvikten i cfg.
    # När den finns ersätter den bas/hög-gränsen (samma som realtidsvakten i main.py), och
    # nattviktade timmar (22-06) får högre tillgänglig kW eftersom bara en del räknas.
    # Saknas/ogiltig gräns eller effektvakten av: exakt befintligt beteende.
    _cap_limit = cfg.get("capacity_tariff_limit_kw")
    try:
        _cap_limit = float(_cap_limit) if _cap_limit is not None else None
    except (TypeError, ValueError):
        _cap_limit = None
    if _cap_limit is not None and not (0 < _cap_limit < float("inf")):
        _cap_limit = None
    _cap_night_weight = cfg.get("capacity_tariff_night_weight", 1.0)

    def get_slot_limit(ts):
        if not peak_shaving_enabled:
            return 99.0
        if _cap_limit is not None:
            lim = capacity_tariff.slot_limit_kw(_cap_limit, ts.hour, _cap_night_weight)
            return lim if lim != float("inf") else 99.0
        is_high = settings.is_high_load_time(ts)
        return power_limit_hog if is_high else power_limit_bas

    df_plan['slot_power_limit'] = df_plan['t_slot'].apply(get_slot_limit)

    # --- 6A TRAP FIX: Efficiency-Aware Scoring ---
    base_load_profile = learning.get_base_load_profile()
    
    def adjust_score_for_efficiency(row):
        limit = row['slot_power_limit']
        if limit == 0: limit = 99.0
        
        assumed_base = _slot_base_kw(row['t_slot'], row['temp'], base_load_profile) + float(row.get('flex_kw') or 0.0)
        available_kw = max(0.0, limit - assumed_base)
        available_kw = min(13.8, available_kw)
        
        score = row['score']
        if available_kw >= 1.38:
            # Straffa låga strömstyrkor för att undvika "The 6A Trap".
            # Vid 11kW = 0 straff. Vid 4.14kW = +0.165 straff till score.
            eff_penalty = 0.10 * _scale * ((11.0 / available_kw) - 1.0)
            score += max(0.0, eff_penalty)
            
        return score
        
    df_plan['score'] = df_plan.apply(adjust_score_for_efficiency, axis=1)

    cars_to_plan = []
    for cid, c in cars.items():
        if c["target_dt"] and c["kwh"] > 0 and c["plugged"]:
            cars_to_plan.append({'id': cid, 'deadline': full_charge_deadline(now, c["target_dt"], c["target_soc"]), 'kwh_needed': c["kwh"],
                                 'min_kw': 6 * c["kw_per_amp"], 'max_kw': min(c["max_a"], fuse_a) * c["kw_per_amp"],
                                 'panic_mode': c["panic"], 'floor': get_morning_floor(now, c["soc"], c["battery_kwh"], c["target_dt"], c.get("floor_soc")),
                                 'single_block': c["single_block"], 'grid': c["grid"], 'max_price': c["max_price"]})
    cars_to_plan.sort(key=lambda x: x['deadline'])

    hourly_energy_allocated = {}
    now_slot_naive = now.replace(minute=(now.minute // 15) * 15, second=0, microsecond=0, tzinfo=None)

    for car in cars_to_plan:
        car_min_kw = car['min_kw']
        car_max_kw = car['max_kw']
        # Delmål: först golvet kl 06 (om bilen är under det och schemats tid är senare), sedan resten till schemats tid.
        stages = []
        if car.get('floor'):
            stages.append((car['floor'][0], min(car['floor'][1], car['kwh_needed'])))
            stages.append((car['deadline'], car['kwh_needed'] - stages[0][1]))
        else:
            stages.append((car['deadline'], car['kwh_needed']))

        if not car.get('grid', True):
            continue                     # #427 bara sol: ingen planerad laddning från nätet, inte heller morgongolvet
        for stage_idx, (stage_deadline, kwh_needed) in enumerate(stages):
            if kwh_needed <= 0:
                continue
            car_deadline_dt_naive = stage_deadline.replace(tzinfo=None)
            potential_slots_df = df_plan[(df_plan['t_slot'] < car_deadline_dt_naive) & (df_plan['t_slot'] >= now_slot_naive)]
            # #429 maxpris: dyrare kvartar tas bort - utom för morgongolvet (första delmålet när det finns), en säkerhet
            if car.get('max_price') is not None and not (car.get('floor') and stage_idx == 0):
                potential_slots_df = potential_slots_df[potential_slots_df['price'] <= float(car['max_price'])]
            if stage_idx > 0:   # slots som delmålet före redan gett ström tas inte om (skulle skrivas över)
                potential_slots_df = potential_slots_df[potential_slots_df[f"{car['id']}_kw"] <= 0]
            if potential_slots_df.empty:
                continue

            charge_slots_indices = potential_slots_df.sort_values('score').index.tolist()
            if car.get('single_block'):
                # charge_block: single - ETT sammanhängande fönster (ev_block.py) i stället för de billigaste kvartarna
                # var för sig. None = inget sammanhängande fönster ryms före avresan: då planeras det kvartsvis som förut.
                _block_order = ev_block.contiguous_slot_order(potential_slots_df, kwh_needed, car_max_kw)
                if _block_order is not None:
                    charge_slots_indices = _block_order
            kwh_rem = kwh_needed

            # PASS 1: Respektera Peak Shaving (Effektvakten)
            for idx in charge_slots_indices:
                if kwh_rem <= 0: break

                slot_dt = df_plan.at[idx, 't_slot']
                hour_key = slot_dt.strftime('%Y-%m-%d %H:00')
            
                peak_shaving_enabled = cfg.get("peak_shaving_enabled", True)
                limit = df_plan.at[idx, 'slot_power_limit']
                hourly_limit_kwh = limit if peak_shaving_enabled and limit > 0 else 99.0
            
                base_load_profile = learning.get_base_load_profile()
                # #782: reserverad spa-/varmvattenlast i kvarten är baslast i budgeten.
                assumed_base_load_kwh = (_slot_base_kw(slot_dt, df_plan.at[idx, 'temp'], base_load_profile)
                                         + _flex_kwh_per_hour.get(hour_key, 0.0))
                available_ev_kwh_for_hour = max(0.0, hourly_limit_kwh - assumed_base_load_kwh)
            
                min_kwh_per_slot = car_min_kw / 4.0
                # Tvinga inte upp till minsta laddenergi i en kvart där spa/varmvatten redan
                # fyller budgeten - då sprids bilen till nästa billiga kvart i stället (#782).
                if 0 < available_ev_kwh_for_hour < min_kwh_per_slot and not df_plan.at[idx, 'flex_kw']:
                    available_ev_kwh_for_hour = min_kwh_per_slot
                
                already_allocated_this_hour = hourly_energy_allocated.get(hour_key, 0.0)
                max_kwh_for_slot = available_ev_kwh_for_hour - already_allocated_this_hour
            
                if max_kwh_for_slot <= 0: continue
            
                max_kw_from_energy = max_kwh_for_slot * 4.0
                max_total_kw = min(car_max_kw, max_kw_from_energy)

                available_kw_slot = max_total_kw - df_plan.at[idx, 'allocated_kw']
                if available_kw_slot < car_min_kw: continue

                power_to_give = min(available_kw_slot, car_max_kw)
                kwh_to_give = power_to_give / 4.0  # kWh for a 15-min slot
                if kwh_to_give > kwh_rem:
                    power_to_give = kwh_rem * 4.0

                if 0 < power_to_give < car_min_kw:
                    power_to_give = car_min_kw

                kwh_to_give_final = power_to_give / 4.0

                df_plan.at[idx, f"{car['id']}_kw"] = power_to_give
                df_plan.at[idx, 'allocated_kw'] += power_to_give
                kwh_rem -= kwh_to_give_final
                hourly_energy_allocated[hour_key] = already_allocated_this_hour + kwh_to_give_final
            
            # PASS 2: PANIC MODE (Ignorera Peak Shaving för att tvinga bilen full)
            # Golvet (delmål 0, 50% kl 06) är ALLTID panic - oavsett schemats egen panic_mode-flagga.
            # Garantin "golvet ska alltid nås" får annars inte hållas om användaren glömt kryssa i panic.
            stage_is_panic = (stage_idx == 0) or car['panic_mode']
            if kwh_rem > 0 and stage_is_panic:
                # #782: måste budgeten sprängas för att nå målet, gör det i kvartar utan
                # reserverad spa-/varmvattenlast först. Utan flexlast: samma ordning som förut.
                panic_order = sorted(charge_slots_indices,
                                     key=lambda i: (float(df_plan.at[i, 'flex_kw'] or 0.0),)) \
                    if df_plan['flex_kw'].any() else charge_slots_indices
                for idx in panic_order:
                    if kwh_rem <= 0: break
                    current_allocated = df_plan.at[idx, f"{car['id']}_kw"]
                    available_extra_kw = car_max_kw - current_allocated
                
                    # Fysiskt tak: Huvudsäkring - Förväntad baslast i detta 15-min fönster
                    slot_dt = df_plan.at[idx, 't_slot']
                    assumed_base_load_kw = (_slot_base_kw(slot_dt, df_plan.at[idx, 'temp'], base_load_profile)
                                            + float(df_plan.at[idx, 'flex_kw'] or 0.0))
                    fuse_limit_kw = (fuse_a * 230 * 3 / 1000.0) - assumed_base_load_kw
                
                    room_in_slot = max(0.0, fuse_limit_kw - df_plan.at[idx, 'allocated_kw'])
                    available_extra_kw = min(available_extra_kw, room_in_slot)
                
                    if available_extra_kw > 0:
                        power_to_add = min(available_extra_kw, kwh_rem * 4.0)
                        if (current_allocated + power_to_add) > 0 and (current_allocated + power_to_add) < car_min_kw:
                            # Tvinga inte upp till car_min_kw om det spränger huvudsäkringen (brandrisk)
                            if room_in_slot >= car_min_kw:
                                power_to_add = car_min_kw - current_allocated
                            else:
                                power_to_add = 0.0 # Blås inte huvudsäkringen, ens i Panic Mode!

                        # FIX: sätt inte panic-flaggan på en slot som ändå får 0 kW (vilseledande nedströms)
                        if power_to_add <= 0:
                            continue

                        df_plan.at[idx, f"{car['id']}_kw"] += power_to_add
                        df_plan.at[idx, f"{car['id']}_panic"] = True
                        df_plan.at[idx, 'allocated_kw'] += power_to_add
                        kwh_rem -= power_to_add / 4.0

    return df_plan.sort_values('t_slot')
