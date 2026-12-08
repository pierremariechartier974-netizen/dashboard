"""Bougies OANDA (API v20, compte démo gratuit) : prix en temps réel, 24 h/24, DAX compris.
Le jeton est lu dans la variable d'environnement OANDA_TOKEN (secret GitHub) ; sans jeton, le scanner reste sur Yahoo."""
import os
import sys
from datetime import datetime

import requests

INSTRUMENTS = {"XAUUSD": "XAU_USD", "EURUSD": "EUR_USD", "GER40": "DE30_EUR"}
# intermarché disponible chez OANDA (le DXY n'y est pas : il reste sur Yahoo)
CORRELES = {"SPX": "SPX500_USD", "NDX": "NAS100_USD", "US10Y": "USB10Y_USD"}
HOSTS = ["https://api-fxpractice.oanda.com", "https://api-fxtrade.oanda.com"]
_host = None


def actif():
    return bool(os.environ.get("OANDA_TOKEN", "").strip())


def _get(path, params):
    global _host
    tok = os.environ.get("OANDA_TOKEN", "").strip()
    if not tok:
        raise RuntimeError("pas de jeton OANDA")
    hdr = {"Authorization": f"Bearer {tok}", "Accept-Datetime-Format": "UNIX"}
    for h in ([_host] if _host else HOSTS):
        r = requests.get(h + path, params=params, headers=hdr, timeout=20)
        if r.status_code == 401 and not _host:
            continue  # jeton d'un compte réel : on essaie l'autre serveur
        r.raise_for_status()
        _host = h
        return r.json()
    raise RuntimeError("jeton OANDA refusé (401)")


def candles(instrument, granularity="M5", count=1500, dec=5, inverse=False, complete_only=False):
    """[[t_ms, o, h, l, c], ...] en prix moyen (mid). inverse=True : 100/prix (obligation -> sens du rendement)."""
    j = _get(f"/v3/instruments/{instrument}/candles", {"granularity": granularity, "count": count, "price": "M"})
    out = []
    for c in j.get("candles", []):
        if complete_only and not c.get("complete"):
            continue
        m = c["mid"]
        o, h, l, cl = (float(m[k]) for k in ("o", "h", "l", "c"))
        if inverse:
            o, h, l, cl = 100 / o, 100 / l, 100 / h, 100 / cl
        t = c["time"]
        ts = int(float(t) * 1000) if t.replace(".", "").isdigit() else int(datetime.fromisoformat(t.replace("Z", "+00:00")[:26] + "+00:00").timestamp() * 1000)
        out.append([ts, round(o, dec), round(h, dec), round(l, dec), round(cl, dec)])
    if not out:
        raise ValueError("aucune bougie")
    return out


def test():
    """Vérifie le jeton et affiche le dernier prix de chaque instrument."""
    ok = True
    for sym, inst in {**INSTRUMENTS, **CORRELES}.items():
        try:
            b = candles(inst, "M1", 3, 5)
            print(f"{sym:7} {inst:11} {b[-1][4]}  ({datetime.utcfromtimestamp(b[-1][0] / 1000):%H:%M} UTC)")
        except Exception as e:  # noqa
            ok = False
            print(f"{sym:7} {inst:11} ERREUR {type(e).__name__}: {str(e)[:120]}")
    print("serveur :", _host)
    return ok


if __name__ == "__main__":
    sys.exit(0 if test() else 1)
