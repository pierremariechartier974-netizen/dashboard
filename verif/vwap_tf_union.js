/* 30/12 : signaux « config live » de plusieurs unités de temps réunis (doublons écartés : même sens à moins de 30 min) — fréquence et résultat. Usage : node verif/vwap_tf_union.js ACTIF */
const fs = require('fs'), SYM = process.argv[2], vm = SYM === 'USDJPY' ? 0.7 : 0.8;
const live = s => s.bande === 3 && (s.niveaux.length || (SYM === 'XAUUSD' && s.niv2 && s.niv2.length)) && (s.vpin || 0) >= vm && s.poc_jour_dist >= 1 && (!['USDJPY', 'BTCUSD'].includes(SYM) || s.dir * s.dom < -0.1);
const S = {}; for (const tf of [1, 3, 5, 15]) S[tf] = JSON.parse(fs.readFileSync(`/tmp/v-${tf}.json`, 'utf8')).filter(s => s.sym === SYM && live(s));
const all = Object.values(S).flat(), t0 = Math.min(...all.map(s => s.t)), t1 = Math.max(...all.map(s => s.t)), mid = t0 + 365 * 864e5, jours = (t1 - t0) / 864e5 * 5 / 7;
const st = L => { const R = L.map(x => x.r.quantis); if (!R.length) return '   0'; const g = R.filter(r => r > 0).reduce((a, b) => a + b, 0), p = -R.filter(r => r < 0).reduce((a, b) => a + b, 0), s = R.reduce((a, b) => a + b, 0); return `${String(R.length).padStart(4)} ${(s >= 0 ? '+' : '') + s.toFixed(1)}R PF ${p ? (g / p).toFixed(2) : '∞'}`; };
for (const combo of [[5], [1, 5], [1, 5, 15], [1, 3, 5, 15]]) { const U = combo.flatMap(tf => S[tf]).sort((a, b) => a.t - b.t), K = [], last = {};
  for (const s of U) { if (s.t - (last[s.dir] ?? -1e18) < 30 * 6e4) continue; last[s.dir] = s.t; K.push(s); }
  console.log(`[union] ${SYM.padEnd(7)} M${combo.join('+M').padEnd(12)} ${(K.length / jours).toFixed(2)}/jour ${st(K)} | an1 ${st(K.filter(x => x.t < mid))} | an2 ${st(K.filter(x => x.t >= mid))}`); }
