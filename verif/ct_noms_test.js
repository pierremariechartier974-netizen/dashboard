/* 27/12 : description (lecture seule) de quelques symboles Upcomers à l'intitulé ambigu */
const CT = require('../ctrader.js'), CONF = require('../execution.json'), A = CONF.comptes_ctrader.find(x => /EUR BTC/.test(x.nom)) || CONF.comptes_ctrader[1];
(async () => { const c = await CT.session(A.compte, false); try { const L = (await c.send(CT.PT.SYMBOLS, { ctidTraderAccountId: +A.compte })).symbol || [];
  for (const n of ['USTUSD', 'GAUUSD', 'GAUCNH', 'CHCUSD', 'TWCUSD', 'XALUSD', 'XNGUSD', 'EXCEUR', 'HKCHKD', 'JPCJPY', 'UKCGBP', 'FRCEUR', 'SHBUSD', 'MELUSD', 'TRPUSD']) { const s = L.find(x => x.symbolName === n); console.log('[desc]', n, s ? (s.description || JSON.stringify(s).slice(0, 160)) : 'absent'); }
} finally { try { c.close(); } catch (e) { } } })();
