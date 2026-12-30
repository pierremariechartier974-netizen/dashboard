/* 30/12 (Pierre : « Quantis parle d'Overdrive, on peut s'en servir ? ») — backtest du mode Overdrive de Quantis, inspiré de Zarattini, Aziz & Barbon (2024) :
   la « zone de bruit » du jour = prix d'ancrage (minuit UTC, ou ouverture de séance pour les indices) × (1 ± σ(t)), où σ(t) = moyenne sur 14 jours de
   l'écart absolu |prix / ancrage − 1| à la même heure. Le prix qui sort de la zone (clôture d'un point de contrôle) donne un signal dans le sens de la sortie.
   Variantes testées (frais Alpine compris, résultats en R) :
     papier30 : contrôle toutes les 30 min, stop suiveur = max(bord, VWAP du jour) pour un achat (min pour une vente), sortie en fin de séance ;
     papier5  : idem, contrôle toutes les 5 min ;
     fixe     : contrôle 30 min, stop au bord de la zone au moment de l'entrée, 50 % à 1R puis break-even, reste à 2R, fin de séance au plus tard ;
   + filtre « fort » : sortie d'au moins 20 % au-delà du bord (prix − ancrage ≥ 1,2 σ). Lecture seule. Usage : node verif/overdrive_bt.js /tmp/ct.json */
const fs = require('fs'), D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const SEANCE = { GER40: [7, 15.5, 15.9], NDX: [13.5, 19.5, 19.9], DJ: [13.5, 19.5, 19.9], BTCUSD: [0, 23.5, 23.9], ETHUSD: [0, 23.5, 23.9] }, DEF = [0, 20.5, 20.9];
const OUT = [];
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] || 1 })); if (m1.length < 5e4) continue;
  const spH = X.spread || {}, spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0, info = X.info || {};
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0;
  const [hDeb, hFinEntree, hSortie] = SEANCE[sym] || DEF;
  /* découpage en jours de séance */
  const J = new Map(); for (let i = 0; i < m1.length; i++) { const t = m1[i].t, d = Math.floor(t / 864e5), h = (t % 864e5) / 36e5; if (h < hDeb || h >= hSortie) continue; if (!J.has(d)) J.set(d, []); J.get(d).push(i); }
  const jours = [...J.keys()].sort((a, b) => a - b), HIST = []; /* écarts des jours précédents, minute par minute depuis l'ancrage */
  for (const d of jours) {
    const I = J.get(d); if (I.length < 120) continue; const a0 = m1[I[0]].o, t0 = d * 864e5 + hDeb * 36e5, N = Math.round((hSortie - hDeb) * 60);
    const mv = new Float64Array(N).fill(NaN); for (const i of I) { const k = Math.floor((m1[i].t - t0) / 6e4); if (k >= 0 && k < N) mv[k] = Math.abs(m1[i].c / a0 - 1); }
    if (isNaN(mv[0])) mv[0] = 0; for (let k = 1; k < N; k++) if (isNaN(mv[k])) mv[k] = mv[k - 1]; /* 30/12 : correctif — la 1re minute manquante ne doit pas propager de valeurs vides */
    if (HIST.length >= 14) {
      const sig = k => { let s = 0; for (const H of HIST) s += H[k]; return s / HIST.length; };
      let sv = 0, spv = 0; const VW = new Float64Array(I.length); I.forEach((i, j) => { const b = m1[i], tp = (b.h + b.l + b.c) / 3; sv += b.v; spv += b.v * tp; VW[j] = spv / sv; });
      for (const [nom, pas, mode, tp1] of [['papier30', 30, 'suiveur'], ['papier5', 5, 'suiveur'], ['fixe', 30, 'fixe'], ['tp1_37', 30, 'suiveur', [{ r: 1.67, part: 0.37 }]], ['p50_2R', 30, 'suiveur', [{ r: 2, part: 0.5 }]], ['p25_3R', 30, 'suiveur', [{ r: 3, part: 0.25 }]],
        ['p30_5R', 30, 'suiveur', [{ r: 5, part: 0.3 }]], ['p25_2R_4R', 30, 'suiveur', [{ r: 2, part: 0.25 }, { r: 4, part: 0.25 }]], ['p33_1_2_3R', 30, 'suiveur', [{ r: 1, part: 0.33 }, { r: 2, part: 0.33 }, { r: 3, part: 0.33 }]]]) { /* 30/12 : TP partiels (part = fraction de la position initiale), reste en stop suiveur */ /* 30/12 : variantes Quantis — 37 % pris à +1,67R (puis break-even ou non), reste en stop suiveur */
        let pos = null;
        const fermer = (j, px, raison) => { const b = m1[I[j]], h = new Date(b.t).getUTCHours(), cout = ((spH[h] ?? spMed) + comm);
          const brut = pos.realise + pos.reste * pos.dir * (px - pos.e) / pos.R;
          OUT.push({ sym, nom, t: pos.t, dir: pos.dir, fort: pos.fort, r: +(brut - cout / pos.R).toFixed(3), cout: +(cout / pos.R).toFixed(3), raison, h: new Date(pos.t).getUTCHours() }); pos = null; };
        for (let j = 0; j < I.length; j++) {
          const b = m1[I[j]], k = Math.min(N - 1, Math.floor((b.t - t0) / 6e4)), s = sig(k), up = a0 * (1 + s), lo = a0 * (1 - s), hh = (b.t % 864e5) / 36e5;
          if (pos) { /* stops intrabarre */
            if (mode === 'fixe') {
              if (pos.dir > 0 ? b.l <= pos.stop : b.h >= pos.stop) { fermer(j, pos.stop, 'stop'); continue; }
              if (!pos.tp1 && (pos.dir > 0 ? b.h >= pos.e + pos.R : b.l <= pos.e - pos.R)) { pos.tp1 = true; pos.realise += 0.5; pos.reste = 0.5; pos.stop = pos.e; }
              if (pos.dir > 0 ? b.h >= pos.e + 2 * pos.R : b.l <= pos.e - 2 * pos.R) { fermer(j, pos.e + pos.dir * 2 * pos.R, 'tp2'); continue; }
            } else { if (pos.dir > 0 ? b.l <= pos.stop : b.h >= pos.stop) { fermer(j, pos.stop, 'stop'); continue; }
              for (const [n, T] of (tp1 || []).entries()) if (!(pos.faits || []).includes(n) && (pos.dir > 0 ? b.h >= pos.e + T.r * pos.R : b.l <= pos.e - T.r * pos.R)) { pos.faits = [...(pos.faits || []), n]; pos.realise += T.part * T.r; pos.reste -= T.part; } }
          }
          if (hh >= hSortie - 1 / 60 - 1e-9 || j === I.length - 1) { if (pos) fermer(j, b.c, 'fin de séance'); break; }
          const ctrl = (Math.floor((b.t - t0) / 6e4) + 1) % pas === 0; if (!ctrl) continue;
          if (pos && mode === 'suiveur') { const st = pos.dir > 0 ? Math.max(up, VW[j]) : Math.min(lo, VW[j]); if (pos.dir * (st - pos.stop) > 0) pos.stop = st; if (pos.dir * (b.c - pos.stop) <= 0) fermer(j, b.c, 'retour dans la zone'); }
          if (!pos && hh < hFinEntree && hh >= hDeb + 0.5) {
            const dir = b.c > up ? 1 : b.c < lo ? -1 : 0; if (!dir) continue;
            const stop = mode === 'fixe' ? (dir > 0 ? up : lo) - dir * 0.1 * s * a0 : (dir > 0 ? Math.max(up, VW[j]) : Math.min(lo, VW[j]));
            const R = Math.max(Math.abs(b.c - stop), 0.15 * s * a0, 3 * (spH[new Date(b.t).getUTCHours()] ?? spMed)); if (!(R > 0)) continue;
            pos = { t: b.t, dir, e: b.c, stop: b.c - dir * R, R, fort: Math.abs(b.c / a0 - 1) >= 1.2 * s, realise: 0, reste: 1, tp1: false };
          }
        }
      }
    }
    HIST.push(mv); if (HIST.length > 14) HIST.shift();
  }
}
fs.writeFileSync('/tmp/overdrive.json', JSON.stringify(OUT));
const t0 = Math.min(...OUT.map(x => x.t)), mid = t0 + 365 * 864e5;
const st = L => { const R = L.map(x => x.r); if (!R.length) return '   0'; const g = R.filter(r => r > 0).reduce((a, b) => a + b, 0), p = -R.filter(r => r < 0).reduce((a, b) => a + b, 0), s = R.reduce((a, b) => a + b, 0); return `${String(R.length).padStart(4)} ${(s >= 0 ? '+' : '') + s.toFixed(1)}R PF ${p ? (g / p).toFixed(2) : '∞'}`; };
for (const sym of [...new Set(OUT.map(x => x.sym))]) for (const nom of ['papier30', 'tp1_37', 'p50_2R', 'p25_3R', 'p30_5R', 'p25_2R_4R', 'p33_1_2_3R']) for (const f of [false, true]) {
  const L = OUT.filter(x => x.sym === sym && x.nom === nom && (!f || x.fort));
  console.log(`[overdrive] ${sym.padEnd(7)} ${(nom + (f ? ' fort' : '')).padEnd(14)} ${st(L)} | an1 ${st(L.filter(x => x.t < mid))} | an2 ${st(L.filter(x => x.t >= mid))} | frais moy ${(L.reduce((a, b) => a + b.cout, 0) / (L.length || 1)).toFixed(2)}R`); }
