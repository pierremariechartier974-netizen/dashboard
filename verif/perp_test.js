/* 27/12 : les serveurs GitHub peuvent-ils lire les bougies M1 du perpétuel BTC (volume réel) ? Essai de plusieurs bourses, lecture seule. */
const SRC = {
  binance_fut: 'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=5',
  binance_spot: 'https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=5',
  bybit: 'https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=1&limit=5',
  okx: 'https://www.okx.com/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=1m&limit=5',
  okx_hist: 'https://www.okx.com/api/v5/market/history-candles?instId=BTC-USDT-SWAP&bar=1m&limit=5',
  kraken_fut: 'https://futures.kraken.com/api/charts/v1/trade/PF_XBTUSD/1m?from=' + Math.floor(Date.now() / 1000 - 600),
  bitget: 'https://api.bitget.com/api/v2/mix/market/candles?symbol=BTCUSDT&productType=usdt-futures&granularity=1m&limit=5',
  coinbase_intx: 'https://api.coinbase.com/api/v3/brokerage/market/products/BTC-PERP-INTX/candles?granularity=ONE_MINUTE&start=' + Math.floor(Date.now() / 1000 - 600) + '&end=' + Math.floor(Date.now() / 1000),
};
(async () => { for (const [n, u] of Object.entries(SRC)) { try { const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' } }); const t = await r.text(); console.log('[perp]', n, r.status, t.slice(0, 160).replace(/\s+/g, ' ')); } catch (e) { console.log('[perp]', n, 'échec', e.message); } } })();
