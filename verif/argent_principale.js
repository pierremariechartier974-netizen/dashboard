/* 28/12 (Pierre) : la stratégie principale sur l'or (XAUUSD) gagne-t-elle à une confluence sur l'argent (XAGUSD) ?
   Pour chaque trade or du backtest 2 ans (branche backtest-gestion, gestion actuelle 1R25 + retournement, frais Alpine), on mesure au moment de l'entrée :
   - zone : l'argent est lui aussi dans (ou à moins de 0,2 ATR d') une zone SDO H1/H4 du même sens ;
   - smt : divergence classique — sur les 3 dernières heures, l'or a dépassé son extrême des 3 h précédentes (côté du trade) et l'argent non ;
   - tendance : l'argent au-dessus (achat) / en dessous (vente) de sa moyenne 50 H1 ;
   - vwap : écart de l'argent à son VWAP du jour (z) du même côté que l'or (−dir·z ≥ 1 = l'argent aussi en excès) ;
   - elan : l'argent a déjà bougé dans le sens du trade sur les 30 dernières minutes.
   Lecture seule. Usage : node verif/argent_principale.js /tmp/ct.json /tmp/gestion (dossier des r-XAUUSD-<décalage>/r.json.gz) */
const fs = require('fs'), path = require('path'), zlib = require('zlib'), SDO = require('../sdo.js');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), DIR = process.argv[3];
if (process.argv[4]) Object.assign(D.symboles, JSON.parse(fs.readFileSync(process.argv[4], 'utf8')).symboles); /* argent dans un fichier à part (backtest élargi) */
const m = k => D.symboles[k].m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] || 1 }));
const AU = m('XAUUSD'), AG = m('XAGUSD');
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.v += b.v; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }); } return o; };
const H1 = agr(AG, 36e5), idx = (B, t) => { let lo = 0, hi = B.length - 1, r = -1; while (lo <= hi) { const md = (lo + hi) >> 1; if (B[md].t <= t) { r = md; lo = md + 1; } else hi = md - 1; } return r; };
const ext = (B, a, b) => { let h = -Infinity, l = Infinity; for (let i = Math.max(0, a); i <= b; i++) { h = Math.max(h, B[i].h); l = Math.min(l, B[i].l); } return { h, l }; };
function traits(t, dir) {
  const f = {}, ia = idx(AG, t - 6e4), iu = idx(AU, t - 6e4); if (ia < 400 || iu < 400 || t - AG[ia].t > 15 * 6e4) return null;
  const ih = idx(H1, t - 36e5); /* H1 clôturées */
  if (ih > 300) { try { const h1 = H1.slice(Math.max(0, ih - 800), ih + 1), px = AG[ia].c, sd = SDO.analyze(h1, px), a = sd.atr;
      f.zone = !!sd.zones.find(z => (z.type === 'demand') === (dir > 0) && px >= z.lo - 0.2 * a && px <= z.hi + 0.2 * a);
      let s = 0; for (let i = ih - 49; i <= ih; i++) s += H1[i].c; f.tendance = dir * (px - s / 50) > 0; } catch (e) { } }
  const A1 = ext(AU, iu - 179, iu), A0 = ext(AU, iu - 359, iu - 180), G1 = ext(AG, ia - 179, ia), G0 = ext(AG, ia - 359, ia - 180);
  const orDepasse = dir > 0 ? A1.l < A0.l : A1.h > A0.h, agDepasse = dir > 0 ? G1.l < G0.l : G1.h > G0.h; f.smt = orDepasse && !agDepasse; f.les_deux = orDepasse && agDepasse;
  const j0 = Math.floor(t / 864e5) * 864e5; let sv = 0, spv = 0, sp2 = 0; for (let i = ia; i >= 0 && AG[i].t >= j0; i--) { const b = AG[i], tp = (b.h + b.l + b.c) / 3; sv += b.v; spv += b.v * tp; sp2 += b.v * tp * tp; }
  if (sv) { const vw = spv / sv, sg = Math.sqrt(Math.max(0, sp2 / sv - vw * vw)); f.z = sg > 0 ? +((AG[ia].c - vw) / sg).toFixed(2) : 0; f.vwap = -dir * f.z >= 1; }
  f.elan = dir * (AG[ia].c - AG[Math.max(0, ia - 30)].c) > 0; return f; }
const RES = [];
for (const d of fs.readdirSync(DIR).filter(x => /^r-XAUUSD-\d$/.test(x))) {
  const T = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, d, 'r.json.gz')))).trades.filter(x => (process.env.ELARGI || !x.obst) && x.G['1R25_zr_alp']);
  for (const x of T) RES.push({ dec: +d.slice(-1), t: x.t, dir: x.dir, et: x.et, obst: !!x.obst, r: +(x.G['1R25_zr_alp'].r * (x.risque || 1)).toFixed(3), f: traits(x.t, x.dir) }); }
fs.writeFileSync('/tmp/argent.json', JSON.stringify(RES));
const t0 = Math.min(...RES.map(x => x.t)), mid = t0 + 365 * 864e5;
const st = L => { const R = L.map(x => x.r), g = R.filter(r => r > 0).reduce((a, b) => a + b, 0), p = -R.filter(r => r < 0).reduce((a, b) => a + b, 0); return `${String(R.length).padStart(3)} trades ${(R.reduce((a, b) => a + b, 0) >= 0 ? '+' : '') + R.reduce((a, b) => a + b, 0).toFixed(1)}R PF ${p ? (g / p).toFixed(2) : '∞'}`; };
const ligne = (n, L) => console.log(`[argent] ${n.padEnd(34)} ${st(L)} | an1 ${st(L.filter(x => x.t < mid))} | an2 ${st(L.filter(x => x.t >= mid))}`);
const OK = RES.filter(x => x.f); console.log(`[argent] ${RES.length} trades or (3 décalages), ${OK.length} avec données argent`);
if (process.env.ELARGI) { /* 28/12 : la SMT argent peut-elle ajouter des trades refusés aujourd'hui (3 étoiles, obstacle avant 2R) ? */
  const G = { 'actuels (≥4★, sans obstacle)': x => x.et >= 4 && !x.obst, '3★ sans obstacle (refusés)': x => x.et === 3 && !x.obst, '≥4★ avec obstacle avant 2R (refusés)': x => x.et >= 4 && x.obst, '3★ avec obstacle (refusés)': x => x.et === 3 && x.obst };
  for (const [n, f] of Object.entries(G)) { const L = OK.filter(f); ligne(n, L); ligne('   + SMT argent oui', L.filter(x => x.f.smt)); ligne('   + SMT argent non', L.filter(x => !x.f.smt)); }
  const ACT = OK.filter(G['actuels (≥4★, sans obstacle)']), AJ = OK.filter(x => !(x.et >= 4 && !x.obst) && x.f.smt);
  ligne('PROPOSITION actuels + refusés avec SMT', [...ACT, ...AJ]); process.exit(0); }
ligne('BASE (stratégie actuelle)', OK);
for (const k of ['zone', 'smt', 'les_deux', 'tendance', 'vwap', 'elan']) { ligne(`argent ${k} = oui`, OK.filter(x => x.f[k] === true)); ligne(`argent ${k} = non`, OK.filter(x => x.f[k] === false)); }
