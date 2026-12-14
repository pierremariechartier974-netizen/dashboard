"""Historique d'un canal suivi (texte seulement) depuis une date, pour reconstituer les trades annoncés.
Écrit /tmp/sig.json (jamais affiché : chiffré ensuite avec la clé de Claude)."""
import asyncio, json, os, sys
from datetime import datetime, timezone

async def main(nom, depuis):
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    out = []
    async with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]) as c:
        for d in await c.get_dialogs(limit=300):
            if (d.is_channel or d.is_group) and nom.lower() in (d.name or "").lower():
                async for m in c.iter_messages(d, reverse=True, offset_date=depuis):
                    out.append({"id": m.id, "date": m.date.isoformat(), "t": int(m.date.timestamp() * 1000), "texte": m.message or "",
                                "media": type(m.media).__name__ if m.media else None, "reponse_a": m.reply_to_msg_id, "modifie": m.edit_date.isoformat() if m.edit_date else None})
                break
    return out

if __name__ == "__main__":
    depuis = datetime.fromisoformat(sys.argv[2]).replace(tzinfo=timezone.utc)
    r = asyncio.run(main(sys.argv[1], depuis))
    json.dump(r, open("/tmp/sig.json", "w"), ensure_ascii=False)
    print(f"[historique] {len(r)} messages", file=sys.stderr)
