/* 27/12 : liste (lecture seule) les symboles de chaque compte cTrader, et repère les indices utiles comme confluence (dollar index, VIX, taux, pétrole…) */
const CT = require('../ctrader.js'), CONF = require('../execution.json');
(async () => { const vus = {};
  for (const A of CONF.comptes_ctrader) { const c = await CT.session(A.compte, false); try { const L = ((await c.send(CT.PT.SYMBOLS, { ctidTraderAccountId: +A.compte })).symbol || []).filter(s => s.enabled !== false).map(s => s.symbolName);
      vus[A.nom || A.compte] = L; console.log(`[noms] ${A.nom || A.compte} : ${L.length} symboles`);
      const re = /USDX|DXY|DOLLAR|VIX|VOL|STOXX|EU50|ESX|SX5|BUND|UST|NOTE|BOND|YIELD|TNX|OIL|WTI|BRENT|NGAS|GAS|COPPER|XCU|XPT|XPD|ETH|SOL|XRP|PAXG/i;
      console.log(`[noms] ${A.nom || A.compte} indices/confluences : ${L.filter(n => re.test(n)).join(', ')}`); } finally { try { c.close(); } catch (e) { } } }
  const K = Object.keys(vus); const cur = /(USD|EUR|GBP|JPY|AUD|CAD|CHF|HKD|CNH|SGD|ZAR)$/;
  for (const k of K.slice(1, 2)) { const base = new Set(vus[K[0]]); console.log(`[noms] ${k} indices/matières en plus : ${vus[k].filter(n => !base.has(n) && (cur.test(n) && n.length <= 7 || /IDX|INDEX|VIX|DX|^US|^UK|^DE|^JP|^EU|^HK|^CN/.test(n))).join(', ')}`); }
  return; if (K.length > 1) { const base = new Set(vus[K[0]]); for (const k of K.slice(1)) { const plus = vus[k].filter(n => !base.has(n)), moins = vus[K[0]].filter(n => !new Set(vus[k]).has(n));
      console.log(`[noms] ${k} a en plus de ${K[0]} (${plus.length}) : ${plus.join(', ')}`); console.log(`[noms] ${k} n'a pas (${moins.length}) : ${moins.slice(0, 80).join(', ')}`); } }
})();
