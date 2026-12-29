/* 30/12 (Pierre : « l'indicateur sur d'autres unités de temps, pour avoir 1 à 2 signaux par jour et par actif ») : fréquence et résultat par unité de temps.
   Usage : node verif/vwap_tf_analyse.js ACTIF /tmp/v-1.json /tmp/v-3.json … */
const fs = require('fs'), [, , SYM, ...F] = process.argv;
const st = L => { const R = L.map(x => x.r.quantis); if (!R.length) return '   0'; const g = R.filter(r => r > 0).reduce((a, b) => a + b, 0), p = -R.filter(r => r < 0).reduce((a, b) => a + b, 0), s = R.reduce((a, b) => a + b, 0); return `${String(R.length).padStart(4)} ${(s >= 0 ? '+' : '') + s.toFixed(1)}R PF ${p ? (g / p).toFixed(2) : '∞'}`; };
for (const f of F) { const S = JSON.parse(fs.readFileSync(f, 'utf8')).filter(s => s.sym === SYM); if (!S.length) continue;
  const t0 = Math.min(...S.map(s => s.t)), t1 = Math.max(...S.map(s => s.t)), mid = t0 + 365 * 864e5, jours = (t1 - t0) / 864e5 * 5 / 7, vm = SYM === 'USDJPY' ? 0.7 : 0.8, V = s => (s.vpin || 0) >= vm;
  const flux = s => !['USDJPY', 'BTCUSD'].includes(SYM) || s.dir * s.dom < -0.1, niv = s => s.niveaux.length || (SYM === 'XAUUSD' && s.niv2 && s.niv2.length);
  const G = { 'config live (b3+niveau+VPIN+POC+flux)': s => s.bande === 3 && niv(s) && V(s) && s.poc_jour_dist >= 1 && flux(s), 'bande 3 + VPIN + POC': s => s.bande === 3 && V(s) && s.poc_jour_dist >= 1, 'bande 3 + POC': s => s.bande === 3 && s.poc_jour_dist >= 1,
    'bandes 2-3 + niveau + VPIN + POC': s => niv(s) && V(s) && s.poc_jour_dist >= 1, 'bande 3 seule': s => s.bande === 3 };
  for (const [n, g] of Object.entries(G)) { const L = S.filter(g); console.log(`[tf] ${SYM.padEnd(7)} M${String(S[0].tf).padEnd(3)} ${n.padEnd(38)} ${(L.length / jours).toFixed(2)}/jour ${st(L)} | an1 ${st(L.filter(x => x.t < mid))} | an2 ${st(L.filter(x => x.t >= mid))}`); } }
