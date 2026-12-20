/* 20/12 (Pierre) : backtest 2 ans de deux règles tirées des cours Olinvest (archive privée), en conditions réelles Alpine (spread de l'heure + commission).
   1. Biais journalier PDH / PDL : la veille, si le prix a pris le plus haut de l'avant-veille (PDH) puis a clôturé SOUS ce niveau → biais baissier
      (objectif : le plus bas de la veille) ; s'il a clôturé AU-DESSUS → biais haussier ; symétrique pour le PDL ; sinon biais = sens de la bougie de la veille.
      Sortie : biais[actif][jour UTC] = +1 / −1, et mesure brute : le jour suivant va-t-il chercher l'objectif annoncé (PDH ou PDL de la veille) ?
   2. OPR New York : range = première bougie M15 de l'ouverture de New York (15 h 30 heure de Paris) ; tendance = biais PDH/PDL du jour ET H1 au-dessus /
      au-dessous de sa moyenne mobile 50 ; cassure = clôture M5 hors du range dans le sens de la tendance (avant 18 h 30 Paris) ; retest = le prix revient
      toucher le bord cassé dans les 60 min → entrée au bord (ordre limite) ; stop au-delà de la dernière H1 close (au moins 0,5 × la hauteur du range) ;
      objectifs 2R et 3R testés séparément ; tout est fermé à 21 h 45 Paris. Une seule entrée par jour et par actif.
   Usage : node verif/opr_bt.js /tmp/ct.json → /tmp/opr.json */
const fs = require('fs');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), OUT = { biais: {}, opr: [], cible: {} };
const agr = (B, ms, dec = 0) => { const o = []; for (const b of B) { const k = Math.floor((b.t + dec) / ms) * ms - dec, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const dst = t => { const y = new Date(t).getUTCFullYear(); return t >= Date.UTC(y, 2, 31 - new Date(Date.UTC(y, 2, 31)).getUTCDay(), 1) && t < Date.UTC(y, 9, 31 - new Date(Date.UTC(y, 9, 31)).getUTCDay(), 1); };
const parisMs = t => (dst(t) ? 2 : 1) * 36e5;
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })), spH = X.spread || {}, info = X.info || {};
  const spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0;
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0;
  /* jours de trading : coupure à 22 h UTC (17 h New York, l'heure de clôture forex) */
  const d1 = agr(m1, 864e5, 2 * 36e5), h1 = agr(m1, 36e5), m5 = agr(m1, 3e5);
  const B = OUT.biais[sym] = {}, C = OUT.cible[sym] = { annonce: 0, atteinte: 0, contraire: 0 };
  for (let i = 2; i < d1.length; i++) { const p2 = d1[i - 2], p = d1[i - 1], cur = d1[i]; let b;
    if (p.h > p2.h && p.c < p2.h) b = -1; else if (p.l < p2.l && p.c > p2.l) b = 1; else if (p.h > p2.h && p.c > p2.h) b = 1; else if (p.l < p2.l && p.c < p2.l) b = -1; else b = p.c >= p.o ? 1 : -1;
    B[cur.t] = b; C.annonce++; if (b > 0 ? cur.h > p.h : cur.l < p.l) C.atteinte++; if (b > 0 ? cur.l < p.l : cur.h > p.h) C.contraire++; }
  const jourDe = t => { const k = Math.floor((t + 2 * 36e5) / 864e5) * 864e5 - 2 * 36e5; return k; };
  const ema = []; { let e = 0; const k = 2 / 51; h1.forEach((b, i) => { e = i ? b.c * k + e * (1 - k) : b.c; ema.push(e); }); }
  const idxH1 = t => { let a = 0, z = h1.length; while (a < z) { const m = (a + z) >> 1; if (h1[m].t + 36e5 <= t) a = m + 1; else z = m; } return a - 1; }; /* dernière H1 close avant t */
  const idx1 = t => { let a = 0, z = m1.length; while (a < z) { const m = (a + z) >> 1; if (m1[m].t < t) a = m + 1; else z = m; } return a; };
  const jours = [...new Set(m1.map(b => { const d = new Date(b.t + parisMs(b.t)); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }))];
  for (const j of jours) {
    const wd = new Date(j).getUTCDay(); if (wd === 0 || wd === 6) continue;
    const t0 = j + 15.5 * 36e5 - parisMs(j + 15.5 * 36e5); /* 15 h 30 Paris en UTC */
    const i0 = idx1(t0); if (i0 >= m1.length || m1[i0].t >= t0 + 15 * 6e4) continue;
    const R0 = m1.slice(i0, idx1(t0 + 15 * 6e4)); if (R0.length < 10) continue;
    const hi = Math.max(...R0.map(b => b.h)), lo = Math.min(...R0.map(b => b.l)), H = hi - lo; if (!(H > 0)) continue;
    const bj = B[jourDe(t0)], ih = idxH1(t0); if (!bj || ih < 50) continue;
    const tendH1 = h1[ih].c > ema[ih] ? 1 : -1, dir = bj === tendH1 ? bj : 0; if (!dir) continue;
    /* cassure M5 dans le sens de la tendance avant 18 h 30 Paris */
    const fin = t0 + 3 * 36e5, ferme = t0 + 6.25 * 36e5; let tc = null;
    for (const b of m5) { if (b.t < t0 + 15 * 6e4) continue; if (b.t + 3e5 > fin) break; if (dir > 0 ? b.c > hi : b.c < lo) { tc = b.t + 3e5; break; } if (dir > 0 ? b.c < lo : b.c > hi) break; }
    if (tc == null) continue;
    const bord = dir > 0 ? hi : lo; let ie = -1;
    for (let i = idx1(tc); i < m1.length && m1[i].t < tc + 60 * 6e4; i++) if (dir > 0 ? m1[i].l <= bord : m1[i].h >= bord) { ie = i; break; }
    if (ie < 0) continue;
    const hh = h1[idxH1(m1[ie].t)], sl0 = dir > 0 ? hh.l : hh.h, sl = dir > 0 ? Math.min(sl0, bord - 0.5 * H) : Math.max(sl0, bord + 0.5 * H), R = Math.abs(bord - sl);
    if (!(R > 0) || (dir > 0 ? sl >= bord : sl <= bord)) continue;
    const cout = ((spH[new Date(m1[ie].t).getUTCHours()] ?? spMed) + comm) / R, res = {};
    for (const tp of [2, 3]) { let r = null, j2 = ie;
      for (; j2 < m1.length && m1[j2].t < ferme; j2++) { const k = m1[j2]; if (dir > 0 ? k.l <= sl : k.h >= sl) { r = -1; break; } if (dir > 0 ? k.h >= bord + tp * R : k.l <= bord - tp * R) { r = tp; break; } }
      if (r == null) r = (m1[Math.max(ie, j2 - 1)].c - bord) * dir / R; res['tp' + tp] = +(r - cout).toFixed(3); }
    OUT.opr.push({ sym, t: m1[ie].t, dir, R, H, cout: +cout.toFixed(3), ...res });
  }
  console.error(`${sym} : biais annoncé atteint ${C.atteinte}/${C.annonce} jours (objectif opposé ${C.contraire}) ; OPR ${OUT.opr.filter(x => x.sym === sym).length} trades`);
}
fs.writeFileSync('/tmp/opr.json', JSON.stringify(OUT));
