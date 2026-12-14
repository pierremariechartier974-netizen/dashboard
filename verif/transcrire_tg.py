"""Transcription des vidéos publiées dans un canal Telegram suivi (formations / points marché Olinvest).
Télécharge les N dernières vidéos (Telethon), transcrit avec Whisper, chiffre avec la clé publique de Claude."""
import asyncio, json, os, sys

async def main(nom, n, deja, jour=None):
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    from faster_whisper import WhisperModel
    W = WhisperModel("small", compute_type="int8")
    out = []
    async with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]) as c:
        for d in await c.get_dialogs(limit=300):
            if not ((d.is_channel or d.is_group) and nom.lower() in (d.name or "").lower()):
                continue
            async for m in c.iter_messages(d, limit=60 if not jour else 400):
                if len(out) >= n:
                    break
                if jour and m.date.strftime("%Y-%m-%d") != jour:
                    if m.date.strftime("%Y-%m-%d") < jour:
                        break
                    continue
                if jour and (m.message or m.photo):
                    img = None
                    if m.photo:
                        import base64
                        img = base64.b64encode(await m.download_media(file=bytes)).decode()
                    out.append({"cle": f"{d.id}:{m.id}:txt", "canal": d.name, "date": m.date.isoformat(), "legende": m.message or "", "texte": "", "image": img})
                doc = getattr(m, "document", None)
                if not doc or not (doc.mime_type or "").startswith(("video", "audio")) or f"{d.id}:{m.id}" in deja:
                    continue
                f = await m.download_media(file=f"/tmp/v{m.id}")
                import subprocess, numpy as np
                pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], capture_output=True).stdout
                audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
                seg, info = W.transcribe(audio, language="fr", vad_filter=True)
                texte = " ".join(s.text.strip() for s in seg)
                out.append({"cle": f"{d.id}:{m.id}", "canal": d.name, "date": m.date.isoformat(), "legende": m.message or "", "duree_s": round(info.duration), "texte": texte})
                print(f"[transcription] {m.date:%d/%m} {round(info.duration/60)} min -> {len(texte)} caractères", file=sys.stderr)
                os.remove(f)
            if not jour:
                break
    return out

if __name__ == "__main__":
    deja = set(json.load(open("signals/videos_lues.json"))) if os.path.exists("signals/videos_lues.json") else set()
    if len(sys.argv) > 3 and sys.argv[3] == "toutes":
        deja = set()
    jour = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else None
    res = asyncio.run(main(sys.argv[1], int(sys.argv[2]), deja, jour))
    json.dump(sorted(deja | {r["cle"] for r in res if not r["cle"].endswith(":txt")}), open("signals/videos_lues.json", "w"))
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    data = json.dumps(res, ensure_ascii=False).encode()
    pub = serialization.load_pem_public_key(open("verif/cle_claude.pub", "rb").read())
    k = AESGCM.generate_key(bit_length=256); iv = os.urandom(12)
    ck = pub.encrypt(k, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    open("/tmp/canal.enc", "wb").write(len(ck).to_bytes(2, "big") + ck + iv + AESGCM(k).encrypt(iv, data, None))
