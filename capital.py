"""Bougies Capital.com (API publique, compte démo gratuit) : prix en temps réel, DAX (Germany 40) compris.
Secrets GitHub : CAPITAL_API_KEY, CAPITAL_IDENTIFIER (e-mail du compte), CAPITAL_API_PASSWORD (mot de passe de la clé).
Sans ces secrets, le scanner reste sur Yahoo + Swissquote."""
import os
import sys
from datetime import datetime, timezone

import time

import requests

BASE = os.environ.get("CAPITAL_BASE", "https://demo-api-capital.backend-capital.com")
# epics probables, puis recherche par nom si aucun ne répond
CANDIDATS = {
    "XAUUSD": (["GOLD", "XAUUSD"], "gold"),
    "EURUSD": (["EURUSD"], "EUR/USD"),
    "GER40": (["DE40", "GERMANY40", "DE30"], "Germany 40"),
    "BTCUSD": (["BTCUSD"], "Bitcoin"),
    "USOIL": (["OIL_CRUDE", "USOIL", "WTI"], "Crude"),
    "AUDUSD": (["AUDUSD"], "AUD/USD"),
    "SPX": (["US500"], "US 500"),
    "NDX": (["US100", "US Tech 100"], "US Tech 100"),
}
_S = {"cst": None, "xst": None}
_EPICS = {}


def actif():
    return all(os.environ.get(k, "").strip() for k in ("CAPITAL_API_KEY", "CAPITAL_IDENTIFIER", "CAPITAL_API_PASSWORD"))


def _login():
    import time, random
    for i in range(6):  # 23/12 : 429 si plusieurs modules ouvrent une session en même temps -> nouvel essai avec attente croissante
        r = requests.post(f"{BASE}/api/v1/session", timeout=20,
                          headers={"X-CAP-API-KEY": os.environ["CAPITAL_API_KEY"].strip(), "Content-Type": "application/json"},
                          json={"identifier": os.environ["CAPITAL_IDENTIFIER"].strip(), "password": os.environ["CAPITAL_API_PASSWORD"].strip(), "encryptedPassword": False})
        if r.status_code != 429:
            break
        time.sleep((1.5 + random.random() * 2.5) * (i + 1))
    if r.status_code != 200:
        raise RuntimeError(f"connexion Capital.com refusée ({r.status_code}) {r.text[:150]}")
    _S["cst"], _S["xst"] = r.headers.get("CST"), r.headers.get("X-SECURITY-TOKEN")


def _get(path, params=None):
    if not _S["cst"]:
        _login()
    for essai in (1, 2):
        time.sleep(0.15)  # limite : 10 requêtes par seconde
        r = requests.get(f"{BASE}{path}", params=params, timeout=20, headers={"CST": _S["cst"], "X-SECURITY-TOKEN": _S["xst"]})
        if r.status_code == 401 and essai == 1:
            _login()
            continue
        r.raise_for_status()
        return r.json()


def epic(sym):
    if sym in _EPICS:
        return _EPICS[sym]
    noms, recherche = CANDIDATS[sym]
    for e in noms:
        try:
            _get(f"/api/v1/markets/{e}")
            _EPICS[sym] = e
            return e
        except Exception:  # noqa
            continue
    j = _get("/api/v1/markets", {"searchTerm": recherche})
    m = (j.get("markets") or [])
    if not m:
        raise ValueError(f"aucun marché Capital.com pour {sym}")
    _EPICS[sym] = m[0]["epic"]
    return _EPICS[sym]


def _ts(s):
    return int(datetime.fromisoformat(s[:19]).replace(tzinfo=timezone.utc).timestamp() * 1000)


def candles(sym, resolution="MINUTE_5", n=1000, dec=5):
    """[[t_ms, o, h, l, c], ...] en prix moyen (bid+ask)/2 ; n > 1000 : plusieurs requêtes."""
    e, out, to = epic(sym), [], None
    while len(out) < n:
        p = {"resolution": resolution, "max": min(1000, n - len(out))}
        if to:
            p["to"] = to
        j = _get(f"/api/v1/prices/{e}", p)
        rows = []
        for b in j.get("prices", []):
            mid = lambda k: (float(b[k]["bid"]) + float(b[k]["ask"])) / 2 if b[k].get("ask") is not None else float(b[k]["bid"])
            rows.append([_ts(b["snapshotTimeUTC"]), round(mid("openPrice"), dec), round(mid("highPrice"), dec), round(mid("lowPrice"), dec), round(mid("closePrice"), dec)])
        if not rows:
            break
        out = rows + [r for r in out if r[0] > rows[-1][0]]
        if len(rows) < p["max"]:
            break
        to = datetime.fromtimestamp(rows[0][0] / 1000 - 1, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    if not out:
        raise ValueError("aucune bougie")
    out.sort(key=lambda r: r[0])
    return out


def test():
    ok = True
    try:
        _login()
        print("connexion Capital.com : OK (démo)" if "demo" in BASE else "connexion Capital.com : OK")
    except Exception as e:  # noqa
        print("ERREUR de connexion :", e)
        return False
    for sym in CANDIDATS:
        try:
            b = candles(sym, "MINUTE", 3, 5)
            print(f"{sym:7} epic {epic(sym):10} dernier prix {b[-1][4]}  ({datetime.fromtimestamp(b[-1][0] / 1000, timezone.utc):%H:%M} UTC)")
        except Exception as e:  # noqa
            ok = False
            print(f"{sym:7} ERREUR {type(e).__name__}: {str(e)[:150]}")
    return ok


if __name__ == "__main__":
    sys.exit(0 if test() else 1)
