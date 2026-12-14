"""Transcription d'une vidéo YouTube (formations Olinvest) pour que Claude en tire des règles.
Sous-titres YouTube si disponibles, sinon audio + Whisper. Résultat chiffré avec la clé publique de Claude."""
import json, os, subprocess, sys

vid = sys.argv[1]
out = {"video": vid, "source": None, "texte": ""}
try:
    from youtube_transcript_api import YouTubeTranscriptApi
    t = YouTubeTranscriptApi().fetch(vid, languages=["fr", "en"])
    out["texte"] = " ".join(s.text for s in t); out["source"] = "sous-titres"
except Exception as e:
    print("sous-titres indisponibles :", type(e).__name__, file=sys.stderr)
try:
    info = json.loads(subprocess.run(["yt-dlp", "-j", "--skip-download", f"https://youtu.be/{vid}"], capture_output=True, text=True, timeout=120).stdout or "{}")
    out.update(titre=info.get("title"), chaine=info.get("channel"), date=info.get("upload_date"), duree=info.get("duration"),
               description=info.get("description"), chapitres=[c.get("title") for c in info.get("chapters") or []])
except Exception as e:
    print("métadonnées :", type(e).__name__, file=sys.stderr)
if not out["texte"]:
    subprocess.run(["yt-dlp", "-q", "-x", "--audio-format", "mp3", "-o", "/tmp/a.%(ext)s", f"https://youtu.be/{vid}"], timeout=900)
    if os.path.exists("/tmp/a.mp3"):
        from faster_whisper import WhisperModel
        seg, _ = WhisperModel("small", compute_type="int8").transcribe("/tmp/a.mp3", language="fr")
        out["texte"] = " ".join(s.text for s in seg); out["source"] = "whisper"
print(f"[transcription] source={out['source']} longueur={len(out['texte'])}", file=sys.stderr)
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
data = json.dumps(out, ensure_ascii=False).encode()
pub = serialization.load_pem_public_key(open("verif/cle_claude.pub", "rb").read())
k = AESGCM.generate_key(bit_length=256); iv = os.urandom(12)
ck = pub.encrypt(k, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
open("/tmp/canal.enc", "wb").write(len(ck).to_bytes(2, "big") + ck + iv + AESGCM(k).encrypt(iv, data, None))
