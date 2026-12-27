/* 27/12 : remplace le volume en ticks du BTC (CFD Alpine) par le volume RÉEL du perpétuel BTC-USDT-SWAP d'OKX (contrats échangés),
   minute par minute, dans le fichier de données du backtest. Les prix restent ceux d'Alpine. Usage : node verif/okx_volume.js /tmp/ct.json */
const fs = require('fs'), F = process.argv[2], D = JSON.parse(fs.readFileSync(F, 'utf8')), X = D.symboles.BTCUSD;
if (!X) { console.log('[okx] pas de BTCUSD'); process.exit(0); }
const t0 = X.m1[0][0], sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const V = new Map(); let after = Date.now(), n = 0;
  while (after > t0) {
    let j; try { const r = await fetch(`https://www.okx.com/api/v5/market/history-candles?instId=BTC-USDT-SWAP&bar=1m&limit=100&after=${after}`); j = await r.json(); } catch (e) { await sleep(2000); continue; }
    const L = j.data || []; if (!L.length) break;
    for (const k of L) V.set(+k[0], +k[6]); /* k[6] = volume en BTC */
    after = +L[L.length - 1][0]; n++; if (n % 500 === 0) console.log('[okx]', n, new Date(after).toISOString());
    await sleep(110);
  }
  let ok = 0; for (const b of X.m1) { const v = V.get(b[0]); if (v != null) { b[5] = v; ok++; } }
  X.source_volume = 'OKX BTC-USDT-SWAP'; fs.writeFileSync(F, JSON.stringify(D));
  console.log(`[okx] ${V.size} minutes OKX, ${ok}/${X.m1.length} bougies Alpine avec volume réel`);
})();
