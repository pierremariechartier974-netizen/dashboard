/* 30/12 (Pierre) : l'Overdrive comme filtre de la stratégie principale. Pour chaque trade du backtest 2 ans (branche backtest-gestion, gestion actuelle),
   position du prix dans la « zone de bruit » du jour au moment de l'entrée : z = (prix / ancrage − 1) / σ(heure), σ = moyenne 14 jours (comme overdrive_bt.js).
   z > 1 : Overdrive à l'achat ; z < −1 : Overdrive à la vente. Un trade « contre l'Overdrive » vend pendant un Overdrive acheteur (ou l'inverse).
   Usage : node verif/overdrive_filtre.js /tmp/ct.json /tmp/g (dossiers r-<ACTIF>-<décalage>/r.json.gz) */
const fs = require('fs'), path = require('path'), zlib = require('zlib'), D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), DIR = process.argv[3];
const SEANCE = { GER40: [7, 15.9] }, OUT = [];
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], c: x[4] })), [hDeb, hFin] = SEANCE[sym] || [0, 23.99];
  const J = new Map(); for (let i = 0; i < m1.length; i++) { const t = m1[i].t, d = Math.floor(t / 864e5), h = (t % 864e5) / 36e5; if (h < hDeb || h >= hFin) continue; if (!J.has(d)) J.set(d, []); J.get(d).push(i); }
  const Z = new Map(), HIST = [];
  for (const d of [...J.keys()].sort((a, b) => a - b)) { const I = J.get(d); if (I.length < 120) continue; const a0 = m1[I[0]].o, t0 = d * 864e5 + hDeb * 36e5, N = Math.round((hFin - hDeb) * 60);
    const mv = new Float64Array(N).fill(NaN); for (const i of I) { const k = Math.floor((m1[i].t - t0) / 6e4); if (k >= 0 && k < N) mv[k] = Math.abs(m1[i].c / a0 - 1); }
    if (isNaN(mv[0])) mv[0] = 0; for (let k = 1; k < N; k++) if (isNaN(mv[k])) mv[k] = mv[k - 1]; /* 30/12 : correctif — la 1re minute manquante ne doit pas propager de valeurs vides */
    if (HIST.length >= 14) for (const i of I) { const k = Math.min(N - 1, Math.floor((m1[i].t - t0) / 6e4)); let s = 0; for (const H of HIST) s += H[k]; s /= HIST.length; if (s > 0) Z.set(m1[i].t, (m1[i].c / a0 - 1) / s); }
    HIST.push(mv); if (HIST.length > 14) HIST.shift(); }
  for (const dd of fs.readdirSync(DIR).filter(x => x.startsWith(`r-${sym}-`))) {
    for (const x of JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, dd, 'r.json.gz')))).trades.filter(x => !x.obst && x.G['1R25_zr_alp'])) {
      const tm = Math.floor(x.t / 6e4) * 6e4 - 6e4; let z = null; for (let k = 0; k < 5 && z == null; k++) z = Z.get(tm - k * 6e4) ?? null;
      OUT.push({ sym, t: x.t, dir: x.dir, et: x.et, r: x.G['1R25_zr_alp'].r * (x.risque || 1), z }); } } }
const t0 = Math.min(...OUT.map(x => x.t)), mid = t0 + 365 * 864e5;
const st = L => { const R = L.map(x => x.r); if (!R.length) return '   0'; const g = R.filter(r => r > 0).reduce((a, b) => a + b, 0), p = -R.filter(r => r < 0).reduce((a, b) => a + b, 0), s = R.reduce((a, b) => a + b, 0); return `${String(R.length).padStart(3)} ${(s >= 0 ? '+' : '') + s.toFixed(1)}R PF ${p ? (g / p).toFixed(2) : '∞'}`; };
for (const sym of [...new Set(OUT.map(x => x.sym))]) { const L = OUT.filter(x => x.sym === sym && x.z != null), za = x => x.dir * x.z; /* za < 0 : le trade va contre le sens du débordement */
  const G = { 'tous': () => true, 'contre Overdrive (z ≤ −1)': x => za(x) <= -1, 'contre Overdrive fort (≤ −1,2)': x => za(x) <= -1.2, 'hors Overdrive contraire (> −1)': x => za(x) > -1, 'dans le sens d\'un Overdrive (≥ 1)': x => za(x) >= 1, 'dans la zone de bruit (|z| < 1)': x => Math.abs(x.z) < 1 };
  for (const [n, g] of Object.entries(G)) { const M = L.filter(g); console.log(`[odf] ${sym.padEnd(7)} ${n.padEnd(34)} ${st(M)} | an1 ${st(M.filter(x => x.t < mid))} | an2 ${st(M.filter(x => x.t >= mid))}`); }
  const SM = OUT.filter(x => x.sym === sym && x.z == null); console.log(`[odf] ${sym} : ${SM.length} trades sans mesure ; données ${new Date(D.symboles[sym].m1[0][0]).toISOString()} → ${new Date(D.symboles[sym].m1.at(-1)[0]).toISOString()} ; exemples ${SM.slice(0, 5).map(x => new Date(x.t).toISOString()).join(', ')}`); }
