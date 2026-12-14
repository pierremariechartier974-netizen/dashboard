/* Backtest du modèle intraday d'Olinvest, sur les données du compte Alpine (bougies M1 + volume en ticks, spread réel par heure).
   Modèle (vente ; achat en miroir) :
     1. balayage : le prix dépasse un ancien plus haut M5 (pivot 3/3, formé entre 30 min et 24 h avant) ;
        « extrême » si ce plus haut est dans le haut de la value area de la veille (≥ VAH − 15 % de la VA) ou au-dessus ;
     2. réintégration : une M1 clôture de nouveau sous ce plus haut dans les 20 minutes ;
     3. accumulation puis cassure : une M1 clôture sous le plus bas des 5 M1 précédentes, range ≤ 0,6 ATR M5, dans l'heure ;
        annulé si le prix repasse au-dessus du plus haut du balayage.
   Entrée à la clôture de la M1 de cassure. Stop A : au-dessus de l'accumulation (façon Olinvest, stop serré) ;
   stop B : au-dessus du plus haut du balayage. Coût : spread de l'heure (aller-retour) + commission si connue, en R.
   Gestions : BE1_3R (BE à 1R, tout à 3R) · OLINVEST (50 % à 2R + BE, reste à 5R) · LONGUE (50 % à 2R + BE, reste à 9R) ;
   positions coupées après 8 h. Si une bougie touche stop et objectif, le stop compte (prudent).
   Usage : node verif/intraday_olinvest.js /tmp/ct.json [/tmp/iv.json] */
const fs = require('fs');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const IV = process.argv[3] && fs.existsSync(process.argv[3]) ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : {};
const JOUR = 864e5, M5 = 3e5;

function va(B) { /* value area 70 % à partir du volume en ticks, réparti sur la plage de chaque M1 */
  if (B.length < 60) return null; const lo = Math.min(...B.map(b => b.l)), hi = Math.max(...B.map(b => b.h)); if (!(hi > lo)) return null;
  const N = 80, pas = (hi - lo) / N, H = new Array(N).fill(0);
  for (const b of B) { const a = Math.max(0, Math.floor((b.l - lo) / pas)), z = Math.min(N - 1, Math.floor((b.h - lo) / pas)); for (let i = a; i <= z; i++) H[i] += (b.v || 1) / (z - a + 1); }
  const tot = H.reduce((x, y) => x + y, 0); let p = H.indexOf(Math.max(...H)), a = p, z = p, s = H[p];
  while (s < 0.7 * tot && (a > 0 || z < N - 1)) { const ga = a > 0 ? H[a - 1] : -1, gz = z < N - 1 ? H[z + 1] : -1; if (gz >= ga) s += H[++z]; else s += H[--a]; }
  return { val: lo + a * pas, vah: lo + (z + 1) * pas, poc: lo + (p + 0.5) * pas };
}
const ivHaute = (sym, t) => { const L = IV[sym]; if (!Array.isArray(L)) return null; let k = -1; for (let j = 0; j < L.length && L[j][0] + JOUR <= t; j++) k = j; if (k < 20) return null;
  const H = L.slice(0, k).filter(x => x[0] > L[k][0] - 90 * JOUR).map(x => x[1]).sort((a, b) => a - b); return H.length >= 20 ? L[k][1] > 1.15 * H[H.length >> 1] : null; };

function gerer(B, i0, dir, e, sl, mode) { /* renvoie le R brut (avant coûts) */
  const R = Math.abs(e - sl), fin = Math.min(B.length, i0 + 480); let stop = sl, reste = 1, acquis = 0, tp1 = false;
  const T = { BE1_3R: { be: 1, p1: null, cible: 3 }, OLINVEST: { be: 2, p1: 2, cible: 5 }, LONGUE: { be: 2, p1: 2, cible: 9 } }[mode];
  for (let i = i0; i < fin; i++) { const b = B[i], fav = dir > 0 ? (b.h - e) / R : (e - b.l) / R, contre = dir > 0 ? b.l <= stop : b.h >= stop;
    if (contre) return acquis + reste * (stop - e) * dir / R;
    if (T.p1 && !tp1 && fav >= T.p1) { acquis += 0.5 * T.p1; reste = 0.5; tp1 = true; }
    if (fav >= T.cible) return acquis + reste * T.cible;
    if (fav >= T.be && (stop - e) * dir < 0) stop = e; }
  const last = B[fin - 1]; return acquis + reste * (last.c - e) * dir / R;
}

const TR = [];
for (const [sym, X] of Object.entries(D.symboles || {})) {
  const B = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5] })); if (B.length < 5000) continue;
  const spH = X.spread || {}, spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0;
  const spread = t => spH[new Date(t).getUTCHours()] ?? spMed;
  const info = X.info || {};
  /* M5 + ATR M5(14) */
  const m5 = []; for (const b of B) { const k = Math.floor(b.t / M5) * M5, L = m5[m5.length - 1]; if (L && L.t === k) { L.h = Math.max(L.h, b.h); L.l = Math.min(L.l, b.l); L.c = b.c; } else m5.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); }
  const atr = []; let a = 0; for (let i = 0; i < m5.length; i++) { const tr = i ? Math.max(m5[i].h - m5[i].l, Math.abs(m5[i].h - m5[i - 1].c), Math.abs(m5[i].l - m5[i - 1].c)) : m5[i].h - m5[i].l; a = i < 14 ? (a * i + tr) / (i + 1) : (a * 13 + tr) / 14; atr.push(a); }
  const atrA = t => { let lo = 0, hi = m5.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (m5[m].t <= t) lo = m; else hi = m - 1; } return atr[lo]; };
  /* EMA 200 H1 (tendance) */
  const h1 = []; for (const b of m5) { const k = Math.floor(b.t / 36e5) * 36e5, L = h1[h1.length - 1]; if (L && L.t === k) L.c = b.c; else h1.push({ t: k, c: b.c }); }
  const ema = []; let E = h1.length ? h1[0].c : 0; for (const b of h1) { E += (b.c - E) * 2 / 201; ema.push({ t: b.t + 36e5, e: E }); }
  const emaA = t => { let r = null; for (let lo = 0, hi = ema.length - 1; lo <= hi;) { const m = (lo + hi) >> 1; if (ema[m].t <= t) { r = ema[m].e; lo = m + 1; } else hi = m - 1; } return r; };
  /* value area de la veille, par jour UTC */
  const parJour = {}; for (const b of B) (parJour[Math.floor(b.t / JOUR)] = parJour[Math.floor(b.t / JOUR)] || []).push(b);
  const VA = {}; for (const d in parJour) VA[d] = va(parJour[d]);
  /* pivots M5 (3/3) */
  const piv = []; for (let i = 3; i < m5.length - 3; i++) { const w = m5.slice(i - 3, i + 4);
    if (m5[i].h === Math.max(...w.map(x => x.h))) piv.push({ dir: -1, p: m5[i].h, t: m5[i].t, conf: m5[i + 3].t + M5, pris: false });
    if (m5[i].l === Math.min(...w.map(x => x.l))) piv.push({ dir: 1, p: m5[i].l, t: m5[i].t, conf: m5[i + 3].t + M5, pris: false }); }
  let occupeJusque = { '-1': 0, '1': 0 }, ip = 0; const actifs = [];
  const etat = { '-1': null, '1': null };
  for (let i = 6; i < B.length - 2; i++) {
    const b = B[i];
    while (ip < piv.length && piv[ip].conf <= b.t) actifs.push(piv[ip++]);
    for (let k = actifs.length - 1; k >= 0; k--) if (b.t - actifs[k].t > JOUR || actifs[k].pris) actifs.splice(k, 1);
    const vaJ = VA[Math.floor(b.t / JOUR) - 1];
    for (const dir of [-1, 1]) { /* dir = sens du trade : −1 vente (balayage d'un plus haut), +1 achat */
      let S = etat[dir];
      if (!S) { if (b.t < occupeJusque[dir]) continue;
        const P = actifs.filter(p => p.dir === dir && b.t - p.t >= 30 * 6e4 && (dir < 0 ? b.h > p.p : b.l < p.p));
        for (const p of P) p.pris = true;
        if (P.length) { const p = dir < 0 ? P.reduce((x, y) => y.p > x.p ? y : x) : P.reduce((x, y) => y.p < x.p ? y : x);
          const ext = vaJ ? (dir < 0 ? p.p >= vaJ.vah - 0.15 * (vaJ.vah - vaJ.val) : p.p <= vaJ.val + 0.15 * (vaJ.vah - vaJ.val)) : null;
          etat[dir] = { niv: p.p, ext, ts: i, extreme: dir < 0 ? b.h : b.l, reint: (dir < 0 ? b.c < p.p : b.c > p.p) ? i : null }; }
        continue; }
      S.extreme = dir < 0 ? Math.max(S.extreme, b.h) : Math.min(S.extreme, b.l);
      if (S.reint == null) { if (dir < 0 ? b.c < S.niv : b.c > S.niv) S.reint = i; else if (i - S.ts > 20) etat[dir] = null; continue; }
      if (i - S.ts > 60 || (dir < 0 ? b.h > S.extreme + 1e-12 && b.c > S.extreme : b.l < S.extreme && b.c < S.extreme)) { etat[dir] = null; continue; }
      if (i - S.reint < 3) continue;
      const W = B.slice(i - 5, i), rh = Math.max(...W.map(x => x.h)), rl = Math.min(...W.map(x => x.l)), A5 = atrA(b.t);
      if (rh - rl > 0.6 * A5) continue;
      if (!(dir < 0 ? b.c < rl : b.c > rh)) continue;
      /* entrée */
      etat[dir] = null; const e = b.c, sp = spread(b.t);
      for (const [stopNom, sl] of [['A', dir < 0 ? rh + 0.1 * A5 : rl - 0.1 * A5], ['B', dir < 0 ? S.extreme + 0.1 * A5 : S.extreme - 0.1 * A5]]) {
        const R = Math.abs(e - sl); if (!(R > 0)) continue;
        const cout = sp / R; if (cout > 0.4) continue; /* stop trop serré pour le spread : on passe */
        const o = {}; for (const m of ['BE1_3R', 'OLINVEST', 'LONGUE']) o[m] = gerer(B, i + 1, dir, e, sl, m) - cout;
        const em = emaA(b.t), h = new Date(b.t).getUTCHours();
        TR.push({ sym, t: b.t, dir, stop: stopNom, R, cout, o, ext: S.ext, kz: (h >= 7 && h < 11) || (h >= 12 && h < 16), tendance: em == null ? null : (dir > 0 ? e > em : e < em), iv: ivHaute(sym, b.t) });
      }
      occupeJusque[dir] = b.t + 30 * 6e4;
    }
  }
  console.error(`${sym} (${info.nom || ''}) : ${B.length} M1 · spread médian ${spMed} · commission ${JSON.stringify({ c: info.commission, type: info.commissionType })} · setups ${TR.filter(x => x.sym === sym).length / 2}`);
}

const semaines = (() => { const t = TR.map(x => x.t); return t.length ? (Math.max(...t) - Math.min(...t)) / (7 * JOUR) : 1; })();
const fmt = A => { if (!A.length) return '   0'; const s = A.reduce((x, y) => x + y, 0); let pic = 0, cum = 0, dd = 0; for (const r of A) { cum += r; pic = Math.max(pic, cum); dd = Math.min(dd, cum - pic); }
  return `${String(A.length).padStart(4)} · ${(A.length / semaines).toFixed(1)}/sem · total ${(s >= 0 ? '+' : '') + s.toFixed(1)}R · moyen ${(s / A.length >= 0 ? '+' : '') + (s / A.length).toFixed(2)}R · gagnants ${(A.filter(x => x > 0.05).length / A.length * 100).toFixed(0)} % · creux max ${dd.toFixed(1)}R`; };
const tri = a => [...a].sort((x, y) => x.t - y.t);
for (const st of ['A', 'B']) {
  const T = tri(TR.filter(x => x.stop === st));
  console.log(`\n================ Stop ${st} (${st === 'A' ? 'au-dessus de l\'accumulation, façon Olinvest' : 'au-delà du balayage'}) · ${semaines.toFixed(1)} semaines ================`);
  console.log(`coût moyen (spread) : ${(T.reduce((x, y) => x + y.cout, 0) / Math.max(1, T.length)).toFixed(2)}R par trade`);
  for (const m of ['BE1_3R', 'OLINVEST', 'LONGUE']) {
    console.log(`\n-- gestion ${m}`);
    console.log(`  tous                       ${fmt(T.map(x => x.o[m]))}`);
    console.log(`  extrême de VA              ${fmt(T.filter(x => x.ext).map(x => x.o[m]))}`);
    console.log(`  hors extrême de VA         ${fmt(T.filter(x => x.ext === false).map(x => x.o[m]))}`);
    console.log(`  kill zones                 ${fmt(T.filter(x => x.kz).map(x => x.o[m]))}`);
    console.log(`  extrême VA + kill zones    ${fmt(T.filter(x => x.ext && x.kz).map(x => x.o[m]))}`);
    console.log(`  dans le sens EMA200 H1     ${fmt(T.filter(x => x.tendance === true).map(x => x.o[m]))}`);
    console.log(`  contre EMA200 H1           ${fmt(T.filter(x => x.tendance === false).map(x => x.o[m]))}`);
    console.log(`  IV haute (or/BTC/pétrole)  ${fmt(T.filter(x => x.iv === true).map(x => x.o[m]))}`);
    console.log(`  IV normale                 ${fmt(T.filter(x => x.iv === false).map(x => x.o[m]))}`);
    for (const s of [...new Set(T.map(x => x.sym))]) console.log(`  ${s.padEnd(8)} tous ${fmt(T.filter(x => x.sym === s).map(x => x.o[m]))}\n  ${''.padEnd(8)} ext+KZ ${fmt(T.filter(x => x.sym === s && x.ext && x.kz).map(x => x.o[m]))}`);
    const E = T.filter(x => x.ext && x.kz), c = E.length >> 1; console.log(`  stabilité ext+KZ : 1re moitié ${fmt(E.slice(0, c).map(x => x.o[m]))} | 2e ${fmt(E.slice(c).map(x => x.o[m]))}`);
    const c2 = T.length >> 1; console.log(`  stabilité tous   : 1re moitié ${fmt(T.slice(0, c2).map(x => x.o[m]))} | 2e ${fmt(T.slice(c2).map(x => x.o[m]))}`);
  }
}
fs.writeFileSync('/tmp/intraday_trades.json', JSON.stringify(TR));
