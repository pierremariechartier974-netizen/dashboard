"""Volatilité implicite quotidienne (à la monnaie, 30 jours) : GVZ pour l'or, OVX pour le pétrole (CBOE via Yahoo),
DVOL de Deribit pour le BTC. Pas d'indice public gratuit pour l'EURUSD, l'AUDUSD ni le DAX."""
import json, sys, time
import requests, pandas as pd, yfinance as yf

out = {}
for sym, tk in {"XAUUSD": "^GVZ", "USOIL": "^OVX"}.items():
    try:
        df = yf.download(tk, period="2y", interval="1d", progress=False, auto_adjust=False)
        if isinstance(df.columns, pd.MultiIndex):
            df.columns = df.columns.get_level_values(0)
        out[sym] = [[int(t.timestamp() * 1000), float(c)] for t, c in zip(pd.to_datetime(df.index).tz_localize(None), df["Close"]) if c == c]
    except Exception as e:
        print(sym, "erreur", e, file=sys.stderr)
try:
    fin = int(time.time() * 1000); deb = fin - 730 * 864e5; serie = []
    while fin > deb:
        r = requests.get("https://www.deribit.com/api/v2/public/get_volatility_index_data", params={"currency": "BTC", "start_timestamp": int(deb), "end_timestamp": fin, "resolution": "1D"}, timeout=30).json()["result"]
        d = r.get("data") or []
        if not d: break
        serie += [[x[0], x[4]] for x in d]
        if not r.get("continuation") or r["continuation"] >= fin: break
        fin = r["continuation"]
    out["BTCUSD"] = sorted({x[0]: x for x in serie}.values())
except Exception as e:
    print("DVOL erreur", e, file=sys.stderr)
for k, v in out.items():
    print(k, len(v), "dernière IV :", v[-1][1] if v else None, file=sys.stderr)
out["_le"] = int(time.time() * 1000)
json.dump(out, open(sys.argv[1], "w"))
