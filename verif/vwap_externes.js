/* 27/12 (Pierre : « regarde si c'est mieux de rajouter des perpétuels ou d'autres indices pour la précision de l'indicateur ») :
   ajoute à chaque signal VWAP de l'actif principal l'état des actifs liés au même instant (dernière minute close avant le signal) :
   - z  = écart au VWAP du jour de l'actif lié, en écarts-types (même calcul que l'indicateur) ;
   - dom = sens du flux sur 50 min (−1 vendeurs … +1 acheteurs) ; r30 = variation des 30 dernières minutes en écarts-types ;
   - corr = signe de la corrélation des rendements M5 avec l'actif principal (pour lire « confirmé » ou « divergent ») ;
   et pour le BTC, les données du perpétuel Kraken : taux de financement (1 an d'historique), intérêt ouvert (variation 1 h / 4 h / 24 h).
   Lecture seule, backtest uniquement. Usage : PRINCIPAL=XAUUSD node verif/vwap_externes.js /tmp/ct.json /tmp/vwap.json /tmp/vwap_ext.json */
const fs = require('fs'), [, , FCT, FV, FO] = process.argv, P = process.env.PRINCIPAL;
const D = JSON.parse(fs.readFileSync(FCT, 'utf8')), S = JSON.parse(fs.readFileSync(FV, 'utf8')).filter(s => s.sym === P);
const Phi = x => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
const pause = ms => new Promise(r => setTimeout(r, ms));
function serie(X) { const m = X.m1, n = m.length, T = new Float64Array(n), Z = new Float32Array(n), DOM = new Float32Array(n), C = new Float64Array(n), SG = new Float32Array(n);
  let s = 0, s2 = 0; for (let i = 1; i < n; i++) { const r = Math.log(m[i][4] / m[i - 1][4]); s += r; s2 += r * r; } const sdr = Math.sqrt(s2 / n - (s / n) ** 2) || 1e-6;
  let jour = -1, sv = 0, spv = 0, sp2 = 0, a = 0, w = 0; const sg = i => i ? 2 * Phi(Math.log(m[i][4] / m[i - 1][4]) / sdr) - 1 : 0;
  for (let i = 0; i < n; i++) { const [t, , h, l, c] = m[i], v = m[i][5] || 1, d = Math.floor(t / 864e5); if (d !== jour) { jour = d; sv = spv = sp2 = 0; }
    const tp = (h + l + c) / 3; sv += v; spv += v * tp; sp2 += v * tp * tp; const vw = spv / sv, sd = Math.sqrt(Math.max(0, sp2 / sv - vw * vw));
    T[i] = t; C[i] = c; SG[i] = sd; Z[i] = sd > 0 ? (c - vw) / sd : 0;
    a += sg(i) * v; w += v; if (i >= 50) { a -= sg(i - 50) * (m[i - 50][5] || 1); w -= m[i - 50][5] || 1; } DOM[i] = w ? a / w : 0; }
  return { T, Z, DOM, C, SG }; }
const idx = (T, t) => { let lo = 0, hi = T.length - 1, r = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (T[mid] <= t) { r = mid; lo = mid + 1; } else hi = mid - 1; } return r; };
function correlation(A, B) { /* rendements M5 alignés sur l'heure */ const ra = new Map(); for (let i = 5; i < A.T.length; i += 5) ra.set(Math.floor(A.T[i] / 3e5), Math.log(A.C[i] / A.C[i - 5]));
  let sx = 0, sy = 0, sxy = 0, sxx = 0, syy = 0, n = 0; for (let i = 5; i < B.T.length; i += 5) { const x = ra.get(Math.floor(B.T[i] / 3e5)); if (x == null) continue; const y = Math.log(B.C[i] / B.C[i - 5]); sx += x; sy += y; sxy += x * y; sxx += x * x; syy += y * y; n++; }
  return n > 100 ? (sxy - sx * sy / n) / Math.sqrt((sxx - sx * sx / n) * (syy - sy * sy / n)) : 0; }
(async () => {
  const SER = {}; for (const [k, X] of Object.entries(D.symboles)) SER[k] = serie(X);
  const princ = SER[P], LIES = Object.keys(SER).filter(k => k !== P), CORR = {}; for (const k of LIES) CORR[k] = +correlation(princ, SER[k]).toFixed(3);
  console.log('[ext] corrélations M5 avec', P, JSON.stringify(CORR));
  let FUND = [], OI = [];
  if (P === 'BTCUSD') {
    try { const j = await (await fetch('https://futures.kraken.com/derivatives/api/v4/historicalfundingrates?symbol=PF_XBTUSD')).json(); FUND = (j.rates || []).map(r => [Date.parse(r.timestamp), r.relativeFundingRate]); } catch (e) { console.log('[ext] financement indisponible', e.message); }
    let since = Math.floor(Date.now() / 1000) - 735 * 86400;
    for (let k = 0; k < 20; k++) { try { const j = await (await fetch(`https://futures.kraken.com/api/charts/v1/analytics/PF_XBTUSD/open-interest?interval=3600&since=${since}`)).json(), R = j.result || {}; const ts = R.timestamp || [];
        if (!ts.length) break; const val = (R.data || []).map(x => Array.isArray(x) ? +x[x.length - 1] : +x); ts.forEach((t, i) => OI.push([t * 1000, val[i]])); since = ts[ts.length - 1] + 3600; if (!R.more) break; } catch (e) { console.log('[ext] intérêt ouvert', e.message); break; } await pause(400); }
    console.log(`[ext] perpétuel Kraken : ${FUND.length} taux de financement, ${OI.length} points d'intérêt ouvert`); }
  const FT = Float64Array.from(FUND.map(x => x[0])), OT = Float64Array.from(OI.map(x => x[0]));
  for (const s of S) { const t = s.t - 6e4; s.ext = {};
    for (const k of LIES) { const Q = SER[k], i = idx(Q.T, t); if (i < 30 || t - Q.T[i] > 10 * 6e4) continue; /* actif lié fermé : rien */
      s.ext[k] = { z: +Q.Z[i].toFixed(2), dom: +Q.DOM[i].toFixed(3), r30: Q.SG[i] > 0 ? +((Q.C[i] - Q.C[i - 30]) / Q.SG[i]).toFixed(2) : 0, corr: CORR[k] }; }
    const ip = idx(princ.T, t); if (ip >= 30) s.r30 = princ.SG[ip] > 0 ? +((princ.C[ip] - princ.C[ip - 30]) / princ.SG[ip]).toFixed(2) : 0;
    if (FT.length) { const i = idx(FT, t); if (i >= 0 && t - FT[i] < 3 * 36e5) { s.funding = FUND[i][1]; const L = FUND.slice(Math.max(0, i - 24 * 30), i + 1).map(x => x[1]); s.funding_rang = +(L.filter(x => x < s.funding).length / L.length).toFixed(2); } }
    if (OT.length) { const i = idx(OT, t); const v = j => j >= 0 ? OI[j][1] : null; if (i > 24 && t - OT[i] < 3 * 36e5 && v(i)) s.oi = { h1: +((v(i) / v(i - 1) - 1) * 100).toFixed(2), h4: +((v(i) / v(i - 4) - 1) * 100).toFixed(2), h24: +((v(i) / v(i - 24) - 1) * 100).toFixed(2) }; } }
  fs.writeFileSync(FO, JSON.stringify({ principal: P, correlations: CORR, okx_debut: (D.symboles[P] || {}).okx_debut || null, source_volume: (D.symboles[P] || {}).source_volume || 'Alpine (ticks)', signaux: S }));
  console.log(`[ext] ${S.length} signaux ${P} enrichis (${S.filter(s => Object.keys(s.ext).length).length} avec actifs liés)`);
})();
