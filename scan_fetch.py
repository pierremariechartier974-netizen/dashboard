#!/usr/bin/env python3
"""Récupère les données du scan automatique et les écrit dans un fichier JSON pour scan.js.

Fenêtres (heure de La Réunion) : session asiatique 04h-11h, kill zone de Londres 11h-14h, session de New York 16h-01h.
Semaine : or, EURUSD, DAX, BTC. Week-end : BTC seulement.
Hors fenêtre, ne récupère que les actifs qui ont un signal encore ouvert (suivi des résultats).

Usage : python scan_fetch.py <sortie.json> [--force]
"""
import json
import time, os, sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import macro_dashboard as M
import oanda as OA
import capital as CAP
import flux as FX

ASSETS = {  # symbole : (ticker Yahoo M5/H1, décimales)
    "XAUUSD": ("GC=F", 2), "EURUSD": ("EURUSD=X", 5), "GER40": ("^GDAXI", 1), "BTCUSD": ("BTC-USD", 0),
    "USOIL": ("CL=F", 2),
}
# Sessions calées sur l'heure locale des places (changements d'heure de Londres et New York pris en compte).
# (clé, nom, setups) ; hors kill zone de Londres l'après-midi, seules les zones sont envoyées (setups perdants en backtest)
UTC, LON, NYC, REU = ZoneInfo("UTC"), ZoneInfo("Europe/London"), ZoneInfo("America/New_York"), ZoneInfo("Indian/Reunion")


def sessions_du_jour(now):
    """Sessions de la journée de trading en cours (bornes en timestamps ms), dans l'ordre."""
    d = (now.astimezone(NYC) + timedelta(hours=7)).date()  # la journée de trading démarre à 17h New York
    at = lambda tz, h, m=0, dd=d: int(datetime(dd.year, dd.month, dd.day, h, m, tzinfo=tz).timestamp() * 1000)
    lon8, lon11, ny8, ny17 = at(LON, 8), at(LON, 11), at(NYC, 8), at(NYC, 17)
    asie = at(UTC, 0)
    return [
        {"k": "asie", "nom": "session asiatique", "debut": asie, "fin": lon8, "setups": True},
        {"k": "londres", "nom": "kill zone de Londres", "debut": lon8, "fin": lon11, "setups": True},
        {"k": "londres_pm", "nom": "session de Londres (après-midi)", "debut": lon11, "fin": ny8, "setups": False},
        {"k": "newyork", "nom": "session de New York", "debut": ny8, "fin": ny17, "setups": True},
    ]


# Prix au comptant en temps réel (Swissquote, sans compte) pour corriger le retard de Yahoo (10 min sur l'or)
SQ = {"XAUUSD": "XAU/USD", "EURUSD": "EUR/USD"}


def swissquote(sym):
    import requests
    r = requests.get(f"https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/{SQ[sym]}", timeout=10, headers={"user-agent": "Mozilla/5.0"})
    r.raise_for_status()
    best = max(r.json(), key=lambda x: x.get("ts", 0))
    q = best["spreadProfilePrices"][0]
    return (float(q["bid"]) + float(q["ask"])) / 2, int(best.get("ts", 0))


def prix_live(sym, bars, dec):
    """Ajoute le prix Swissquote comme bougie M5 en cours (le scan voit le prix réel, pas le prix Yahoo différé)."""
    if sym not in SQ or not bars:
        return None
    try:
        p, ts = swissquote(sym)
        now = (ts * 1000 if 0 < ts < 1e12 else ts) or int(datetime.now(UTC).timestamp() * 1000)
        if abs(p / bars[-1][4] - 1) > 0.03:  # garde-fou : écart anormal avec la dernière bougie
            return None
        t = now // 300000 * 300000
        if t > bars[-1][0]:
            bars.append([t, round(p, dec), round(p, dec), round(p, dec), round(p, dec)])
        else:
            b = bars[-1]
            b[2], b[3], b[4] = round(max(b[2], p), dec), round(min(b[3], p), dec), round(p, dec)
        return round(p, dec)
    except Exception as e:  # noqa
        print(f"{sym} : Swissquote indisponible ({type(e).__name__})", file=sys.stderr)
        return None


PAGES = "https://pierremariechartier974-netizen.github.io/dashboard/data.json"


def m5_bars(ticker, dec, offset=0.0):
    import yfinance as yf
    import pandas as pd
    df = yf.download(ticker, period="5d", interval="5m", progress=False, auto_adjust=False)
    if df is None or df.empty:
        raise ValueError("vide")
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    df = df.dropna(subset=["Open", "High", "Low", "Close"])
    idx = pd.to_datetime(df.index)
    idx = idx.tz_convert("UTC") if idx.tz is not None else idx.tz_localize("UTC")
    return [[int(t.timestamp() * 1000)] + [round(float(v) + offset, dec) for v in (r.Open, r.High, r.Low, r.Close)] for t, r in zip(idx, df.itertuples())]


# Intermarché : DXY, taux 10 ans US (via le future ZN, inversé pour suivre le rendement), S&P 500 et Nasdaq (futures, quasi 24 h), VIX
CORRELES = {"DXY": "DX-Y.NYB", "US10Y": "ZN=F", "SPX": "ES=F", "NDX": "NQ=F", "VIX": "^VIX"}


def correlations(period="5d"):
    import yfinance as yf
    import pandas as pd
    out = {}
    for k, tk in CORRELES.items():
        try:
            df = yf.download(tk, period=period, interval="5m", progress=False, auto_adjust=False)
            if isinstance(df.columns, pd.MultiIndex):
                df.columns = df.columns.get_level_values(0)
            df = df.dropna(subset=["Open", "High", "Low", "Close"])
            idx = pd.to_datetime(df.index)
            idx = idx.tz_convert("UTC") if idx.tz is not None else idx.tz_localize("UTC")
            rows = []
            for t, r in zip(idx, df.itertuples()):
                o, h, l, c = float(r.Open), float(r.High), float(r.Low), float(r.Close)
                if k == "US10Y":  # prix du future -> proxy du rendement (sens inverse)
                    o, h, l, c = 100 / o, 100 / l, 100 / h, 100 / c
                rows.append([int(t.timestamp() * 1000), round(o, 5), round(h, 5), round(l, 5), round(c, 5)])
            if rows:
                out[k] = rows
        except Exception as e:  # noqa
            print(f"{k} indisponible ({type(e).__name__})", file=sys.stderr)
    if CAP.actif():  # S&P 500 et Nasdaq en temps réel chez Capital.com
        for k in ("SPX", "NDX"):
            try:
                out[k] = CAP.candles(k, "MINUTE_5", 1000, 2)
            except Exception as e:  # noqa
                print(f"{k} Capital.com indisponible ({type(e).__name__})", file=sys.stderr)
    if OA.actif():  # S&P 500, Nasdaq et 10 ans US en temps réel chez OANDA
        for k, inst in OA.CORRELES.items():
            try:
                out[k] = OA.candles(inst, "M5", 1500, 5, inverse=(k == "US10Y"))
            except Exception as e:  # noqa
                print(f"{k} OANDA indisponible ({type(e).__name__})", file=sys.stderr)
    return out


def ecart(cap, alp, n=24):
    """écart Capital.com − Alpine : médiane sur les dernières clôtures communes (même horodatage), None si moins de 5"""
    A = {b[0]: b[4] for b in alp}
    d = sorted([b[4] - A[b[0]] for b in cap if b[0] in A][-n:])
    return d[len(d) // 2] if len(d) >= 5 else None


def alpine(syms):
    """20/12 (Pierre) : bougies M5 / H1 Alpine (cTrader, lecture seule) — la source sur laquelle la stratégie a été validée en backtest"""
    if not syms or not os.environ.get("CTRADER_CLIENT_ID"):
        return {}
    try:
        import subprocess
        subprocess.run(["node", "alpine_bougies.js", "/tmp/alpine.json", ",".join(syms), "m5", "h1"], timeout=150, check=False)
        return json.load(open("/tmp/alpine.json"))
    except Exception as e:  # noqa
        print(f"Bougies Alpine indisponibles ({type(e).__name__}) : zones sur Capital.com", file=sys.stderr)
        return {}


def recaler(d, A, dec):
    """Zones calculées sur les bougies Alpine, exprimées dans le prix Capital.com (que suivent les comptes démo, la veille et l'historique) :
    bougies Alpine + écart médian mesuré sur les 24 dernières M5 communes. La bougie Capital.com en cours (plus récente) est gardée telle quelle.
    Repli sur Capital.com si Alpine manque, est en retard de plus de 15 min, ou si l'écart est introuvable."""
    if not A or not A.get("m5") or not d["m5"]:
        return
    e = ecart(d["m5"], A["m5"])
    if e is None or d["m5"][-1][0] - A["m5"][-1][0] > 15 * 60000:
        print("Bougies Alpine en retard ou sans recouvrement : zones sur Capital.com", file=sys.stderr)
        return
    rec = lambda B: [[b[0]] + [round(v + e, dec) for v in b[1:5]] for b in B]
    m5 = rec(A["m5"]) + [b for b in d["m5"] if b[0] > A["m5"][-1][0]]
    h1 = None
    if d["h1"] is not None and A.get("h1"):
        h1 = rec(A["h1"]) + [b for b in d["h1"] if b[0] > A["h1"][-1][0]]
    d.update({"m5": m5, "h1": h1 if h1 is not None else d["h1"], "bougies": "Alpine (recalées sur Capital.com)", "ecart_alpine": round(e, dec)})


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/scan_in.json"
    force = "--force" in sys.argv
    now = datetime.now(REU)
    ny = now.astimezone(NYC)
    weekend = ny.weekday() == 5 or (ny.weekday() == 4 and ny.hour >= 17) or (ny.weekday() == 6 and ny.hour < 17)
    ms = int(now.timestamp() * 1000)
    S = sessions_du_jour(now)
    cur = next((s for s in S if s["debut"] <= ms < s["fin"]), None)
    pre = next((s for s in S if s["debut"] - 35 * 60000 <= ms < s["debut"]), None)  # briefing avant l'ouverture
    win = (cur["debut"], cur["fin"], cur["nom"], cur["setups"]) if cur else None
    try:
        hist = json.load(open(os.path.join("signals", "history.json"), encoding="utf-8"))
    except Exception:  # noqa
        hist = []
    open_syms = {s["symbole"] for s in hist if s.get("statut") == "ouvert"}
    active = [] if not (win or pre or force) else (["BTCUSD"] if weekend else list(ASSETS))
    wanted = sorted(set(active) | open_syms)
    data = {"maintenant": int(now.timestamp() * 1000), "fenetre": win[2] if win else None, "week_end": weekend,
            "actifs_scannes": active, "setups": bool(win[3]) if win else bool(force), "sessions": S, "actifs": {}, "annonces": [], "contexte": None}
    if not wanted:
        json.dump(data, open(out_path, "w"))
        print(f"Hors fenêtre ({now:%H:%M} à La Réunion) et aucun signal ouvert : rien à faire.", file=sys.stderr)
        return
    try:
        data["contexte"] = M.get(PAGES, timeout=20).json()
    except Exception as e:  # noqa
        print("Contexte data.json indisponible :", type(e).__name__, file=sys.stderr)
    off = 0.0
    if "XAUUSD" in wanted:
        sp, _, _ = M.gold_spot()
        try:
            import yfinance as yf
            fut = float(yf.Ticker("GC=F").history(period="1d", interval="1m")["Close"].dropna().iloc[-1])
            off = (sp - fut) if sp else 0.0
        except Exception:  # noqa
            off = 0.0
    ALP = alpine([x for x in wanted if x != "USOIL"])
    for sym in wanted:
        tk, dec = ASSETS[sym]
        # Capital.com en priorité (temps réel, DAX 24 h/24), puis OANDA, puis Yahoo + Swissquote
        if CAP.actif() and sym in CAP.CANDIDATS:
            try:
                m5c, h1c = CAP.candles(sym, "MINUTE_5", 1000, dec), CAP.candles(sym, "HOUR", 1000, dec) if sym in active else None
                d = {"m5": m5c, "h1": h1c, "decimales": dec, "decalage": 0.0, "source": "Capital.com", "epic": CAP.epic(sym), "bougies": "Capital.com"}
                recaler(d, ALP.get(sym), dec)
                data["actifs"][sym] = d
                continue
            except Exception as e:  # noqa
                print(f"{sym} : Capital.com indisponible ({type(e).__name__}: {str(e)[:100]}), secours", file=sys.stderr)
        # OANDA en priorité (temps réel, prix au comptant, DAX 24 h/24) ; Yahoo en secours
        if OA.actif() and sym in OA.INSTRUMENTS:
            try:
                inst = OA.INSTRUMENTS[sym]
                data["actifs"][sym] = {"m5": OA.candles(inst, "M5", 1500, dec), "h1": OA.candles(inst, "H1", 1500, dec) if sym in active else None,
                                       "decimales": dec, "decalage": 0.0, "source": "OANDA", "instrument_oanda": inst}
                continue
            except Exception as e:  # noqa
                print(f"{sym} : OANDA indisponible ({type(e).__name__}: {str(e)[:80]}), secours Yahoo", file=sys.stderr)
        o = off if sym == "XAUUSD" else 0.0
        try:
            bars = m5_bars(tk, dec, o)
            live = prix_live(sym, bars, dec)
            data["actifs"][sym] = {"m5": bars, "h1": M.h1_bars(sym, tk, dec, o) if sym in active else None, "decimales": dec, "decalage": o,
                                   "source": "Yahoo + Swissquote (prix en direct)" if live else "Yahoo", "prix_live": live}
        except Exception as e:  # noqa
            print(f"{sym} : bougies indisponibles ({type(e).__name__})", file=sys.stderr)
    if active and "BTCUSD" in data["actifs"]:  # flux d'ordres BTC pour le VPIN
        f, src = FX.flux_btc(4)
        if f:
            data["actifs"]["BTCUSD"]["flux"], data["actifs"]["BTCUSD"]["flux_source"] = f, src
    try:  # veille géopolitique (workflow séparé toutes les 30 min)
        g = json.load(open(os.path.join("signals", "geopol.json"), encoding="utf-8"))
        if ms - g.get("le", 0) < 2 * 3600 * 1000:
            data["geopolitique"] = g
    except Exception:  # noqa
        pass
    # annonces toujours chargées (les comptes cTrader comme Alpine ferment avant les annonces fortes, même hors session),
    # avec un cache de 30 min pour ne pas solliciter Forex Factory à chaque passage
    cache = "/tmp/annonces_cache.json"
    try:
        c = json.load(open(cache))
        if not active and time.time() - c["t"] < 1800:
            data["annonces"] = c["a"]
    except Exception:  # noqa
        pass
    if "annonces" not in data:
        try:
            data["annonces"] = M.calendar()
            json.dump({"t": time.time(), "a": data["annonces"]}, open(cache, "w"))
        except Exception:  # noqa
            pass
    if active:
        data["correlations"] = correlations()
    json.dump(data, open(out_path, "w"))
    print(f"{now:%H:%M} La Réunion · fenêtre : {data['fenetre']} · scan : {active} · suivi : {sorted(open_syms)}", file=sys.stderr)


if __name__ == "__main__":
    main()
