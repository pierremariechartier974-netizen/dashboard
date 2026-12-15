"""Lecture PRIVÉE des derniers messages d'un canal suivi, pour que Claude cale la lecture automatique sur leur format.
Le dépôt et les journaux sont publics : le résultat est chiffré avec la clé publique de Claude (verif/cle_claude.pub,
chiffrement hybride RSA-OAEP + AES-GCM) et déposé en artefact ; rien n'apparaît en clair dans les journaux."""
import asyncio, json, os, sys
sys.path.insert(0, os.getcwd())
import canaux as C
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


async def main(nom, n):
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    out = []
    async with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]) as c:
        for d in await c.get_dialogs(limit=300):
            bot = nom.startswith("bot:")  # conversation privée avec le bot de Pierre (ses propres messages d'alerte)
            cle = nom[4:] if bot else nom
            ok = (d.is_user and getattr(d.entity, "bot", False)) if bot else (d.is_channel or d.is_group)
            if ok and cle.lower() in (d.name or "").lower():
                async for m in c.iter_messages(d, limit=n):
                    img = None
                    if m.photo and os.environ.get("PHOTOS") == "1":
                        import base64
                        img = base64.b64encode(await m.download_media(file=bytes)).decode()
                    out.append({"canal": d.name, "id": m.id, "date": m.date.isoformat(), "texte": m.message or "", "media": type(m.media).__name__ if m.media else None,
                                "lecture_bot": C.analyser(m.message) if m.message else None, "image": img})
    return out


if __name__ == "__main__":
    data = json.dumps(asyncio.run(main(sys.argv[1], int(sys.argv[2]))), ensure_ascii=False).encode()
    pub = serialization.load_pem_public_key(open("verif/cle_claude.pub", "rb").read())
    k = AESGCM.generate_key(bit_length=256); iv = os.urandom(12)
    ck = pub.encrypt(k, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    open("/tmp/canal.enc", "wb").write(len(ck).to_bytes(2, "big") + ck + iv + AESGCM(k).encrypt(iv, data, None))
    print(f"[lecture] {len(json.loads(data))} message(s) chiffré(s)", file=sys.stderr)
