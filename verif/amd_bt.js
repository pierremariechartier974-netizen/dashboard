/* 20/12 (Pierre) : backtest 2 ans du modèle « Asian range → London push → New York reversal » (AMD, vidéo YouTube Olinvest « scalping 5 min, 430 backtests »),
   conditions réelles Alpine (spread de l'heure + commission). Règles codées :
   - range asiatique : 01 h – 08 h (heure de Paris) ; accumulation valide si sa hauteur ≤ SERRE × la moyenne des 10 derniers ranges journaliers ;
   - poussée de Londres (08 h – 15 h 30) : prend UN seul côté du range asiatique (sinon pas de trade) et s'en éloigne d'au moins 0,25 × la hauteur du range ;
   - retournement New York (15 h 30 – 18 h 30), sens opposé à la poussée, objectif = l'autre extrême du range asiatique :
       A (OPR) : première clôture M5 hors de la bougie M15 de 15 h 30 dans le sens du retournement → entrée à la clôture, stop de l'autre côté de cette bougie ;
       B (réintégration) : première clôture M5 de retour dans le range asiatique → entrée à la clôture, stop au-delà de l'extrême de Londres ;
     trade seulement si l'objectif est à ≥ 1,5R ; break-even à 1R (variante sans BE notée aussi) ; fermeture à 21 h 45 Paris.
   Usage : SERRE=0.5 node verif/amd_bt.js /tmp/ct.json → /tmp/amd.json */
const fs = require('fs');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), SERRE = +(process.env.SERRE || 0.5), OUT = [], BOX = {};
const agr = (B, ms, dec = 0) => { const o = []; for (const b of B) { const k = Math.floor((b.t + dec) / ms) * ms - dec, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const dst = t => { const y = new Date(t).getUTCFullYear(); return t >= Date.UTC(y, 2, 31 - new Date(Date.UTC(y, 2, 31)).getUTCDay(), 1) && t < Date.UTC(y, 9, 31 - new Date(Date.UTC(y, 9, 31)).getUTCDay(), 1); };
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })), spH = X.spread || {}, info = X.info || {};
  const spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0;
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0;
  const d1 = agr(m1, 864e5, 2 * 36e5); BOX[sym] = d1.map(b => [b.t, b.h, b.l]); /* « box » du jour = plus haut / plus bas de la veille (vidéo Box Theory) */
  const idx1 = t => { let a = 0, z = m1.length; while (a < z) { const m = (a + z) >> 1; if (m1[m].t < t) a = m + 1; else z = m; } return a; };
  const tranche = (a, b) => m1.slice(idx1(a), idx1(b));
  /* ORB 5 min (vidéo « scalping M5 sur l'open de New York ») : range = bougie M5 de 15 h 30 ; clôture M1 hors du range (avant 17 h) ;
     R1 (cassure + retest, le modèle « 80 % ») : retour toucher le bord dans les 30 min → entrée au bord, stop de l'autre côté du range, TP 2R ;
     R2 (déplacement) : FVG M1 dans le sens de la cassure (bas de la 3e > haut de la 1re) → entrée à la clôture de la 3e, même stop, TP 2R. Fermeture 21 h 45. */
  function orb5(j, P, H0 = 15.5, suf = '') {
    const R0 = tranche(P(H0), P(H0 + 5 / 60)); if (R0.length < 4) return;
    const hi = Math.max(...R0.map(b => b.h)), lo = Math.min(...R0.map(b => b.l)), fin = P(H0 + 6.25);
    let i = idx1(P(H0 + 5 / 60)), ic = -1, dir = 0;
    for (; i < m1.length && m1[i].t < P(H0 + 1.5); i++) { if (m1[i].c > hi) { dir = 1; ic = i; break; } if (m1[i].c < lo) { dir = -1; ic = i; break; } }
    if (ic < 0) return;
    const E = {};
    for (let k = ic + 1; k < m1.length && m1[k].t < m1[ic].t + 30 * 6e4; k++) if (dir > 0 ? m1[k].l <= hi : m1[k].h >= lo) { E.R1 = { t: m1[k].t, e: dir > 0 ? hi : lo }; break; }
    for (let k = Math.max(ic - 1, 2); k < Math.min(m1.length, ic + 4); k++) { const a = m1[k - 2], c = m1[k]; if (dir > 0 ? c.l > a.h : c.h < a.l) { E.R2 = { t: c.t + 6e4, e: c.c }; break; } }
    for (const [mod, X] of Object.entries(E)) { const sl = dir > 0 ? lo : hi, R = Math.abs(X.e - sl); if (!(R > 0) || (sl - X.e) * dir >= 0) continue;
      const cout = ((spH[new Date(X.t).getUTCHours()] ?? spMed) + comm) / R, tp = X.e + dir * 2 * R; let r = null, k = idx1(X.t);
      for (; k < m1.length && m1[k].t < fin; k++) { const b = m1[k]; if (dir > 0 ? b.l <= sl : b.h >= sl) { r = -1; break; } if (dir > 0 ? b.h >= tp : b.l <= tp) { r = 2; break; } }
      if (r == null) r = (m1[Math.max(idx1(X.t), k - 1)].c - X.e) * dir / R;
      OUT.push({ sym, t: X.t, mod: 'ORB5_' + mod + suf, dir, R, cout: +cout.toFixed(3), be: +(r - cout).toFixed(3), sans_be: +(r - cout).toFixed(3) }); }
  }
  const jours = [...new Set(m1.map(b => { const d = new Date(b.t + (dst(b.t) ? 2 : 1) * 36e5); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }))];
  for (const j of jours) {
    const wd = new Date(j).getUTCDay(); if (wd === 0 || wd === 6) continue;
    const off = (dst(j + 12 * 36e5) ? 2 : 1) * 36e5, P = h => j + h * 36e5 - off; /* heure de Paris → UTC */
    orb5(j, P); orb5(j, P, 9, '_Londres'); orb5(j, P, 1, '_Asie'); /* Asie : ouverture de Tokyo, 1 h Paris */
    const A = tranche(P(1), P(8)), L = tranche(P(8), P(15.5)); if (A.length < 200 || L.length < 200) continue;
    const ah = Math.max(...A.map(b => b.h)), al = Math.min(...A.map(b => b.l)), H = ah - al; if (!(H > 0)) continue;
    const prev = d1.filter(b => b.t < P(1) - 6 * 36e5).slice(-10); if (prev.length < 10) continue;
    const adr = prev.reduce((s, b) => s + b.h - b.l, 0) / 10, serre = H <= SERRE * adr;
    const lh = Math.max(...L.map(b => b.h)), ll = Math.min(...L.map(b => b.l)), prisH = lh > ah + 0.25 * H, prisL = ll < al - 0.25 * H;
    if (prisH === prisL) continue; /* aucun côté ou les deux */
    const dir = prisH ? -1 : 1, cible = dir > 0 ? ah : al, extL = dir > 0 ? ll : lh;
    const O = tranche(P(15.5), P(15.75)); if (O.length < 10) continue;
    const oh = Math.max(...O.map(b => b.h)), ol = Math.min(...O.map(b => b.l));
    const m5 = agr(tranche(P(15.75), P(18.5)), 3e5), fin = P(21.75);
    const entrees = {};
    for (const b of m5) { if (!entrees.A && (dir > 0 ? b.c > oh : b.c < ol)) entrees.A = { t: b.t + 3e5, e: b.c, sl: dir > 0 ? ol : oh };
      if (!entrees.B && (dir > 0 ? b.c > al : b.c < ah) && (dir > 0 ? b.c < ah : b.c > al)) entrees.B = { t: b.t + 3e5, e: b.c, sl: extL }; }
    /* B peut aussi se produire avant 15 h 45 si la réintégration a déjà eu lieu : on ne prend que l'entrée à New York */
    for (const [mod, E] of Object.entries(entrees)) {
      const R = Math.abs(E.e - E.sl); if (!(R > 0) || (E.sl - E.e) * dir >= 0) continue;
      const rr = (cible - E.e) * dir / R; if (rr < 1.5) continue;
      const cout = ((spH[new Date(E.t).getUTCHours()] ?? spMed) + comm) / R, res = {};
      for (const be of [true, false]) { let r = null, sl = E.sl, j2 = idx1(E.t);
        for (; j2 < m1.length && m1[j2].t < fin; j2++) { const k = m1[j2];
          if (dir > 0 ? k.l <= sl : k.h >= sl) { r = (sl - E.e) * dir / R; break; }
          if (dir > 0 ? k.h >= cible : k.l <= cible) { r = rr; break; }
          if (be && (dir > 0 ? k.h - E.e : E.e - k.l) >= R) sl = E.e; }
        if (r == null) r = (m1[Math.max(idx1(E.t), j2 - 1)].c - E.e) * dir / R; res[be ? 'be' : 'sans_be'] = +(r - cout).toFixed(3); }
      OUT.push({ sym, t: E.t, mod, dir, serre, rr: +rr.toFixed(2), H, adr, cout: +cout.toFixed(3), ...res });
    }
  }
  console.error(`${sym} : ${OUT.filter(x => x.sym === sym).length} trades`);
}
fs.writeFileSync('/tmp/amd.json', JSON.stringify({ trades: OUT, box: BOX }));
