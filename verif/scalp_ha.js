/* Backtest scalping M1 : bougies Heikin Ashi « cul plat » (3 bougies de suite sans mèche basse = achat ; sans mèche haute = vente),
   bandes de Bollinger (20, 2), RSI 14, sur les données M1 du compte Alpine (spread réel par heure + commission).
   Signaux testés :
     TENDANCE : 3 culs plats, clôture HA au-dessus de la moyenne de Bollinger, RSI entre 50 et 70 (miroir en vente) ;
     REBOND   : le prix a percé la bande basse avec un RSI < 30 dans les 10 dernières bougies, puis 3 culs plats (retour vers la moyenne) ;
     CASSURE  : bandes resserrées (largeur dans le quart le plus bas des 2 dernières heures), puis 3 culs plats qui clôturent au-dessus de la bande haute.
   Filtres optionnels : sens de l'EMA 200 M1, sens de l'EMA 50 M15, heures 7 h – 20 h UTC.
   Stop : sous le plus bas réel des 3 bougies − 0,1 ATR (stop ≥ 3 × coûts). Gestion : 50 % à 1R + BE (coûts compris), reste à 2R ou 3R, 60 min maxi.
   Résultats en R nets de coûts ; compte de 50 000 $ à 1 % de risque par trade. Usage : node verif/scalp_ha.js /tmp/ct.json */
const fs = require('fs');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), JOUR = 864e5, CAP0 = 50000;
const COUPE = Date.UTC(2026, 9, 1); /* réglage juin-sept, vérification oct-déc */
const TR = [];
for (const [sym, X] of Object.entries(D.symboles)) {
  const B = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })), n = B.length; if (n < 5000) continue;
  const spH = X.spread || {}, spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0, info = X.info || {};
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0;
  /* Heikin Ashi */
  const H = new Array(n); for (let i = 0; i < n; i++) { const b = B[i], c = (b.o + b.h + b.l + b.c) / 4, o = i ? (H[i - 1].o + H[i - 1].c) / 2 : (b.o + b.c) / 2; H[i] = { o, c, h: Math.max(b.h, o, c), l: Math.min(b.l, o, c) }; }
  const plat = (i, dir) => { const h = H[i], corps = Math.abs(h.c - h.o); if (!(corps > 0)) return false; return dir > 0 ? h.c > h.o && (Math.min(h.o, h.c) - h.l) <= 0.05 * corps : h.c < h.o && (h.h - Math.max(h.o, h.c)) <= 0.05 * corps; };
  /* Bollinger 20,2 sur la clôture réelle, RSI 14, ATR 14, EMA 200 M1, EMA 50 M15 */
  const mid = new Float64Array(n), sd = new Float64Array(n), rsi = new Float64Array(n), atr = new Float64Array(n), e200 = new Float64Array(n), e50m15 = new Float64Array(n);
  let s = 0, s2 = 0; for (let i = 0; i < n; i++) { s += B[i].c; s2 += B[i].c * B[i].c; if (i >= 20) { s -= B[i - 20].c; s2 -= B[i - 20].c * B[i - 20].c; } const k = Math.min(i + 1, 20); mid[i] = s / k; sd[i] = Math.sqrt(Math.max(0, s2 / k - mid[i] * mid[i])); }
  let ag = 0, al = 0; for (let i = 1; i < n; i++) { const d = B[i].c - B[i - 1].c, g = Math.max(0, d), l = Math.max(0, -d); if (i <= 14) { ag += g / 14; al += l / 14; } else { ag = (ag * 13 + g) / 14; al = (al * 13 + l) / 14; } rsi[i] = al ? 100 - 100 / (1 + ag / al) : 100; }
  let a = 0; for (let i = 0; i < n; i++) { const tr = i ? Math.max(B[i].h - B[i].l, Math.abs(B[i].h - B[i - 1].c), Math.abs(B[i].l - B[i - 1].c)) : B[i].h - B[i].l; a = i < 14 ? (a * i + tr) / (i + 1) : (a * 13 + tr) / 14; atr[i] = a; }
  let E = B[0].c; for (let i = 0; i < n; i++) { E += (B[i].c - E) * 2 / 201; e200[i] = E; }
  { let E15 = B[0].c, last = -1; for (let i = 0; i < n; i++) { const k = Math.floor(B[i].t / 9e5); if (k !== last && i) { E15 += (B[i - 1].c - E15) * 2 / 51; last = k; } e50m15[i] = E15; } }
  const larg = i => 4 * sd[i] / mid[i];
  const gerer = (i0, dir, e, sl, cible, cout) => { const R = Math.abs(e - sl); let stop = sl, moitie = false, acq = 0;
    for (let i = i0; i < Math.min(n, i0 + 60); i++) { const b = B[i], fav = dir > 0 ? (b.h - e) / R : (e - b.l) / R;
      if (dir > 0 ? b.l <= stop : b.h >= stop) return acq + (moitie ? 0.5 : 1) * (stop - e) * dir / R - cout;
      if (!moitie && fav >= 1) { moitie = true; acq = 0.5; stop = e + dir * cout * R; }
      if (fav >= cible) return acq + (moitie ? 0.5 : 1) * cible - cout; }
    const z = B[Math.min(n, i0 + 60) - 1]; return acq + (moitie ? 0.5 : 1) * (z.c - e) * dir / R - cout; };
  let occupe = 0;
  for (let i = 220; i < n - 61; i++) {
    const b = B[i], hr = new Date(b.t).getUTCHours(), wd = new Date(b.t).getUTCDay(); if (wd === 0 || wd === 6) continue;
    if (B[i].t - B[i - 3].t > 5 * 6e4) continue; /* trou de données */
    for (const dir of [1, -1]) {
      if (!(plat(i, dir) && plat(i - 1, dir) && plat(i - 2, dir)) || plat(i - 3, dir)) continue; /* exactement la 3e bougie plate */
      const types = [];
      if (dir > 0 ? H[i].c > mid[i] && rsi[i] > 50 && rsi[i] < 70 : H[i].c < mid[i] && rsi[i] < 50 && rsi[i] > 30) types.push('TENDANCE');
      let perce = false; for (let k = i - 10; k < i - 2; k++) if (dir > 0 ? B[k].l < mid[k] - 2 * sd[k] && rsi[k] < 30 : B[k].h > mid[k] + 2 * sd[k] && rsi[k] > 70) perce = true; if (perce) types.push('REBOND');
      { const W = []; for (let k = i - 120; k < i - 3; k++) W.push(larg(k)); W.sort((x, y) => x - y); if (larg(i - 3) <= W[W.length >> 2] && (dir > 0 ? B[i].c > mid[i] + 2 * sd[i] : B[i].c < mid[i] - 2 * sd[i])) types.push('CASSURE'); }
      if (!types.length) continue;
      const e = b.c, ext = dir > 0 ? Math.min(B[i].l, B[i - 1].l, B[i - 2].l) : Math.max(B[i].h, B[i - 1].h, B[i - 2].h), sl = ext - dir * 0.1 * atr[i], R = Math.abs(e - sl);
      const coutPx = (spH[hr] ?? spMed) + comm; if (!(R > 0) || R < 3 * coutPx) continue;
      const cout = coutPx / R;
      for (const ty of types) TR.push({ sym, t: b.t, hr, dir, type: ty, R, cout, ema200: dir > 0 ? e > e200[i] : e < e200[i], ema15: dir > 0 ? e > e50m15[i] : e < e50m15[i], sess: hr >= 7 && hr < 20, occ: b.t < occupe,
        r2: gerer(i + 1, dir, e, sl, 2, cout), r3: gerer(i + 1, dir, e, sl, 3, cout) });
      occupe = b.t + 10 * 6e4;
    }
  }
  console.error(`${sym} : ${n} M1 · ${TR.filter(x => x.sym === sym).length} signaux`);
}
const sem = (Math.max(...TR.map(x => x.t)) - Math.min(...TR.map(x => x.t))) / (7 * JOUR);
const st = (A, k) => { if (!A.length) return '   0'; const R = A.map(x => x[k]), s = R.reduce((p, q) => p + q, 0); let c = 0, pic = 0, dd = 0, ser = 0, pire = 0; for (const r of R) { c += r; pic = Math.max(pic, c); dd = Math.min(dd, c - pic); if (r < -0.05) { ser++; pire = Math.max(pire, ser); } else if (r > 0.05) ser = 0; }
  return `${String(A.length).padStart(5)} (${(A.length / sem).toFixed(0)}/sem) · gagnants ${(R.filter(r => r > 0.05).length / R.length * 100).toFixed(0)} % · moyen ${(s / R.length >= 0 ? '+' : '') + (s / R.length).toFixed(3)}R · 50k ${(s * 500 >= 0 ? '+' : '') + (s * 500).toFixed(0)} $ · creux ${(dd * 1).toFixed(0)}R · pire série ${pire}`; };
for (const ty of ['TENDANCE', 'REBOND', 'CASSURE']) {
  const T = TR.filter(x => x.type === ty && !x.occ);
  console.log(`\n================ ${ty} ================`);
  for (const [nom, f] of [['sans filtre', () => true], ['heures 7-20 h UTC', x => x.sess], ['+ EMA200 M1', x => x.sess && x.ema200], ['+ EMA50 M15', x => x.sess && x.ema15], ['+ EMA200 M1 + EMA50 M15', x => x.sess && x.ema200 && x.ema15]])
    for (const k of ['r2', 'r3']) { const A = T.filter(f); console.log(`  ${(nom + ' · reste à ' + k.slice(1) + 'R').padEnd(40)} juin-sept ${st(A.filter(x => x.t < COUPE), k)}\n  ${''.padEnd(40)} oct-déc   ${st(A.filter(x => x.t >= COUPE), k)}`); }
  for (const s of [...new Set(T.map(x => x.sym))]) console.log(`  ${s.padEnd(7)} (7-20 h, EMA200+EMA15, 2R) ${st(T.filter(x => x.sym === s && x.sess && x.ema200 && x.ema15), 'r2')}`);
}
fs.writeFileSync('/tmp/scalp.json', JSON.stringify(TR));
