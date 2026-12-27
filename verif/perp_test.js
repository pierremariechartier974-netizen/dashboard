/* 27/12 : test d'accès aux données externes (perpétuels, financement, intérêt ouvert) depuis GitHub, lecture seule. */
const s = Math.floor(Date.now() / 1000), il2 = s - 730 * 86400;
const SRC = {
  okx_paxg: 'https://www.okx.com/api/v5/market/history-candles?instId=PAXG-USDT-SWAP&bar=1m&limit=3&after=' + (il2 + 86400 * 3) * 1000,
  okx_xau: 'https://www.okx.com/api/v5/market/history-candles?instId=XAU-USDT-SWAP&bar=1m&limit=3',
  okx_eth_old: 'https://www.okx.com/api/v5/market/history-candles?instId=ETH-USDT-SWAP&bar=1m&limit=3&after=' + (il2 + 86400 * 3) * 1000,
  okx_btc_old: 'https://www.okx.com/api/v5/market/history-candles?instId=BTC-USDT-SWAP&bar=1m&limit=3&after=' + (il2 + 86400 * 3) * 1000,
  okx_funding: 'https://www.okx.com/api/v5/public/funding-rate-history?instId=BTC-USDT-SWAP&limit=3&after=' + (il2 + 86400 * 3) * 1000,
  okx_oi: 'https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?instId=BTC-USDT-SWAP&period=1H&limit=3&end=' + (il2 + 86400 * 3) * 1000,
  kraken_funding: 'https://futures.kraken.com/derivatives/api/v4/historicalfundingrates?symbol=PF_XBTUSD',
  kraken_oi: 'https://futures.kraken.com/api/charts/v1/analytics/PF_XBTUSD/open-interest?interval=3600&since=' + (il2 + 86400 * 3),
  bitget_funding: 'https://api.bitget.com/api/v2/mix/market/history-fund-rate?symbol=BTCUSDT&productType=usdt-futures&pageSize=3&pageNo=200',
  bitget_xaut: 'https://api.bitget.com/api/v2/mix/market/history-candles?symbol=XAUTUSDT&productType=usdt-futures&granularity=1m&limit=3&endTime=' + (il2 + 86400 * 3) * 1000,
};
(async () => { for (const [n, u] of Object.entries(SRC)) { try { const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' } }); const t = await r.text();
  let info = t.slice(0, 200).replace(/\s+/g, ' '); if (n === 'kraken_funding') { try { const j = JSON.parse(t); const R = j.rates || []; info = `${R.length} taux, du ${R[0] && R[0].timestamp} au ${R.length && R[R.length - 1].timestamp}`; } catch (e) { } }
  if (n === 'kraken_oi') { try { const j = JSON.parse(t); info = `${(j.timestamp || []).length} points, début ${j.timestamp && new Date(j.timestamp[0] * 1000).toISOString()} ` + t.slice(0, 120); } catch (e) { } }
  console.log('[perp]', n, r.status, info); } catch (e) { console.log('[perp]', n, 'échec', e.message); } } })();
