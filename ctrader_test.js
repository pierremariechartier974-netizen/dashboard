#!/usr/bin/env node
/* Tests de la liaison cTrader, lancés à la main depuis GitHub (workflow « Test cTrader »).
   node ctrader_test.js comptes | symboles <compte> | ordre_test <compte> */
const fs = require('fs'), path = require('path'), CT = require('./ctrader.js');
const CONF = JSON.parse(fs.readFileSync(path.join(__dirname, 'execution.json'), 'utf8'));
const [, , action, compteArg] = process.argv, compte = compteArg || CONF.compte_id;
async function tg(text) {
  console.log(text); const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (tok && chat) await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text }) });
}
(async () => {
  for (const k of ['CTRADER_CLIENT_ID', 'CTRADER_CLIENT_SECRET', 'CTRADER_ACCESS_TOKEN']) if (!process.env[k]) { await tg(`Test cTrader : le secret ${k} est manquant dans GitHub.`); process.exit(1); }
  try {
    if (action === 'comptes') {
      const L = await CT.accounts();
      await tg(L.length ? 'Comptes cTrader accessibles avec ce jeton :\n' + L.map(a => `• ${a.ctidTraderAccountId} · login ${a.traderLogin} · ${a.isLive ? 'RÉEL' : 'démo'}${a.brokerTitleShort ? ' · ' + a.brokerTitleShort : ''}`).join('\n') + '\n\nDonne à Claude le numéro du compte démo à utiliser.' : 'Aucun compte accessible avec ce jeton : vérifie que tu as bien coché ton compte démo lors de l\'autorisation.');
    } else if (action === 'liste') { /* 21/12 : noms de tous les symboles d'un compte (indices, pour trouver le DAX) */
      if (!compte) return tg('Liste : indique le numéro de compte.');
      const c = await CT.session(compte, false);
      try { const L = (await c.send(CT.PT.SYMBOLS, { ctidTraderAccountId: +compte })).symbol || [], n = L.map(s => s.symbolName).filter(Boolean).sort();
        console.log('[liste]', n.length, 'symboles :', n.join(', ')); } finally { c.close(); }
    } else if (action === 'symboles') {
      if (!compte) return tg('Test symboles : indique le numéro de compte.');
      const c = await CT.session(compte, false), out = [];
      try { for (const [k, names] of Object.entries(CONF.symboles)) { const s = await CT.findSymbol(c, compte, names); out.push(s ? `• ${k} → ${s.symbolName} (id ${s.symbolId}, lot ${(+s.lotSize / 100).toLocaleString('fr-FR')} unités, volume min ${(+s.minVolume / 100).toLocaleString('fr-FR')}, pas ${(+s.stepVolume / 100).toLocaleString('fr-FR')})` : `• ${k} → introuvable`); } const tr = await CT.trader(c, compte); out.push(`Solde : ${tr.balance.toLocaleString('fr-FR')}`); }
      finally { c.close(); }
      await tg('Symboles trouvés sur le compte ' + compte + ' :\n' + out.join('\n'));
    } else if (action === 'ordre_test') {
      if (!compte) return tg('Ordre test : indique le numéro de compte.');
      const acc = (await CT.accounts()).find(a => String(a.ctidTraderAccountId) === String(compte));
      if (!acc || acc.isLive) return tg('Ordre test refusé : compte introuvable ou compte RÉEL. Le test ne se fait que sur un compte démo.');
      const c = await CT.session(compte, false);
      try {
        const s = await CT.findSymbol(c, compte, CONF.symboles.EURUSD); if (!s) return tg('EURUSD introuvable sur ce compte.');
        const r = await CT.marketOrder(c, compte, s.symbolId, 'ACHAT', +s.minVolume, 0.003, 0.003, 'TEST-SCANNER'), pos = r.position || {};
        await tg(`Ordre test exécuté sur le compte démo ${compte} : achat EURUSD, volume minimum, prix ${pos.price}, stop ${pos.stopLoss}, TP ${pos.takeProfit}. Fermeture dans 5 secondes.`);
        await new Promise(r => setTimeout(r, 5000));
        await CT.closePosition(c, compte, pos.positionId, +s.minVolume);
        await tg('Position test fermée. La liaison cTrader fonctionne de bout en bout.');
      } finally { c.close(); }
    } else await tg('Action inconnue : ' + action);
  } catch (e) { await tg(`Test cTrader en échec : ${e.message}`); process.exitCode = 1; }
  setTimeout(() => process.exit(), 1000);
})();
