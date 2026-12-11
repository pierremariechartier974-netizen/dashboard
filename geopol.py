"""Veille géopolitique par actif (source gratuite, sans clé) : titres Google News des dernières 24 h. Mise en cache 30 min dans signals/geopol.json.

Pour chaque actif : niveau normal / élevé / extrême selon le pic de couverture médiatique des 6 dernières heures
par rapport à la normale de l'actif, et le vocabulaire d'escalade ou d'apaisement des titres récents.
Sens probable de l'impact : escalade → pétrole et or en hausse, DAX et AUD en baisse ; apaisement → l'inverse.
"""
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import quote

import requests

CACHE = os.path.join("signals", "geopol.json")
TTL = 30 * 60
UA = {"user-agent": "Mozilla/5.0 (scanner SDO)"}

THEMES = {
    "USOIL": {"q": '(oil OR crude OR OPEC OR Brent) (attack OR strike OR sanctions OR embargo OR Hormuz OR "Red Sea" OR "supply cut" OR "output cut" OR blockade OR ceasefire)',
              "escalade": +1, "nom": "Pétrole"},
    "XAUUSD": {"q": '(gold OR "safe haven" OR geopolitical) (war OR invasion OR missile OR nuclear OR sanctions OR escalation OR ceasefire OR tariffs)',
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


def google_news(q):
    q2 = q
    try:
        r = requests.get(f"https://news.google.com/rss/search?q={quote(q2 + ' when:1d')}&hl=en-US&gl=US&ceid=US:en", timeout=20, headers=UA)
        root = ET.fromstring(r.content)
        return [{"titre": (it.findtext("title") or "").strip(), "source": (it.findtext("source") or "").strip(), "date": it.findtext("pubDate") or ""} for it in root.iter("item")][:100]
    except Exception:  # noqa
        return []


def analyse(sym, th, histo):
    """Pic de couverture = titres des 6 dernières heures rapportés à la normale de l'actif.
    Normale : moyenne des mesures des 7 derniers jours (gardées dans signals/geopol.json) ; tant qu'il n'y en a pas assez,
    on compare au rythme des 24 dernières heures. (GDELT a été abandonné : il refuse les requêtes venant de GitHub.)"""
    titres = google_news(th["q"])
    now = time.time()
    for t in titres:
        try:
            t["ts"] = parsedate_to_datetime(t["date"]).timestamp()
        except Exception:  # noqa
            t["ts"] = None
    vus, uniq = set(), []
    for t in titres:  # même dépêche reprise par plusieurs sites
        k = re.sub(r"\W+", "", re.sub(r" - [^-]+$", "", t["titre"]).lower())[:60]
        if k and k not in vus:
            vus.add(k)
            uniq.append(t)
    c6 = sum(1 for t in uniq if t["ts"] and now - t["ts"] <= 6 * 3600)
    c24 = sum(1 for t in uniq if t["ts"] and now - t["ts"] <= 24 * 3600)
    passe = [x["c6"] for x in histo if now - x["t"] / 1000 > 6 * 3600]
    if len(passe) >= 24:
        base, ref = max(sum(passe) / len(passe), 1.0), "7 j"
    else:
        base, ref = max((c24 - c6) / 3, 1.0), "24 h"
    pic = c6 / base
    recents = [t for t in uniq if t["ts"] and now - t["ts"] <= 12 * 3600] or uniq
    esc = sum(1 for t in recents if re.search(ESCALADE, t["titre"], re.I))
    apa = sum(1 for t in recents if re.search(APAISEMENT, t["titre"], re.I))
    ton = (esc - apa) / max(len(recents), 1)
    niveau = "extrême" if pic >= 3 and c6 >= 8 and ton >= 0.3 else "élevé" if pic >= 1.8 and c6 >= 5 else "normal"
    sens = th["escalade"] * (1 if ton > 0 else -1) if niveau != "normal" and abs(ton) >= 0.2 else 0  # +1 : pression haussière sur l'actif
    recents.sort(key=lambda t: t["ts"] or 0, reverse=True)
    return {"nom": th["nom"], "niveau": niveau, "pic_couverture": round(pic, 2), "reference": ref, "titres_6h": c6, "titres_24h": c24,
            "escalade": esc, "apaisement": apa, "ton": round(ton, 2), "sens_probable": sens,
            "titres": [{k: t[k] for k in ("titre", "source", "date")} for t in recents[:4]], "source": "Google News"}


def etat(force=False):
    try:
        c = json.load(open(CACHE, encoding="utf-8"))
        if not force and time.time() - c.get("le", 0) / 1000 < TTL:
            return c
    except Exception:  # noqa
        c = None
    out = {"le": int(time.time() * 1000), "actifs": {}, "historique": {}}
    H = (c or {}).get("historique", {})
    for sym, th in THEMES.items():
        histo = [x for x in H.get(sym, []) if out["le"] - x["t"] < 7 * 864e5]
        try:
            out["actifs"][sym] = analyse(sym, th, histo)
            histo.append({"t": out["le"], "c6": out["actifs"][sym]["titres_6h"]})
        except Exception as e:  # noqa
            out["actifs"][sym] = {"nom": th["nom"], "niveau": "inconnu", "erreur": type(e).__name__}
        out["historique"][sym] = histo[-400:]
    # si tout a échoué, on garde l'ancien état plutôt que rien
    if c and all(v.get("niveau") == "inconnu" for v in out["actifs"].values()):
        return c
    os.makedirs("signals", exist_ok=True)
    json.dump(out, open(CACHE, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return out


if __name__ == "__main__":
    e = etat(force="--force" in sys.argv)
    for k, v in e["actifs"].items():
        print(f"{k:7} {v.get('niveau'):8} pic {v.get('pic_couverture')} ({v.get('reference')}) 6h {v.get('titres_6h')} 24h {v.get('titres_24h')} esc {v.get('escalade')} apa {v.get('apaisement')} sens {v.get('sens_probable')}")
        for t in v.get("titres", [])[:3]:
            print("   -", t["titre"][:140], "·", t["source"])
