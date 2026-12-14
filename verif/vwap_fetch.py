"""Bougies avec VOLUME pour l'étude VWAP / Volume Profile (Yahoo).
Le forex n'a pas de volume centralisé : on prend le volume des futures CME (6E pour l'EURUSD, 6A pour l'AUDUSD),
et le VWAP est calculé dans les prix de ce future (même actif, écart de base négligeable pour une position relative).
M5 sur 60 jours, H1 sur 2 ans (pour les setups plus anciens)."""
import json, sys
import pandas as pd, yfinance as yf

TK = {"XAUUSD": "GC=F", "EURUSD": "6E=F", "GER40": "^GDAXI", "BTCUSD": "BTC-USD", "USOIL": "CL=F", "AUDUSD": "6A=F"}


def bars(tk, interval, period):
    df = yf.download(tk, period=period, interval=interval, progress=False, auto_adjust=False)
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    df = df.dropna(subset=["Open", "High", "Low", "Close"])
    idx = pd.to_datetime(df.index); idx = idx.tz_convert("UTC") if idx.tz is not None else idx.tz_localize("UTC")
    return [[int(t.timestamp() * 1000), float(r.Open), float(r.High), float(r.Low), float(r.Close), float(r.Volume or 0)] for t, r in zip(idx, df.itertuples())]


out = {}
for s, tk in TK.items():
    try:
        out[s] = {"m5": bars(tk, "5m", "60d"), "h1": bars(tk, "1h", "730d")}
        print(s, tk, len(out[s]["m5"]), len(out[s]["h1"]), "volume>0 :", sum(1 for b in out[s]["m5"] if b[5] > 0), file=sys.stderr)
    except Exception as e:
        print(s, "erreur", e, file=sys.stderr)
json.dump(out, open(sys.argv[1], "w"))
