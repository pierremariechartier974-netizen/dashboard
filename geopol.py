"""Veille géopolitique par actif (sources gratuites, sans clé) : GDELT (volume d'articles et titres mondiaux),
Google News RSS en secours. Mise en cache 30 min dans signals/geopol.json.

Pour chaque actif : niveau normal / élevé / extrême selon le pic de couverture médiatique des 6 dernières heures
par rapport à la moyenne des 7 jours, et le vocabulaire d'escalade ou d'apaisement des titres récents.
Sens probable de l'impact : escalade → pétrole et or en hausse, DAX et AUD en baisse ; apaisement → l'inverse.
"""
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from urllib.parse import quote

import requests

CACHE = os.path.join("signals", "geopol.json")
TTL = 30 * 60
UA = {"user-agent": "Mozilla/5.0 (scanner SDO)"}

THEMES = {
    "USOIL": {"q": '(OPEC OR "oil supply" OR "crude oil" OR "Strait of Hormuz" OR "Red Sea" OR "oil sanctions" OR "oil embargo" OR "refinery attack")',
              "escalade": +1, "nom": "Pétrole"},
    "XAUUSD": {"q": '(war OR invasion OR "missile strike" OR "nuclear" OR sanctions OR "safe haven" OR "trade war" OR tariffs)',
               "escalade": +1, "nom": "Or"},
    "EURUSD": {"q": '(Ukraine OR Russia OR "European Union" OR ECB OR "EU tariffs" OR NATO) (war OR sanctions OR tariffs OR escalation OR ceasefire)',
               "escalade": -1, "nom": "EUR/USD"},
    "GER40": {"q": '(Germany OR "European Union" OR Ukraine OR Russia) (war OR sanctions OR tariffs OR escalation OR ceasefire OR energy crisis)',
              "escalade": -1, "nom": "DAX"},
    "BTCUSD": {"q": '(bitcoin OR crypto) (ban OR SEC OR regulation OR sanctions OR hack OR ETF)',
               "escalade": -1, "nom": "BTC"},
    "AUDUSD": {"q": '(China OR Australia OR "iron ore" OR RBA) (tariffs OR "trade war" OR sanctions OR escalation OR stimulus)',
               "escalade": -1, "nom": "AUD/USD"},
}
ESCALADE = r"\b(attack|attacks|strike|strikes|missile|missiles|drone|war|invasion|invade|escalat\w*|blockade|seize[ds]?|sanction\w*|embargo|tariff\w*|retaliat\w*|threat\w*|explosion|clash\w*|conflict|nuclear|shut\w* down|cut\w* output|supply cut|disrupt\w*|hack\w*|ban\w*)\b"
APAISEMENT = r"\b(ceasefire|truce|peace|talks|deal|agreement|de-?escalat\w*|eases?|easing|lift\w* sanctions|resum\w*|reopen\w*|output hike|raises? output|approv\w*)\b"


T0 = time.time()
BUDGET = 420  # secondes max (tourne dans son propre workflow toutes les 30 min, pas dans le scan)


def gdelt(q, mode, timespan, n=10):
    """GDELT : un seul essai court (l'API limite à une requête toutes les 5 s et sature souvent)."""
    if time.time() - T0 > BUDGET:
        return None
    url = f"https://api.gdeltproject.org/api/v2/doc/doc?query={quote(q)}&mode={mode}&timespan={timespan}&format=json&maxrecords={n}&sort=datedesc"
    for i in range(2):
        try:
            r = requests.get(url, timeout=30, headers=UA)
            if r.status_code == 200 and r.text.strip().startswith("{"):
                return r.json()
            print(f"[gdelt] {r.status_code} {r.text[:160]!r}", file=sys.stderr)
        except Exception as e:  # noqa
            print(f"[gdelt] {type(e).__name__}", file=sys.stderr)
        time.sleep(8)
    return None


def google_news(q):
    q2 = re.sub(r'[()"]', " ", q).replace(" OR ", " OR ")
    try:
        r = requests.get(f"https://news.google.com/rss/search?q={quote(q2 + ' when:1d')}&hl=en-US&gl=US&ceid=US:en", timeout=20, headers=UA)
        root = ET.fromstring(r.content)
        return [{"titre": (it.findtext("title") or "").strip(), "source": (it.findtext("source") or "").strip(), "date": it.findtext("pubDate") or ""} for it in root.iter("item")][:10]
    except Exception:  # noqa
        return []


def analyse(sym, th):
    vol = gdelt(th["q"], "timelinevolraw", "7d")
    if vol is not None:
        time.sleep(5.2)  # GDELT : une requête toutes les 5 s
    ratio, source = None, "Google News"
    try:
        pts = [(datetime.strptime(p["date"], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc), float(p["value"])) for p in vol["timeline"][0]["data"]]
        if pts:
            fin = pts[-1][0].timestamp()
            rec = [v for t, v in pts if t.timestamp() > fin - 6 * 3600]
            base = [v for t, v in pts if t.timestamp() <= fin - 6 * 3600]
            if rec and base and sum(base) > 0:
                ratio = (sum(rec) / len(rec)) / (sum(base) / len(base))
    except Exception:  # noqa
        pass
    titres = google_news(th["q"])  # titres des dernières 24 h (rapide et fiable)
    if ratio:
        source += " + GDELT (volume)"
    vus, uniq = set(), []
    for t in titres:  # titres en double (même dépêche reprise)
        k = re.sub(r"\W+", "", t["titre"].lower())[:60]
        if k and k not in vus:
            vus.add(k)
            uniq.append(t)
    esc = sum(1 for t in uniq if re.search(ESCALADE, t["titre"], re.I))
    apa = sum(1 for t in uniq if re.search(APAISEMENT, t["titre"], re.I))
    n = max(len(uniq), 1)
    ton = (esc - apa) / n  # > 0 : escalade dominante
    pic = ratio or 1.0
    score = (pic - 1) * 1.5 + max(ton, 0) * 2 if ton >= 0 else (pic - 1) * 1.5
    # le niveau vient du PIC de couverture mondiale (GDELT, 6 h vs 7 j) : les mots de la requête figurent par construction dans les titres,
    # ils ne servent qu'à donner le sens (escalade ou apaisement). Sans mesure de volume, on reste prudent : « normal ».
    niveau = "extrême" if ratio and pic >= 3 and ton >= 0.3 else "élevé" if ratio and pic >= 1.8 else "normal"
    sens = 0
    if niveau != "normal" and abs(ton) >= 0.2:
        sens = th["escalade"] * (1 if ton > 0 else -1)  # +1 : pression haussière sur l'actif
    return {"nom": th["nom"], "niveau": niveau, "pic_couverture": round(pic, 2) if ratio else None, "escalade": esc, "apaisement": apa, "ton": round(ton, 2),
            "sens_probable": sens, "score": round(score, 2), "titres": uniq[:4], "source": source}


def etat(force=False):
    try:
        c = json.load(open(CACHE, encoding="utf-8"))
        if not force and time.time() - c.get("le", 0) / 1000 < TTL:
            return c
    except Exception:  # noqa
        c = None
    out = {"le": int(time.time() * 1000), "actifs": {}}
    for sym, th in THEMES.items():
        try:
            out["actifs"][sym] = analyse(sym, th)
        except Exception as e:  # noqa
            out["actifs"][sym] = {"nom": th["nom"], "niveau": "inconnu", "erreur": type(e).__name__}
    # si tout a échoué, on garde l'ancien état plutôt que rien
    if c and all(v.get("niveau") == "inconnu" for v in out["actifs"].values()):
        return c
    os.makedirs("signals", exist_ok=True)
    json.dump(out, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return out


if __name__ == "__main__":
    e = etat(force="--force" in sys.argv)
    for k, v in e["actifs"].items():
        print(f"{k:7} {v.get('niveau'):8} pic {v.get('pic_couverture')} esc {v.get('escalade')} apa {v.get('apaisement')} sens {v.get('sens_probable')} ({v.get('source')})")
        for t in v.get("titres", [])[:3]:
            print("   -", t["titre"][:140], "·", t["source"])
