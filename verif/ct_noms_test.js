/* 27/12 : cherche sur Alpine (lecture seule) les symboles d'indices utiles comme confluence : dollar index, VIX, Euro Stoxx, argent, ETH, US500, NAS100 */
const CT = require('../ctrader.js'), CONF = require('../execution.json'), A = CONF.comptes_ctrader[0];
(async () => { const c = await CT.session(A.compte, false); try { const L = (await c.send(CT.PT.SYMBOLS, { ctidTraderAccountId: +A.compte })).symbol || [];
  const re = /USDX|DXY|DOLLAR|VIX|STOXX|EU50|EUSTX|ESX|SX5|XAG|SILVER|ETH|US500|SPX|NAS|USTEC|US100|NDX|PAXG|BUND|UST|TNOTE|YIELD/i;
  console.log('[noms]', L.filter(s => re.test(s.symbolName || s.name || '')).map(s => s.symbolName || s.name).join(', ')); } finally { try { c.close(); } catch (e) { } } })();
