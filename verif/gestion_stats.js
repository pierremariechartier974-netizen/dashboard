/* Étude : quelle gestion selon le contexte, et faut-il affiner les zones larges ?
   Rejoue le scanner comme backtest.js (60 j de M5) et, pour chaque setup, simule sur le même chemin de prix :
   - SUIVI   : gestion actuelle (BE à 1,5R, stop qui suit de cible en cible) ;
   - F3      : façon Olinvest, BE à 1R puis sortie complète à 3R ;
   - F3b     : BE à 1,5R puis sortie complète à 3R ;
   puis des gestions HYBRIDES : F3 seulement dans un contexte donné (incertitude, turbulence, hors kill zones, volume faible), SUIVI sinon.
   Affinage : si la zone dépasse W × ATR H1, ordre limite plus profond (à mi-chemin entre l'entrée et le stop, stop inchangé),
   valable 2 h ; non rempli = trade manqué. Résultats en R du risque réellement pris (risque % fixe par trade).
   Usage : node verif/gestion_stats.js /tmp/bt.json /tmp/v.json */
const fs = require('fs');
const SDO = require('../sdo.js'), ENGINE = require('../engine.js');
const IN = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), VOL = process.argv[3] && fs.existsSync(process.argv[3]) ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : {};
const RULES = (() => { try { return JSON.parse(fs.readFileSync('signals/rules.json', 'utf8')).conditions; } catch (e) { return ENGINE.DEFAULT_RULES; } })();
const toBars = a => a.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] }));
const hourR = t => (new Date(t).getUTCHours() + 4) % 24;

function gerer(B, dir, e, sl0, C, mode, n) { /* mode : {be, tp3:bool} */
  let sl = sl0, k = 0; const R = Math.abs(e - sl0);
  for (let i = 0; i < Math.min(n, B.length); i++) { const b = B[i];
    if (dir > 0 ? b.l <= sl : b.h >= sl) return (sl - e) * dir / R;
    if (mode.tp3 && (dir > 0 ? b.h >= e + 3 * R : b.l <= e - 3 * R)) return 3;
    if (dir > 0 ? b.h >= e + mode.be * R : b.l <= e - mode.be * R) { if ((sl - e) * dir < 0) sl = e; }
    if (!mode.tp3) while (k < C.length && (dir > 0 ? b.h >= C[k] : b.l <= C[k])) { const nv = k === 0 ? e + dir * R : C[k - 1]; if ((nv - sl) * dir > 0) sl = nv; k++; } }
  const last = B[Math.min(n, B.length) - 1]; return last ? (last.c - e) * dir / R : 0;
}
const MODES = { SUIVI: { be: 1.5 }, F3: { be: 1, tp3: true }, F3b: { be: 1.5, tp3: true } };

/* volume relatif : volume des 12 dernières M5 / médiane du même créneau sur les 10 jours précédents */
const VB = {}; for (const k in VOL) VB[k] = toBars(VOL[k].m5 || []);
function volRel(sym, t) {
  const B = VB[sym]; if (!B || !B.length) return null;
  const somme = t1 => { let lo = 0, hi = B.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (B[m].t <= t1) lo = m; else hi = m - 1; } if (B[lo].t > t1 || t1 - B[lo].t > 9e5) return null; let s = 0; for (let j = lo; j > lo - 12 && j >= 0; j--) { if (t1 - B[j].t > 3.6e6) break; s += B[j].v || 0; } return s; };
  const cur = somme(t); if (cur == null) return null; const ref = [];
  for (let d = 1; d <= 14 && ref.length < 10; d++) { const x = somme(t - d * 864e5); if (x) ref.push(x); }
  if (ref.length < 4) return null; ref.sort((a, b) => a - b); const med = ref[ref.length >> 1]; return med > 0 ? cur / med : null;
}

const S = [];
for (const sym of Object.keys(IN).filter(k => !k.startsWith('_'))) {
  const m5 = toBars(IN[sym].m5), h1all = toBars(IN[sym].h1);
  let hIdx = 0, sd = null, b4 = 0, b1 = 0, ind = null; const lastKey = {};
  for (let i = 60; i < m5.length - 12; i += 3) {
    const t = m5[i].t + 5 * 60e3;
    if (m5[i].t - m5[i - 24].t > 3 * 36e5) continue;
    let k = hIdx; while (k < h1all.length && h1all[k].t + 36e5 <= t) k++;
    if (k !== hIdx || !sd) { hIdx = k; if (hIdx < 300) continue; const h1 = h1all.slice(Math.max(0, hIdx - 1000), hIdx), h4 = SDO.resample(h1, 4);
      sd = SDO.analyze(h1, m5[i].c); b4 = ENGINE.lastBOS(h4, 2); b1 = ENGINE.lastBOS(h1, 3); ind = ENGINE.htf(h1, h4); }
    if (!sd) continue;
    const r = ENGINE.findSetups(m5.slice(i - 59, i + 1), sd, { bias4: b4, bias1: b1, mb: 0, walls: [], minRR: 2, hourReunion: hourR(t), ind, rules: RULES, garderObstacles: true, sym, corr: {}, flux: null, m5long: m5.slice(Math.max(0, i - 863), i + 1) });
    for (const c of r.cands) {
      const key = c.dir + '|' + c.zone.lo.toFixed(5); if (lastKey[key] && t - lastKey[key] < 4 * 36e5) continue; lastKey[key] = t;
      if (!c.base) continue;
      const fut = m5.slice(i + 1, i + 1 + 864), C = (c.cibles || []).map(x => x.p), o = {};
      for (const [nm, md] of Object.entries(MODES)) o[nm] = gerer(fut, c.dir, c.e, c.sl, C, md, 864);
      /* affinage : ordre limite plus profond */
      const larg = (c.zone.hi - c.zone.lo) / c.aH1, e2 = c.e - c.dir * 0.5 * Math.abs(c.e - c.sl); let fill = -1;
      for (let j = 0; j < 24 && j < fut.length; j++) { if (c.dir > 0 ? fut[j].l <= e2 : fut[j].h >= e2) { fill = j; break; } }
      const aff = {}; if (fill >= 0) { const f2 = fut.slice(fill); for (const [nm, md] of Object.entries(MODES)) { /* bougie de remplissage : si elle touche aussi le stop, on compte la perte */
          aff[nm] = (c.dir > 0 ? f2[0].l <= c.sl : f2[0].h >= c.sl) ? -1 : gerer(f2.slice(1), c.dir, e2, c.sl, C, md, 864 - fill); } }
      S.push({ sym, t, hr: hourR(t), dir: c.dir, f: c.f, e: c.e, sl: c.sl, c1: C[0], n: ENGINE.etoiles(c.f).n, larg, o, aff: fill >= 0 ? aff : null, vr: volRel(sym, t) });
    }
  }
  console.error(`${sym} : ${S.filter(s => s.sym === sym).length} setups retenus`);
}
/* turbulence : volatilité du jour dans le tiers supérieur de l'actif */
const q70 = {}; for (const sym of new Set(S.map(s => s.sym))) { const v = S.filter(s => s.sym === sym).map(s => s.f.vol_jour_pct).sort((a, b) => a - b); q70[sym] = v[Math.floor(v.length * 0.7)]; }
const CTX = {
  incertitude: s => !s.f.htf_aligne || s.f.inter_contre || s.f.obst_mineur_2r || s.f.obst_m15_2r,
  turbulence: s => s.f.vol_jour_pct >= q70[s.sym],
  hors_kill_zones: s => !s.f.kz_londres && !s.f.kz_us,
  volume_faible: s => s.vr != null && s.vr < 0.7,
};
CTX['un des quatre'] = s => ['incertitude', 'turbulence', 'hors_kill_zones', 'volume_faible'].some(k => CTX[k](s));
const risky = f => f.htf_contre || f.obst_majeur_2r;
const POP = { '4-5 étoiles': S.filter(s => s.n >= 4), 'qualité': S.filter(s => s.n >= 4 && !risky(s.f) && s.f.fvg_m5) };
const fmt = (a, nb) => { const m = a.reduce((x, y) => x + y, 0); return `${String(nb == null ? a.length : nb).padStart(4)} trades  total ${(m >= 0 ? '+' : '') + m.toFixed(1).padStart(5)}R  moyen ${(m / Math.max(1, a.length) >= 0 ? '+' : '') + (m / Math.max(1, a.length)).toFixed(2)}R  gagnants ${(a.filter(x => x > 0).length / Math.max(1, a.length) * 100).toFixed(0)} %`; };
for (const [nom, P] of Object.entries(POP)) {
  console.log(`\n=================== ${nom} (${P.length} setups, volume mesuré sur ${P.filter(s => s.vr != null).length}) ===================`);
  console.log('Gestion unique :'); for (const m of Object.keys(MODES)) console.log(`  ${m.padEnd(38)} ${fmt(P.map(s => s.o[m]))}`);
  console.log('Contexte : SUIVI vs F3 à l\'intérieur du contexte');
  for (const [cn, fn] of Object.entries(CTX)) { const A = P.filter(fn); console.log(`  ${cn.padEnd(18)} SUIVI ${fmt(A.map(s => s.o.SUIVI))}\n  ${''.padEnd(18)} F3    ${fmt(A.map(s => s.o.F3))}\n  ${''.padEnd(18)} F3b   ${fmt(A.map(s => s.o.F3b))}`); }
  console.log('Hybrides (F3 dans le contexte, SUIVI ailleurs) :');
  for (const [cn, fn] of Object.entries(CTX)) for (const m of ['F3', 'F3b']) console.log(`  ${(m + ' si ' + cn).padEnd(38)} ${fmt(P.map(s => fn(s) ? s.o[m] : s.o.SUIVI))}`);
  console.log('Affinage des zones larges (ordre limite à mi-chemin du stop, 2 h) :');
  for (const W of [0, 1, 1.5, 2, 3]) { const A = P.filter(s => s.larg > W), pris = A.filter(s => s.aff);
    console.log(`  zones > ${W} ATR : ${A.length} setups · sans affinage ${fmt(A.map(s => s.o.SUIVI))}`);
    console.log(`  ${''.padEnd(16)}avec affinage (rempli ${pris.length}/${A.length}) SUIVI ${fmt(pris.map(s => s.aff.SUIVI))}`);
    console.log(`  ${''.padEnd(16)}avec affinage + F3 ${fmt(pris.map(s => s.aff.F3))}`);
    const tot = P.map(s => s.larg > W ? (s.aff ? s.aff.SUIVI : 0) : s.o.SUIVI); console.log(`  ${''.padEnd(16)}effet sur l'ensemble : ${fmt(tot.filter((x, i) => !(P[i].larg > W && !P[i].aff)))}`); }
  const tri = [...P].sort((a, b) => a.t - b.t), cut = Math.floor(tri.length / 2);
  console.log('Stabilité (1re moitié / 2e moitié) :');
  for (const [lab, g] of [['SUIVI', s => s.o.SUIVI], ['F3', s => s.o.F3], ['F3 si un des quatre', s => CTX['un des quatre'](s) ? s.o.F3 : s.o.SUIVI], ['F3 si hors_kill_zones', s => CTX.hors_kill_zones(s) ? s.o.F3 : s.o.SUIVI], ['F3 si volume_faible', s => CTX.volume_faible(s) ? s.o.F3 : s.o.SUIVI], ['F3 si turbulence', s => CTX.turbulence(s) ? s.o.F3 : s.o.SUIVI], ['F3 si incertitude', s => CTX.incertitude(s) ? s.o.F3 : s.o.SUIVI]])
    console.log(`  ${lab.padEnd(24)} ${fmt(tri.slice(0, cut).map(g))}  |  ${fmt(tri.slice(cut).map(g))}`);
  console.log('Affinage > 1,5 ATR, par moitié :'); for (const [lab, A] of [['1re', tri.slice(0, cut)], ['2e', tri.slice(cut)]]) { const B = A.filter(s => s.larg > 1.5); console.log(`  ${lab} sans ${fmt(B.map(s => s.o.SUIVI))} | avec ${fmt(B.filter(s => s.aff).map(s => s.aff.SUIVI))}`); }
}
console.log('\nPar actif (qualité) : SUIVI / F3 / affinage>1,5ATR');
for (const sym of new Set(S.map(s => s.sym))) { const P = POP['qualité'].filter(s => s.sym === sym); console.log(`  ${sym.padEnd(7)} SUIVI ${fmt(P.map(s => s.o.SUIVI))} | F3 ${fmt(P.map(s => s.o.F3))}`); }

/* ---------- volatilité implicite (méthode Quantis : IV ÷ 19 = mouvement attendu du jour, en %) ---------- */
const IVF = process.argv[4]; if (IVF && fs.existsSync(IVF)) {
  const IV = JSON.parse(fs.readFileSync(IVF, 'utf8'));
  const ivAvant = (sym, t) => { const L = IV[sym]; if (!L || !L.length) return null; let r = null; for (const [ti, v] of L) { if (ti + 864e5 <= t) r = { v, ti }; else break; } if (!r) return null;
    const hist = L.filter(([ti]) => ti < r.ti && ti > r.ti - 90 * 864e5).map(x => x[1]).sort((a, b) => a - b); return { iv: r.v, med: hist.length > 20 ? hist[hist.length >> 1] : null }; };
  const Q = S.filter(s => s.n >= 4 && IV[s.sym]).map(s => { const x = ivAvant(s.sym, s.t); if (!x) return null; const em = x.iv / 19 / 100 * s.e, R = Math.abs(s.e - s.sl);
    return { s, em, deuxR: 2 * R / em, stop: R / em, c1: s.c1 != null ? Math.abs(s.c1 - s.e) / em : null, regime: x.med ? x.iv / x.med : null }; }).filter(Boolean);
  const qual = x => !risky(x.s.f) && x.s.f.fvg_m5;
  console.log(`\n=================== Volatilité implicite (4-5 étoiles, ${Q.length} setups sur ${[...new Set(Q.map(x => x.s.sym))].join(', ')}) ===================`);
  for (const [lab, fn] of [['tous 4-5★', () => true], ['qualité', qual]]) {
    const A = Q.filter(fn); console.log(`\n${lab} : ${A.length}`);
    console.log(' Distance de l\'objectif 2R en part du mouvement attendu du jour (IV ÷ 19) :');
    for (const [a, b] of [[0, 0.25], [0.25, 0.5], [0.5, 0.75], [0.75, 1], [1, 9]]) { const B = A.filter(x => x.deuxR >= a && x.deuxR < b); console.log(`  2R = ${a}–${b} × mouvement attendu   SUIVI ${fmt(B.map(x => x.s.o.SUIVI))} | F3 ${fmt(B.map(x => x.s.o.F3))}`); }
    console.log(' Taille du stop en part du mouvement attendu :');
    for (const [a, b] of [[0, 0.1], [0.1, 0.2], [0.2, 0.35], [0.35, 9]]) { const B = A.filter(x => x.stop >= a && x.stop < b); console.log(`  stop = ${a}–${b} × mouvement attendu   SUIVI ${fmt(B.map(x => x.s.o.SUIVI))}`); }
    console.log(' Régime d\'IV (IV du jour / médiane 90 j) :');
    for (const [a, b, n] of [[0, 0.85, 'IV basse'], [0.85, 1.15, 'IV normale'], [1.15, 9, 'IV haute']]) { const B = A.filter(x => x.regime != null && x.regime >= a && x.regime < b); console.log(`  ${n.padEnd(11)} SUIVI ${fmt(B.map(x => x.s.o.SUIVI))} | F3 ${fmt(B.map(x => x.s.o.F3))}`); }
    for (const sym of [...new Set(A.map(x => x.s.sym))]) { const B = A.filter(x => x.s.sym === sym); console.log(`  ${sym} · 2R ≤ 0,5 × attendu ${fmt(B.filter(x => x.deuxR <= 0.5).map(x => x.s.o.SUIVI))} | 2R > 0,5 ${fmt(B.filter(x => x.deuxR > 0.5).map(x => x.s.o.SUIVI))}`); }
  }
  const tri = Q.filter(qual).sort((a, b) => a.s.t - b.s.t), cut = tri.length >> 1;
  console.log('\nStabilité qualité (1re / 2e moitié) :');
  for (const [lab, f] of [['2R ≤ 0,5 × attendu', x => x.deuxR <= 0.5], ['2R > 0,5 × attendu', x => x.deuxR > 0.5], ['IV haute', x => x.regime >= 1.15], ['IV basse/normale', x => x.regime != null && x.regime < 1.15]]) console.log(`  ${lab.padEnd(22)} ${fmt(tri.slice(0, cut).filter(f).map(x => x.s.o.SUIVI))} | ${fmt(tri.slice(cut).filter(f).map(x => x.s.o.SUIVI))}`);
}
