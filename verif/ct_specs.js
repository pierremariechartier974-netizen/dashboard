/* Lecture seule : caractéristiques de volume des actifs sur le compte Alpine et tailles que le bot obtiendrait (16/12). */
const CT = require('../ctrader.js'), fs = require('fs'), CONF = JSON.parse(fs.readFileSync('execution.json', 'utf8')), A = CONF.comptes_ctrader[0];
const NOMS = { XAUUSD: ['XAUUSD', 'GOLD'], EURUSD: ['EURUSD'], GER40: ['DAXEUR', 'GER40'], BTCUSD: ['BTCUSD'], USOIL: ['WTIUSD', 'WTI'] };
const STOPS = { XAUUSD: [5, 10, 15, 25], EURUSD: [0.001, 0.002, 0.003, 0.005], GER40: [50, 100, 150], BTCUSD: [500, 1000, 1500], USOIL: [0.3, 0.6, 1] };
(async () => { const c = await CT.session(A.compte, false);
  try { const tr = await CT.trader(c, A.compte); console.log('SOLDE', tr.balance / 100);
    for (const [k, n] of Object.entries(NOMS)) { const s = await CT.findSymbol(c, A.compte, n); if (!s) { console.log(k, 'introuvable'); continue; }
      const lot = +s.lotSize / 100, min = +s.minVolume / 100, max = +s.maxVolume / 100, step = +s.stepVolume / 100;
      console.log(`SPEC ${k} (${s.symbolName}) · 1 lot = ${lot} unités · min ${min} u (${min / lot} lot) · pas ${step} u (${step / lot} lot) · max ${max} u (${max / lot} lot)`);
      for (const d of STOPS[k]) for (const risque of [50, 25, 10]) { const conv = /EUR$/.test(s.symbolName) ? 1.08 : 1, v = Math.floor(risque / (d * conv) / step) * step, ok = v >= min;
        const v1 = Math.floor(v * 0.2 / step) * step, v2 = Math.floor(v * 0.5 / step) * step, legs = v1 >= min && v2 >= min && v - v1 - v2 >= min;
        console.log(`TAILLE ${k} stop ${d} risque ${risque}$ → ${ok ? (Math.min(v, max) / lot).toFixed(3) + ' lot' : 'REFUS (sous le mini)'}${ok ? (legs ? ' · 3 positions 20/50/30 OK' : ' · positions non découpables') : ''}${v > max ? ' · plafonné au max' : ''}`); } }
  } finally { c.close(); } })();
