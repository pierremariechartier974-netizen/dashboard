/* 19/12 (Pierre) : historique M1 avec volume depuis Capital.com (démo, LECTURE SEULE, aucun ordre) pour les actifs qu'Alpine ne propose pas
   (S&P 500, Nasdaq, Dow Jones), au même format que verif/ct_donnees.js : { symboles: { SYM: { m1: [[t,o,h,l,c,v]], spread: {heure: écart}, info: {} } } }.
   Prix : bid (comme l'exécution) ; volume : lastTradedVolume (ticks) ; écart achat-vente médian par heure UTC mesuré sur les bougies (ask − bid) ;
   Capital.com ne prend pas de commission. On remonte le temps tant que l'API renvoie des bougies (profondeur limitée par Capital.com).
   Usage : ACTIFS=SPX500,NAS100,US30 JOURS=730 node verif/cap_donnees.js /tmp/ct.json */
const fs = require('fs'), CAP = require('../capital_exec.js');
const EPIC = { SPX500: 'US500', NAS100: 'US100', US30: 'US30', GER40: 'DE40', XAUUSD: 'GOLD', EURUSD: 'EURUSD', BTCUSD: 'BTCUSD', USDJPY: 'USDJPY' };
const out = process.argv[2] || '/tmp/ct.json', JOURS = +(process.env.JOURS || 730), sleep = ms => new Promise(r => setTimeout(r, ms));
const iso = t => new Date(t).toISOString().slice(0, 19);
(async () => {
  const R = { source: 'Capital.com', symboles: {} };
  for (const sym of (process.env.ACTIFS || 'SPX500').split(',').filter(Boolean)) {
    const epic = EPIC[sym] || sym, fin = Date.now(), B = new Map(), SP = {}; let vides = 0;
    let err = 0; for (let a = fin; a > fin - JOURS * 864e5; a -= 900 * 6e4) { const de = a - 900 * 6e4; let j = null;
      for (let essai = 0; essai < 4 && !j; essai++) { try { j = await CAP.api('GET', `/api/v1/prices/${epic}?resolution=MINUTE&max=1000&from=${iso(de)}&to=${iso(a)}`); } catch (e) { if (err++ < 5) console.error(sym, iso(de), e.message); if (/404|400/.test(e.message)) { j = { prices: [] }; break; } await sleep(2000 * (essai + 1)); } }
      const P = (j && j.prices) || [];
      if (!P.length) { if (++vides > 30) { console.error(`${sym} : plus de données avant ${iso(a)}`); break; } } else vides = 0; /* 30 tranches vides (~3 semaines) = fin de l'historique */
      for (const p of P) { const t = Date.parse(p.snapshotTimeUTC + 'Z'); B.set(t, [t, p.openPrice.bid, p.highPrice.bid, p.lowPrice.bid, p.closePrice.bid, p.lastTradedVolume || 1]);
        const sp = p.closePrice.ask - p.closePrice.bid, h = new Date(t).getUTCHours(); if (sp > 0 && Math.random() < 0.05) (SP[h] = SP[h] || []).push(sp); }
      await sleep(110); }
    const m1 = [...B.values()].sort((x, y) => x[0] - y[0]), spread = {};
    for (const [h, L] of Object.entries(SP)) { L.sort((x, y) => x - y); spread[h] = L[L.length >> 1]; }
    R.symboles[sym] = { m1, spread, info: { nom: epic, source: 'Capital.com' } };
    console.error(`${sym} (${epic}) : ${m1.length} bougies M1 du ${m1.length ? iso(m1[0][0]) : '-'} au ${m1.length ? iso(m1[m1.length - 1][0]) : '-'} ; écart médian ${JSON.stringify(spread)}`);
  }
  fs.writeFileSync(out, JSON.stringify(R));
})();
