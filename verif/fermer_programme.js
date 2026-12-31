/* 30/12 (Pierre : « on ferme ce soir 30 min avant la clôture des marchés ») : fermeture programmée de positions réelles précises, demandée explicitement.
   Attend l'heure H (UTC), vérifie que chaque position existe encore, la ferme en totalité au marché, puis prévient sur Telegram.
   Usage : COMPTE=50002094 POSITIONS=864668,869557 HEURE=2026-12-30T20:29:00Z node verif/fermer_programme.js */
const CT = require('../ctrader.js'), fs = require('fs'), path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function tg(t) { console.log('[tg]', t); const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (tok && chat) try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: t }) }); } catch (e) { } }
(async () => {
  const acc = process.env.COMPTE, TOUT = /^tout/.test(process.env.POSITIONS || ''), EXCL = String(process.env.POSITIONS || '').split(':')[1] || '', ids = TOUT ? [] : String(process.env.POSITIONS).split(',').map(Number).filter(Boolean), H = Date.parse(process.env.HEURE), nom = process.env.NOM || acc;
  if ((!TOUT && !ids.length) || !(H > 0)) throw new Error('paramètres manquants'); /* POSITIONS=tout_sauf:BTC → toutes les positions ouvertes à l'heure H sauf celles dont le symbole contient BTC */
  const att = H - Date.now(); console.log(`[fermeture] ${ids.join(', ')} sur ${nom} à ${new Date(H).toISOString()} (dans ${Math.round(att / 6e4)} min)`); if (att > 0) await sleep(att);
  const c = await CT.session(acc, false), L = [];
  try { const P = await CT.positions(c, acc);
    if (TOUT) { const SY = ((await c.send(CT.PT.SYMBOLS, { ctidTraderAccountId: +acc })).symbol || []), nomDe = id => (SY.find(x => +x.symbolId === +id) || {}).symbolName || String(id);
      for (const p of P) { const n = nomDe(p.tradeData.symbolId); if (EXCL && n.toUpperCase().includes(EXCL.toUpperCase())) { L.push(`#${p.positionId} ${n} : gardée (exclue)`); continue; } ids.push(+p.positionId); } }
    for (const id of ids) { const p = P.find(x => +x.positionId === id); if (!p) { L.push(`#${id} : déjà fermée`); continue; }
      try { await CT.closePosition(c, acc, id, p.tradeData.volume); L.push(`#${id} (${p.tradeData.label || ''}) fermée`); } catch (e) { L.push(`#${id} : ÉCHEC de la fermeture (${e.message})`); } }
  } finally { try { c.close(); } catch (e) { } }
  await tg(`🔒 ${nom} : fermeture demandée par Pierre (30 min avant la clôture, fêtes de fin d'année)\n${L.join('\n')}`);
  if (L.some(x => /ÉCHEC/.test(x))) process.exit(1);
})().catch(async e => { await tg(`⛔ Fermeture programmée en échec : ${e.message}`); process.exit(1); });
