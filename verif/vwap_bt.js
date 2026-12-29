/* Backtest de l'indicateur « 8ᵉ merveille » de Quantis (demande de Pierre du 16/12), reconstitué :
   VWAP du jour (remis à zéro à 0 h UTC) + bandes à 1, 2 et 3 écarts-types pondérés par le volume,
   niveaux de la veille (plus haut, plus bas, POC, VAH, VAL du profil de volume), flux toxique (VPIN, classification BVC des volumes M1).
   Signal (retour à la moyenne), évalué à la clôture de chaque bougie M5 :
   - VENTE : la bougie touche la 2ᵉ (ou 3ᵉ) bande haute puis clôture en dessous ; ACHAT symétrique sur les bandes basses ;
   - on note s'il y a un niveau de la veille à moins de 0,25 écart-type du point touché, le VPIN (rang sur 10 jours), une zone SDO H1/H4,
     la structure H4 ; tous les filtres sont rejoués ensuite hors ligne.
   Entrée à la clôture M5, stop au-delà de la mèche + 0,2 écart-type ; TP1 = bande intérieure suivante, TP2 = la suivante (VWAP depuis la 2ᵉ bande).
   Gestions mesurées : « Quantis » (50 % TP1 + BE, 50 % TP2), tout au TP1, tout au TP2, 2R fixe ; sortie forcée à 21 h UTC.
   Sortie : /tmp/vwap.json (une ligne par signal, coûts Alpine déduits). */
const fs = require('fs'), SDO = require('../sdo.js'), ENGINE = require('../engine.js');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), OUT = [];
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.v += b.v; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }); } return o; };
const TFMS = (+process.env.TF || 5) * 6e4; /* 30/12 (Pierre) : unité de temps des bougies de signal, en minutes (5 par défaut) */
const Phi = x => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] || 1 })); if (m1.length < 5e4) continue;
  const spH = X.spread || {}, spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0, info = X.info || {};
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0;
  const h1all = agr(m1, 36e5);
  /* VPIN par bougie M1 : |achats − ventes| / volume, moyenne glissante 50 min ; rang sur 10 jours */
  const sig = []; { let s = 0, s2 = 0, n = 0; for (let i = 1; i < m1.length; i++) { const r = Math.log(m1[i].c / m1[i - 1].c); s += r; s2 += r * r; n++; } var sdr = Math.sqrt(s2 / n - (s / n) ** 2) || 1e-6; }
  const imb = m1.map((b, i) => i ? Math.abs(2 * Phi(Math.log(b.c / m1[i - 1].c) / sdr) - 1) : 0);
  const vp = new Float64Array(m1.length); { let a = 0, w = 0; for (let i = 0; i < m1.length; i++) { a += imb[i] * m1[i].v; w += m1[i].v; if (i >= 50) { a -= imb[i - 50] * m1[i - 50].v; w -= m1[i - 50].v; } vp[i] = w ? a / w : 0; } }
  /* 27/12 (Quantis : « côté dominant ») : sens du flux sur 50 min = Σ (2Φ(z)−1)·v / Σ v (> 0 acheteurs, < 0 vendeurs) */
  const dom = new Float64Array(m1.length); { let a = 0, w = 0; for (let i = 1; i < m1.length; i++) { const sg = 2 * Phi(Math.log(m1[i].c / m1[i - 1].c) / sdr) - 1; a += sg * m1[i].v; w += m1[i].v; if (i >= 51) { const j = i - 50, sj = 2 * Phi(Math.log(m1[j].c / m1[j - 1].c) / sdr) - 1; a -= sj * m1[j].v; w -= m1[j].v; } dom[i] = w ? a / w : 0; } }
  const rangVP = i => { const L = []; for (let j = Math.max(0, i - 14400); j < i; j += 60) L.push(vp[j]); if (L.length < 50) return null; let k = 0; for (const x of L) if (x < vp[i]) k++; return k / L.length; };
  /* jours */
  const jours = new Map(); for (let i = 0; i < m1.length; i++) { const d = Math.floor(m1[i].t / 864e5); if (!jours.has(d)) jours.set(d, [i, i]); jours.get(d)[1] = i; }
  const J = [...jours.entries()].sort((a, b) => a[0] - b[0]);
  const profil = (i0, i1) => { let hi = -Infinity, lo = Infinity; for (let i = i0; i <= i1; i++) { hi = Math.max(hi, m1[i].h); lo = Math.min(lo, m1[i].l); }
    const nb = 100, pas = (hi - lo) / nb || 1e-9, V = new Float64Array(nb); let tot = 0;
    for (let i = i0; i <= i1; i++) { const k = Math.min(nb - 1, Math.max(0, Math.floor(((m1[i].h + m1[i].l + m1[i].c) / 3 - lo) / pas))); V[k] += m1[i].v; tot += m1[i].v; }
    let poc = 0; for (let k = 1; k < nb; k++) if (V[k] > V[poc]) poc = k; let a = poc, b = poc, acc = V[poc];
    while (acc < 0.7 * tot && (a > 0 || b < nb - 1)) { const va = a > 0 ? V[a - 1] : -1, vb = b < nb - 1 ? V[b + 1] : -1; if (va >= vb) { a--; acc += V[a]; } else { b++; acc += V[b]; } }
    return { PDH: hi, PDL: lo, POC: lo + (poc + 0.5) * pas, VAH: lo + (b + 1) * pas, VAL: lo + a * pas }; };
  let hIdx = 0, sd = null, b4 = 0;
  for (let jd = 1; jd < J.length; jd++) {
    const [d, [i0, i1]] = J[jd], [dp, [p0, p1]] = J[jd - 1]; if (d - dp > 4 || i1 - i0 < 300) continue;
    const V = profil(p0, p1);
    /* 28/12 (Quantis : POC/VAH/VAL 1-2-3 et haut/bas de semaine) : profils des 2e et 3e jours précédents + plus haut / plus bas de la semaine précédente (lundi 0 h UTC) */
    const V2X = {}; for (const [n, o] of [[2, 2], [3, 3]]) { if (jd - o < 0) continue; const [, [a0, a1]] = J[jd - o], P = profil(a0, a1); for (const k of ['POC', 'VAH', 'VAL']) V2X[k + n] = P[k]; }
    { const lun = Math.floor((d - 4) / 7) * 7 + 4; /* jour 0 (1/1/1970) = jeudi → lundi = jour ≡ 4 mod 7 */ let hi = -Infinity, lo = Infinity;
      for (const [dd, [a0, a1]] of J) { if (dd < lun - 7 || dd >= lun) continue; for (let i = a0; i <= a1; i++) { hi = Math.max(hi, m1[i].h); lo = Math.min(lo, m1[i].l); } }
      if (hi > lo) { V2X.SEM_HAUT = hi; V2X.SEM_BAS = lo; } }
    let sv = 0, spv = 0, sp2 = 0, actif = null, coolH = 0, coolB = 0;
    const B5 = []; /* bougies M5 du jour avec VWAP / σ à leur clôture */
    for (let i = i0; i <= i1; i++) { const b = m1[i], tp = (b.h + b.l + b.c) / 3; sv += b.v; spv += b.v * tp; sp2 += b.v * tp * tp;
      const vw = spv / sv, sg = Math.sqrt(Math.max(0, sp2 / sv - vw * vw)), k5 = Math.floor(b.t / TFMS) * TFMS, Z = B5[B5.length - 1];
      if (Z && Z.t === k5) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.i = i; Z.vw = vw; Z.sg = sg; } else B5.push({ t: k5, o: b.o, h: b.h, l: b.l, c: b.c, i, vw, sg }); }
    for (let q = 6; q < B5.length - 1; q++) { const c = B5[q], p = B5[q - 1]; if (!(c.sg > 0) || c.t - B5[0].t < 90 * 6e4) continue; /* 1 h 30 de VWAP mini */
      const h = new Date(c.t).getUTCHours(); if (h >= 20) break;
      for (const dir of [-1, 1]) { /* -1 = vente sur bandes hautes */
        const touche = k => dir < 0 ? c.h >= p.vw + k * p.sg : c.l <= p.vw - k * p.sg, revient = k => dir < 0 ? c.c < c.vw + k * c.sg : c.c > c.vw - k * c.sg;
        const k = touche(3) && revient(3) ? 3 : touche(2) && revient(2) ? 2 : 0; if (!k) continue;
        if (dir < 0 ? coolH > q : coolB > q) continue;
        const ext = dir < 0 ? c.h : c.l, e = c.c, sl = ext - dir * 0.2 * c.sg, R = Math.abs(e - sl); if (!(R > 0)) continue;
        const tp1 = c.vw + (dir < 0 ? 1 : -1) * (k - 1) * c.sg, tp2 = c.vw + (dir < 0 ? 1 : -1) * (k - 2) * c.sg;
        /* cibles du bon côté de l'entrée seulement (correctif 16/12 : si la clôture est déjà au-delà de la 2ᵉ bande, le TP1 passe à la bande suivante) */
        const bons = [tp1, tp2, c.vw].filter(x => dir * (x - e) > 0); if (!bons.length) continue;
        const T1 = bons[0], T2 = bons.length > 1 ? bons[1] : bons[0];
        const niv = Object.entries(V).filter(([n, x]) => Math.abs(x - ext) <= 0.25 * c.sg || (dir < 0 ? x > e && x <= ext + 0.25 * c.sg : x < e && x >= ext - 0.25 * c.sg)).map(([n]) => n);
        const niv2 = Object.entries(V2X).filter(([n, x]) => Math.abs(x - ext) <= 0.25 * c.sg || (dir < 0 ? x > e && x <= ext + 0.25 * c.sg : x < e && x >= ext - 0.25 * c.sg)).map(([n]) => n);
        /* contexte SDO / structure à l'heure */
        while (hIdx < h1all.length && h1all[hIdx].t + 36e5 <= c.t) hIdx++;
        let zone = null; try { if (hIdx > 300) { const h1 = h1all.slice(Math.max(0, hIdx - 800), hIdx); if (!sd || sd.h !== hIdx) { sd = SDO.analyze(h1, e); sd.h = hIdx; b4 = ENGINE.lastBOS(SDO.resample(h1, 4), 2); }
          const a = sd.atr, z = sd.zones.find(z => (z.type === 'demand') === (dir > 0) && ext >= z.lo - 0.2 * a && ext <= z.hi + 0.2 * a); zone = z ? z.tf : null; } } catch (err) { }
        /* suivi sur M1 jusqu'à 21 h UTC */
        const finJ = Math.min(i1, c.i + 8 * 60); const G = { quantis: { tp1: false, be: false, acq: 0, done: null }, tp1: { done: null }, tp2: { done: null }, r2: { done: null } };
        /* variantes demandées le 16/12 : TP1 à 1R ou 2R (50 % + break-even), reste à la 1re bande, au VWAP, ou à 2R / 3R */
        const vw0 = c.vw, PX = { r1_b1: [e + dir * R, T2], r1_vwap: [e + dir * R, vw0], r1_r2: [e + dir * R, e + dir * 2 * R], r2_r3: [e + dir * 2 * R, e + dir * 3 * R], r2_vwap: [e + dir * 2 * R, vw0], b2_vwap: [T1, vw0] };
        for (const [n, [a1, a2]] of Object.entries(PX)) { const loin = (x, y) => dir * (y - x) > 0; G[n] = { tp1: false, be: false, acq: 0, done: null, t1: a1, t2: loin(a1, a2) ? a2 : a1 }; }
        for (let i = c.i + 1; i <= finJ && Object.values(G).some(g => g.done == null); i++) { const b = m1[i];
          const hitSL = s => dir < 0 ? b.h >= s : b.l <= s, hit = x => dir < 0 ? b.l <= x : b.h >= x;
          if (G.tp1.done == null) { if (hitSL(sl)) G.tp1.done = -1; else if (hit(T1)) G.tp1.done = Math.abs(T1 - e) / R; }
          if (G.tp2.done == null) { if (hitSL(sl)) G.tp2.done = -1; else if (hit(T2)) G.tp2.done = Math.abs(T2 - e) / R; }
          if (G.r2.done == null) { if (hitSL(sl)) G.r2.done = -1; else if (hit(e + dir * 2 * R)) G.r2.done = 2; }
          for (const n of Object.keys(PX)) { const Q = G[n]; if (Q.done != null) continue; const s = Q.be ? e : sl;
            if (hitSL(s)) Q.done = Q.acq + (Q.tp1 ? 0.5 : 1) * (Q.be ? 0 : -1);
            else { if (!Q.tp1 && hit(Q.t1)) { Q.tp1 = true; Q.be = true; Q.acq += 0.5 * Math.abs(Q.t1 - e) / R; } if (Q.tp1 && hit(Q.t2)) Q.done = Q.acq + 0.5 * Math.abs(Q.t2 - e) / R; } }
          const Q = G.quantis; if (Q.done == null) { const s = Q.be ? e : sl;
            if (hitSL(s)) Q.done = Q.acq + (Q.tp1 ? 0.5 : 1) * (Q.be ? 0 : -1);
            else { if (!Q.tp1 && hit(T1)) { Q.tp1 = true; Q.be = true; Q.acq += 0.5 * Math.abs(T1 - e) / R; } if (Q.tp1 && hit(T2)) Q.done = Q.acq + 0.5 * Math.abs(T2 - e) / R; } } }
        const fermeture = (m1[finJ].c - e) * dir / R;
        for (const [n, g] of Object.entries(G)) if (g.done == null) g.done = 'acq' in g ? g.acq + (g.tp1 ? 0.5 : 1) * fermeture : fermeture;
        const cout = ((spH[h] ?? spMed) + comm) / R;
        const PJ = profil(i0, c.i), pocJ = Math.abs(PJ.POC - ext) <= 0.25 * c.sg || (dir < 0 ? PJ.POC > e && PJ.POC <= ext + 0.25 * c.sg : PJ.POC < e && PJ.POC >= ext - 0.25 * c.sg); /* 27/12 : POC du jour en cours */
        OUT.push({ sym, tf: TFMS / 6e4, t: c.t + TFMS, dir, bande: k, dom: +dom[c.i].toFixed(3), poc_jour: PJ.POC, poc_jour_conf: pocJ, poc_jour_dist: +(dir * (PJ.POC - e) / R).toFixed(2), e, sl, R, sigma: c.sg, tp1: T1, tp2: T2, niveaux: niv, niv2, vpin: rangVP(c.i), zone, bos4: b4, heure: h,
          r: Object.fromEntries(Object.entries(G).map(([n, g]) => [n, +(g.done - cout).toFixed(3)])), fin_i: finJ, cout: +cout.toFixed(3) });
        if (dir < 0) coolH = q + 6; else coolB = q + 6; /* une seule entrée par toucher (30 min) */
      } }
  }
  console.error(`${sym} : ${OUT.filter(o => o.sym === sym).length} signaux`);
}
fs.writeFileSync(process.env.SORTIE || '/tmp/vwap.json', JSON.stringify(OUT));
