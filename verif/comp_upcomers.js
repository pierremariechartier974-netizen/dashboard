/* 21/12 : comparaison Upcomers vs Alpine (lecture seule, aucun ordre) — frais (commission, swaps), spreads par session
   (ticks bid/ask échantillonnés), écarts de prix M1 (décalage médian, écart résiduel, différences de mèches).
   Sortie : signals/comp_upcomers.json */
const fs = require('fs'), path = require('path'), CT = require('../ctrader.js');
const CONF = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8'));
const ALP = 49822512, UP = { EURUSD: 50002093, BTCUSD: 50002093, XAUUSD: 50002094, GER40: 50002094 };
const PIP = { EURUSD: 0.0001, BTCUSD: 1, XAUUSD: 0.1, GER40: 1 }, UNITE = { EURUSD: 'pips', BTCUSD: '$', XAUUSD: 'pips (0,1 $)', GER40: 'points' };
const JOURS = +(process.env.JOURS || 5), sleep = ms => new Promise(r => setTimeout(r, ms));
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; }, pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };
const session = t => { const h = new Date(t).getUTCHours(); return h < 7 ? 'Asie' : h < 13 ? 'Londres' : h < 21 ? 'New York' : 'Nuit'; };
const COMM = { 1: 'USD par million échangé', 2: 'USD par lot', 3: '% de la valeur', 4: 'devise de cotation par lot' };
async function sym(c, acc, k) { const s = await CT.findSymbol(c, acc, CONF.symboles[k] || [k]); return s; }
async function spreads(c, acc, s, fin) {
  const R = {}; for (let d = 0; d < JOURS + 3; d++) for (let h = 0; h < 24; h += 1) {
    const t0 = fin - d * 864e5 - h * 36e5; if (t0 < fin - (JOURS + 3) * 864e5) continue; const day = new Date(t0).getUTCDay(); if (day === 0 || day === 6) continue;
    try { const B = await CT.ticks(c, acc, s.symbolId, 1, t0 - 18e4, t0); await sleep(220); const A = await CT.ticks(c, acc, s.symbolId, 2, t0 - 18e4, t0); await sleep(220);
      if (!B.length || !A.length) continue; let j = 0; for (const a of A) { while (j + 1 < B.length && B[j + 1].t <= a.t) j++; if (B[j].t <= a.t) (R[session(t0)] = R[session(t0)] || []).push(a.p - B[j].p); }
    } catch (e) { await sleep(1500); } }
  return R;
}
async function m1(c, acc, s, fin) { const out = []; for (let f = fin - JOURS * 864e5; f < fin; f += 864e5) { try { out.push(...await CT.trendbars(c, acc, s.symbolId, 1, f, Math.min(fin, f + 864e5))); } catch (e) { } await sleep(300); } const vu = new Set(); return out.filter(b => !vu.has(b.t) && vu.add(b.t)); }
(async () => {
  const fin = Date.now(), res = { genere: new Date(fin).toISOString(), jours: JOURS, actifs: {} };
  for (const k of Object.keys(UP)) {
    const r = res.actifs[k] = { unite: UNITE[k] }, P = PIP[k];
    for (const [nom, acc] of [['alpine', ALP], ['upcomers', UP[k]]]) {
      const c = await CT.session(acc, false);
      try {
        const s = await sym(c, acc, k); if (!s) { r[nom] = { introuvable: true }; continue; }
        const sp = await spreads(c, acc, s, fin), B = await m1(c, acc, s, fin);
        r[nom] = { symbole: s.symbolName, commission: { type: COMM[s.commissionType] || s.commissionType, taux: s.preciseTradingCommissionRate != null ? +s.preciseTradingCommissionRate / 1e8 : null, min: s.preciseMinCommission != null ? +s.preciseMinCommission / 1e8 : null },
          swap: { long: s.swapLong, short: s.swapShort, triple: s.swapRollover3Days, calcul: s.swapCalculationType }, lot: +s.lotSize / 100, digits: s.digits,
          spread: Object.fromEntries(Object.entries(sp).map(([q, a]) => [q, { n: a.length, med: +(med(a) / P).toFixed(2), p90: +(pct(a, 0.9) / P).toFixed(2) }])), _m1: B };
        console.log(`[comp] ${k} ${nom} ${s.symbolName} : ${B.length} M1, spreads ${Object.keys(sp).join('/')}`);
      } catch (e) { r[nom] = { erreur: e.message.slice(0, 120) }; console.log(`[comp] ${k} ${nom} erreur ${e.message.slice(0, 80)}`); } finally { c.close(); }
    }
    const A = r.alpine && r.alpine._m1, U = r.upcomers && r.upcomers._m1;
    if (A && U) { const mU = new Map(U.map(b => [b.t, b])), paires = A.filter(b => mU.has(b.t)).map(b => [b, mU.get(b.t)]);
      const ec = med(paires.map(([a, u]) => u.c - a.c)), res2 = paires.map(([a, u]) => Math.abs(u.c - a.c - ec));
      const mH = paires.map(([a, u]) => Math.abs(u.h - a.h - ec)), mL = paires.map(([a, u]) => Math.abs(u.l - a.l - ec));
      const ra = paires.slice(1).map(([a, u], i) => [a.c - paires[i][0].c, u.c - paires[i][1].c]), mx = ra.reduce((s, [x]) => s + x, 0) / ra.length, my = ra.reduce((s, [, y]) => s + y, 0) / ra.length;
      const cor = ra.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / Math.sqrt(ra.reduce((s, [x]) => s + (x - mx) ** 2, 0) * ra.reduce((s, [, y]) => s + (y - my) ** 2, 0));
      r.prix = { bougies_communes: paires.length, bougies_alpine: A.length, bougies_upcomers: U.length, decalage_median: +(ec / P).toFixed(2), ecart_cloture_med: +(med(res2) / P).toFixed(2), ecart_cloture_p90: +(pct(res2, 0.9) / P).toFixed(2),
        ecart_meches_p90: +(pct([...mH, ...mL], 0.9) / P).toFixed(2), correlation_m1: +cor.toFixed(4), volume_med: { alpine: med(A.map(b => b.v)), upcomers: med(U.map(b => b.v)) } }; }
    if (r.alpine) delete r.alpine._m1; if (r.upcomers) delete r.upcomers._m1;
  }
  fs.writeFileSync(path.join('signals', 'comp_upcomers.json'), JSON.stringify(res, null, 1)); console.log(JSON.stringify(res));
})().catch(e => { console.error('[comp] échec', e.message); process.exit(1); });
