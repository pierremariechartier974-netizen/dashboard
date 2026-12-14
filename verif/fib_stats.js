/* Étude : où les retracements s'arrêtent-ils vraiment ? (H1, 2 ans, 6 actifs)
   Jambes d'impulsion détectées par zigzag (amplitude ≥ 3 ATR H1). Pour chaque retracement qui se termine par une reprise
   de la tendance (nouvel extrême), on mesure la profondeur maximale atteinte (en ratio de Fibonacci). */
const IN = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
const toBars = a => a.map(x => Array.isArray(x) ? { t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] } : x);
const NIV = [0.5, 0.618, 0.705, 0.764, 0.786, 0.886, 1];
const tous = [];
for (const sym of Object.keys(IN).filter(k => !k.startsWith('_') && IN[k] && IN[k].h1)) {
  const B = toBars(IN[sym].h1); if (B.length < 300) continue;
  const atr = []; for (let i = 0; i < B.length; i++) { const tr = i ? Math.max(B[i].h - B[i].l, Math.abs(B[i].h - B[i - 1].c), Math.abs(B[i].l - B[i - 1].c)) : B[i].h - B[i].l; atr.push(i < 14 ? tr : (atr[i - 1] * 13 + tr) / 14); }
  /* zigzag */
  const piv = []; let dir = 0, ext = 0, ei = 0;
  for (let i = 1; i < B.length; i++) {
    const s = 3 * atr[i];
    if (dir >= 0) { if (B[i].h >= (piv.length ? B[ei].h : -Infinity) || dir === 0) { if (dir === 0 || B[i].h > B[ei].h) ei = i; } if (dir === 0 && i > 20) dir = 1; if (B[ei].h - B[i].l >= s) { piv.push({ i: ei, p: B[ei].h, type: 'H' }); dir = -1; ei = i; } }
    else { if (B[i].l < B[ei].l) ei = i; if (B[i].h - B[ei].l >= s) { piv.push({ i: ei, p: B[ei].l, type: 'L' }); dir = 1; ei = i; } }
  }
  /* jambe A→B puis retracement B→C ; « réussi » si la jambe suivante C→D dépasse B */
  for (let k = 2; k + 1 < piv.length; k++) {
    const A = piv[k - 2], Bp = piv[k - 1], C = piv[k], D = piv[k + 1]; const leg = Math.abs(Bp.p - A.p); if (!leg) continue;
    const prof = Math.abs(C.p - Bp.p) / leg, reprise = Bp.type === 'H' ? D.p > Bp.p : D.p < Bp.p;
    tous.push({ sym, prof, reprise });
  }
}
const R = tous.filter(x => x.reprise && x.prof <= 1.0);
console.log(`Retracements analysés : ${tous.length} ; suivis d'une reprise de tendance (nouvel extrême) : ${R.length}`);
console.log('\nOù s\'arrêtent les retracements suivis d\'une reprise (profondeur maximale) :');
const tr = [[0, 0.5], [0.5, 0.618], [0.618, 0.705], [0.705, 0.764], [0.764, 0.786], [0.786, 0.886], [0.886, 1.0]];
for (const [a, b] of tr) { const n = R.filter(x => x.prof > a && x.prof <= b).length; console.log(`  ${a.toFixed(3)}–${b.toFixed(3)} : ${String(n).padStart(4)}  (${(n / R.length * 100).toFixed(1)} %) · densité ${(n / R.length / (b - a) * 100).toFixed(0)} %/unité`); }
/* bande étroite autour de chaque niveau (±0,02) : concentration des arrêts */
console.log('\nArrêts concentrés autour de chaque niveau (±0,02 de profondeur) :');
for (const L of NIV) { const n = R.filter(x => Math.abs(x.prof - L) <= 0.02).length; console.log(`  ${L} : ${n} (${(n / R.length * 100).toFixed(1)} %)`); }
/* question pratique : un retracement qui a déjà atteint 0,70, où s'arrête-t-il ? (placement du stop) */
const P70 = R.filter(x => x.prof >= 0.70);
console.log(`\nRetracements suivis d'une reprise ayant atteint 0,70 : ${P70.length}`);
for (const L of [0.764, 0.786, 0.82, 0.886, 1.0]) { const n = P70.filter(x => x.prof <= L).length; console.log(`  arrêtés avant ${L} : ${(n / P70.length * 100).toFixed(1)} % → un stop juste au-delà de ${L} aurait tenu ${n}/${P70.length}`); }
console.log('\nPar actif (arrêts entre 0,74 et 0,79) :');
for (const s of [...new Set(R.map(x => x.sym))]) { const r = R.filter(x => x.sym === s), n1 = r.filter(x => x.prof > 0.74 && x.prof <= 0.775).length, n2 = r.filter(x => x.prof > 0.775 && x.prof <= 0.81).length; console.log(`  ${s} : ${r.length} reprises · autour de 0,764 : ${n1} · autour de 0,786 : ${n2}`); }
/* simulation : entrée au 0,705 (cœur de l'OTE), cible = retour à l'extrême de la jambe (0), stop juste au-delà d'un niveau (+0,02) */
console.log('\nSimulation entrée 0,705 → cible extrême de la jambe ; stop au-delà de… (+0,02)');
const sim = (L, arr) => { const E = 0.705, stop = L + 0.02, rr = E / (stop - E); let tot = 0, n = 0, g = 0;
  for (const x of arr.filter(x => x.prof >= E)) { n++; if (x.prof >= stop) tot -= 1; else if (x.reprise) { tot += rr; g++; } }
  return { n, rr: +rr.toFixed(1), reussite: +(g / n * 100).toFixed(0), r_moyen: +(tot / n).toFixed(2), taille: +(1 / (stop - E)).toFixed(1) }; };
for (const s of ['TOUS', ...new Set(tous.map(x => x.sym))]) {
  const arr = s === 'TOUS' ? tous : tous.filter(x => x.sym === s);
  console.log(`  ${s.padEnd(6)} ` + [0.764, 0.786, 0.886].map(L => { const r = sim(L, arr); return `${L} : ${r.r_moyen >= 0 ? '+' : ''}${r.r_moyen}R/trade (gain ${r.rr}R, réussite ${r.reussite} %, n ${r.n})`; }).join(' | '));
}
console.log('  (taille relative du lot : stop 0,764 → 1 ; 0,786 → ' + ((0.784 - 0.705) / (0.806 - 0.705)).toFixed(2) + ' ; 0,886 → ' + ((0.784 - 0.705) / (0.906 - 0.705)).toFixed(2) + ')');
