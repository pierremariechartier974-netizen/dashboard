"""Archivage privé et complet des vidéos pédagogiques des canaux / groupes Telegram de Pierre (demande du 20/12), pour que Claude en tire les stratégies.
Lecture seule avec le compte Telegram de Pierre (Telethon). Rien en clair dans le dépôt public ni dans les journaux : tout est chiffré avec la clé publique
de Claude (verif/cle_claude.pub) ; les journaux n'affichent que des compteurs, jamais un nom de canal ni un contenu.
  python verif/archive_videos.py inventaire            → liste chiffrée de tous les canaux / groupes (nom, nb de vidéos, durée totale, nb de messages texte)
  python verif/archive_videos.py transcrire "<filtres>" → toutes les vidéos / audios des canaux dont le nom contient l'un des filtres (séparés par « | »),
       des plus anciennes aux plus récentes, jusqu'au budget de temps (BUDGET_MIN) : transcription Whisper + images du graphique toutes les 3 min
       + texte des messages pédagogiques ; reprise là où on s'est arrêté (signals/videos_archive.json = identifiants déjà traités, sans contenu).
Sortie : /tmp/lot.enc (format : longueur de clé sur 2 octets + clé AES chiffrée RSA-OAEP + IV + AES-GCM, contenu gzip)."""
import asyncio, base64, gzip, json, os, subprocess, sys, time

ETAT_F = "signals/videos_archive_" + os.environ.get("CHAINE", "x") + ".json"  # une chaîne = un état (identifiants seulement)
DEBUT = time.time()
BUDGET = float(os.environ.get("BUDGET_MIN", "300")) * 60


def chiffrer(obj, out="/tmp/lot.enc"):
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    data = gzip.compress(json.dumps(obj, ensure_ascii=False).encode())
    pub = serialization.load_pem_public_key(open("verif/cle_claude.pub", "rb").read())
    k = AESGCM.generate_key(bit_length=256); iv = os.urandom(12)
    ck = pub.encrypt(k, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    open(out, "wb").write(len(ck).to_bytes(2, "big") + ck + iv + AESGCM(k).encrypt(iv, data, None))


def est_media(m):
    d = getattr(m, "document", None)
    return bool(d and (d.mime_type or "").startswith(("video", "audio")))


def duree(m):
    for a in getattr(m.document, "attributes", []) or []:
        if hasattr(a, "duration") and a.duration:
            return float(a.duration)
    return 0.0


async def client():
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    c = TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"])
    await c.connect()
    return c


async def inventaire():
    from telethon.tl.types import InputMessagesFilterVideo, InputMessagesFilterRoundVideo, InputMessagesFilterMusic, InputMessagesFilterVoice, InputMessagesFilterDocument
    c = await client(); res = []
    for d in await c.get_dialogs(limit=None):
        if not (d.is_channel or d.is_group):
            continue
        try:
            n = {}
            for k, F in (("videos", InputMessagesFilterVideo), ("videos_rondes", InputMessagesFilterRoundVideo), ("audios", InputMessagesFilterMusic), ("vocaux", InputMessagesFilterVoice), ("documents", InputMessagesFilterDocument)):
                n[k] = (await c.get_messages(d, limit=0, filter=F)).total
            dur = 0.0
            async for m in c.iter_messages(d, limit=None, filter=InputMessagesFilterVideo):
                dur += duree(m) if getattr(m, "document", None) else 0
            res.append({"nom": d.name, "id": d.id, **n, "heures_video": round(dur / 3600, 1), "messages": (await c.get_messages(d, limit=0)).total, "forum": bool(getattr(d.entity, "forum", False))})
        except Exception as e:  # noqa
            res.append({"nom": d.name, "id": d.id, "erreur": type(e).__name__})
    await c.disconnect()
    chiffrer({"inventaire": res})
    print(f"[inventaire] {len(res)} canaux / groupes, {sum(r.get('videos', 0) for r in res)} vidéos au total", file=sys.stderr)


def images(f, dur):
    """une image du graphique toutes les 3 min (max 25), 640 px, JPEG"""
    out = []
    pas = max(60, dur / 25) if dur else 180
    t = 20.0
    while (not dur or t < dur) and len(out) < 25:
        p = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", f, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "7", "-f", "image2", "-"], capture_output=True)
        if not p.stdout:
            break
        out.append({"t": int(t), "jpg": base64.b64encode(p.stdout).decode()})
        t += pas
    return out


async def transcrire(filtres):
    import numpy as np
    from faster_whisper import WhisperModel
    W = WhisperModel(os.environ.get("MODELE", "small"), compute_type="int8", cpu_threads=os.cpu_count() or 4)
    etat = json.load(open(ETAT_F)) if os.path.exists(ETAT_F) else {"faits": []}
    faits = set(etat["faits"]); lot = []; c = await client(); reste = 0; fini = True
    F = [x.strip().lower() for x in filtres.split("|") if x.strip()]
    D = [d for d in await c.get_dialogs(limit=None) if d.is_channel or d.is_group]
    ordre = []
    for x in F:  # dans l'ordre des filtres : les cours d'abord
        ordre += [d for d in D if x in (d.name or "").lower() and d not in ordre]
    for d in ordre:
        async for m in c.iter_messages(d, limit=None, reverse=True):  # des plus anciennes aux plus récentes (l'ordre pédagogique)
            cle = f"{d.id}:{m.id}"
            if cle in faits:
                continue
            if not est_media(m):
                if m.message and (len(m.message) > 200 or "youtu" in m.message):  # cours écrits, explications, liens YouTube (vidéos du samedi)
                    lot.append({"cle": cle, "canal": d.name, "date": m.date.isoformat(), "type": "texte", "texte": m.message}); faits.add(cle)
                continue
            if time.time() - DEBUT > BUDGET:
                reste += 1; fini = False; continue
            f = None
            try:
                f = await m.download_media(file=f"/tmp/v{m.id}")
                dur = duree(m)
                pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], capture_output=True).stdout
                audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
                seg, info = W.transcribe(audio, language="fr", vad_filter=True, beam_size=1)
                segs = [{"t": round(s.start), "x": s.text.strip()} for s in seg]
                img = images(f, info.duration) if (m.document.mime_type or "").startswith("video") else []
                lot.append({"cle": cle, "canal": d.name, "date": m.date.isoformat(), "type": "video", "legende": m.message or "", "duree_s": round(info.duration), "segments": segs, "images": img})
                faits.add(cle)
                print(f"[archive] vidéo {len([x for x in lot if x['type'] == 'video'])} : {round(info.duration / 60)} min, {len(segs)} segments, {len(img)} images", file=sys.stderr)
            except Exception as e:  # noqa
                print(f"[archive] vidéo ignorée ({type(e).__name__})", file=sys.stderr)
            finally:
                if f and os.path.exists(f):
                    os.remove(f)
    await c.disconnect()
    json.dump({"faits": sorted(faits), "fini": fini, "reste": reste, "maj": int(time.time())}, open(ETAT_F, "w"))
    chiffrer({"lot": lot})
    print(f"[archive] lot : {len([x for x in lot if x['type'] == 'video'])} vidéos, {len([x for x in lot if x['type'] == 'texte'])} textes ; restant {reste} ; fini={fini}", file=sys.stderr)
    open("/tmp/fini", "w").write("1" if fini else "0")


if __name__ == "__main__":
    if sys.argv[1] == "inventaire":
        asyncio.run(inventaire())
    else:
        asyncio.run(transcrire(sys.argv[2]))
