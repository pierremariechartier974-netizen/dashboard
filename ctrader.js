/* Client minimal de la cTrader Open API (JSON sur WebSocket, port 5036).
   Secrets : CTRADER_CLIENT_ID, CTRADER_CLIENT_SECRET, CTRADER_ACCESS_TOKEN (+ CTRADER_REFRESH_TOKEN pour le renouveler). Node 22 (WebSocket natif). */
const PT = { APP_AUTH: 2100, ACC_AUTH: 2102, NEW_ORDER: 2106, AMEND_SLTP: 2110, CLOSE_POS: 2111, SYMBOLS: 2114, SYMBOL_BY_ID: 2116, TRADER: 2121, RECONCILE: 2124, EXEC: 2126, ORDER_ERR: 2132, OA_ERR: 2142, ACCOUNTS: 2149, TRENDBARS: 2137, TICKS: 2145, ERR: 50, HEARTBEAT: 51 };
const SIDE = { ACHAT: 1, VENTE: 2 }, MARKET = 1;

function connect(live) {
  const url = `wss://${live ? 'live' : 'demo'}.ctraderapi.com:5036`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url), pend = new Map(); let n = 0, hb = null;
    const fail = e => { for (const p of pend.values()) p.rej(e); pend.clear(); };
    ws.onopen = () => {
      hb = setInterval(() => { try { ws.send(JSON.stringify({ payloadType: PT.HEARTBEAT, payload: {} })); } catch (e) { } }, 10000);
      resolve({
        send(payloadType, payload, wait = [payloadType + 1], ms = 15000, filter = null) {
          const id = 'm' + (++n);
          return new Promise((res, rej) => {
            const to = setTimeout(() => { pend.delete(id); rej(new Error('délai dépassé pour ' + payloadType)); }, ms);
            pend.set(id, { wait, filter, res: v => { clearTimeout(to); res(v); }, rej: e => { clearTimeout(to); rej(e); } });
            ws.send(JSON.stringify({ clientMsgId: id, payloadType, payload }));
          });
        },
        close() { clearInterval(hb); try { ws.close(); } catch (e) { } }
      });
    };
    ws.onerror = e => { reject(new Error('connexion impossible à ' + url)); fail(new Error('connexion perdue')); };
    ws.onclose = () => { clearInterval(hb); fail(new Error('connexion fermée')); };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString()); } catch (e) { return; }
      const p = m.clientMsgId && pend.get(m.clientMsgId); if (!p) return;
      if (m.payloadType === PT.OA_ERR || m.payloadType === PT.ERR || m.payloadType === PT.ORDER_ERR) { pend.delete(m.clientMsgId); const pl = m.payload || {}; p.rej(Object.assign(new Error(`${pl.errorCode || 'ERREUR'} : ${pl.description || ''}`), { code: pl.errorCode })); return; }
      if (p.wait.includes(m.payloadType) && (!p.filter || p.filter(m.payload || {}))) { pend.delete(m.clientMsgId); p.res(m.payload || {}); }
    };
  });
}

/* jeton expiré (≈ 30 jours) : renouvelé avec CTRADER_REFRESH_TOKEN pour la durée du passage, puis on réessaie une fois */
const expire = e => /token|TOKEN|expired|EXPIRED|INVALID|unauthori/i.test(e && e.message || '');
async function rafraichir() {
  const env = process.env; if (!env.CTRADER_REFRESH_TOKEN) return false;
  const u = `https://openapi.ctrader.com/apps/token?grant_type=refresh_token&refresh_token=${encodeURIComponent(env.CTRADER_REFRESH_TOKEN)}&client_id=${encodeURIComponent(env.CTRADER_CLIENT_ID)}&client_secret=${encodeURIComponent(env.CTRADER_CLIENT_SECRET)}`;
  try { const j = await (await fetch(u)).json(), tok = j.accessToken || j.access_token, ref = j.refreshToken || j.refresh_token;
    if (!tok) { console.error('[cTrader] renouvellement du jeton refusé', JSON.stringify(j).slice(0, 200)); return false; }
    env.CTRADER_ACCESS_TOKEN = tok; if (ref) env.CTRADER_REFRESH_TOKEN = ref; console.error('[cTrader] jeton renouvelé pour ce passage'); return true;
  } catch (e) { console.error('[cTrader] renouvellement', e.message); return false; }
}
async function session(accountId, live, deja) {
  const env = process.env, c = await connect(live);
  await c.send(PT.APP_AUTH, { clientId: env.CTRADER_CLIENT_ID, clientSecret: env.CTRADER_CLIENT_SECRET });
  if (accountId) {
    try { await c.send(PT.ACC_AUTH, { ctidTraderAccountId: +accountId, accessToken: env.CTRADER_ACCESS_TOKEN }); }
    catch (e) { c.close(); if (!deja && expire(e) && await rafraichir()) return session(accountId, live, true); throw e; }
  }
  return c;
}
async function accounts(deja) {
  const c = await session(null, false);
  try { const r = await c.send(PT.ACCOUNTS, { accessToken: process.env.CTRADER_ACCESS_TOKEN }); return r.ctidTraderAccount || []; }
  catch (e) { if (!deja && expire(e) && await rafraichir()) { c.close(); return accounts(true); } throw e; }
  finally { c.close(); }
}
/* recherche d'un symbole par une liste de noms possibles (XAUUSD, GOLD, GER40, DE40…) */
async function findSymbol(c, acc, names) {
  const L = (await c.send(PT.SYMBOLS, { ctidTraderAccountId: +acc })).symbol || [];
  const up = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  let hit = null; for (const n of names) { hit = L.find(s => up(s.symbolName) === up(n)); if (hit) break; }
  if (!hit) for (const n of names) { hit = L.find(s => up(s.symbolName).startsWith(up(n))); if (hit) break; }
  if (!hit) return null;
  const full = ((await c.send(PT.SYMBOL_BY_ID, { ctidTraderAccountId: +acc, symbolId: [hit.symbolId] })).symbol || [])[0];
  return { ...hit, ...full };
}
async function trader(c, acc) { const t = (await c.send(PT.TRADER, { ctidTraderAccountId: +acc })).trader || {}; const md = t.moneyDigits != null ? t.moneyDigits : 2; return { balance: (t.balance || 0) / Math.pow(10, md), isLive: false, raw: t }; }
async function positions(c, acc) { return (await c.send(PT.RECONCILE, { ctidTraderAccountId: +acc })).position || []; }
/* ordre au marché avec stop et TP relatifs (en 1/100000 de prix) */
async function marketOrder(c, acc, symbolId, side, volume, slDist, tpDist, label) {
  const p = { ctidTraderAccountId: +acc, symbolId: +symbolId, orderType: MARKET, tradeSide: SIDE[side], volume: Math.round(volume), label: String(label).slice(0, 90) };
  if (slDist) p.relativeStopLoss = Math.round(slDist * 100000);
  if (tpDist) p.relativeTakeProfit = Math.round(tpDist * 100000);
  const filled = x => x.executionType === 3 || x.executionType === 'ORDER_FILLED' || x.executionType === 11 || x.executionType === 'ORDER_PARTIAL_FILL';
  /* 24/12 : un ordre REFUSÉ par le courtier (marché fermé, volume…) arrive comme exécution ORDER_REJECTED : avant, il était ignoré et l'on obtenait « délai dépassé pour 2106 » (DAX Upcomers le 24/12) */
  const rejete = x => x.executionType === 7 || x.executionType === 'ORDER_REJECTED';
  const r = await c.send(PT.NEW_ORDER, p, [PT.EXEC], 20000, x => filled(x) || rejete(x));
  if (rejete(r)) throw new Error(`ordre refusé par le courtier (${r.errorCode || (r.order && r.order.orderStatus) || 'ORDER_REJECTED'})`);
  return r;
}
async function amendSL(c, acc, positionId, stopLoss, takeProfit) {
  const p = { ctidTraderAccountId: +acc, positionId: +positionId, stopLoss }; if (takeProfit) p.takeProfit = takeProfit;
  return c.send(PT.AMEND_SLTP, p, [PT.EXEC], 20000);
}
async function closePosition(c, acc, positionId, volume) { return c.send(PT.CLOSE_POS, { ctidTraderAccountId: +acc, positionId: +positionId, volume: Math.round(volume) }, [PT.EXEC], 20000); }

/* historique de prix du courtier (lecture seule) : bougies (période 1 = M1, 5 = M5, 9 = H1) et ticks (1 = bid, 2 = ask) ; prix en 1/100 000 */
async function trendbars(c, acc, symbolId, period, from, to) {
  const r = await c.send(PT.TRENDBARS, { ctidTraderAccountId: +acc, symbolId: +symbolId, period, fromTimestamp: Math.round(from), toTimestamp: Math.round(to) }, [PT.TRENDBARS + 1], 30000);
  return (r.trendbar || []).map(b => { const lo = +b.low; return { t: +b.utcTimestampInMinutes * 60000, o: (lo + +(b.deltaOpen || 0)) / 1e5, h: (lo + +(b.deltaHigh || 0)) / 1e5, l: lo / 1e5, c: (lo + +(b.deltaClose || 0)) / 1e5, v: +(b.volume || 0) }; }).sort((a, b) => a.t - b.t);
}
async function ticks(c, acc, symbolId, type, from, to) {
  const r = await c.send(PT.TICKS, { ctidTraderAccountId: +acc, symbolId: +symbolId, type, fromTimestamp: Math.round(from), toTimestamp: Math.round(to) }, [PT.TICKS + 1], 30000);
  let t = 0, p = 0; return (r.tickData || []).map((x, i) => { t = i ? t + +x.timestamp : +x.timestamp; p = i ? p + +x.tick : +x.tick; return { t, p: p / 1e5 }; }).sort((a, b) => a.t - b.t);
}
module.exports = { PT, connect, session, accounts, findSymbol, trader, positions, marketOrder, amendSL, closePosition, trendbars, ticks };
