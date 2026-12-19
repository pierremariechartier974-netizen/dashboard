/* 19/12 (Pierre) : backtest 2 ans de la stratégie de scalping « Entrée sniper » (vidéo YouTube oBm8O-hn8wE), codée telle qu'elle est décrite :
   1. niveau d'intérêt M15 : zone de demande / d'offre M15 valide (moteur SDO), jamais touchée ou peu touchée ;
   2. réaction M15 : le prix touche la zone puis une bougie M15 clôture hors de la zone dans le sens de la réaction ET de l'autre côté de l'EMA 9 M15
      (variante REACTION=rejet : un simple rejet suffit, sans croisement de l'EMA 9) ;
   3. M1 : accumulation autour de l'EMA 9 (≥ 3 croisements sur les 12 dernières bougies, petits corps, range serré), puis confirmation de
      continuation : prise de liquidité sous / sur l'accumulation suivie d'une réintégration, OU bougie englobante qui sort de l'accumulation ;
      entrée à la clôture de la bougie de confirmation, stop sous / sur l'extrémité (ou la mèche de prise de liquidité), TP fixe 3R (et 2R) ;
      pas de trade si une zone opposée M15/H1 se trouve avant l'objectif ;
   options : EMA 20 M1 dans le sens (filtre débutant), horaires 9h-11h, 13h-15h, 15h30-18h (heure de Paris), Fibonacci 0,764 en confluence (noté).
   Coûts : écart achat-vente horaire + commission Alpine, en R. Une seule position à la fois par actif.
   Usage : node verif/sniper_bt.js /tmp/ct.json → /tmp/sniper.json */
const fs = require('fs'), SDO = require('../sdo.js');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const ema = (B, n) => { const k = 2 / (n + 1), o = new Array(B.length); let e = B.length ? B[0].c : 0; for (let i = 0; i < B.length; i++) { e = i ? B[i].c * k + e * (1 - k) : B[i].c; o[i] = e; } return o; };
const parisH = t => { const d = new Date(t), y = d.getUTCFullYear(), dst = t >= Date.UTC(y, 2, 31 - new Date(Date.UTC(y, 2, 31)).getUTCDay(), 1) && t < Date.UTC(y, 9, 31 - new Date(Date.UTC(y, 9, 31)).getUTCDay(), 1);
  return (d.getUTCHours() + d.getUTCMinutes() / 60 + (dst ? 2 : 1)) % 24; };
const session = t => { const h = parisH(t); return (h >= 9 && h < 11) || (h >= 13 && h < 15) || (h >= 15.5 && h < 18); };
const T = [];
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })), m15 = agr(m1, 9e5), h1 = agr(m1, 36e5);
  const e9 = ema(m1, 9), e20 = ema(m1, 20), e9q = ema(m15, 9);
  const spH = X.spread || {}, spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0, info = X.info || {};
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0;
  const idx1 = t => { let a = 0, b = m1.length; while (a < b) { const m = (a + b) >> 1; if (m1[m].t < t) a = m + 1; else b = m; } return a; };
  let zones = [], zH1 = [], kZ = -1, occupe = 0; const vues = new Set();
  for (let q = 200; q < m15.length - 1; q++) {
    const c = m15[q], fin = c.t + 9e5;
    if (Math.floor(q / 4) !== kZ) { kZ = Math.floor(q / 4); /* zones recalculées chaque heure sur les bougies closes */
      zones = SDO.detect(m15.slice(Math.max(0, q - 600), q), 'M15', 2).zones;
      const jH = h1.findIndex(b => b.t + 36e5 > c.t); zH1 = SDO.detect(h1.slice(Math.max(0, jH - 500), jH), 'H1', 3).zones; }
    for (const z of zones) {
      const dir = z.type === 'demand' ? 1 : -1, cle = `${z.type}|${z.lo.toFixed(5)}|${z.hi.toFixed(5)}`; if (vues.has(cle)) continue;
      const touche = dir > 0 ? c.l <= z.hi && c.l >= z.lo - (z.hi - z.lo) : c.h >= z.lo && c.h <= z.hi + (z.hi - z.lo); if (!touche) continue;
      /* réaction M15 : cette bougie ou l'une des 3 suivantes clôture hors zone, dans le sens, (et de l'autre côté de l'EMA 9 M15) */
      let qR = -1; for (let r = q; r < Math.min(m15.length, q + 4); r++) { const b = m15[r];
        if (dir > 0 ? b.c < z.lo - 0.2 * (z.hi - z.lo) : b.c > z.hi + 0.2 * (z.hi - z.lo)) break; /* zone cassée */
        if (dir > 0 ? b.c > z.hi && b.c > b.o : b.c < z.lo && b.c < b.o) { qR = r; break; } }
      if (qR < 0) continue; vues.add(cle);
      const croise = dir > 0 ? m15[qR].c > e9q[qR] : m15[qR].c < e9q[qR];
      const tR = m15[qR].t + 9e5; if (tR < occupe) continue;
      /* M1 : accumulation autour de l'EMA 9 puis confirmation, dans les 3 h qui suivent la réaction */
      const i0 = idx1(tR), iMax = Math.min(m1.length - 2, i0 + 180); let pris = null;
      const ext0 = dir > 0 ? z.lo : z.hi; /* invalidation : clôture au-delà de la zone */
      for (let i = i0 + 12; i <= iMax && !pris; i++) {
        if (dir > 0 ? m1[i].c < ext0 : m1[i].c > ext0) break;
        const W = m1.slice(i - 12, i), E = e9.slice(i - 12, i); let cr = 0; for (let k = 1; k < 12; k++) if ((W[k].c - E[k]) * (W[k - 1].c - E[k - 1]) < 0) cr++;
        const hi = Math.max(...W.map(b => b.h)), lo = Math.min(...W.map(b => b.l)), rg = hi - lo, rgs = m1.slice(i - 60, i).map(b => b.h - b.l).sort((a, b) => a - b), med = rgs[30] || 0;
        const petits = W.filter(b => Math.abs(b.c - b.o) < 0.6 * (b.h - b.l || 1e-9)).length;
        if (cr < 3 || rg > 6 * med || petits < 6) continue; /* pas une accumulation */
        const b = m1[i], p = m1[i - 1];
        const sweep = dir > 0 ? b.l < lo && b.c > lo && b.c > b.o : b.h > hi && b.c < hi && b.c < b.o;
        const engl = dir > 0 ? b.c > b.o && b.c > p.h && b.o <= p.c && b.c > hi : b.c < b.o && b.c < p.l && b.o >= p.c && b.c < lo;
        if (!sweep && !engl) continue;
        const e = b.c, sl = dir > 0 ? Math.min(lo, b.l) - 0.1 * med : Math.max(hi, b.h) + 0.1 * med, R = Math.abs(e - sl); if (!(R > 0)) continue;
        const opp = [...zones, ...zH1].filter(y => (y.type === 'demand') !== (dir > 0)).map(y => dir > 0 ? y.lo : y.hi).filter(v => (v - e) * dir > 0).sort((a, c2) => dir * (a - c2))[0];
        pris = { i, e, sl, R, conf: sweep ? 'prise de liquidité' : 'englobante', opp: opp != null ? Math.abs(opp - e) / R : null };
      }
      if (!pris) continue;
      const { i, e, sl, R } = pris, cout = ((spH[new Date(m1[i].t).getUTCHours()] ?? spMed) + comm) / R;
      const res = {}; let finT = 0;
      for (const tp of [2, 3]) { let r = null, j = i + 1;
        for (; j < Math.min(m1.length, i + 480); j++) { const k = m1[j]; if (dir > 0 ? k.l <= sl : k.h >= sl) { r = -1; break; } if (dir > 0 ? k.h >= e + tp * R : k.l <= e - tp * R) { r = tp; break; } }
        if (r == null) r = (m1[Math.min(m1.length - 1, j - 1)].c - e) * dir / R; res['tp' + tp] = +(r - cout).toFixed(3); finT = Math.max(finT, m1[Math.min(m1.length - 1, j)].t); }
      occupe = finT;
      T.push({ sym, t: m1[i].t, dir, R, cout: +cout.toFixed(3), conf: pris.conf, opp: pris.opp, croise, session: session(m1[i].t), e20: dir > 0 ? e > e20[i] : e < e20[i], ...res });
    }
  }
  console.error(`${sym} : ${T.filter(x => x.sym === sym).length} trades`);
}
fs.writeFileSync('/tmp/sniper.json', JSON.stringify(T));
