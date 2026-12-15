/* Backtest global de la stratégie principale sur ~6 mois, avec les données du compte Alpine (M1 → M5/H1), spread réel par heure et commission.
   Règles appliquées (état au 15/12) : setups 4-5★ retenus par les règles apprises ; obstacle majeur avant 2R = pas de trade ;
   gestion : BE à 1,5R, 25 % à 2R, le reste suit de cible en cible (72 h maxi) ; IV haute (or, BTC, pétrole) → BE 1R + sortie complète à 3R ;
   contre-tendance → risque 0,5 %, 50 % à 1R + BE, reste à la 1re cible ; liquidité collée au stop → risque 0,5 % ;
   risque 1 % (compte de 50 000 $), 10 trades / jour maxi, arrêt du jour à −2,5 % (journée de La Réunion).
   Non modélisé : filtre des annonces (pas d'historique), veille M5/M1 avant l'entrée, signaux des canaux. Usage : node verif/backtest_6mois.js /tmp/ct.json /tmp/iv.json */
const fs = require('fs'), SDO = require('../sdo.js'), ENGINE = require('../engine.js');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), IV = fs.existsSync(process.argv[3] || '') ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : {};
const RULES = (() => { try { return JSON.parse(fs.readFileSync('signals/rules.json', 'utf8')); } catch (e) { return {}; } })(), CUR = RULES.conditions || ENGINE.DEFAULT_RULES;
const CAP0 = 50000, JOUR = 864e5, hourR = t => (new Date(t).getUTCHours() + 4) % 24;
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const ivHaute = (sym, t) => { const L = IV[sym]; if (!Array.isArray(L)) return false; let k = -1; for (let j = 0; j < L.length && L[j][0] + JOUR <= t; j++) k = j; if (k < 20) return false;
  const H = L.slice(0, k).filter(x => x[0] > L[k][0] - 90 * JOUR).map(x => x[1]).sort((a, b) => a - b); return H.length >= 20 && L[k][1] > 1.15 * H[H.length >> 1]; };
/* gestion façon Olinvest : 20 % à 1R + BE, 50 % à TP2 (3, 4 ou 5R), le reste suit de cible en cible (stop sur la cible précédente), 72 h maxi */
function olv(B, c, tp2, p1 = 0.2, p2 = 0.5) { const dir = c.dir, e = c.e, R = c.risk || Math.abs(c.e - c.sl), C = (c.cibles || []).map(x => x.p).filter(p => (p - e) * dir > tp2 * R);
  let sl = c.sl, reste = 1, acq = 0, et = 0, k = 0; const n = Math.min(B.length, 864);
  for (let i = 0; i < n; i++) { const b = B[i], fav = dir > 0 ? (b.h - e) / R : (e - b.l) / R;
    if (dir > 0 ? b.l <= sl : b.h >= sl) return acq + reste * (sl - e) * dir / R;
    if (et === 0 && fav >= 1) { acq += p1; reste -= p1; sl = e; et = 1; }
    if (et === 1 && fav >= tp2) { acq += p2 * tp2; reste -= p2; et = 2; const nv = e + dir * (tp2 - 1) * R; if ((nv - sl) * dir > 0) sl = nv; }
    if (et === 2) while (k < C.length && (dir > 0 ? b.h >= C[k] : b.l <= C[k])) { const nv = k === 0 ? e + dir * tp2 * R : C[k - 1]; if ((nv - sl) * dir > 0) sl = nv; k++; } }
  return n ? acq + reste * (B[n - 1].c - e) * dir / R : 0; }
const S = [];
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1 ? X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })) : null, toB = a => a.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] }));
  const m5 = X.m5 ? toB(X.m5) : agr(m1, 3e5), h1all = X.h1 ? toB(X.h1) : agr(m1, 36e5);
  const spH = X.spread || {}, spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0, info = X.info || {};
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0; /* aller-retour, en prix par unité */
  let hIdx = 0, sd = null, b4 = 0, b1 = 0, ind = null; const lastKey = {};
  for (const DEC of [0, 1, 2]) { sd = null; hIdx = 0; for (const k in lastKey) delete lastKey[k];
  for (let i = 60 + DEC; i < m5.length - 12; i += 3) {
    const t = m5[i].t + 3e5; if (m5[i].t - m5[i - 24].t > 3 * 36e5) continue;
    let k = hIdx; while (k < h1all.length && h1all[k].t + 36e5 <= t) k++;
    if (k !== hIdx || !sd) { hIdx = k; if (hIdx < 300) continue; const h1 = h1all.slice(Math.max(0, hIdx - 1000), hIdx), h4 = SDO.resample(h1, 4);
      sd = SDO.analyze(h1, m5[i].c); b4 = ENGINE.lastBOS(h4, 2); b1 = ENGINE.lastBOS(h1, 3); ind = ENGINE.htf(h1, h4); }
    if (!sd) continue;
    const r = ENGINE.findSetups(m5.slice(i - 59, i + 1), sd, { bias4: b4, bias1: b1, mb: 0, walls: [], minRR: 2, hourReunion: hourR(t), ind, rules: CUR, garderObstacles: true, sym, corr: {}, flux: null, m5long: m5.slice(Math.max(0, i - 863), i + 1) });
    for (const c of r.cands) {
      const key = c.dir + '|' + c.zone.lo.toFixed(5); if (lastKey[key] && t - lastKey[key] < 4 * 36e5) continue; lastKey[key] = t;
      if (!c.base || ENGINE.etoiles(c.f).n < 4) continue;
      const sx = ENGINE.sorties(m5.slice(i + 1, i + 1 + 864), c, 864); if (!sx) continue;
      { const F = m5.slice(i + 1, i + 1 + 864); sx.olv3 = olv(F, c, 3); sx.olv4 = olv(F, c, 4); sx.olv5 = olv(F, c, 5); sx.olv5_65 = olv(F, c, 5, 0.2, 0.65); }
      const cout = ((spH[new Date(t).getUTCHours()] ?? spMed) + comm) / Math.abs(c.e - c.sl);
      S.push({ dec: DEC, sym, t, dir: c.dir, f: c.f, sx, cout, R: Math.abs(c.e - c.sl), iv: ivHaute(sym, t) });
    }
  } }
  console.error(`${sym} : ${m5.length} M5 (${new Date(m5[0].t).toISOString().slice(0, 10)} → ${new Date(m5[m5.length - 1].t).toISOString().slice(0, 10)}) · ${S.filter(s => s.sym === sym).length} setups 4-5★ · spread médian ${spMed} · commission A/R ${comm.toFixed(5)}`);
}
fs.writeFileSync('/tmp/bt6.json', JSON.stringify(S));
/* sélection et gestion comme en direct */
const trades = [];
for (const s of S.sort((a, b) => a.t - b.t)) {
  if (s.f.obst_majeur_2r) continue;
  const contre = !!s.f.htf_contre, x = s.sx; let r, gestion;
  if (contre) { r = x.contre; gestion = 'contre-tendance'; }
  else if (s.iv && ['XAUUSD', 'BTCUSD', 'USOIL'].includes(s.sym)) { r = x.fixe3; gestion = 'IV haute (3R)'; }
  else { r = x.excursion_max >= 2 ? 0.25 * 2 + 0.75 * x.suivi_be15 : x.suivi_be15; gestion = 'normale'; }
  const risque = contre || s.f.liq_proche ? 0.5 : 1;
  trades.push({ ...s, r: r - s.cout, risque, gestion });
}
/* limites journalières */
let cap = CAP0, pic = CAP0, dd = 0; const jour = {}, pris = [], mois = {};
for (const tr of trades.filter(x => x.dec === 0)) { const j = Math.floor((tr.t + 4 * 36e5) / JOUR); const J = jour[j] = jour[j] || { n: 0, pct: 0 };
  if (J.n >= 10 || J.pct <= -2.5) continue; J.n++; const pct = tr.r * tr.risque; J.pct += pct; pris.push({ ...tr, pct });
  const gain = CAP0 * pct / 100; cap += gain; pic = Math.max(pic, cap); dd = Math.min(dd, (cap - pic) / pic * 100);
  const m = new Date(tr.t).toISOString().slice(0, 7); const M = mois[m] = mois[m] || { n: 0, r: 0, usd: 0, g: 0 }; M.n++; M.r += tr.r; M.usd += gain; if (tr.r > 0.05) M.g++; }
const R = pris.map(x => x.r), G = R.filter(r => r > 0.05), P = R.filter(r => r < -0.05), BE = R.filter(r => r >= -0.05 && r <= 0.05);
const moy = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0, semaines = (pris[pris.length - 1].t - pris[0].t) / (7 * JOUR);
console.log(`\n================ BACKTEST GLOBAL — stratégie principale (${new Date(pris[0].t).toISOString().slice(0, 10)} → ${new Date(pris[pris.length - 1].t).toISOString().slice(0, 10)}, ${semaines.toFixed(1)} semaines) ================`);
console.log(`Trades : ${pris.length} (${(pris.length / semaines).toFixed(1)} / semaine) · gagnants ${G.length} (${(G.length / pris.length * 100).toFixed(0)} %) · break-even ${BE.length} (${(BE.length / pris.length * 100).toFixed(0)} %) · perdants ${P.length} (${(P.length / pris.length * 100).toFixed(0)} %)`);
console.log(`Gain moyen ${moy(G).toFixed(2)}R · perte moyenne ${moy(P).toFixed(2)}R · ratio gain/perte ${(moy(G) / Math.abs(moy(P))).toFixed(2)} · espérance ${moy(R).toFixed(3)}R par trade · profit factor ${(G.reduce((a, b) => a + b, 0) / Math.abs(P.reduce((a, b) => a + b, 0))).toFixed(2)}`);
console.log(`Coût moyen (spread + commission) : ${moy(pris.map(x => x.cout)).toFixed(3)}R par trade`);
console.log(`Compte 50 000 $ (risque fixe, sans réinvestir) : ${(cap - CAP0 >= 0 ? '+' : '') + (cap - CAP0).toFixed(0)} $ (${((cap - CAP0) / CAP0 * 100).toFixed(1)} %) · creux maximal ${dd.toFixed(1)} % · par mois en moyenne ${((cap - CAP0) / (semaines / 4.345)).toFixed(0)} $`);
console.log('\nPar mois :'); for (const [m, M] of Object.entries(mois)) console.log(`  ${m} : ${String(M.n).padStart(3)} trades · gagnants ${(M.g / M.n * 100).toFixed(0)} % · ${(M.r >= 0 ? '+' : '') + M.r.toFixed(1)}R · ${(M.usd >= 0 ? '+' : '') + M.usd.toFixed(0)} $`);
console.log('\nPar actif :'); for (const a of [...new Set(pris.map(x => x.sym))]) { const A = pris.filter(x => x.sym === a); console.log(`  ${a.padEnd(7)} ${String(A.length).padStart(3)} trades · gagnants ${(A.filter(x => x.r > 0.05).length / A.length * 100).toFixed(0)} % · moyen ${moy(A.map(x => x.r)).toFixed(2)}R · ${(A.reduce((s, x) => s + CAP0 * x.pct / 100, 0)).toFixed(0)} $`); }
console.log('\nPar gestion :'); for (const g of ['normale', 'IV haute (3R)', 'contre-tendance']) { const A = pris.filter(x => x.gestion === g); if (A.length) console.log(`  ${g.padEnd(16)} ${String(A.length).padStart(3)} trades · moyen ${moy(A.map(x => x.r)).toFixed(2)}R`); }
let ser = 0, pire = 0; for (const x of pris) { if (x.r < -0.05) { ser++; pire = Math.max(pire, ser); } else if (x.r > 0.05) ser = 0; } console.log(`\nPire série de pertes : ${pire} · jours stoppés à −2,5 % : ${Object.values(jour).filter(J => J.pct <= -2.5).length}`);
