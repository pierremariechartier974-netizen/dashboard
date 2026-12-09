"""Flux d'ordres BTC (volume des acheteurs agressifs) pour le VPIN.
Source : bougies Binance (champ « taker buy volume »), via le miroir public data-api.binance.vision (accessible depuis
les serveurs GitHub, contrairement à api.binance.com), puis Binance US en secours.
Format renvoyé : [[t_ms, volume, volume_acheteur], ...] en M5."""
import sys
import time

import requests

HOSTS = ["https://data-api.binance.vision", "https://api.binance.us"]


def _klines(host, symbol, start=None, limit=1000):
    p = {"symbol": symbol, "interval": "5m", "limit": limit}
    if start:
        p["startTime"] = start
    r = requests.get(f"{host}/api/v3/klines", params=p, timeout=20)
    r.raise_for_status()
    return [[int(k[0]), float(k[5]), float(k[9])] for k in r.json()]


def flux_btc(jours=4):
    """Flux M5 des `jours` derniers jours."""
    fin = int(time.time() * 1000)
    start = fin - jours * 864e5
    for host, sym in ((HOSTS[0], "BTCUSDT"), (HOSTS[1], "BTCUSD"), (HOSTS[1], "BTCUSDT")):
        try:
            out, s = [], int(start)
            while s < fin:
                rows = _klines(host, sym, s)
                if not rows:
                    break
                out += [r for r in rows if not out or r[0] > out[-1][0]]
                if len(rows) < 1000:
                    break
                s = rows[-1][0] + 1
                time.sleep(0.2)
            if len(out) > 100:
                return out, f"{host.split('//')[1]} {sym}"
        except Exception as e:  # noqa
            print(f"flux BTC : {host} {sym} indisponible ({type(e).__name__})", file=sys.stderr)
    return None, None


if __name__ == "__main__":
    f, src = flux_btc(1)
    print(src, len(f or []), (f or [None])[-1])
