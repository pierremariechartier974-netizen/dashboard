"""Lecture des nouveaux messages du canal « ALPHA MARKETS VIP » (contenu payant) : JSON sur la sortie standard, capturé par
alpha_live.js — jamais affiché dans les journaux. Usage : python alpha/lire.py <dernier_id> [<id_canal> <hash_canal>]"""
import asyncio, json, os, sys
async def main(dernier, cid, h):
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    from telethon.tl.types import InputPeerChannel
    out = {"canal": None, "messages": []}
    async with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]) as c:
        peer = InputPeerChannel(cid, h) if cid else None
        if peer is None:
            for d in await c.get_dialogs(limit=300):
                if (d.is_channel or d.is_group) and "alpha markets vip" in (d.name or "").lower():
                    e = d.input_entity; peer = e; out["canal"] = [str(e.channel_id), str(e.access_hash)]; break
        else: out["canal"] = [str(cid), str(h)]
        if peer is not None:
            async for m in c.iter_messages(peer, limit=20, min_id=dernier):
                out["messages"].append({"id": m.id, "t": int(m.date.timestamp() * 1000), "texte": m.message or ""})
    return out
if __name__ == "__main__":
    a = sys.argv[1:]
    try: r = asyncio.run(main(int(a[0]) if a else 0, int(a[1]) if len(a) > 2 else None, int(a[2]) if len(a) > 2 else None))
    except Exception as e: r = {"erreur": type(e).__name__, "messages": []}
    sys.stdout.write(json.dumps(r))
