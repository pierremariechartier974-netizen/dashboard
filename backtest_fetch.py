#!/usr/bin/env python3
"""Historique pour le backtest : 60 jours de M5 et 2 ans de H1 (Yahoo), pour l'or, l'EURUSD, le DAX et le BTC.
Usage : python backtest_fetch.py <sortie.json>"""
import json
import os, sys

import pandas as pd
import yfinance as yf

ASSETS = {"XAUUSD": ("GC=F", 2), "EURUSD": ("EURUSD=X", 5), "GER40": ("^GDAXI", 1), "BTCUSD": ("BTC-USD", 0), "USOIL": ("CL=F", 2), "AUDUSD": ("AUDUSD=X", 5)}
if os.environ.get("BT_ASSETS"):  # exploration : autres actifs, ex. {"XAGUSD": ["SI=F", 3]}
    ASSETS = {k: tuple(v) for k, v in json.loads(os.environ["BT_ASSETS"]).items()}


def bars(ticker, interval, period, dec):
    df = yf.download(ticker, period=period, interval=interval, progress=False, auto_adjust=False)
    if df is None or df.empty:
        raise ValueError("vide")
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    df = df.dropna(subset=["Open", "High", "Low", "Close"])
    idx = pd.to_datetime(df.index)
    idx = idx.tz_convert("UTC") if idx.tz is not None else idx.tz_localize("UTC")
    return [[int(t.timestamp() * 1000)] + [round(float(v), dec) for v in (r.Open, r.High, r.Low, r.Close)] for t, r in zip(idx, df.itertuples())]


# Intermarché : DXY, taux 10 ans US (via le future ZN, inversé pour suivre le rendement), S&P 500 et Nasdaq (futures, quasi 24 h), VIX
CORRELES = {"DXY": "DX-Y.NYB", "US10Y": "ZN=F", "SPX": "ES=F", "NDX": "NQ=F", "VIX": "^VIX"}


def correlations(period="60d"):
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
    return out


def main():
    out = {}
    for sym, (tk, dec) in ASSETS.items():
        try:
            out[sym] = {"m5": bars(tk, "5m", "60d", dec), "h1": bars(tk, "1h", "730d", dec), "decimales": dec}
            print(f"{sym} : {len(out[sym]['m5'])} bougies M5, {len(out[sym]['h1'])} bougies H1", file=sys.stderr)
        except Exception as e:  # noqa
            print(f"{sym} : ÉCHEC {type(e).__name__} {e}", file=sys.stderr)
    try:
        import flux as FX
        f, src = FX.flux_btc(60)
        if f and "BTCUSD" in out:
            out["BTCUSD"]["flux"] = f
            print(f"Flux BTC ({src}) : {len(f)} bougies M5", file=sys.stderr)
    except Exception as e:  # noqa
        print(f"Flux BTC indisponible ({type(e).__name__})", file=sys.stderr)
    out["_correlations"] = correlations()
    print("Intermarché :", {k: len(v) for k, v in out["_correlations"].items()}, file=sys.stderr)
    json.dump(out, open(sys.argv[1] if len(sys.argv) > 1 else "/tmp/bt.json", "w"))


if __name__ == "__main__":
    main()
