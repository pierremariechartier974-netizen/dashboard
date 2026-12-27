/* 27/12 : remplace le volume en ticks du BTC (CFD Alpine) par le volume RÉEL du perpétuel BTC-USDT-SWAP d'OKX (contrats échangés),
   minute par minute, dans le fichier de données du backtest. Les prix restent ceux d'Alpine. Usage : node verif/okx_volume.js /tmp/ct.json */
/* 27/12 (bis) : aussi l'or, perpétuel XAU-USDT-SWAP d'OKX (coté depuis avril 2025 : avant, le volume Alpine reste). Usage : node verif/okx_volume.js /tmp/ct.json [SYMBOLE] */
const INST = { BTCUSD: 'BTC-USDT-SWAP', XAUUSD: 'XAU-USDT-SWAP' };
const fs = require('fs'), F = process.argv[2], SYM = process.argv[3] || 'BTCUSD', D = JSON.parse(fs.readFileSync(F, 'utf8')), X = D.symboles[SYM];
if (!X || !INST[SYM]) { console.log('[okx] pas de', SYM); process.exit(0); }
const t0 = X.m1[0][0], sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const V = new Map(); let after = Date.now(), n = 0;
  while (after > t0) {
    let j; try { const r = await fetch(`https://www.okx.com/api/v5/market/history-candles?instId=${INST[SYM]}&bar=1m&limit=100&after=${after}`); j = await r.json(); } catch (e) { await sleep(2000); continue; }
    const L = j.data || []; if (!L.length) break;
    for (const k of L) V.set(+k[0], +k[6]); /* k[6] = volume en BTC */
    after = +L[L.length - 1][0]; n++; if (n % 500 === 0) console.log('[okx]', n, new Date(after).toISOString());
    await sleep(110);
  }
  let ok = 0; /* volume OKX ramené à l'échelle du volume Alpine (médianes) pour que la transition d'avant la cotation ne fausse pas le VPIN */
  const med = L => { L = L.filter(x => x > 0).sort((a, b) => a - b); return L[L.length >> 1] || 1; };
  const comm = X.m1.filter(b => V.has(b[0])), k = med(comm.map(b => b[5] || 0)) / med(comm.map(b => V.get(b[0])));
  for (const b of X.m1) { const v = V.get(b[0]); if (v != null) { b[5] = v * k; ok++; } }
  X.okx_debut = comm.length ? comm[0][0] : null;
  X.source_volume = 'OKX ' + INST[SYM]; fs.writeFileSync(F, JSON.stringify(D));
  console.log(`[okx] ${V.size} minutes OKX, ${ok}/${X.m1.length} bougies Alpine avec volume réel`);
})();
