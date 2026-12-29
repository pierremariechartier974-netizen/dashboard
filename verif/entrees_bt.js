/* Backtest des MANIÈRES D'ENTRER (12 mois, données M1 Alpine) — demande de Pierre du 15/12.
   Les zones et setups viennent du moteur actuel (4-5★ retenus, sans obstacle majeur avant 2R), exactement comme le bot.
   À partir du moment où le prix touche la zone, on rejoue la veille minute par minute (jusqu'à 5 h 40, ou zone cassée) et on compare :
     • déclencheur « CHoCH » en M1, M3, M5 ou M15 (clôture au-delà du dernier creux / sommet de l'UT, pivot 2/2) ;
     • déclencheur « rejet » en M1, M3, M5 ou M15 (bougie qui a touché la zone et clôture de nouveau hors de la zone, dans le sens du trade) ;
     • croisements : CHoCH M1 + structure M5 déjà retournée, rejet M15 + CHoCH M1, rejet M5 + CHoCH M1, CHoCH M3 + rejet M15 ;
     • « actuel » : CHoCH M1 + FVG M5 dans le sens du trade (mode qualité du bot).
   Deux façons d'exécuter chaque déclencheur : au marché à la clôture, ou en PULLBACK (ordre limite à 50 % de l'impulsion de retournement,
   valable 60 min, sinon pas de trade). Stop : celui du bot (au-delà de la zone). Gestion actuelle (BE 1,5R, 25 % à 2R, le reste suit les cibles, 72 h).
   Coûts réels Alpine (spread de l'heure + commission). Compte 50 000 $, 1 % par trade. Usage : node verif/entrees_bt.js /tmp/ct.json */
const fs = require('fs'), SDO = require('../sdo.js'), ENGINE = require('../engine.js');
const D = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const RULES = (() => { try { return JSON.parse(fs.readFileSync('signals/rules.json', 'utf8')); } catch (e) { return {}; } })(), CUR = RULES.conditions || ENGINE.DEFAULT_RULES;
const JOUR = 864e5, hourR = t => (new Date(t).getUTCHours() + 4) % 24, CAP0 = 50000;
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const TFS = process.env.NOUVELLES === '4' ? { M1: 1, M3: 3, M5: 5, M10: 10, M15: 15 } : ['2', '3'].includes(process.env.NOUVELLES) ? { M1: 1, M3: 3, M5: 5, M15: 15, H1: 60 } : { M1: 1, M3: 3, M5: 5, M15: 15 };
const T = [];
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })), m5 = agr(m1, 3e5), h1all = agr(m1, 36e5);
  const spH = X.spread || {}, spV = Object.values(spH).sort((a, b) => a - b), spMed = spV.length ? spV[spV.length >> 1] : 0, info = X.info || {};
  const comm = info.preciseTradingCommissionRate ? 2 * info.preciseTradingCommissionRate / 1e8 / (info.lot || 1) : 0;
  const i1 = t => { let lo = 0, hi = m1.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (m1[m].t < t) lo = m + 1; else hi = m; } return lo; };
  /* 1) setups du moteur (comme le bot) */
  let hIdx = 0, sd = null, b4 = 0, b1 = 0, ind = null; const lastKey = {}, setups = [];
  const DEC = +(process.env.DEC || 0); /* décalage de la grille de passage (0, 1 ou 2) pour mesurer la dispersion */
  for (let i = 60 + DEC; i < m5.length - 12; i += 3) {
    const t = m5[i].t + 3e5; if (m5[i].t - m5[i - 24].t > 3 * 36e5) continue;
    let k = hIdx; while (k < h1all.length && h1all[k].t + 36e5 <= t) k++;
    if (k !== hIdx || !sd) { hIdx = k; if (hIdx < 300) continue; const h1 = h1all.slice(Math.max(0, hIdx - 1000), hIdx), h4 = SDO.resample(h1, 4);
      sd = SDO.analyze(h1, m5[i].c); b4 = ENGINE.lastBOS(h4, 2); b1 = ENGINE.lastBOS(h1, 3); ind = ENGINE.htf(h1, h4); }
    if (!sd) continue;
    const r = ENGINE.findSetups(m5.slice(i - 59, i + 1), sd, { bias4: b4, bias1: b1, mb: 0, walls: [], minRR: 2, hourReunion: hourR(t), ind, rules: CUR, garderObstacles: true, sym, corr: {}, flux: null, m5long: m5.slice(Math.max(0, i - 863), i + 1) });
    for (const c of r.cands) {
      const key = c.dir + '|' + c.zone.lo.toFixed(5); if (lastKey[key] && t - lastKey[key] < 6 * 36e5) continue; lastKey[key] = t;
      if (!c.base || ENGINE.etoiles(c.f).n < 4 || c.f.obst_majeur_2r) continue;
      setups.push({ t, c });
    }
  }
  /* 2) veille rejouée sur M1 */
  const surTF = (A, n) => { const o = []; for (const b of A) { const k = Math.floor(b.t / (n * 6e4)) * n * 6e4, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.n++; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c, n: 1 }); } return o; };
  for (const { t, c } of setups) {
    const dir = c.dir, z = c.zone, sl0 = c.sl, j0 = i1(t - 30 * 6e4), j1 = Math.min(m1.length, i1(t) + 340);
    if (j1 - j0 < 60) continue;
    const W = m1.slice(j0, j1), dansZone = b => dir > 0 ? b.l <= z.hi : b.h >= z.lo, casse = b => dir > 0 ? b.c < z.lo : b.c > z.hi;
    const trig = {}; /* nom -> { k (index M1 de clôture), ext (extrême atteint dans la zone) } */
    const tfB = {}; for (const [nom, n] of Object.entries(TFS)) tfB[nom] = surTF(W, n);
    const debut = W.findIndex(b => b.t >= t - 5 * 6e4 && dansZone(b)); if (debut < 0) continue;
    const tDeb = W[debut].t; let fin = W.length; for (let k = debut; k < W.length; k++) if (casse(W[k])) { fin = k; break; }
    const tFin = W[fin - 1] ? W[fin - 1].t : Infinity;
    for (const [nom, n] of Object.entries(TFS)) {
      const B = tfB[nom], ms = n * 6e4; let ext = dir > 0 ? Infinity : -Infinity, toucheZ = false, piv = null, choch = null, rejet = null;
      for (let q = 2; q < B.length; q++) { const b = B[q], fermeA = b.t + ms - 6e4; if (b.t + ms <= tDeb - 30 * 6e4) continue; if (fermeA > tFin) break;
        /* pivot (creux pour une vente / sommet pour un achat) confirmé 2 bougies après */
        const p = B[q - 2]; if (q >= 4) { const w = B.slice(q - 4, q + 1); if (dir < 0 ? p.l === Math.min(...w.map(x => x.l)) : p.h === Math.max(...w.map(x => x.h))) piv = dir < 0 ? p.l : p.h; }
        if (b.t + ms <= tDeb) continue;
        if (dansZone(b)) { toucheZ = true; ext = dir > 0 ? Math.min(ext, b.l) : Math.max(ext, b.h); }
        if (!toucheZ) continue;
        if (!rejet && dansZone(b) && (dir > 0 ? b.c > z.hi && b.c > b.o : b.c < z.lo && b.c < b.o)) rejet = { tk: fermeA, ext };
        if (!choch && piv != null && (dir > 0 ? b.c > piv && piv > ext : b.c < piv && piv < ext)) choch = { tk: fermeA, ext };
        if (choch && rejet) break; }
      if (choch) trig['CHoCH ' + nom] = choch; if (rejet) trig['rejet ' + nom] = rejet;
    }
    /* FVG M5 dans le sens du trade après le CHoCH M1 (mode qualité actuel) */
    if (trig['CHoCH M1']) { const B5 = tfB.M5; let ok = null; for (let q = 2; q < B5.length; q++) { const fa = B5[q].t + 3e5 - 6e4; if (fa < trig['CHoCH M1'].tk || fa > tFin) continue; if (dir > 0 ? B5[q - 2].h < B5[q].l : B5[q - 2].l > B5[q].h) { ok = { tk: Math.max(fa, trig['CHoCH M1'].tk), ext: trig['CHoCH M1'].ext }; break; } } if (ok) trig['actuel (CHoCH M1 + FVG M5)'] = ok; }
    /* NOUVELLES entrées (demande du 15/12 après-midi) : rejet M15 « fort », englobante M15, rejet M15 confirmé par la bougie suivante,
       et ordre limite posé au bord de la zone dès le premier contact (stop zone) */
    const NOUV = !!process.env.NOUVELLES;
    if (NOUV) {
      const B = tfB.M15, ms = 9e5; let ext = dir > 0 ? Infinity : -Infinity, touche = false, prev = null, rj = null;
      for (let q = 1; q < B.length; q++) { const b = B[q], fa = b.t + ms - 6e4; if (b.t + ms <= tDeb) { prev = b; continue; } if (fa > tFin) break;
        if (dansZone(b)) { touche = true; ext = dir > 0 ? Math.min(ext, b.l) : Math.max(ext, b.h); }
        if (!touche) { prev = b; continue; }
        const rng = (b.h - b.l) || 1e-9, corps = Math.abs(b.c - b.o), meche = dir > 0 ? Math.min(b.o, b.c) - b.l : b.h - Math.max(b.o, b.c);
        if (rj && !trig['rejet M15 confirmé'] && b.t > rj.b.t && (dir > 0 ? b.c > rj.b.h : b.c < rj.b.l)) trig['rejet M15 confirmé'] = { tk: fa, ext: rj.ext };
        if (dansZone(b) && (dir > 0 ? b.c > z.hi && b.c > b.o : b.c < z.lo && b.c < b.o)) {
          if (!trig['rejet M15 fort'] && (meche >= 0.4 * rng || corps >= 0.6 * rng) && (dir > 0 ? b.c >= b.l + 0.66 * rng : b.c <= b.h - 0.66 * rng)) trig['rejet M15 fort'] = { tk: fa, ext };
          if (!trig['englobante M15'] && prev && (dir > 0 ? b.c > Math.max(prev.o, prev.c) && b.o <= Math.min(prev.o, prev.c) : b.c < Math.min(prev.o, prev.c) && b.o >= Math.max(prev.o, prev.c))) trig['englobante M15'] = { tk: fa, ext };
          if (!rj) rj = { b, ext };
        }
        prev = b; }
      trig['contact (limite bord de zone)'] = { tk: W[debut].t, ext: dir > 0 ? z.hi : z.lo, contact: true };
    }
    /* 19/12 (Pierre) : rejet confirmé (bougie de rejet puis bougie suivante qui clôture au-delà) en M1, M3, M5, M10 et M15 */
    if (process.env.NOUVELLES === '4') for (const [nomTF, n] of [['M1', 1], ['M3', 3], ['M5', 5], ['M10', 10], ['M15', 15]]) {
      const B = tfB[nomTF], ms = n * 6e4; let ext = dir > 0 ? Infinity : -Infinity, touche = false, rj = null;
      for (let q = 1; q < B.length; q++) { const b = B[q], fa = b.t + ms - 6e4; if (b.t + ms <= tDeb) continue; if (fa > tFin) break;
        if (dansZone(b)) { touche = true; ext = dir > 0 ? Math.min(ext, b.l) : Math.max(ext, b.h); }
        if (!touche) continue;
        if (rj && b.t > rj.b.t && (dir > 0 ? b.c > rj.b.h : b.c < rj.b.l)) { trig[`rejet ${nomTF} confirmé`] = { tk: fa, ext: rj.ext }; break; }
        if (!rj && dansZone(b) && (dir > 0 ? b.c > z.hi && b.c > b.o : b.c < z.lo && b.c < b.o)) rj = { b, ext }; }
    }
    const apres = (a, b, nom) => { if (trig[a] && trig[b]) trig[nom] = { tk: Math.max(trig[a].tk, trig[b].tk), ext: dir > 0 ? Math.min(trig[a].ext, trig[b].ext) : Math.max(trig[a].ext, trig[b].ext) }; };
    if (['2', '3'].includes(process.env.NOUVELLES)) { /* croisements d'unités de temps (demande du 15/12) */
      apres('rejet M15', 'CHoCH M5', 'rejet M15 + CHoCH M5'); apres('rejet M15', 'CHoCH M3', 'rejet M15 + CHoCH M3');
      apres('rejet M15 confirmé', 'CHoCH M1', 'confirmé M15 + CHoCH M1'); apres('rejet M15 confirmé', 'CHoCH M5', 'confirmé M15 + CHoCH M5');
      apres('rejet H1', 'rejet M15 confirmé', 'rejet H1 + confirmé M15');
      /* confirmé M15 seulement si la dernière bougie H1 close va dans le sens du trade */
      if (trig['rejet M15 confirmé']) { const tk = trig['rejet M15 confirmé'].tk, H = tfB.H1.filter(b => b.t + 36e5 - 6e4 <= tk), h = H[H.length - 1];
        if (h && (dir > 0 ? h.c > h.o : h.c < h.o)) trig['confirmé M15 + H1 dans le sens'] = trig['rejet M15 confirmé']; } }
    apres('CHoCH M5', 'CHoCH M1', 'CHoCH M1 + CHoCH M5'); apres('rejet M15', 'CHoCH M1', 'rejet M15 + CHoCH M1'); apres('rejet M5', 'CHoCH M1', 'rejet M5 + CHoCH M1'); apres('rejet M15', 'CHoCH M3', 'rejet M15 + CHoCH M3'); apres('rejet M5', 'CHoCH M3', 'rejet M5 + CHoCH M3');
    /* exécution + gestion */
    const AFF = process.env.AFFINAGE === '1' || !!process.env.NOUVELLES, rngM1 = (() => { const L = m1.slice(Math.max(0, i1(tDeb) - 30), i1(tDeb)).map(x => x.h - x.l).sort((a, b) => a - b); return L[L.length >> 1] || 0; })();
    for (const [nom, tr] of Object.entries(trig)) {
      if (AFF && !NOUV && !['rejet M15', 'CHoCH M1', 'actuel (CHoCH M1 + FVG M5)'].includes(nom)) continue;
      if (NOUV && process.env.NOUVELLES === '1' && !['rejet M15', 'rejet M15 fort', 'englobante M15', 'rejet M15 confirmé', 'contact (limite bord de zone)'].includes(nom)) continue;
      if (process.env.NOUVELLES === '3' && !['actuel (CHoCH M1 + FVG M5)', 'rejet M15', 'rejet M15 confirmé', 'rejet M15 + CHoCH M5', 'rejet M15 + CHoCH M3', 'confirmé M15 + CHoCH M1', 'confirmé M15 + CHoCH M5', 'rejet H1 + confirmé M15', 'confirmé M15 + H1 dans le sens'].includes(nom)) continue;
      if (process.env.NOUVELLES === '4' && !['M1', 'M3', 'M5', 'M10', 'M15'].some(tf => nom === `rejet ${tf}` || nom === `rejet ${tf} confirmé`) && !['rejet M15 + CHoCH M1', 'rejet M15 + CHoCH M3'].includes(nom)) continue;
      if (process.env.NOUVELLES === '2' && !['rejet M15 confirmé', 'rejet M15 + CHoCH M5', 'rejet M15 + CHoCH M3', 'rejet M15 + CHoCH M1', 'confirmé M15 + CHoCH M1', 'confirmé M15 + CHoCH M5', 'rejet H1', 'rejet H1 + confirmé M15', 'confirmé M15 + H1 dans le sens'].includes(nom)) continue;
      const k = i1(tr.tk); if (!m1[k]) continue;
      const MODES = AFF ? ['marché', 'pullback 50'] : ['marché', 'pullback'];
      for (const mode0 of (tr.contact ? ['limite'] : MODES)) for (const stopM of (tr.contact ? ['zone'] : AFF ? ['zone', 'affiné'] : ['zone'])) {
        const mode = AFF ? `${mode0} · stop ${stopM}` : mode0, pct = mode0 === 'marché' || mode0 === 'limite' ? null : mode0 === 'pullback' ? 0.5 : +mode0.split(' ')[1] / 100;
        /* stop affiné : au-delà de l'extrême atteint dans la zone (+ demi-range M1, comme la veille actuelle), jamais au-delà du stop de zone */
        let slX = sl0; if (tr.contact) slX = (dir > 0 ? z.lo : z.hi) - dir * Math.max(0.1 * (z.hi - z.lo), rngM1); /* ordre au bord : stop au-delà de toute la zone */
        if (stopM === 'affiné') { slX = tr.ext - dir * Math.max(rngM1 * 0.5, Math.abs(m1[k].c - sl0) * 0.05); if (dir > 0 ? slX < sl0 : slX > sl0) slX = sl0; }
        let e = tr.contact ? (m1[k - 1] ? (dir > 0 ? Math.min(tr.ext, m1[k - 1].c) : Math.max(tr.ext, m1[k - 1].c)) : tr.ext) : m1[k].c, ke = k;
        if (pct != null) { const lim = tr.ext + (e - tr.ext) * pct; ke = -1; for (let q = k + 1; q < Math.min(m1.length, k + 61); q++) { if (dir > 0 ? m1[q].c < slX : m1[q].c > slX) break; if (dir > 0 ? m1[q].l <= lim : m1[q].h >= lim) { ke = q; break; } } if (ke < 0) continue; e = lim; }
        /* 29/12 (Pierre) : STOPS_PIPS="10,15" → en plus du stop du bot, variantes à stop fixe en pips (EUR/USD : 1 pip = 0,0001), même risque en $ */
        const VAR = [['', slX], ...String(process.env.STOPS_PIPS || '').split(',').filter(Boolean).map(x => [` · stop ${x} pips`, e - dir * +x * (sym.endsWith('JPY') ? 0.01 : 0.0001)]),
          /* 29/12 (bis) : STOPS_BORNES="10-20" → stop du bot ramené entre 10 et 20 pips (élargi s'il est plus court, plafonné s'il est plus long) */
          ...String(process.env.STOPS_BORNES || '').split(',').filter(Boolean).map(x => { const [mn, mx] = x.split('-').map(Number), pip = sym.endsWith('JPY') ? 0.01 : 0.0001, d0 = Math.abs(e - slX) / pip;
            return [` · stop borné ${mn}-${mx} pips`, e - dir * Math.min(mx, Math.max(mn, d0)) * pip]; })];
        const sl0b = sl0; for (const [vn, slV] of VAR) { const sl0 = slV;
        const R = Math.abs(e - sl0); if (!(R > 0) || (dir > 0 ? e <= sl0 : e >= sl0)) continue;
        const C = (c.cibles || []).filter(x => (x.p - e) * dir >= 2 * R); if (!C.length) continue; /* cible ≥ 2R exigée, comme le bot */
        const fut = agr(m1.slice(ke + 1, ke + 1 + 72 * 60), 3e5);
        const sx = ENGINE.sorties(fut, { ...c, e, sl: sl0, risk: R, cibles: C }, 864); if (!sx) continue;
        const r = (sx.excursion_max >= 2 ? 0.5 + 0.75 * sx.suivi_be15 : sx.suivi_be15) - ((spH[new Date(m1[ke].t).getUTCHours()] ?? spMed) + comm) / R;
        T.push({ sym, t: m1[ke].t, id: t, nom, mode: mode + vn, r, R, Rzone: Math.abs(e - sl0b), delai: (m1[ke].t - tDeb) / 6e4 });
      } }
    }
  }
  console.error(`${sym} : ${m1.length} M1 · ${setups.length} zones 4-5★ touchées`);
}
const meth = [...new Set(T.map(x => x.nom + ' · ' + x.mode))];
const t0 = Math.min(...T.map(x => x.t)), t1 = Math.max(...T.map(x => x.t)), mi = (t0 + t1) / 2, sem = (t1 - t0) / (7 * JOUR);
const res = meth.map(m => { const A = T.filter(x => x.nom + ' · ' + x.mode === m).sort((a, b) => a.t - b.t), R = A.map(x => x.r), s = R.reduce((a, b) => a + b, 0);
  let c = 0, pic = 0, dd = 0, ser = 0, pire = 0; for (const r of R) { c += r; pic = Math.max(pic, c); dd = Math.min(dd, c - pic); if (r < -0.05) { ser++; pire = Math.max(pire, ser); } else if (r > 0.05) ser = 0; }
  const h1 = A.filter(x => x.t < mi).map(x => x.r), h2 = A.filter(x => x.t >= mi).map(x => x.r), mo = a => a.length ? a.reduce((p, q) => p + q, 0) / a.length : 0;
  const parA = {}; for (const x of A) (parA[x.sym] = parA[x.sym] || []).push(x.r);
  return { m, n: A.length, win: R.filter(r => r > 0.05).length / Math.max(1, R.length), moy: s / Math.max(1, R.length), tot: s, usd: s * 500, dd, pire, h1: mo(h1), h2: mo(h2), delai: mo(A.map(x => x.delai)), parA: Object.fromEntries(Object.entries(parA).map(([k, v]) => [k, +mo(v).toFixed(2)])) }; });
res.sort((a, b) => Math.min(b.h1, b.h2) * Math.sqrt(b.n) - Math.min(a.h1, a.h2) * Math.sqrt(a.n));
console.log(`\n================ MANIÈRES D'ENTRER — ${new Date(t0).toISOString().slice(0, 10)} → ${new Date(t1).toISOString().slice(0, 10)} (${sem.toFixed(0)} semaines) ================`);
console.log('classées par solidité (pire des deux semestres × racine du nombre de trades)\n');
for (const x of res) console.log(`${x.m.padEnd(42)} ${String(x.n).padStart(4)} trades (${(x.n / sem).toFixed(1)}/sem) · gagnants ${(x.win * 100).toFixed(0)} % · moyen ${(x.moy >= 0 ? '+' : '') + x.moy.toFixed(3)}R · total ${(x.tot >= 0 ? '+' : '') + x.tot.toFixed(0)}R = ${(x.usd >= 0 ? '+' : '') + (x.usd / 1000).toFixed(1)}k$ sur 50k · semestres ${x.h1.toFixed(2)} / ${x.h2.toFixed(2)} · creux ${x.dd.toFixed(0)}R · série ${x.pire} · délai ${x.delai.toFixed(0)} min · ${JSON.stringify(x.parA)}`);
fs.writeFileSync('/tmp/entrees.json', JSON.stringify(T.map(x => ({ ...x, dec: +(process.env.DEC || 0) }))));
