/* Backtest « conditions réelles » de la stratégie principale (demande de Pierre du 15/12) : rejoue minute par minute ce que fait le bot.
   Setups : moteur actuel (règles apprises, 4-5★, pas d'obstacle majeur avant 2R).
   Entrée : rejet M15 confirmé (règle active), au marché, stop zone ; veille 340 min ; liquidité collée au stop → attente du sweep puis
   nouvelle confirmation ; stop au-delà du Fibonacci 0,764 (or) / 0,886 (autres) quand il s'applique.
   Filtres : session asiatique, 15 min avant kill zone, annonces fortes (calendrier reconstitué : NFP, CPI, FOMC, BCE), contre-tendance
   (structure H4 contraire → 0,5 %), EMA200 H1 contre → 0,5 %.
   Gestion : normale (25 % à 2R, BE 1,5R, reste qui suit les cibles, 72 h), pétrole (50 % à 1R + BE), IV haute or/BTC/pétrole (BE 1R, tout à 3R),
   contre-tendance (50 % à 1R + BE, reste à la 1re cible). Variante Alpine : fermeture 10 min avant une annonce forte.
   Sortie : une ligne par trade avec les résultats de chaque gestion ; la simulation du compte (limite du jour, trades inverses) se fait ensuite.
   Usage : node verif/backtest_reel.js /tmp/ct.json /tmp/iv.json */
const fs = require('fs'), SDO = require('../sdo.js'), ENGINE = require('../engine.js');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), IV = fs.existsSync(process.argv[3] || '') ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : {};
const RULES = JSON.parse(fs.readFileSync('signals/rules.json', 'utf8')), CUR = RULES.conditions || ENGINE.DEFAULT_RULES, ENT = RULES.entree || {};
const ANN = JSON.parse(fs.readFileSync('verif/annonces_hist.json', 'utf8')).annonces;
const JOUR = 864e5, hourR = t => (new Date(t).getUTCHours() + 4) % 24, DEC = +(process.env.DEC || 0);
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const ivHaute = (sym, t) => { const L = IV[sym]; if (!Array.isArray(L)) return false; let k = -1; for (let j = 0; j < L.length && L[j][0] + JOUR <= t; j++) k = j; if (k < 20) return false;
  const H = L.slice(0, k).filter(x => x[0] > L[k][0] - 90 * JOUR).map(x => x[1]).sort((a, b) => a - b); return H.length >= 20 && L[k][1] > 1.15 * H[H.length >> 1]; };
const devises = sym => ({ EURUSD: ['USD', 'EUR'], GER40: ['EUR', 'USD'] })[sym] || ['USD'];

/* gestion d'un trade sur M5 ; coupe = index de bougie où l'on ferme au marché (annonce), ou -1 */
function gerer(B, e, sl, R, dir, C, mode, coupe, nMax = 864, OB = null) {
  const n = Math.min(B.length, nMax); let reste = 1, acq = 0, tp1 = false, k = 0, et2 = false, k2 = 0;
  /* variantes demandées le 15/12 : « olvX » = 20 % à 1R + BE, 50 % à XR (stop à X−1 R), le reste suit les cibles au-delà ; « 1R50 » / « 1R25 » / « 1R20 » = TP1 à 1R + BE puis le reste suit */
  const OLV = /^olv(\d)$/.exec(mode), V1 = /^1R(\d\d)(t2)?$/.exec(mode), VB = /^p(\d\d)be(\d+)$/.exec(mode); /* 19/12 : « p25be15 » = 25 % à 1R, BE seulement à 1,5R, le reste suit les cibles */
  if (OLV) { const tp2 = +OLV[1], Co = C.filter(p => (p - e) * dir > tp2 * R);
    for (let i = 0; i < n; i++) { const b = B[i];
      if (i === coupe) return { r: acq + reste * (b.o - e) * dir / R, i, sortie: 'annonce' };
      if (dir > 0 ? b.l <= sl : b.h >= sl) return { r: acq + reste * (sl - e) * dir / R, i, sortie: 'stop' };
      const fav = dir > 0 ? (b.h - e) / R : (e - b.l) / R;
      if (!tp1 && fav >= 1) { acq += 0.2; reste -= 0.2; sl = e; tp1 = true; }
      if (tp1 && !et2 && fav >= tp2) { acq += 0.5 * tp2; reste -= 0.5; et2 = true; const nv = e + dir * (tp2 - 1) * R; if ((nv - sl) * dir > 0) sl = nv; }
      if (et2) while (k2 < Co.length && (dir > 0 ? b.h >= Co[k2] : b.l <= Co[k2])) { const nv = k2 === 0 ? e + dir * tp2 * R : Co[k2 - 1]; if ((nv - sl) * dir > 0) sl = nv; k2++; } }
    return n ? { r: acq + reste * (B[n - 1].c - e) * dir / R, i: n - 1, sortie: 'fin' } : null; }
  /* 21/12 (Pierre) : gestions calées sur l'obstacle (OB = { pres: distance en R du bord de l'obstacle, loin: distance en R de son autre bord }) :
     « ob25 » = 25 % un peu avant l'obstacle (bord − 0,1R, au moins 1R) + BE à ce moment ; « obbe » = 25 % à 1R, BE seulement quand l'obstacle est franchi */
  if (mode === 'ob25' || mode === 'obbe') { if (!OB) return null; const r1 = mode === 'ob25' ? Math.max(1, OB.pres - 0.1) : 1, be = mode === 'ob25' ? r1 : Math.max(1, OB.loin);
    for (let i = 0; i < n; i++) { const b = B[i];
      if (i === coupe) return { r: acq + reste * (b.o - e) * dir / R, i, sortie: 'annonce' };
      if (dir > 0 ? b.l <= sl : b.h >= sl) return { r: acq + reste * (sl - e) * dir / R, i, sortie: 'stop' };
      const fav = dir > 0 ? (b.h - e) / R : (e - b.l) / R;
      if (!tp1 && fav >= r1) { acq += 0.25 * r1; reste -= 0.25; tp1 = true; }
      if (fav >= be && (sl - e) * dir < 0) sl = e;
      while (k < C.length && (dir > 0 ? b.h >= C[k] : b.l <= C[k])) { const nv = k === 0 ? e + dir * R : C[k - 1]; if ((nv - sl) * dir > 0) sl = nv; k++; } }
    return n ? { r: acq + reste * (B[n - 1].c - e) * dir / R, i: n - 1, sortie: '72 h' } : null; }
  const P = VB ? { be: +VB[2] / (VB[2].length > 1 ? 10 : 1), r1: 1, p1: +VB[1] / 100 } : V1 ? { be: 1, r1: 1, p1: +V1[1] / 100, t2: !!V1[2] } : mode === 'petrole' ? { be: 1, r1: 1, p1: 0.5 } : mode === 'iv' ? { be: 1, r1: 0, p1: 0, fin: 3 } : mode === 'contre' ? { be: 1, r1: 1, p1: 0.5, cible: C[0] != null ? C[0] : e + dir * 2 * R } : { be: RULES.be_r || 1.5, r1: RULES.tp1_r || 2, p1: RULES.tp1_part ?? 0.25 };
  for (let i = 0; i < n; i++) { const b = B[i];
    if (i === coupe) return { r: acq + reste * (b.o - e) * dir / R, i, sortie: 'annonce' };
    if (dir > 0 ? b.l <= sl : b.h >= sl) return { r: acq + reste * (sl - e) * dir / R, i, sortie: 'stop' };
    const fav = dir > 0 ? (b.h - e) / R : (e - b.l) / R;
    if (P.fin && fav >= P.fin) return { r: acq + reste * P.fin, i, sortie: '3R' };
    if (P.cible != null && tp1 && (dir > 0 ? b.h >= P.cible : b.l <= P.cible)) return { r: acq + reste * Math.abs(P.cible - e) / R, i, sortie: 'cible' };
    if (!tp1 && P.p1 && fav >= P.r1) { acq += P.p1 * P.r1; reste -= P.p1; tp1 = true; }
    if (fav >= P.be && (sl - e) * dir < 0) sl = e;
    if (P.t2 && fav >= 2 && (sl - e) * dir < R) sl = e + dir * R; /* 22/12 : à 2R, stop remonté à +1R */
    if (mode !== 'contre' && mode !== 'iv') while (k < C.length && (dir > 0 ? b.h >= C[k] : b.l <= C[k])) { const nv = k === 0 ? e + dir * R : C[k - 1]; if ((nv - sl) * dir > 0) sl = nv; k++; }
  }
  return n ? { r: acq + reste * (B[n - 1].c - e) * dir / R, i: n - 1, sortie: '72 h' } : null;
}

const T = [], REFUS = {};
const refus = m => { REFUS[m] = (REFUS[m] || 0) + 1; };
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })), m5 = agr(m1, 3e5), h1all = agr(m1, 36e5);
  /* Fibonacci 0,786 par unité de temps (demande du 15/12) : dernière impulsion (pivot 3/3) avant le contact avec la zone */
  const FTF = { M5: m5, M15: agr(m1, 9e5), M30: agr(m1, 18e5), H1: h1all }, FIBR = +(process.env.FIB_RATIO || 0.786);
  const avant = (B, t) => { let lo = 0, hi = B.length; while (lo < hi) { const m = (lo + hi) >> 1; if (B[m].t < t) lo = m + 1; else hi = m; } return lo; };
  const fib786 = (B, tFin, dir, ms) => { const j = avant(B, tFin - ms + 1); /* bougies closes avant tFin */ const a = Math.max(3, j - 300); let ph = -1, pl = -1;
    for (let q = j - 4; q >= a && (ph < 0 || pl < 0); q--) { const w = B.slice(q - 3, q + 4); if (w.length < 7) continue;
      if (ph < 0 && B[q].h === Math.max(...w.map(x => x.h))) ph = q; if (pl < 0 && B[q].l === Math.min(...w.map(x => x.l))) pl = q; }
    if (ph < 0 || pl < 0) return null; const hi = B[ph].h, lo = B[pl].l;
    if (dir > 0 ? pl > ph : ph > pl) return null; /* achat : creux puis sommet (impulsion haussière) ; vente : sommet puis creux */
    return dir > 0 ? hi - FIBR * (hi - lo) : lo + FIBR * (hi - lo); };
  const spH = X.spread || {}, spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0, info = X.info || {};
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0;
  const i1 = t => { let lo = 0, hi = m1.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (m1[m].t < t) lo = m + 1; else hi = m; } return lo; };
  let hIdx = 0, sd = null, b4 = 0, b1 = 0, ind = null; const lastKey = {}, setups = [];
  for (let i = 60 + DEC; i < m5.length - 12; i += 3) {
    const t = m5[i].t + 3e5; if (m5[i].t - m5[i - 24].t > 3 * 36e5) continue;
    let k = hIdx; while (k < h1all.length && h1all[k].t + 36e5 <= t) k++;
    if (k !== hIdx || !sd) { hIdx = k; if (hIdx < 300) continue; const h1 = h1all.slice(Math.max(0, hIdx - 1000), hIdx), h4 = SDO.resample(h1, 4);
      sd = SDO.analyze(h1, m5[i].c); b4 = ENGINE.lastBOS(h4, 2); b1 = ENGINE.lastBOS(h1, 3); ind = ENGINE.htf(h1, h4);
      /* 19/12 (Pierre) : zones M30 / M15 en plus (ZONES_LTF=M30,M15) — fraîches ou non, 3 de chaque côté au plus, dans 4 ATR jour */
      if (sd && process.env.ZONES_LTF) { const px = m5[i].c, rg = 4 * (sd.atrD || 0);
        for (const tf of process.env.ZONES_LTF.split(',')) { const B = FTF[tf]; if (!B) continue; const jj = avant(B, t - (tf === 'M30' ? 18e5 : 9e5) + 1); const Bs = B.slice(Math.max(0, jj - 600), jj); if (Bs.length < 120) continue;
          const zs = SDO.detect(Bs, tf, 2).zones.map(z => ({ ...z, q: 0.5 + (z.fresh ? 1 : 0) + (z.fvg ? 1 : 0) }));
          const dem = zs.filter(z => z.type === 'demand' && z.lo < px && px - z.hi < rg).sort((a, b) => b.hi - a.hi).slice(0, 3), sup = zs.filter(z => z.type === 'supply' && z.hi > px && z.lo - px < rg).sort((a, b) => a.lo - b.lo).slice(0, 3);
          for (const z of [...dem, ...sup]) if (!sd.zones.some(k => k.type === z.type && z.lo <= k.hi && z.hi >= k.lo)) sd.zones.push(z); } } }
    if (!sd) continue;
    const r = ENGINE.findSetups(m5.slice(i - 59, i + 1), sd, { bias4: b4, bias1: b1, mb: 0, walls: [], minRR: 2, hourReunion: hourR(t), ind, rules: CUR, garderObstacles: true, sym, corr: {}, flux: null, m5long: m5.slice(Math.max(0, i - 863), i + 1) });
    for (const c of r.cands) {
      const key = c.dir + '|' + c.zone.lo.toFixed(5); if (lastKey[key] && t - lastKey[key] < 6 * 36e5) continue; lastKey[key] = t;
      if (!c.base || ENGINE.etoiles(c.f).n < +(process.env.ETOILES_MIN || 4)) continue;
      if (c.f.obst_majeur_2r && !process.env.AVEC_OBSTACLE) { refus('obstacle majeur avant 2R'); continue; }
      setups.push({ t, c, sd, et: ENGINE.etoiles(c.f).n });
    }
  }
  for (const { t, c, sd, et } of setups) {
    const dir = c.dir, z = c.zone, j0 = i1(t - 30 * 6e4), j1 = Math.min(m1.length, i1(t) + 340);
    if (j1 - j0 < 60) continue;
    const W = m1.slice(j0, j1), dansZone = b => dir > 0 ? b.l <= z.hi : b.h >= z.lo;
    const debut = W.findIndex(b => b.t >= t - 5 * 6e4 && dansZone(b)); if (debut < 0) { refus('prix pas venu dans la zone'); continue; }
    let fin = W.length; for (let k = debut; k < W.length; k++) if (dir > 0 ? W[k].c < c.sl : W[k].c > c.sl) { fin = k; break; } /* invalidation : clôture au-delà du stop */
    /* rejet M15 confirmé à partir de l'index « depuis » ; renvoie l'index M1 de clôture de la bougie de confirmation */
    const confirme = (depuis, P = 9e5) => { const M = []; for (let k = Math.max(0, depuis - 15); k < fin; k++) { const b = W[k], q = Math.floor(b.t / P) * P, Z = M[M.length - 1];
        if (Z && Z.t === q) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.k = k; } else M.push({ t: q, o: b.o, h: b.h, l: b.l, c: b.c, k }); }
      let rj = null; for (const m of M) { if (m.k < depuis || m.t + P - 6e4 > W[m.k].t) continue; /* bougie complète et close après « depuis » */
        if (rj && m.t > rj.t && (dir > 0 ? m.c > rj.h : m.c < rj.l)) return m.k;
        if (!rj && (dir > 0 ? m.l <= z.hi && m.c > z.hi && m.c > m.o : m.h >= z.lo && m.c < z.lo && m.c < m.o)) rj = m; }
      return -1; };
    /* rejet M15 simple (sans attendre la bougie suivante) : clôture de la bougie de rejet */
    const rejet = depuis => { const M = []; for (let k = Math.max(0, depuis - 15); k < fin; k++) { const b = W[k], q = Math.floor(b.t / 9e5) * 9e5, Z = M[M.length - 1];
        if (Z && Z.t === q) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.k = k; } else M.push({ t: q, o: b.o, h: b.h, l: b.l, c: b.c, k }); }
      for (const m of M) { if (m.k < depuis || m.t + 9e5 - 6e4 > W[m.k].t) continue;
        if (dir > 0 ? m.l <= z.hi && m.c > z.hi && m.c > m.o : m.h >= z.lo && m.c < z.lo && m.c < m.o) return m.k; }
      return -1; };
    const ENTREES = (process.env.ENTREES || 'confirme').split(',');
    const tol = 0.15 * (z.hi - z.lo), FIBS = {}; for (const [nomTF, B] of Object.entries(FTF)) { const ms = { M5: 3e5, M15: 9e5, M30: 18e5, H1: 36e5 }[nomTF], lv = fib786(B, W[debut].t, dir, ms); if (lv != null && lv >= z.lo - tol && lv <= z.hi + tol) FIBS[nomTF] = lv; }
    const FL = Object.values(FIBS), fibLv = FL.length ? Math.min(Math.max(FL.reduce((a, b) => a + b, 0) / FL.length, z.lo), z.hi) : null;
    for (const EN of ENTREES) {
    const declenche = EN === 'rejet' ? rejet : EN === 'confirme5a' ? (d => confirme(d, 3e5)) : confirme, rf = m => refus(ENTREES.length > 1 ? `${EN} : ${m}` : m);
    if (EN === 'fib' && fibLv == null) { rf('pas de 0,786 dans la zone'); continue; }
    let kE = EN === 'contact' ? debut : EN === 'fib' ? W.findIndex((b, k) => k >= debut && k < fin && (dir > 0 ? b.l <= fibLv : b.h >= fibLv)) : declenche(debut); if (kE < 0) { rf('pas de déclenchement'); continue; }
    let sl = EN === 'contact' || EN === 'fib' ? (dir > 0 ? z.lo : z.hi) - dir * 0.1 * (z.hi - z.lo) : c.sl, note = [];
    /* 19/12 : M5 confirmé + stop resserré (comme la veille) : au-delà de l'extrême atteint dans la zone, + max(½ range M1 médian, 5 % du risque de zone), jamais au-delà du stop de zone */
    if (EN === 'confirme5a') { let ex = null; for (let k = debut; k <= kE; k++) ex = ex == null ? (dir > 0 ? W[k].l : W[k].h) : (dir > 0 ? Math.min(ex, W[k].l) : Math.max(ex, W[k].h));
      const rg = W.slice(Math.max(0, kE - 30), kE).map(b => b.h - b.l).sort((a, b) => a - b), rng = rg[rg.length >> 1] || 0, ns = ex - dir * Math.max(rng * 0.5, Math.abs(W[kE].c - c.sl) * 0.05);
      if (dir > 0 ? ns > sl : ns < sl) sl = ns; }
    /* liquidité non prise collée au stop (mode « attendre le sweep ») */
    const atr = sd.atr || 0, recent = W.slice(Math.max(0, kE - 120), kE + 1);
    const pool = atr ? (sd.liq || []).filter(q => { const dd = dir > 0 ? sl - q.p : q.p - sl; return dd >= -0.3 * atr && dd <= 0.5 * atr && !recent.some(b => dir > 0 ? b.l < q.p : b.h > q.p); }).sort((a, b) => Math.abs(a.p - sl) - Math.abs(b.p - sl))[0] : null;
    if (pool && RULES.gestion_liquidite === 'attendre_sweep' && EN !== 'contact' && EN !== 'fib') {
      const ks = W.findIndex((b, k) => k > kE && k < fin && (dir > 0 ? b.l < pool.p : b.h > pool.p));
      if (ks < 0) { rf('liquidité collée au stop jamais balayée'); continue; }
      kE = declenche(ks); if (kE < 0) { rf('pas de nouvelle confirmation après le sweep'); continue; } note.push('après sweep');
    }
    const prox = dir > 0 ? z.hi : z.lo, e = EN === 'fib' ? (dir > 0 ? Math.min(fibLv, W[kE].o) : Math.max(fibLv, W[kE].o)) : EN === 'contact' ? (W[kE - 1] ? (dir > 0 ? Math.min(prox, W[kE - 1].c) : Math.max(prox, W[kE - 1].c)) : prox) : W[kE].c, tE = EN === 'contact' || EN === 'fib' ? W[kE].t : W[kE].t + 6e4;
    /* stop au-delà du Fibonacci */
    const FB = ENGINE.fibCheck(z, dir, sd);
    if (FB.hit && atr) { const L = FB.hit, Rf = L.hi - L.lo, ratio = sym === 'XAUUSD' ? 0.764 : 0.886, f = dir > 0 ? L.hi - ratio * Rf : L.lo + ratio * Rf;
      if ((dir > 0 ? sl > f - 0.1 * atr : sl < f + 0.1 * atr) && (dir > 0 ? f < e : f > e)) { const nsl = f - dir * 0.1 * atr, nr = Math.abs(e - nsl), loin = Math.max(0, ...(c.cibles || []).map(x => (x.p - e) * dir));
        if (loin >= 2 * nr) { sl = nsl; note.push('stop Fibonacci'); } } }
    if (process.env.STOP_X && +process.env.STOP_X !== 1) { sl = e - dir * Math.abs(e - sl) * +process.env.STOP_X; note.push(`stop ×${process.env.STOP_X}`); } /* 19/12 : stop élargi, lot réduit (même risque) */
    /* 21/12 (Upcomers BTC : 1 BTC minimum) : STOP_MAX en prix ; STOP_MODE=filtre → trade pris seulement si le stop naturel ≤ STOP_MAX ; force → stop ramené à STOP_MAX */
    if (process.env.STOP_MAX && Math.abs(e - sl) > +process.env.STOP_MAX) { if (process.env.STOP_MODE === 'force') { sl = e - dir * +process.env.STOP_MAX; note.push('stop plafonné'); } else { rf('stop au-delà du plafond'); continue; } }
    const R = Math.abs(e - sl); if (!(R > 0) || (dir > 0 ? e <= sl : e >= sl)) { rf('stop incohérent'); continue; }
    /* filtres au moment de l'entrée */
    const h = new Date(tE).getUTCHours(), SA = ENT.sans_asie_utc;
    if (!process.env.AVEC_ASIE && Array.isArray(SA) && h >= SA[0] && h < SA[1]) { rf('session asiatique'); continue; }
    if (ENGINE.killzones(tE).avant) { rf('15 min avant une kill zone'); continue; }
    if (ANN.some(a => tE >= a.t - 60 * 6e4 && tE <= a.t + 30 * 6e4 && devises(sym).includes(a.devise))) { rf('annonce forte'); continue; }
    const contre = !!c.f.htf_contre; if (contre && RULES.contre_tendance === false) { rf('contre-tendance coupée'); continue; }
    const raisons = []; if (contre) raisons.push('contre H4'); if (c.f.ema200_h1_aligne === 0) raisons.push('contre EMA200 H1'); if (c.f.flux_contre) raisons.push('flux contre');
    let C = (c.cibles || []).map(x => x.p).filter(p => (p - e) * dir >= 2 * R).sort((a, b) => dir * (a - b)); if (!C.length) C = [3, 5].map(k => e + dir * k * R);
    const ke = i1(tE), fut = agr(m1.slice(ke, ke + 120 * 60), 3e5);
    const proch = ANN.filter(a => a.t > tE && a.t < tE + 120 * 36e5 && devises(sym).includes(a.devise))[0], coupe = proch ? fut.findIndex(b => b.t + 3e5 > proch.t - 10 * 6e4) : -1;
    const cout = ((spH[new Date(tE).getUTCHours()] ?? spMed) + comm) / R, iv = ['XAUUSD', 'BTCUSD', 'USOIL'].includes(sym) && ivHaute(sym, tE);
    const base = sym === 'USOIL' ? 'petrole' : 'normale', G = {};
    for (const mode of [base, 'iv', 'contre']) for (const [suf, cp] of [['', -1], ['_alp', coupe]]) { const g = gerer(fut, e, sl, R, dir, C, mode, cp); if (g) G[(mode === base ? 'normale' : mode) + suf] = { r: +(g.r - cout).toFixed(3), fin: fut[g.i].t + 3e5, sortie: g.sortie }; }
    /* 16/12 (Pierre) : sorties anticipées sur signe de retournement, une fois +1R atteint ; on ferme le reste à l'ouverture de la bougie M5 suivante.
       ch = cassure du dernier creux (achat) / sommet (vente) M15 ; zr = rejet M15 confirmé sur une zone SDO opposée ; st = 12 h sans nouveau plus haut */
    const SORT = { ch: -1, zr: -1, st: -1, zr2: -1 }; let rj2 = null; { let mf = 0, kmf = 0, dern = null; const M15 = []; const opp = (sd.zones || []).filter(z => (z.type === 'demand') !== (dir > 0) && (dir > 0 ? z.lo > e : z.hi < e));
      let rjz = null;
      for (let i = 0; i < Math.min(fut.length, 864); i++) { const b = fut[i], f = dir * ((dir > 0 ? b.h : b.l) - e) / R; if (f > mf) { mf = f; kmf = i; }
        const q = Math.floor(b.t / 9e5) * 9e5, Z = M15[M15.length - 1]; if (Z && Z.t === q) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.i = i; } else M15.push({ t: q, o: b.o, h: b.h, l: b.l, c: b.c, i });
        if (SORT.st < 0 && mf >= 1 && i - kmf >= 144) SORT.st = i + 1;
        const fin15 = (b.t + 3e5) % 9e5 === 0 && M15.length >= 5; if (!fin15) continue; const c = M15[M15.length - 1], n = M15.length;
        const piv = M15[n - 3], ok = n >= 5 && (dir > 0 ? piv.l < M15[n - 4].l && piv.l < M15[n - 5].l && piv.l < M15[n - 2].l && piv.l < c.l : piv.h > M15[n - 4].h && piv.h > M15[n - 5].h && piv.h > M15[n - 2].h && piv.h > c.h);
        if (ok) dern = dir > 0 ? piv.l : piv.h;
        if (SORT.ch < 0 && mf >= 1 && dern != null && (dir > 0 ? c.c < dern : c.c > dern)) SORT.ch = i + 1;
        if (SORT.zr < 0 && mf >= 1) { if (rjz && (dir > 0 ? c.c < rjz.l : c.c > rjz.h)) SORT.zr = i + 1;
          else if (!rjz && opp.some(z => dir > 0 ? c.h >= z.lo && c.c < z.lo && c.c < c.o : c.l <= z.hi && c.c > z.hi && c.c > c.o)) rjz = c; }
        /* 22/12 : retournement réactif — bougie M15 qui touche la zone opposée (dedans ou au-delà) et clôture dans le sens du rejet, puis clôture au-delà de son extrême */
        if (SORT.zr2 < 0 && mf >= 1) { if (rj2 && (dir > 0 ? c.c < rj2.l : c.c > rj2.h)) SORT.zr2 = i + 1;
          else if (opp.some(z => dir > 0 ? c.h >= z.lo && c.c < c.o : c.l <= z.hi && c.c > c.o)) rj2 = c; } } }
    for (const [cle, ix] of Object.entries(SORT)) for (const [mode, nom] of [[base, 'normale'], ['olv3', 'olv3'], ['1R25', '1R25'], ['1R25t2', '1R25t2']]) { const cp = coupe >= 0 && ix >= 0 ? Math.min(coupe, ix) : ix >= 0 ? ix : coupe;
      const g = gerer(fut, e, sl, R, dir, C, mode, cp); if (g) G[`${nom}_${cle}_alp`] = { r: +(g.r - cout).toFixed(3), fin: fut[g.i].t + 3e5, sortie: g.sortie === 'annonce' && cp === ix && ix >= 0 ? 'retournement' : g.sortie }; }
    for (const mode of ['olv3', 'olv5', '1R50', '1R25', '1R25t2', '1R20', 'p25be15', 'p25be2', 'p20be15']) for (const [suf, cp] of [['', -1], ['_alp', coupe]]) { const g = gerer(fut, e, sl, R, dir, C, mode, cp); if (g) G[mode + suf] = { r: +(g.r - cout).toFixed(3), fin: fut[g.i].t + 3e5, sortie: g.sortie }; }
    for (const [suf, cp] of [['', -1], ['_alp', coupe]]) { const g = gerer(fut, e, sl, R, dir, C, base, cp, 1440); if (g) G['normale120' + suf] = { r: +(g.r - cout).toFixed(3), fin: fut[g.i].t + 3e5, sortie: g.sortie }; }
    /* 21/12 (Pierre) : trade avec obstacle majeur avant 2R (pris seulement sur la démo) → reprise pour Alpine une fois l'obstacle touché ?
       obstacle = zone opposée la plus proche entre l'entrée et 2R. Deux reprises simulées (dans les 48 h, stop d'origine pas touché avant) :
       RC (cassure + retest) : clôture M15 au-delà de l'obstacle, puis retour sur son bord cassé (≤ 24 h) → entrée au bord, stop de l'autre côté de la zone
                               (− 10 % de sa hauteur), cibles d'origine au-delà, à 2R au moins de la nouvelle entrée ;
       RP (pullback)         : obstacle touché puis rejet, retour du prix sur l'entrée d'origine (≤ 24 h après le contact) → nouvelle entrée au même prix,
                               même stop et mêmes cibles (le trade d'origine rejoué) ; gestion « normale » Alpine pour les deux. */
    if (c.f.obst_majeur_2r) { const ob = (sd.zones || []).filter(zz => (zz.type === 'demand') !== (dir > 0) && (dir > 0 ? zz.lo > e && zz.lo < e + 2 * R : zz.hi < e && zz.hi > e - 2 * R)).sort((x, y) => dir * ((dir > 0 ? x.lo : x.hi) - (dir > 0 ? y.lo : y.hi)))[0];
      if (ob) { const bord = dir > 0 ? ob.lo : ob.hi, loin = dir > 0 ? ob.hi : ob.lo, H = ob.hi - ob.lo; let iT = -1, iB = -1;
        for (let i = 0; i < Math.min(fut.length, 576); i++) { const b = fut[i]; if (dir > 0 ? b.l <= sl : b.h >= sl) break; if (dir > 0 ? b.h >= bord : b.l <= bord) { iT = i; break; } }
        const OBr = { pres: Math.abs(bord - e) / R, loin: Math.abs(loin - e) / R };
        for (const md of ['ob25', 'obbe']) { const g = gerer(fut, e, sl, R, dir, C, md, coupe, 864, OBr); if (g) G[md + '_alp'] = { r: +(g.r - cout).toFixed(3) }; }
        if (iT >= 0) {
          /* RPF : reprise sur retracement de Fibonacci 0,618 de l'impulsion (du plus bas atteint après l'entrée jusqu'au contact avec l'obstacle), stop d'origine,
             TP1 25 % avant l'obstacle + BE (ob25) ; dans les 24 h après le contact, stop pas touché */
          { let base = e; for (let i = 0; i <= iT; i++) base = dir > 0 ? Math.min(base, fut[i].l) : Math.max(base, fut[i].h);
            const top = dir > 0 ? Math.max(...fut.slice(0, iT + 1).map(b => b.h)) : Math.min(...fut.slice(0, iT + 1).map(b => b.l)), e3 = top - dir * 0.618 * Math.abs(top - base), R3 = Math.abs(e3 - sl);
            if (R3 > 0 && (e3 - sl) * dir > 0) for (let i = iT + 1; i < Math.min(fut.length, iT + 288); i++) { const b = fut[i]; if (dir > 0 ? b.l <= sl : b.h >= sl) break;
              if (dir > 0 ? b.l <= e3 : b.h >= e3) { const cout3 = ((spH[new Date(b.t).getUTCHours()] ?? spMed) + comm) / R3, OB3 = { pres: Math.abs(bord - e3) / R3, loin: Math.abs(loin - e3) / R3 };
                for (const md of ['ob25', '1R25']) { const g = gerer(fut.slice(i), e3, sl, R3, dir, C, md, -1, 864, OB3); if (g) G['reprise_rpf_' + md + '_alp'] = { r: +(g.r - cout3).toFixed(3), t: b.t }; } break; } } }
          /* RP : retour sur l'entrée d'origine après le contact */
          for (let i = iT + 1; i < Math.min(fut.length, iT + 288); i++) { const b = fut[i]; if (dir > 0 ? b.l <= sl : b.h >= sl) break; if (dir > 0 ? b.l <= e : b.h >= e) { const g = gerer(fut.slice(i), e, sl, R, dir, C, base, -1); if (g) G.reprise_rp_alp = { r: +(g.r - cout).toFixed(3), t: fut[i].t }; for (const md of ['ob25', '1R25']) { const g2 = gerer(fut.slice(i), e, sl, R, dir, C, md, -1, 864, OBr); if (g2) G['reprise_rp_' + md + '_alp'] = { r: +(g2.r - cout).toFixed(3) }; } break; } }
          /* RC : cassure M15 de l'obstacle puis retest */
          for (let i = iT; i < Math.min(fut.length, 576); i++) { const b = fut[i]; if (dir > 0 ? b.l <= sl : b.h >= sl) break; if ((b.t + 3e5) % 9e5 === 0 && (dir > 0 ? b.c > loin : b.c < loin)) { iB = i; break; } }
          if (iB >= 0) for (let i = iB + 1; i < Math.min(fut.length, iB + 288); i++) { const b = fut[i]; if (dir > 0 ? b.l <= loin : b.h >= loin) {
            const e2 = loin, sl2 = dir > 0 ? ob.lo - 0.1 * H : ob.hi + 0.1 * H, R2 = Math.abs(e2 - sl2), C2 = C.filter(p => (p - e2) * dir >= 2 * R2); if (!(R2 > 0) || !C2.length) break;
            const cout2 = ((spH[new Date(b.t).getUTCHours()] ?? spMed) + comm) / R2, g = gerer(fut.slice(i), e2, sl2, R2, dir, C2, base, -1); if (g) G.reprise_rc_alp = { r: +(g.r - cout2).toFixed(3), t: b.t }; break; } } } } }
    if (!G.normale) continue;
    T.push({ sym, dec: DEC, en: EN, et, ztf: c.zone.tf, asie: Array.isArray(SA) && h >= SA[0] && h < SA[1], obst: !!c.f.obst_majeur_2r, fib: Object.keys(FIBS), t: tE, dir, e, sl, R, risque: raisons.length ? 0.5 : 1, raisons, contre, iv, note, cout: +cout.toFixed(3), delai: (tE - W[debut].t) / 6e4, G });
    }
  }
  console.error(`${sym} : ${setups.length} setups 4-5★ · ${T.filter(x => x.sym === sym).length} trades`);
}
console.error('Refus :', JSON.stringify(REFUS));
fs.writeFileSync('/tmp/reel.json', JSON.stringify({ trades: T, refus: REFUS }));
