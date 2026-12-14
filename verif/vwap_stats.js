/* Étude : le VWAP du jour et la value area de la veille améliorent-ils les entrées SDO ?
   Pour chaque setup du backtest (signals/samples.json), on calcule au moment de l'entrée :
   - z = (prix − VWAP du jour) / écart-type pondéré par le volume, orienté dans le sens du trade (dz < 0 = on achète sous le VWAP / vend au-dessus) ;
   - la position par rapport à la value area (70 % du volume) de la veille : sous VAL / dedans / au-dessus de VAH, orientée dans le sens du trade ;
   - la « réintégration » : le prix est sorti de la value area aujourd'hui du côté opposé au trade et y est revenu.
   Résultat comparé : R moyen avec la gestion actuelle (sx.suivi). */
const fs = require('fs'), ENGINE = require('../engine.js');
const V = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const S = JSON.parse(fs.readFileSync('signals/samples.json', 'utf8')).filter(s => s.sx && s.sx.suivi != null && s.issue !== 'expiré');
const JOUR = 864e5, bars = a => a.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] }));
const D = {}; for (const k in V) D[k] = { m5: bars(V[k].m5 || []), h1: bars(V[k].h1 || []) };
const dernier = (B, t) => { let lo = 0, hi = B.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (B[m].t + (B === undefined ? 0 : 0) <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; };

function valueArea(B) { /* volume réparti uniformément sur la plage de chaque bougie */
  const lo = Math.min(...B.map(b => b.l)), hi = Math.max(...B.map(b => b.h)); if (!(hi > lo)) return null;
  const N = 60, pas = (hi - lo) / N, h = new Array(N).fill(0);
  for (const b of B) { const a = Math.max(0, Math.floor((b.l - lo) / pas)), z = Math.min(N - 1, Math.floor((b.h - lo) / pas)); for (let i = a; i <= z; i++) h[i] += (b.v || 1) / (z - a + 1); }
  const tot = h.reduce((x, y) => x + y, 0); let p = h.indexOf(Math.max(...h)), a = p, z = p, acc = h[p];
  while (acc < 0.7 * tot && (a > 0 || z < N - 1)) { const ga = a > 0 ? h[a - 1] : -1, gz = z < N - 1 ? h[z + 1] : -1; if (gz >= ga) acc += h[++z]; else acc += h[--a]; }
  return { val: lo + a * pas, vah: lo + (z + 1) * pas, poc: lo + (p + 0.5) * pas };
}

function mesure(s) {
  const d = D[s.actif]; if (!d) return null;
  const B = d.m5.length && d.m5[0].t <= s.t - JOUR ? d.m5 : d.h1, tf = B === d.m5 ? 3e5 : 36e5;
  const i = dernier(B, s.t - tf); if (i < 0 || s.t - B[i].t > 3 * tf + 3 * 36e5) return null; /* trou de données (week-end, séance fermée) */
  const j0 = Math.floor(s.t / JOUR) * JOUR, auj = [], hier = [];
  for (let k = i; k >= 0 && B[k].t >= j0 - JOUR; k--) (B[k].t >= j0 ? auj : hier).push(B[k]);
  if (auj.length < (tf === 3e5 ? 12 : 2) || hier.length < (tf === 3e5 ? 24 : 4)) return null;
  const vtot = auj.reduce((x, b) => x + (b.v || 0), 0); if (!(vtot > 0)) return null;
  let sp = 0, sp2 = 0; for (const b of auj) { const tp = (b.h + b.l + b.c) / 3; sp += tp * b.v; sp2 += tp * tp * b.v; }
  const vwap = sp / vtot, sd = Math.sqrt(Math.max(0, sp2 / vtot - vwap * vwap)), prix = B[i].c;
  if (!(sd > 0)) return null;
  const va = valueArea(hier); if (!va) return null;
  const dz = s.dir * (prix - vwap) / sd;
  const cote = s.dir > 0 ? (prix < va.val ? 'escompte' : prix > va.vah ? 'au-delà' : 'dedans') : (prix > va.vah ? 'escompte' : prix < va.val ? 'au-delà' : 'dedans');
  const minJ = Math.min(...auj.map(b => b.l)), maxJ = Math.max(...auj.map(b => b.h));
  const reint = s.dir > 0 ? (minJ < va.val && prix >= va.val && prix <= va.vah) : (maxJ > va.vah && prix <= va.vah && prix >= va.val);
  const poc = s.dir * (prix - va.poc) / sd;
  return { dz, cote, reint, poc, tf: tf === 3e5 ? 'M5' : 'H1' };
}

const ligne = (nom, a) => { if (!a.length) return `  ${nom.padEnd(34)}    0`; const r = a.map(s => s.sx.suivi), m = r.reduce((x, y) => x + y, 0) / r.length, g = r.filter(x => x > 0).length / r.length;
  return `  ${nom.padEnd(34)} ${String(a.length).padStart(4)}  R moyen ${(m >= 0 ? '+' : '') + m.toFixed(2)}  gagnants ${(g * 100).toFixed(0)} %  total ${(m * a.length).toFixed(1)}R`; };
const risky = f => f.htf_contre || f.obst_majeur_2r;
const POP = { 'tous les setups retenus': S.filter(s => s.base), '4-5 étoiles': S.filter(s => s.base && ENGINE.etoiles(s.f).n >= 4), 'qualité (4-5★ sans contre-tendance ni obstacle, FVG M5)': S.filter(s => s.base && ENGINE.etoiles(s.f).n >= 4 && !risky(s.f) && s.f.fvg_m5) };
const M = new Map(); let nM5 = 0, nH1 = 0; for (const s of S) { const m = mesure(s); if (m) { M.set(s, m); m.tf === 'M5' ? nM5++ : nH1++; } }
console.log(`Setups mesurés : ${M.size} / ${S.length} (M5 : ${nM5}, H1 : ${nH1})`);
for (const [nom, P] of Object.entries(POP)) {
  const A = P.filter(s => M.has(s)); console.log(`\n=== ${nom} ===`); console.log(ligne('ensemble mesuré', A));
  console.log(' VWAP du jour (écart orienté dans le sens du trade) :');
  for (const [n, a, b] of [['très loin, côté escompte (< −2σ)', -99, -2], ['escompte (−2σ à −0,5σ)', -2, -0.5], ['proche du VWAP (±0,5σ)', -0.5, 0.5], ['côté tendance (0,5σ à 2σ)', 0.5, 2], ['étiré dans le sens du trade (> 2σ)', 2, 99]]) console.log(ligne(n, A.filter(s => { const z = M.get(s).dz; return z >= a && z < b; })));
  console.log(' Value area de la veille (orientée dans le sens du trade) :');
  for (const c of ['escompte', 'dedans', 'au-delà']) console.log(ligne(c === 'escompte' ? 'hors VA côté escompte' : c === 'dedans' ? 'dans la VA' : 'hors VA côté tendance (acceptation)', A.filter(s => M.get(s).cote === c)));
  console.log(ligne('réintégration de la VA aujourd\'hui', A.filter(s => M.get(s).reint)));
  console.log(' Combinaison :');
  console.log(ligne('VWAP ±0,5σ ou escompte + réintégration/escompte VA', A.filter(s => { const m = M.get(s); return m.dz < 0.5 && (m.reint || m.cote === 'escompte'); })));
  console.log(ligne('VWAP étiré > 2σ côté trade', A.filter(s => M.get(s).dz >= 2)));
}
console.log('\nPar actif (4-5 étoiles) : R moyen selon le côté du VWAP');
for (const a of Object.keys(D)) { const P = POP['4-5 étoiles'].filter(s => s.actif === a && M.has(s)); console.log(ligne(`${a} · sous/au VWAP côté trade (dz<0,5)`, P.filter(s => M.get(s).dz < 0.5))); console.log(ligne(`${a} · au-delà (dz≥0,5)`, P.filter(s => M.get(s).dz >= 0.5))); }
const train = [...M.keys()].filter(s => s.base).sort((a, b) => a.t - b.t), cut = Math.floor(train.length * 0.6);
console.log('\nStabilité (60 % anciens / 40 % récents, tous setups retenus) :');
for (const [n, f] of [['dz < 0,5', s => M.get(s).dz < 0.5], ['dz ≥ 0,5', s => M.get(s).dz >= 0.5], ['dz ≥ 2', s => M.get(s).dz >= 2], ['VA escompte', s => M.get(s).cote === 'escompte'], ['réintégration', s => M.get(s).reint]]) { console.log(ligne(`${n} · anciens`, train.slice(0, cut).filter(f))); console.log(ligne(`${n} · récents`, train.slice(cut).filter(f))); }
