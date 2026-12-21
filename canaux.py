"""Lecture des canaux Telegram auxquels Pierre est abonné (Olinvest privé, Kasper Trading Academy, Quantis),
avec SON compte Telegram (API MTProto, bibliothèque Telethon), en lecture seule.

Le dépôt est PUBLIC : rien du contenu des canaux ne doit apparaître en clair, ni dans le dépôt, ni dans les journaux GitHub.
  - mémoire chiffrée : signals/canaux.enc (clé dérivée du secret TG_API_HASH) ;
  - copie en clair uniquement dans /tmp (le temps du job), lue par le scan pour les confluences ;
  - les journaux n'affichent que des compteurs.
Secrets : TG_API_ID, TG_API_HASH, TG_SESSION (créé par le workflow « Connexion Telegram »).
Usage : python canaux.py          → lit les nouveaux messages
        python canaux.py connexion → connexion guidée (code reçu sur Telegram, renvoyé au bot avec des tirets)
"""
import asyncio
import base64
import hashlib
import json
import os
import re
import sys
import time

import requests

ENC = os.path.join("signals", "canaux.enc")
CLAIR = "/tmp/canaux.json"
CONF = os.path.join("signals", "canaux_conf.json")
GARDE = 7 * 86400

ACTIFS = [  # symbole du bot, motifs reconnus dans les messages
    ("XAUUSD", r"\b(XAU\s*/?\s*USD|GOLD|OR)\b"),
    ("EURUSD", r"\bEUR\s*/?\s*USD\b"),
    ("GER40", r"\b(GER\s*40|DE\s*40|DAX(\s*40)?|GER30|DAXEUR)\b"),
    ("BTCUSD", r"\b(BTC(\s*/?\s*USDT?)?|BITCOIN)\b"),
    ("USOIL", r"\b(US\s*OIL|WTI(USD)?|XTI\s*USD|CRUDE|P[ÉE]TROLE)\b"),
    ("AUDUSD", r"\bAUD\s*/?\s*USD\b"),
    ("US100", r"\b(NAS\s*100|NASDAQ|US\s*100|USTEC|NDX)\b"),
    ("US30", r"\b(US\s*30|DOW|DJ30|WS30)\b"),
    ("US500", r"\b(US\s*500|SPX(500)?|S\s*&\s*P\s*500)\b"),
    ("GBPUSD", r"\bGBP\s*/?\s*USD\b"),
    ("USDJPY", r"\bUSD\s*/?\s*JPY\b"),
    ("XAGUSD", r"\b(XAG\s*/?\s*USD|SILVER|ARGENT)\b"),
]
ACHAT = r"\b(BUY|ACHAT|ACHETER|LONG|ACHÈTE|ACHETE|BULLISH|HAUSSIER)\b"
VENTE = r"\b(SELL|VENTE|VENDRE|SHORT|VENDS|BEARISH|BAISSIER)\b"
NUM = r"(\d{1,6}(?:[.,]\d{1,5})?)"


def cle():
    h = hashlib.sha256((os.environ.get("TG_API_HASH", "") + "|canaux-sdo").encode()).digest()
    return base64.urlsafe_b64encode(h)


def charger():
    from cryptography.fernet import Fernet
    try:
        return json.loads(Fernet(cle()).decrypt(open(ENC, "rb").read()))
    except Exception:  # noqa
        return {"vus": {}, "messages": []}


def sauver(etat):
    from cryptography.fernet import Fernet
    os.makedirs("signals", exist_ok=True)
    open(ENC, "wb").write(Fernet(cle()).encrypt(json.dumps(etat, ensure_ascii=False).encode()))
    json.dump(etat["messages"], open(CLAIR, "w"), ensure_ascii=False)


def niveau(txt, mots):
    m = re.search(r"(?:%s)\s*[:=@\-]?\s*%s" % (mots, NUM), txt, re.I)
    return float(m.group(m.lastindex).replace(",", ".")) if m else None


def analyser(txt, actif_defaut=None):
    """Signal (actif + sens + stop) ou analyse (actif + biais), sinon None.
    actif_defaut : dernier actif cité par le même canal (format Quantis : « Tp 46200 / SL 47200 » sans nom d'actif)."""
    txt = re.sub(r"(\d)[\s\u202f\u00a0](?=\d{3}\b)", r"\1", txt)  # 25 800 → 25800
    T = txt.upper()
    actif = next((s for s, p in ACTIFS if re.search(p, T)), None)
    herite = False
    if not actif and actif_defaut and re.search(r"\bTP\b", T) and re.search(r"\bSL\b|STOP", T):
        actif, herite = actif_defaut, True
    if not actif:
        return None
    a, v = len(re.findall(ACHAT, T, re.I)), len(re.findall(VENTE, T, re.I))
    # formats Olinvest / Kasper : pastille 🔴 / 🟢 et « Zone Supply » / « Zone Demand »
    a += 2 * len(re.findall(r"🟢|ZONE\s*(DE\s*)?DEMAN?DE?\b|\bDEMAND\b", T)); v += 2 * len(re.findall(r"🔴|ZONE\s*(DE\s*)?SUPPLY\b|\bSUPPLY\b|\bOFFRE\b", T))
    sens = "ACHAT" if a > v else "VENTE" if v > a else None
    sl = niveau(re.sub(r"(SL|STOP)[^\n]*PIPS?", "", txt, flags=re.I), r"SL|STOP\s*LOSS|STOP")
    pips = re.search(r"(?:SL|STOP)[^\n]*?(\d+(?:[.,]\d+)?)\s*(?:[-–à]\s*(\d+(?:[.,]\d+)?))?\s*PIPS?", txt, re.I)
    sl_pips = (float(pips.group(1).replace(",", ".")) + float((pips.group(2) or pips.group(1)).replace(",", "."))) / 2 if pips else None
    entree = niveau(txt, r"ENTR[ÉE]E|ENTRY|ENTER|@|PRICE|PRIX|BUY\s*LIMIT|SELL\s*LIMIT|BUY|SELL|ACHAT|VENTE")
    # TP en prix uniquement (« TP2 : 3RR - 5RR » est un ratio, pas un prix)
    tps = [float(m.group(1).replace(",", ".")) for m in re.finditer(r"TP\s*(?:\d\b)?\s*[:=@\-]?\s*%s(?!\s*(?:RR|R\b|:))" % NUM, txt, re.I) if float(m.group(1).replace(",", ".")) > 50 or actif in ("EURUSD", "AUDUSD", "GBPUSD")]
    zone = re.search(r"%s\s*[-–/à]\s*%s" % (NUM, NUM), txt)
    zone = re.search(r"%s\s*[-–/à]\s*%s" % (NUM, NUM), txt)
    prevision = bool(re.search(r"PR[ÉE]VISION|SETUP|SIGNAL|ENTR[ÉE]E", T))
    if not sens and sl and tps:  # sens déduit : objectif sous le stop = vente
        sens = "VENTE" if tps[0] < sl else "ACHAT"
    return {"actif": actif, "actif_herite": herite, "sens": sens, "type": "signal" if sens and (sl or sl_pips or (prevision and zone)) else "analyse",
            "entree": entree, "stop": sl, "stop_pips": sl_pips, "tps": tps[:5],
            "zone": sorted([float(zone.group(1).replace(",", ".")), float(zone.group(2).replace(",", "."))]) if zone else None}


def tg_bot(texte):
    tok, chat = os.environ.get("TELEGRAM_TOKEN"), os.environ.get("TELEGRAM_CHAT_ID")
    if not chat and os.path.exists(os.path.join("signals", "telegram_chat.txt")):
        chat = open(os.path.join("signals", "telegram_chat.txt")).read().strip()
    if tok and chat:
        requests.post(f"https://api.telegram.org/bot{tok}/sendMessage", json={"chat_id": chat, "text": texte}, timeout=20)
    return tok, chat


def dernier_actif(messages, canal, t):
    """Dernier actif nommé par ce canal dans les 12 h précédentes."""
    for x in sorted(messages, key=lambda y: -y["t"]):
        if x.get("canal") == canal and x["t"] < t and t - x["t"] < 12 * 3600e3 and x.get("actif") and not x.get("actif_herite"):
            return x["actif"]
    return None


async def lire():
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    conf = json.load(open(CONF, encoding="utf-8")) if os.path.exists(CONF) else {"canaux": ["olinvest", "kasper", "quantis"]}
    etat = charger()
    async with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]) as c:
        dialogues = [d for d in await c.get_dialogs(limit=300) if (d.is_channel or d.is_group)]
        cibles = [d for d in dialogues if any(n.lower() in (d.name or "").lower() for n in conf["canaux"])]
        nouveaux = 0
        for d in cibles:
            dernier = etat["vus"].get(str(d.id), 0)
            async for m in c.iter_messages(d, limit=40, min_id=dernier):
                if not m.message or time.time() - m.date.timestamp() > 2 * 86400:
                    continue
                p = analyser(m.message, dernier_actif(etat["messages"], d.name, m.date.timestamp() * 1000))
                etat["messages"].append({"canal": d.name, "id": m.id, "t": int(m.date.timestamp() * 1000),
                                         "texte": m.message[:1500], **(p or {"type": "autre"})})
                etat["vus"][str(d.id)] = max(etat["vus"].get(str(d.id), 0), m.id)
                nouveaux += 1
        etat["canaux_trouves"] = [d.name for d in cibles]
    etat["messages"] = [x for x in etat["messages"] if time.time() * 1000 - x["t"] < GARDE * 1000][-600:]
    etat["messages"].sort(key=lambda x: x["t"])
    for x in etat["messages"]:  # nouvelle lecture appliquée aussi aux messages déjà enregistrés
        p = analyser(x.get("texte") or "", dernier_actif(etat["messages"], x["canal"], x["t"]))
        for k in ("actif", "actif_herite", "sens", "type", "entree", "stop", "stop_stop", "stop_pips", "tps", "zone"):
            x.pop(k, None)
        x.update(p or {"type": "autre"})
    # canaux qui cotent sur des futures (Quantis : or en MGC) : prix du future au moment de la lecture, pour convertir leurs niveaux en prix CFD
    fut = {}
    for canal, M in (conf.get("contrats") or {}).items():
        for actif, tk in M.items():
            if tk not in fut:
                try:
                    import yfinance as yf
                    fut[tk] = float(yf.Ticker(tk).fast_info["last_price"])
                except Exception as e:
                    print(f"[canaux] prix {tk} indisponible : {type(e).__name__}", file=sys.stderr)
                    fut[tk] = None
            for x in etat["messages"]:
                if canal in (x.get("canal") or "").lower() and x.get("actif") == actif and fut.get(tk):
                    x["fut_ref"], x["contrat"] = fut[tk], tk
    etat["le"] = int(time.time() * 1000)
    sauver(etat)
    print(f"[canaux] {len(cibles)} canal(aux) lus, {nouveaux} nouveau(x) message(s)", file=sys.stderr)


async def connexion():
    """Connexion guidée : Telegram envoie un code ; Pierre le renvoie AU BOT avec des tirets (1-2-3-4-5),
    sinon Telegram annule un code partagé dans une conversation. La session est envoyée au bot, jamais dans les journaux."""
    from telethon import TelegramClient
    from telethon.errors import SessionPasswordNeededError
    from telethon.sessions import StringSession
    tok, chat = tg_bot("🔐 Connexion de ton compte Telegram au bot (lecture seule des canaux de signaux)…")
    c = TelegramClient(StringSession(), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"])
    await c.connect()
    tel = os.environ["TG_PHONE"]
    envoi = await c.send_code_request(tel)
    debut = int(time.time())
    VOIE = {"SentCodeTypeApp": "dans l'application Telegram (conversation officielle « Telegram », coche bleue, sur un appareil déjà connecté)",
            "SentCodeTypeSms": "par SMS", "SentCodeTypeCall": "par appel vocal", "SentCodeTypeFlashCall": "par un appel manqué (le code = les derniers chiffres du numéro)",
            "SentCodeTypeMissedCall": "par un appel manqué (le code = les derniers chiffres du numéro)", "SentCodeTypeEmailCode": "par e-mail (l'adresse de connexion de ton compte Telegram)",
            "SentCodeTypeFragmentSms": "par SMS via Fragment", "SentCodeTypeFirebaseSms": "par SMS", "SentCodeTypeSetUpEmailRequired": "— Telegram exige d'abord d'ajouter un e-mail de connexion (Réglages → Confidentialité et sécurité → E-mail de connexion)"}
    voie = lambda t: VOIE.get(type(t).__name__, type(t).__name__)
    print(f"[connexion] code envoyé : {type(envoi.type).__name__}, suivant : {type(envoi.next_type).__name__ if envoi.next_type else '-'}", file=sys.stderr)
    tg_bot(f"📩 Telegram dit avoir envoyé le code {voie(envoi.type)}.\nRéponds ICI avec le code séparé par des tirets, par exemple : 1-2-3-4-5\n"
           "(sans les tirets, Telegram l'annulerait). Tu as 10 minutes ; s'il n'arrive pas, je demande un renvoi par une autre voie dans 2 minutes.")
    code, off, renvoye = None, None, False
    while time.time() - debut < 600 and not code:
        if not renvoye and time.time() - debut > 120 and envoi.next_type:
            try:
                from telethon.tl.functions.auth import ResendCodeRequest
                envoi = await c(ResendCodeRequest(tel, envoi.phone_code_hash))
                print(f"[connexion] renvoi : {type(envoi.type).__name__}", file=sys.stderr)
                tg_bot(f"🔁 Nouveau code demandé, envoyé {voie(envoi.type)}. Le précédent n'est plus valable.")
            except Exception as e:  # noqa
                print(f"[connexion] renvoi impossible : {type(e).__name__}", file=sys.stderr)
            renvoye = True
        u = requests.get(f"https://api.telegram.org/bot{tok}/getUpdates", params={"timeout": 30, **({"offset": off} if off else {})}, timeout=40).json()
        for x in u.get("result", []):
            off = x["update_id"] + 1
            m = x.get("message") or {}
            if str((m.get("chat") or {}).get("id")) == str(chat) and m.get("date", 0) >= debut:
                chiffres = re.sub(r"\D", "", m.get("text", ""))
                if 5 <= len(chiffres) <= 6:
                    code = chiffres
    if not code:
        tg_bot("⌛ Pas de code reçu en 10 minutes : relance le workflow « Connexion Telegram ».")
        return
    try:
        await c.sign_in(tel, code, phone_code_hash=envoi.phone_code_hash)
    except SessionPasswordNeededError:
        pass
    except Exception as e:  # noqa
        tg_bot(f"❌ Code refusé par Telegram ({type(e).__name__}). Relance le workflow et envoie le code le plus récent.")
        return
    if not await c.is_user_authorized():
        if not os.environ.get("TG_2FA"):
            tg_bot("🔑 Ton compte a un mot de passe (validation en deux étapes). Ajoute-le dans le secret GitHub TG_2FA puis relance le workflow.")
            return
        try:
            await c.sign_in(password=os.environ["TG_2FA"])
        except Exception as e:  # noqa
            tg_bot(f"❌ Mot de passe de validation en deux étapes refusé ({type(e).__name__}) : vérifie le secret TG_2FA.")
            return
    await finir_connexion(c)


async def connexion_qr():
    """Connexion par QR code (quand Telegram ne délivre pas le code) : le bot t'envoie un QR à scanner avec ton téléphone
    (Telegram → Paramètres → Appareils → Connecter un appareil), affiché sur un AUTRE écran (ordinateur, tablette).
    Le QR change toutes les ~25 s : le bot renvoie le nouveau à chaque fois."""
    import io
    import qrcode
    from telethon import TelegramClient
    from telethon.errors import SessionPasswordNeededError
    from telethon.sessions import StringSession
    tok, chat = tg_bot("🔐 Connexion par QR code : ouvre CETTE conversation sur un autre écran (ordinateur ou tablette : web.telegram.org), "
                       "puis sur ton téléphone : Telegram → Paramètres → Appareils → Connecter un appareil, et scanne le QR. Tu as 5 minutes.")
    c = TelegramClient(StringSession(), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"])
    await c.connect()
    qr = await c.qr_login()
    debut, ok, dernier_msg = time.time(), False, None
    while time.time() - debut < 300 and not ok:
        img = qrcode.make(qr.url)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        if dernier_msg:
            requests.post(f"https://api.telegram.org/bot{tok}/deleteMessage", json={"chat_id": chat, "message_id": dernier_msg}, timeout=20)
        r = requests.post(f"https://api.telegram.org/bot{tok}/sendPhoto", data={"chat_id": chat, "caption": "QR de connexion (valable ~25 s, renouvelé automatiquement)"},
                          files={"photo": ("qr.png", buf.getvalue())}, timeout=30).json()
        dernier_msg = (r.get("result") or {}).get("message_id")
        try:
            await qr.wait(timeout=25)
            ok = True
        except asyncio.TimeoutError:
            await qr.recreate()
        except SessionPasswordNeededError:
            if not os.environ.get("TG_2FA"):
                tg_bot("🔑 Ajoute ton mot de passe de validation en deux étapes dans le secret TG_2FA puis relance.")
                return
            await c.sign_in(password=os.environ["TG_2FA"])
            ok = True
    if dernier_msg:
        requests.post(f"https://api.telegram.org/bot{tok}/deleteMessage", json={"chat_id": chat, "message_id": dernier_msg}, timeout=20)
    if not ok:
        tg_bot("⌛ QR non scanné en 5 minutes : relance le workflow (mode qr).")
        return
    await finir_connexion(c)


async def finir_connexion(c):
    s = c.session.save()
    noms = [d.name for d in await c.get_dialogs(limit=300) if (d.is_channel or d.is_group)]
    conf = json.load(open(CONF, encoding="utf-8")) if os.path.exists(CONF) else {"canaux": ["olinvest", "kasper", "quantis"]}
    trouves = [n for n in noms if any(k.lower() in (n or "").lower() for k in conf["canaux"])]
    await c.disconnect()
    tg_bot("✅ Connecté. Canaux reconnus : " + (", ".join(trouves) or "aucun (dis à Claude leurs noms exacts)"))
    nom = os.environ.get("SESSION_NOM") or "TG_SESSION"
    if os.environ.get("GH_PAT"):  # 21/12 : enregistrement direct du secret, la session ne passe jamais par le chat
        import subprocess
        r = subprocess.run(["gh", "secret", "set", nom, "--repo", os.environ.get("GITHUB_REPOSITORY", "")], input=s, text=True,
                           capture_output=True, env={**os.environ, "GH_TOKEN": os.environ["GH_PAT"]})
        if r.returncode == 0:
            tg_bot(f"🔒 Secret {nom} mis à jour automatiquement. Rien à copier.")
            return
        print("[connexion] enregistrement auto impossible", file=sys.stderr)
    tg_bot(f"Copie le texte ci-dessous dans le secret GitHub {nom}, puis SUPPRIME ce message (il donne accès à ton compte Telegram) :")
    tg_bot(s)


if __name__ == "__main__":
    if not all(os.environ.get(k) for k in ("TG_API_ID", "TG_API_HASH")):
        print("[canaux] TG_API_ID / TG_API_HASH absents : rien à faire", file=sys.stderr)
        sys.exit(0)
    if len(sys.argv) > 1 and sys.argv[1] == "connexion":
        asyncio.run(connexion())
    elif len(sys.argv) > 1 and sys.argv[1] == "qr":
        asyncio.run(connexion_qr())
    elif os.environ.get("TG_SESSION"):
        try:
            asyncio.run(lire())
        except Exception as e:  # noqa
            print(f"[canaux] lecture impossible : {type(e).__name__}", file=sys.stderr)  # jamais le contenu
            # 21/12 : session Telegram invalidée → une alerte (une fois par jour) au lieu d'un silence
            if "AuthKey" in type(e).__name__ or "Unauthorized" in type(e).__name__ or "SessionRevoked" in type(e).__name__:
                f = os.path.join("signals", "canaux_alerte_session.txt")
                dernier = float(open(f).read()) if os.path.exists(f) else 0
                if time.time() - dernier > 86400:
                    tg_bot("🚨 La lecture des canaux Telegram est coupée : la session a été invalidée par Telegram (" + type(e).__name__ + "). "
                           "Alpha Markets, Test Olinvest et les confluences des canaux ne voient plus rien. Relance « Connexion Telegram » (QR) sur GitHub et mets à jour le secret TG_SESSION.")
                    open(f, "w").write(str(time.time()))
