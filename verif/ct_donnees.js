/* Données du compte Alpine (cTrader, lecture seule) pour le backtest du modèle intraday Olinvest :
   - bougies M1 avec volume (ticks) sur 60 jours, par tranches de 3 jours ;
   - spread réel par heure (UTC), mesuré sur des fenêtres de 2 min des 3 derniers jours ouvrés (ticks bid/ask appariés) ;
   - caractéristiques des symboles (taille de contrat, commission si l'API la donne).
   Usage : node verif/ct_donnees.js <compte> /tmp/ct.json */
const fs = require('fs'), CT = require('../ctrader.js');
const CONF = JSON.parse(fs.readFileSync('execution.json', 'utf8')), A = (CONF.comptes_ctrader || [])[0];
const compte = process.argv[2] || A.compte, out = process.argv[3] || '/tmp/ct.json', JOURS = +(process.env.JOURS || 60);
const pause = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const c = await CT.session(compte, false), R = { compte, symboles: {} };
  try {
    const LISTE = (process.env.ACTIFS || '').split(',').filter(Boolean);
    /* actifs hors liste Alpine du bot (backtest uniquement) : noms possibles côté cTrader */
    const EXTRA = { NAS100: ['NAS100', 'US100', 'USTEC', 'NDX100', 'USTECH'], US30: ['US30', 'DJ30', 'WS30', 'DOW30'], GBPUSD: ['GBPUSD'], USDJPY: ['USDJPY'], XAGUSD: ['XAGUSD', 'SILVER'], ETHUSD: ['ETHUSD', 'ETH/USD'], SPX500: ['US500', 'SPX500', 'SP500'], AUDUSD: ['AUDUSD'], NDX: ['NDXUSD', 'NAS100', 'USTEC'], SPX: ['SPXUSD', 'US500', 'SPX500'], ESX50: ['ESXEUR', 'EU50', 'STOXX50'], SAP: ['SAPG', 'SAPGn', 'SAP'], SIEMENS: ['SIEGn', 'SIEG'], ALLIANZ: ['ALVG', 'ALVGn'], NVIDIA: ['NVDA'], APPLE: ['AAPL'], MICROSOFT: ['MSFT'], STRATEGY: ['MSTR'], COINBASE: ['COIN'], NEWMONT: ['NEM'], BARRICK: ['GOLD'] }; /* 27/12 : noms Alpine des indices de confluence */
    for (const k of (LISTE.length ? LISTE : A.actifs)) {
      const noms = (A.symboles && A.symboles[k]) || CONF.symboles[k] || EXTRA[k] || [k], s = await CT.findSymbol(c, compte, noms);
      if (!s) { console.error(k, 'introuvable'); continue; }
      const info = { nom: s.symbolName, id: s.symbolId, lot: +s.lotSize / 100, digits: s.digits, pipPosition: s.pipPosition, commission: s.commission, commissionType: s.commissionType, preciseTradingCommissionRate: s.preciseTradingCommissionRate, minCommission: s.minCommission, swapLong: s.swapLong, swapShort: s.swapShort };
      const fin = Date.now();
      /* PERIODES=m5,h1 : bougies M5 (tranches de 3 j) et H1 (tranches de 200 j) au lieu des M1, pour les historiques longs */
      const charger = async (per, pas) => { const bars = []; for (let f = fin - JOURS * 864e5; f < fin; f += pas) {
          for (let essai = 0; essai < 3; essai++) { try { bars.push(...await CT.trendbars(c, compte, s.symbolId, per, f, Math.min(fin, f + pas))); break; } catch (e) { console.error(k, 'bougies', per, e.message); await pause(2000); } }
          await pause(260); }
        const vu = new Set(); return bars.filter(b => !vu.has(b.t) && vu.add(b.t)).sort((a, b) => a.t - b.t); };
      const LONG = (process.env.PERIODES || '') === 'm5,h1';
      const B = LONG ? await charger(5, 3 * 864e5) : await charger(1, 3 * 864e5), H1 = LONG ? await charger(9, 200 * 864e5) : null;
      /* spread par heure UTC */
      const sp = {}; let jours = 0;
      for (let d = 1; d <= 6 && jours < (process.env.SANS_SPREAD ? 0 : 3); d++) {
        const j0 = Math.floor(fin / 864e5) * 864e5 - d * 864e5, wd = new Date(j0).getUTCDay(); if (wd === 0 || wd === 6) continue; jours++;
        for (let h = 0; h < 24; h++) {
          const a = j0 + h * 36e5 + 15 * 6e4, b = a + 12e4;
          try { const bid = await CT.ticks(c, compte, s.symbolId, 1, a, b); await pause(260); const ask = await CT.ticks(c, compte, s.symbolId, 2, a, b); await pause(260);
            if (!bid.length || !ask.length) continue; let i = 0; const L = [];
            for (const x of ask) { while (i + 1 < bid.length && bid[i + 1].t <= x.t) i++; if (Math.abs(bid[i].t - x.t) < 5000) L.push(x.p - bid[i].p); }
            if (L.length) { L.sort((u, v) => u - v); (sp[h] = sp[h] || []).push(L[L.length >> 1]); }
          } catch (e) { console.error(k, 'ticks', h, e.message); await pause(1500); }
        }
      }
      const spread = {}; for (const h in sp) { const L = sp[h].sort((u, v) => u - v); spread[h] = +L[L.length >> 1].toFixed(5); }
      R.symboles[k] = LONG ? { info, m5: B.map(b => [b.t, b.o, b.h, b.l, b.c]), h1: H1.map(b => [b.t, b.o, b.h, b.l, b.c]), spread } : { info, m1: B.map(b => [b.t, b.o, b.h, b.l, b.c, b.v]), spread };
      console.error(`${k} (${s.symbolName}) : ${B.length} bougies ${LONG ? 'M5 + ' + H1.length + ' H1' : 'M1'} · spread médian par heure UTC ${JSON.stringify(spread)} · commission ${JSON.stringify({ c: s.commission, type: s.commissionType, rate: s.preciseTradingCommissionRate, min: s.minCommission })}`);
    }
  } finally { c.close(); }
  fs.writeFileSync(out, JSON.stringify(R)); setTimeout(() => process.exit(), 500);
})().catch(e => { console.error('échec', e.message); process.exit(1); });
