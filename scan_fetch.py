#!/usr/bin/env python3
"""Récupère les données du scan automatique et les écrit dans un fichier JSON pour scan.js.

Fenêtres (heure de La Réunion) : kill zone de Londres 11h-14h, session de New York 16h-01h (passe minuit).
Semaine : or, EURUSD, DAX, BTC. Week-end : BTC seulement.
Hors fenêtre, ne récupère que les actifs qui ont un signal encore ouvert (suivi des résultats).

Usage : python scan_fetch.py <sortie.json> [--force]
"""
import json, os, sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import macro_dashboard as M

ASSETS = {  # symbole : (ticker Yahoo M5/H1, décimales)
    "XAUUSD": ("GC=F", 2), "EURUSD": ("EURUSD=X", 5), "GER40": ("^GDAXI", 1), "BTCUSD": ("BTC-USD", 0),
}
WINDOWS = [(11, 14, "kill zone de Londres"), (16, 1, "session de New York")]  # (début, fin) ; fin < début = passe minuit


def in_window(h, w):
    return w[0] <= h < w[1] if w[0] < w[1] else (h >= w[0] or h < w[1])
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


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/scan_in.json"
    force = "--force" in sys.argv
    now = datetime.now(ZoneInfo("Indian/Reunion"))
    win = next((w for w in WINDOWS if in_window(now.hour, w)), None)
    # Après minuit, la session appartient à la veille (vendredi soir -> samedi 00h-01h reste un jour de semaine,
    # dimanche soir -> lundi 00h-01h reste le week-end : forex et DAX encore fermés).
    ref = now - timedelta(days=1) if win and win[0] > win[1] and now.hour < win[1] else now
    weekend = ref.weekday() >= 5
    try:
        hist = json.load(open(os.path.join("signals", "history.json"), encoding="utf-8"))
    except Exception:  # noqa
        hist = []
    open_syms = {s["symbole"] for s in hist if s.get("statut") == "ouvert"}
    active = [] if not (win or force) else (["BTCUSD"] if weekend else list(ASSETS))
    wanted = sorted(set(active) | open_syms)
    data = {"maintenant": int(now.timestamp() * 1000), "fenetre": win[2] if win else None, "week_end": weekend,
            "actifs_scannes": active, "actifs": {}, "annonces": [], "contexte": None}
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
    for sym in wanted:
        tk, dec = ASSETS[sym]
        o = off if sym == "XAUUSD" else 0.0
        try:
            data["actifs"][sym] = {"m5": m5_bars(tk, dec, o), "h1": M.h1_bars(sym, tk, dec, o) if sym in active else None, "decimales": dec, "decalage": o}
        except Exception as e:  # noqa
            print(f"{sym} : bougies indisponibles ({type(e).__name__})", file=sys.stderr)
    if active:
        data["annonces"] = M.calendar()
    json.dump(data, open(out_path, "w"))
    print(f"{now:%H:%M} La Réunion · fenêtre : {data['fenetre']} · scan : {active} · suivi : {sorted(open_syms)}", file=sys.stderr)


if __name__ == "__main__":
    main()
