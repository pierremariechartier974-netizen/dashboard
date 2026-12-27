/* 27/12 : test d'accès aux données externes (2e passage : profondeur), lecture seule. */
const s = Math.floor(Date.now() / 1000), il2 = s - 730 * 86400;
(async () => {
  for (const [n, u] of [['kraken_funding', 'https://futures.kraken.com/derivatives/api/v4/historicalfundingrates?symbol=PF_XBTUSD'], ['kraken_oi', 'https://futures.kraken.com/api/charts/v1/analytics/PF_XBTUSD/open-interest?interval=3600&since=' + (il2 + 86400 * 3)],
    ['okx_xau_old', 'https://www.okx.com/api/v5/market/history-candles?instId=XAU-USDT-SWAP&bar=1m&limit=3&after=' + (s - 200 * 86400) * 1000], ['okx_xau_inst', 'https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=XAU-USDT-SWAP']]) {
    try { const ac = new AbortController(); setTimeout(() => ac.abort(), 30000); const r = await fetch(u, { signal: ac.signal, headers: { 'user-agent': 'Mozilla/5.0' } }); const t = await r.text(); let info = t.slice(0, 300);
      try { const j = JSON.parse(t); if (j.rates) info = `${j.rates.length} taux ${j.rates[0].timestamp} → ${j.rates[j.rates.length - 1].timestamp} ex ${JSON.stringify(j.rates[0])}`;
        if (j.result) info = `clés ${Object.keys(j.result)} ; ${j.result.timestamp.length} points ${new Date(j.result.timestamp[0] * 1000).toISOString()} → ${new Date(j.result.timestamp.at(-1) * 1000).toISOString()} ; ${JSON.stringify(j.result).slice(0, 200)}`;
        if (n === 'okx_xau_inst') info = 'listé le ' + new Date(+j.data[0].listTime).toISOString(); } catch (e) { }
      console.log('[perp]', n, r.status, info); } catch (e) { console.log('[perp]', n, 'échec', e.message); } } })();
