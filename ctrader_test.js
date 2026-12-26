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
    } else if (action === 'resync') { /* 22/12 : resynchronise les stops des trades sécurisés (même appel que le scan) et affiche le détail */
      const CTX = require('./ctrader_comptes.js'), H = JSON.parse(fs.readFileSync('signals/history.json', 'utf8'));
      for (const s of H.filter(x => x.gestion === 'suivi' && x.statut !== 'clos' && (x.etapes || 0) >= 1)) { const o = await CTX.deplacer(s.cle, s.t, s.stop_courant, !!s.tp1_pris, !!s.tp2_pris); console.log('[resync]', s.cle, s.stop_courant, JSON.stringify(o)); }
    } else if (action === 'deals') { /* 23/12 : lecture seule des exécutions d'un compte sur 48 h (prix, résultat net) */
      const c = await CT.session(compte, false);
      try { const r = await c.send(2133, { ctidTraderAccountId: +compte, fromTimestamp: Date.now() - (+process.env.CLE || 2) * 864e5, toTimestamp: Date.now(), maxRows: 500 });
        for (const d of r.deal || []) { const cp = d.closePositionDetail || null, md = Math.pow(10, (cp && cp.moneyDigits) || 2);
          console.log('[deal]', JSON.stringify({ quand: new Date(Number(d.executionTimestamp)).toISOString(), position: d.positionId, sens: d.tradeSide === 2 ? 'VENTE' : 'ACHAT', volume: d.filledVolume, prix: d.executionPrice, label: d.label, cloture: cp ? { entree: cp.entryPrice, brut: Number(cp.grossProfit) / md, swap: Number(cp.swap) / md, commission: Number(cp.commission) / md } : null })); }
      } finally { c.close(); }
    } else if (action === 'simuler') { /* 24/12 : rejoue l'envoi d'un signal de l'historique vers les comptes cTrader SANS ordre (raison d'un refus) */
      process.env.CT_SIMULATION = '1'; const CTX = require('./ctrader_comptes.js'), H = JSON.parse(fs.readFileSync('signals/history.json', 'utf8'));
      for (const h of H.filter(x => x.cle === process.env.CLE)) { const L = await CTX.executer({ ...h, t: Date.now() }, { e: h.entree, sl: h.stop, tp1: h.tp1, tp2: h.tp2, tp3: h.tp3 || h.tp2 }); console.log('[simuler]', h.source, h.t, '\n' + L.join('\n')); }
    } else if (action === 'barres') { /* 24/12 : dernières bougies M1 d'un symbole (marché ouvert ou fermé ?) */
      const c = await CT.session(compte, false);
      try { const sy = await CT.findSymbol(c, compte, [process.env.CLE || 'GECEUR']); const B = await CT.trendbars(c, compte, sy.symbolId, 1, Date.now() - 12 * 36e5, Date.now());
        console.log('[barres]', sy.symbolName, B.length, 'bougies ; dernière :', B.length ? new Date(B[B.length - 1].t).toISOString() : '-', B.length ? B[B.length - 1].c : ''); } finally { c.close(); }
    } else if (action === 'positions') { /* 22/12 : lecture seule des positions ouvertes (stop, TP) de chaque compte du bot */
      const CTX = require('./ctrader_comptes.js'), L = [];
      for (const A of CTX.COMPTES) { const c = await CT.session(A.compte, false); try {
        for (const p of await CT.positions(c, A.compte)) L.push(`${A.nom} · ${p.positionId} ${p.tradeData.label || '(manuel)'} ${p.tradeData.tradeSide === 2 ? 'VENTE' : 'ACHAT'} vol ${p.tradeData.volume} entrée ${p.price} SL ${p.stopLoss ?? '-'} TP ${p.takeProfit ?? '-'}`);
      } catch (e) { L.push(`${A.nom} : ✗ ${e.message}`); } finally { c.close(); } }
      console.log('[positions]\n' + L.join('\n'));
    } else if (action === 'branchement') { /* 21/12 : contrôle à blanc de chaque compte du bot (aucun ordre) : accès, solde, plancher, symboles, taille à 1 % */
      const CTX = require('./ctrader_comptes.js'), L = [];
      const STOP = { XAUUSD: 8, EURUSD: 0.0015, BTCUSD: 900, GER40: 60 };
      for (const A of CTX.COMPTES) { const c = await CT.session(A.compte, false); try {
        const tr = await CT.trader(c, A.compte), pos = await CT.positions(c, A.compte), solde = tr.balance;
        const plancher = A.perte_max_type === 'suiveuse' ? 'suiveur' : (A.depart * (1 - A.perte_max_pct / 100)).toFixed(0) + ' $';
        L.push(`• ${A.nom} (${A.compte}) : accès OK · solde ${solde.toFixed(0)} $ · ${pos.length} position(s) · plancher ${plancher} · gestion ${A.gestion} · ordres limites ${(A.limite || []).join('/') || 'non'}`);
        for (const k of A.actifs || []) { const s = await CT.findSymbol(c, A.compte, (A.symboles && A.symboles[k]) || CONF.symboles[k] || [k]);
          if (!s) { L.push(`   ✗ ${k} introuvable`); continue; }
          const conv = /EUR$/.test(s.symbolName) || k === 'GER40' ? 1.17 : 1, step = +s.stepVolume || 100, risque = solde * A.risque_pct / 100;
          const v = Math.min(Math.floor(risque / (STOP[k] * conv) * 100 / step) * step, +s.maxVolume || Infinity), lots = v / (+s.lotSize || 1);
          L.push(`   ✓ ${k} → ${s.symbolName} : stop type ${STOP[k]} → ${lots.toFixed(2)} lot(s) pour ${risque.toFixed(0)} $ ${v >= (+s.minVolume || 0) ? '' : '✗ sous le minimum'}`); }
      } catch (e) { L.push(`• ${A.nom} (${A.compte}) : ✗ ${e.message}`); } finally { c.close(); } }
      console.log('[branchement]\n' + L.join('\n')); await tg('Contrôle à blanc des comptes du bot (aucun ordre) :\n' + L.join('\n'));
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
