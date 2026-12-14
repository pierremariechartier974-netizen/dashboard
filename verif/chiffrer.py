"""Regroupe des fichiers JSON, compresse (gzip) et chiffre avec la clé publique de Claude → /tmp/canal.enc.
Usage : python verif/chiffrer.py nom1=/tmp/a.json nom2=/tmp/b.json"""
import gzip, json, os, sys
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
paquet = {}
for a in sys.argv[1:]:
    k, f = a.split("=", 1)
    paquet[k] = json.load(open(f)) if os.path.exists(f) else None
data = gzip.compress(json.dumps(paquet, ensure_ascii=False).encode())
pub = serialization.load_pem_public_key(open("verif/cle_claude.pub", "rb").read())
k = AESGCM.generate_key(bit_length=256); iv = os.urandom(12)
ck = pub.encrypt(k, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
open("/tmp/canal.enc", "wb").write(len(ck).to_bytes(2, "big") + ck + iv + AESGCM(k).encrypt(iv, data, None))
print(f"[chiffré] {len(data) // 1024} ko compressés", file=sys.stderr)
