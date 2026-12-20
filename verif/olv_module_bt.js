/* Rejoue le module Test Olinvest (détection + filtres + gestion) sur des M1 de l'or (données publiques de prix, Alpine ou Capital.com). VAR=A|B|C.
   20/12 : sert à comparer les sources de bougies. Usage : VAR=B node verif/olv_module_bt.js /tmp/ct.json /tmp/sortie.json */
const fs = require('fs'), { zonesTF, actives } = require('../intraday/zones.js');
const P = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), X = (P.alpine ? P.alpine.symboles : P.symboles).XAUUSD;
const M1 = X.m1.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] }));
const VAR = process.env.VAR || 'A', DEPUIS = +(process.env.DEPUIS || 0), DIST0 = 5, SMAX = +(process.env.SMAX || 5), SMODE = process.env.SMODE || 'fixe', TOL = 0.6, SPR = 0.35;
const rs = (B, min) => { const o = [], d = min * 6e4; let cur = null; for (const b of B) { const k = Math.floor(b.t / d) * d; if (!cur || cur.t !== k) { if (cur) o.push(cur); cur = { t: k, o: b.o, h: b.h, l: b.l, c: b.c }; } else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; } } if (cur) o.push(cur); return o; };
const HTF = { M5: [5, 2], M15: [15, 2], M30: [30, 2], H1: [60, 3] }, ZZ = {}, BB = {};
for (const [tf, [m, k]] of Object.entries(HTF)) { BB[tf] = rs(M1, m); ZZ[tf] = zonesTF(BB[tf], m, k); }
const H1 = BB.H1, jour = t => Math.floor(t / 864e5);
const prises = {}, ouverts = [], J = []; let derniere = 0;
const libreZone = {}; /* B/C : zone rendue après un stop si non cassée */
function gerer(tr, i) { /* simule jusqu'à la sortie ; renvoie R net */
  const R = tr.R, d = tr.dir, e = tr.e; const P1 = +(process.env.P1 || 0.2), BER = +(process.env.BER || 1); let stop = e - d * R, parts = [[P1, e + d * R], [0.5, e + d * tr.tp2R * R], [0.5 - P1, tr.mur]], acq = 0, reste = 1, be = false, lock = false;
  for (let j = i + 1; j < M1.length && M1[j].t < tr.t + 8 * 36e5; j++) { const b = M1[j], adv = d > 0 ? b.l : b.h, fav = d > 0 ? b.h : b.l;
    if (d * (adv - stop) <= 0) { acq += reste * d * (stop - e) / R; return { r: acq - SPR / R, fin: b.t, j }; }
    for (const p of parts) if (p[1] != null && !p.pris && d * (fav - p[1]) >= 0) { p.pris = 1; acq += p[0] * d * (p[1] - e) / R; reste -= p[0]; }
    if (reste < 1e-9) return { r: acq - SPR / R, fin: b.t, j };
    const mf = d * (fav - e) / R; if (!be && mf >= BER) { be = true; stop = e + d * 0.5; } if (!lock && mf >= 3) { lock = true; stop = e + d * 2 * R; } }
  const last = M1[Math.min(M1.length - 1, i + 480)]; acq += reste * d * (last.c - e) / R; return { r: acq - SPR / R, fin: last.t, j: i + 480 };
}
for (let i = 15; i < M1.length; i++) {
  const b = M1[i], p = M1[i - 1], now = b.t + 6e4; if (b.t < DEPUIS) continue;
  const d0 = new Date(b.t), h = d0.getUTCHours(); if (h < 6 || h > +(process.env.HMAX || 18) || d0.getUTCDay() % 6 === 0) continue;
  for (let k = ouverts.length - 1; k >= 0; k--) if (ouverts[k].fin <= now) { const o = ouverts.splice(k, 1)[0]; if (o.r < 0 && VAR !== 'A') libreZone[o.cleZ] = (libreZone[o.cleZ] || 0) + 1; }
  for (const dir of [-1, 1]) {
    if (dir < 0 ? !(b.c < b.o && b.c < p.l) : !(b.c > b.o && b.c > p.h)) continue;
    const W = M1.slice(i - 10, i + 1), ext = dir < 0 ? Math.max(...W.map(x => x.h)) : Math.min(...W.map(x => x.l)), type = dir < 0 ? 'supply' : 'demand';
    let n = 0, frais = null, vieille = null;
    for (const tf of Object.keys(HTF)) { const A = actives(ZZ[tf], now, type).filter(z => ext >= z.lo - TOL && ext <= z.hi + TOL); if (A.length) n++;
      const F = A.filter(z => z.touch >= b.t - 60 * 6e4); if (F.length && (tf === 'M15' || tf === 'M30') && !frais) frais = F[0];
      if (A.length && (tf === 'M15' || tf === 'M30') && !vieille) vieille = A[0]; }
    let z = frais;
    if (!z && VAR !== 'A' && vieille) { const c = `${vieille.tf}|${vieille.lo.toFixed(2)}|${vieille.hi.toFixed(2)}`; if (libreZone[c] && (prises[c] || 0) < 2) z = vieille; } /* B : zone déjà jouée et stoppée, non cassée → 2e entrée */
    if (VAR === 'C' && !z && vieille) z = vieille; /* C : plus d'exigence de 1er contact */
    if (!z || n < 3) continue;
    const cleZ = `${z.tf}|${z.lo.toFixed(2)}|${z.hi.toFixed(2)}`;
    if (prises[cleZ] && !(VAR !== 'A' && libreZone[cleZ] && prises[cleZ] < 2)) continue;
    if (now - derniere < 15 * 6e4 || Math.abs(ext - b.c) + 0.3 > SMAX || ouverts.length >= 2) continue;
    const auj = J.filter(x => jour(x.t) === jour(now)); if (auj.length >= 6 || auj.reduce((a, x) => a + x.r, 0) <= -3) continue;
    const murs = []; for (const tf of ['H1', 'M30']) for (const zz of actives(ZZ[tf], now, dir < 0 ? 'demand' : 'supply')) murs.push(dir < 0 ? zz.hi : zz.lo);
    const j0 = jour(b.t) * 864e5; for (let dd = 1; dd < 5; dd++) { const V = H1.filter(x => x.t >= j0 - dd * 864e5 && x.t < j0 - (dd - 1) * 864e5); if (V.length > 10) murs.push(dir < 0 ? Math.min(...V.map(x => x.l)) : Math.max(...V.map(x => x.h))); }
    const e = b.c, DIST = SMODE === 'ext' ? Math.max(DIST0, Math.abs(ext - b.c) + 0.5) : SMAX, dR = m => Math.abs(m - e) / DIST, ob = murs.filter(m => dir * (m - e) > 0).sort((x, y) => dR(x) - dR(y)), o1 = ob.find(m => dR(m) >= 2 && dR(m) <= 5);
    const tp2R = o1 != null ? Math.max(1.9, Math.min(5, dR(o1) - 0.1)) : 4, mur = ob.find(m => dR(m) >= tp2R + 0.5);
    /* ENTRY=pull : ordre limite après le déclencheur, à PB du chemin vers le plus haut/bas récent, valable 15 min */
    let iE = i, eL = e; if (process.env.ENTRY === 'pull') { const PB = +(process.env.PB || 0.4); eL = e + (ext - e) * PB; iE = -1; for (let j = i + 1; j < Math.min(M1.length, i + 16); j++) if (dir < 0 ? M1[j].h >= eL : M1[j].l <= eL) { iE = j; break; } if (iE < 0) continue; }
    const tr = { R: DIST, t: now, dir, e: eL, tp2R, mur: mur ?? null, cleZ, zone: z }; const g = gerer(tr, iE); tr.r = g.r; tr.fin = g.fin;
    prises[cleZ] = (prises[cleZ] || 0) + 1; derniere = now; ouverts.push(tr); J.push(tr);
  }
}
const tot = J.reduce((a, x) => a + x.r, 0), g = J.filter(x => x.r > 0).length; let pk = 0, cu = 0, dd = 0; for (const x of J) { cu += x.r; pk = Math.max(pk, cu); dd = Math.min(dd, cu - pk); }
console.log(`entrée ${process.env.ENTRY||'marché'} ${process.env.PB||''} · P1 ${process.env.P1||0.2} BE ${process.env.BER||1} HMAX ${process.env.HMAX||18} : : ${J.length} trades, ${tot.toFixed(1)}R, ${(tot / J.length).toFixed(3)}R/trade, gagnants ${(100 * g / J.length).toFixed(0)} %, DD ${dd.toFixed(1)}R`);
if (process.env.JOUR) for (const x of J.filter(x => x.t >= +process.env.JOUR)) console.log(new Date(x.t + 4 * 36e5).toISOString().slice(5, 16), x.dir < 0 ? 'VENTE' : 'ACHAT', x.e.toFixed(2), x.zone.tf, x.zone.lo.toFixed(2) + '-' + x.zone.hi.toFixed(2), x.r.toFixed(2));
fs.writeFileSync(process.argv[3] || `/tmp/olv_bt_${VAR}.json`, JSON.stringify(J.map(x => ({ t: x.t, dir: x.dir, e: x.e, r: x.r, tf: x.zone.tf }))));
