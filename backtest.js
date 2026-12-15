#!/usr/bin/env node
/* Backtest du scanner SDO, apprentissage continu des règles et entraînement du modèle.
   Usage : node backtest.js <historique.json>
   Écrit : signals/backtest.json (rapport), signals/rules.json (règles apprises + historique des versions),
           signals/samples.json (archive cumulative des setups), signals/model.json (modèle ML). */
const fs = require('fs'), path = require('path');
const SDO = require('./sdo.js'), ENGINE = require('./engine.js'), OPENING = require('./opening.js');
const IN = JSON.parse(fs.readFileSync(process.argv[2] || '/tmp/bt.json', 'utf8'));
const OUT = 'signals'; fs.mkdirSync(OUT, { recursive: true });
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')); } catch (e) { return d; } };
const toBars = a => a.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] }));
const hourR = t => (new Date(t).getUTCHours() + 4) % 24;
const inHours = hr => (hr >= 4 && hr < 14) || hr >= 16 || hr < 1; /* Asie + kill zone de Londres + session de New York */
const T0 = Date.now(), V = ENGINE.FEATVER;
const RULES = rd('rules.json', null), CUR = RULES && RULES.conditions ? RULES.conditions : ENGINE.DEFAULT_RULES;

/* ---------- 1. rejouer le scanner sur l'historique ---------- */
const fresh = [];
const CORR = {}; for (const [k, v] of Object.entries(IN._correlations || {})) CORR[k] = toBars(v);
for (const sym of Object.keys(IN).filter(k => !k.startsWith('_'))) {
  const m5 = toBars(IN[sym].m5), h1all = toBars(IN[sym].h1);
  let hIdx = 0, sd = null, b4 = 0, b1 = 0, ind = null, lastKey = {}, evals = 0;
  for (let i = 60; i < m5.length - 12; i += 3) {
    const t = m5[i].t + 5 * 60e3;
    if (m5[i].t - m5[i - 24].t > 3 * 36e5) continue;
    let k = hIdx; while (k < h1all.length && h1all[k].t + 36e5 <= t) k++;
    if (k !== hIdx || !sd) {
      hIdx = k; if (hIdx < 300) continue;
      const h1 = h1all.slice(Math.max(0, hIdx - 1000), hIdx), h4 = SDO.resample(h1, 4);
      sd = SDO.analyze(h1, m5[i].c); b4 = ENGINE.lastBOS(h4, 2); b1 = ENGINE.lastBOS(h1, 3); ind = ENGINE.htf(h1, h4);
    }
    if (!sd) continue;
    evals++;
    const r = ENGINE.findSetups(m5.slice(i - 59, i + 1), sd, { bias4: b4, bias1: b1, mb: 0, walls: [], minRR: 2, hourReunion: hourR(t), ind, rules: CUR, garderObstacles: true, sym, corr: CORR, flux: IN[sym].flux || null, m5long: m5.slice(Math.max(0, i - 863), i + 1) });
    for (const c of r.cands) {
      const key = c.dir + '|' + c.zone.lo.toFixed(5);
      if (lastKey[key] && t - lastKey[key] < 4 * 36e5) continue;
      lastKey[key] = t;
      const o = ENGINE.simulate(m5.slice(i + 1, i + 1 + 288), c, 288);
      if (!o) continue;
      const VL = ENGINE.variantesLiquidite(m5.slice(i + 1, i + 1 + 288), c, 288);
      /* mèche : stoppé puis TP2 atteint ensuite (le stop a été chassé) */
      let meche = 0; if (o.issue === 'stop') { const fut = m5.slice(i + 1, i + 1 + 288); meche = fut.some(b => c.dir > 0 ? b.h >= c.tp2 : b.l <= c.tp2) ? 1 : 0; }
      fresh.push({ id: `${sym}|${t}|${c.dir}`, v: V, src: 'backtest', actif: sym, t, hr: hourR(t), dir: c.dir, base: c.base, contre: c.against, f: c.f, ...o, meche, vl: VL, sx: ENGINE.sorties(m5.slice(i + 1, i + 1 + 864), c, 864), nc: (c.cibles || []).length, rrc: (c.cibles || []).map(x => x.rr) });
    }
  }
  console.error(`${sym} : ${evals} passages simulés, ${fresh.filter(s => s.actif === sym).length} setups`);
}

/* ---------- 2. archive cumulative : on garde tout ce qui a été vu, au-delà des 60 jours de Yahoo ---------- */
const arch = new Map(rd('samples.json', []).map(s => [s.id, s]));
for (const s of fresh) arch.set(s.id, s);
for (const h of rd('history.json', [])) /* signaux réels clos du scan en direct */
  if (h.statut === 'clos' && h.issue !== 'expiré' && h.variables) arch.set(`live|${h.t}|${h.symbole}`, { id: `live|${h.t}|${h.symbole}`, v: h.v || 1, src: 'direct', actif: h.symbole, t: h.t, hr: hourR(h.t), dir: h.sens === 'ACHAT' ? 1 : -1, base: true, contre: false, f: h.variables, r: h.r, gagnant: (h.etapes || 0) >= 2 ? 1 : 0, issue: h.issue });
const all = [...arch.values()].sort((a, b) => a.t - b.t);
fs.writeFileSync(path.join(OUT, 'samples.json'), JSON.stringify(all));
const S = all.filter(s => s.v === V && s.issue !== 'expiré'); /* même version des variables */

/* ---------- 3. statistiques ---------- */
const stat = arr => { const n = arr.length, w = arr.filter(s => s.gagnant).length, R = arr.reduce((a, s) => a + s.r, 0); return { n, reussite: n ? +(w / n).toFixed(3) : null, r_moyen: n ? +(R / n).toFixed(3) : null, r_total: +R.toFixed(2), stops: arr.filter(s => s.issue === 'stop').length }; };
let BE_R = 1.5, SORTIE = 'c1', GESTION_LIQ = null, MARGE_LIQ = 0.3;
const ok = (s, rules) => s.base && !ENGINE.passes(s.f, rules);
const LAB = { zone_h4: 'Zone H4', zone_fraiche: 'Zone fraîche', zone_fvg: 'FVG dans la zone', zone_h1_h4: 'Zone vue en H1 et H4', sweep: 'Sweep de liquidité', sweep_asie: 'Sweep du range asiatique', sweep_jour: 'Sweep PDH/PDL',
  sweep_semaine: 'Sweep PWH/PWL', sweep_eq: 'Sweep equal highs/lows', fvg_m5: 'FVG M5', htf_aligne: 'Structure H4/H1 alignée', htf_contre: 'Structure H4/H1 contraire', kz_londres: 'Kill zone de Londres', kz_us: 'Kill zone US (16h-19h)',
  session_asie: 'Session asiatique', zone_asie: 'Réaction au haut/bas asiatique', confluence_asie: 'Zone alignée sur le haut/bas asiatique', zone_flip: 'Zone flip (ancienne zone cassée)', zone_fib: 'Zone dans le retracement Fibonacci 50–88,6 %', zone_ote: 'Zone dans l\'OTE Fibonacci 61,8–78,6 %', inter_aligne: 'Intermarché aligné (DXY, taux, indices)', inter_contre: 'Intermarché contre le trade', smt_dxy: 'Divergence SMT avec le DXY', obst_majeur_2r: 'Obstacle majeur avant 2R', obst_mineur_2r: 'Obstacle mineur avant 2R', obst_m15_2r: 'Zone M15 opposée avant 2R', liq_proche: 'Liquidité non prise collée au stop', fvg_m15: 'FVG M15 non comblée dans la zone', fvg_m30: 'FVG M30 non comblée dans la zone', fvg_htf_ote: 'FVG M15/M30 dans l\'OTE', vpin_eleve: 'VPIN élevé (BTC)', flux_aligne: 'Flux acheteur/vendeur dans le sens du trade (BTC)', flux_contre: 'Flux contre le trade (BTC)', rsi_m5_extreme: 'RSI M5 extrême au sweep', rsi_divergence: 'Divergence RSI M5', rsi_h1_pullback: 'RSI H1 en repli', ema50_h1_aligne: 'Prix du bon côté de l\'EMA50 H1',
  ema200_h1_aligne: 'Prix du bon côté de l\'EMA200 H1', ema20_50_aligne: 'EMA20/EMA50 H1 alignées', ema50_h4_pente: 'Pente EMA50 H4 dans le sens', ema_dans_zone: 'EMA50 H1 dans la zone', achat: 'Achat (vs vente)' };
const label = (v, val) => (val ? '' : 'pas de : ') + (LAB[v] || v) + (val ? ' requis' : '');
const report = { genere_le: new Date().toISOString(), echantillons: { archive: all.length, utilisables: S.length, nouveaux_backtest: fresh.length, signaux_reels: S.filter(s => s.src === 'direct').length } };
const ts = S.map(s => s.t); if (ts.length) report.periode = { debut: new Date(Math.min(...ts)).toISOString().slice(0, 10), fin: new Date(Math.max(...ts)).toISOString().slice(0, 10) };
report.par_confirmation = Object.keys(LAB).map(k => { const a = S.filter(s => s.f[k]), b = S.filter(s => !s.f[k]); return a.length >= 5 && b.length >= 5 ? { variable: k, libelle: LAB[k], avec: stat(a), sans: stat(b), ecart_r: +(stat(a).r_moyen - stat(b).r_moyen).toFixed(3) } : null; }).filter(Boolean).sort((x, y) => y.ecart_r - x.ecart_r);
report.par_session = { session_asiatique: stat(S.filter(s => s.hr >= 4 && s.hr < 11)), kill_zone_londres: stat(S.filter(s => s.hr >= 11 && s.hr < 14)), new_york_16h_19h: stat(S.filter(s => s.hr >= 16 && s.hr < 19)), new_york_19h_01h: stat(S.filter(s => s.hr >= 19 || s.hr < 1)), hors_horaires: stat(S.filter(s => !inHours(s.hr))) };
/* gestion de la liquidité collée au stop : base vs stop au-delà vs attendre le sweep (setups 4-5 étoiles retenus par les règles) */
{ const sel = S.filter(s => s.base && ENGINE.etoiles(s.f).n >= 4), avec = sel.filter(s => s.f.liq_proche && s.vl), sans = sel.filter(s => !s.f.liq_proche);
  const m = (arr, g) => arr.length ? +(arr.reduce((a, s) => a + g(s), 0) / arr.length).toFixed(3) : null;
  const L = { setups: sel.length, sans_liquidite_collee: stat(sans), avec_liquidite_collee: stat(avec), stops_chasses: avec.filter(s => s.meche).length,
    variantes: { rien: m(avec, s => s.r), stop_au_dela: m(avec.filter(s => s.vl.stop_au_dela), s => s.vl.stop_au_dela.r), attendre_sweep: m(avec.filter(s => s.vl.attendre_sweep), s => s.vl.attendre_sweep.r) },
    sweep_manques: avec.filter(s => s.vl.attendre_sweep && s.vl.attendre_sweep.manque).length,
    marges: Object.fromEntries([0.15, 0.3, 0.5].map(mg => [mg, m(avec.filter(s => s.vl['stop_au_dela_' + mg]), s => s.vl['stop_au_dela_' + mg].r)])) };
  { const mm = Object.entries(L.marges).filter(([, x]) => x != null).sort((a, b) => b[1] - a[1])[0]; MARGE_LIQ = mm && avec.length >= 15 ? +mm[0] : 0.3; L.marge_retenue = MARGE_LIQ; }
  if (L.marges[MARGE_LIQ] != null) L.variantes.stop_au_dela = L.marges[MARGE_LIQ];
  const v = L.variantes, prev = (rd('rules.json', {}) || {}).gestion_liquidite || 'attendre_sweep';
  let choix = prev; if (avec.length >= 15) { const best = Object.entries(v).filter(([, x]) => x != null).sort((a, b) => b[1] - a[1])[0]; if (best && best[1] - (v[prev] ?? -9) >= 0.1) choix = best[0]; /* on ne change la méthode choisie que si l'écart est net */ }
  L.choix = choix; L.precedent = prev; report.liquidite = L; GESTION_LIQ = choix; }
/* gestion de sortie : TP 2R fixe vs cibles (obstacles) vs suivi sans TP, sur les trades « qualité » et sur tous les 4-5 étoiles */
{ const risky = f => f.htf_contre || f.obst_majeur_2r;
  const groupes = { qualite: S.filter(s => s.sx && s.base && ENGINE.etoiles(s.f).n >= 4 && !risky(s.f) && s.f.fvg_m5), etoiles_4_5: S.filter(s => s.sx && s.base && ENGINE.etoiles(s.f).n >= 4) };
  report.sorties = {};
  for (const [g, arr] of Object.entries(groupes)) { const o = { n: arr.length };
    for (const k of ['fixe2', 'c1', 'c2', 'c3', 'mix', 'suivi', 'suivi_be1', 'suivi_be15', 'suivi_be2', 'retour_sortie', 'retour_secu', 'olv5']) { const v = arr.map(s => s.sx[k]).filter(x => x != null && isFinite(x)); o[k] = v.length ? { r_moyen: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(3), total: +v.reduce((a, b) => a + b, 0).toFixed(1), max: Math.max(...v), plus_de_5R: v.filter(x => x >= 5).length } : null; }
    o.excursion_mediane = arr.length ? arr.map(s => s.sx.excursion_max).sort((a, b) => a - b)[Math.floor(arr.length / 2)] : null;
    report.sorties[g] = o; }
  const q = report.sorties.qualite, cands = ['fixe2', 'c1', 'c2', 'c3', 'mix', 'suivi_be1', 'suivi_be15', 'suivi_be2'].filter(k => q[k]);
  const prevS = (rd('rules.json', {}) || {}).gestion_sortie || 'suivi', prevB = (rd('rules.json', {}) || {}).be_r || 1.5, prevK = prevS === 'suivi' ? 'suivi_be' + String(prevB).replace('.', '') : prevS;
  let best = q.n >= 15 ? cands.sort((a, b) => q[b].r_moyen - q[a].r_moyen)[0] : prevK;
  if (q[prevK] && q[best] && q[best].r_moyen - q[prevK].r_moyen < 0.1) best = prevK; /* on ne change que si l'écart est net */
  report.sorties.choix = best; SORTIE = best.startsWith('suivi') ? 'suivi' : best;
  const bes = [['suivi_be1', 1], ['suivi_be15', 1.5], ['suivi_be2', 2]].filter(([k]) => q[k]).sort((a, b) => q[b[0]].r_moyen - q[a[0]].r_moyen);
  BE_R = best.startsWith('suivi_be') ? { suivi_be1: 1, suivi_be15: 1.5, suivi_be2: 2 }[best] : (q.n >= 15 && bes.length ? bes[0][1] : 1.5); report.sorties.be_retenu = BE_R;
  /* gestion Olinvest choisie par Pierre (15/12) : on la garde, et on publie la comparaison avec la gestion longue (suivi BE 1,5R) */
  { const v = k => { const a = groupes.etoiles_4_5.map(s => s.sx[k]).filter(x => x != null && isFinite(x)); return a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3) : null; };
    const vA = k => { const a = groupes.etoiles_4_5.map(s => k === 'actuelle' ? (s.sx.excursion_max >= 2 ? 0.5 + 0.75 * s.sx.suivi_be15 : s.sx.suivi_be15) : s.sx[k]).filter(x => x != null && isFinite(x)); return a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3) : null; };
    report.sorties.olinvest = { n: groupes.etoiles_4_5.length, olinvest_5R: v('olv5'), actuelle: vA('actuelle'), longue_be15: v('suivi_be15'), fixe3: v('fixe3') }; } /* comparaison hebdomadaire des deux gestions (demande de Pierre, 15/12) */
  if ((rd('rules.json', {}) || {}).gestion_olinvest) { SORTIE = 'suivi'; BE_R = 1; report.sorties.choix = 'olinvest'; report.sorties.be_retenu = 1; }
  /* obstacles avant 2R : tous les setups 4-5 étoiles (sortie « suivi ») */
  const g45 = S.filter(s => s.sx && s.base && ENGINE.etoiles(s.f).n >= 4), mo = a => a.length ? +(a.reduce((x, s) => x + s.sx.suivi, 0) / a.length).toFixed(3) : null;
  report.sorties.obstacles = { aucun: { n: g45.filter(s => !s.f.obst_majeur_2r && !s.f.obst_mineur_2r).length, r: mo(g45.filter(s => !s.f.obst_majeur_2r && !s.f.obst_mineur_2r)) },
    m15: { n: g45.filter(s => s.f.obst_m15_2r).length, r: mo(g45.filter(s => s.f.obst_m15_2r)) }, m15_sans_autre: { n: g45.filter(s => s.f.obst_m15_2r && !s.f.obst_majeur_2r && !s.f.obst_mineur_2r).length, r: mo(g45.filter(s => s.f.obst_m15_2r && !s.f.obst_majeur_2r && !s.f.obst_mineur_2r)) },
    mineur: { n: g45.filter(s => s.f.obst_mineur_2r).length, r: mo(g45.filter(s => s.f.obst_mineur_2r)) }, majeur: { n: g45.filter(s => s.f.obst_majeur_2r).length, r: mo(g45.filter(s => s.f.obst_majeur_2r)) } }; }
report.par_actif = {}; for (const a of [...new Set(S.map(s => s.actif))]) report.par_actif[a] = { direct: stat(S.filter(s => s.actif === a && ok(s, CUR) && inHours(s.hr))), tous: stat(S.filter(s => s.actif === a)) };

/* ---------- 4. apprentissage des règles (sélection pas à pas, validation walk-forward) ---------- */
const pool = S.filter(s => s.base), cut = Math.floor(pool.length * 0.7), train = pool.slice(0, cut), test = pool.slice(cut);
const CAND = Object.keys(LAB).filter(k => k !== 'achat' && k !== 'kz_londres' && k !== 'kz_us');
const shrunk = arr => arr.reduce((a, s) => a + s.r, 0) / (arr.length + 10); /* R moyen tiré vers 0 pour les petits échantillons */
let learned = [], curScore = shrunk(train);
const minN = Math.max(15, Math.round(train.length * 0.25));
for (let step = 0; step < 4; step++) {
  let best = null;
  for (const v of CAND) for (const val of [1, 0]) {
    if (learned.some(c => c.v === v)) continue;
    const rules = learned.concat([{ v, val }]), sel = train.filter(s => !ENGINE.passes(s.f, rules));
    if (sel.length < minN) continue;
    const sc = shrunk(sel); if (!best || sc > best.sc) best = { v, val, sc };
  }
  if (!best || best.sc < curScore + 0.02) break;
  learned.push({ v: best.v, val: best.val }); curScore = best.sc;
}
learned = learned.map(c => ({ ...c, libelle: label(c.v, c.val) }));
const ev = rules => ({ entrainement: stat(train.filter(s => !ENGINE.passes(s.f, rules))), test: stat(test.filter(s => !ENGINE.passes(s.f, rules))) });
const evCur = ev(CUR), evNew = ev(learned), evBase = ev([]);
const same = JSON.stringify(learned.map(c => [c.v, c.val]).sort()) === JSON.stringify(CUR.map(c => [c.v, c.val]).sort());
const adopt = !same && learned.length > 0 && evNew.test.n >= 8 && evNew.test.r_moyen > 0 && evNew.test.r_moyen >= (evCur.test.r_moyen || 0) + 0.05;
const finalRules = (adopt ? learned : CUR).map(c => ({ v: c.v, val: c.val, libelle: c.libelle || label(c.v, c.val) }));
const versions = (RULES && RULES.versions) || [{ date: '2026-12-06', conditions: ENGINE.DEFAULT_RULES.map(c => label(c.v, c.val)), motif: 'règles initiales choisies d\'après le premier backtest' }];
versions.push({ date: new Date().toISOString().slice(0, 10), proposees: learned.map(c => c.libelle), adoptees: adopt, test_actuelles: evCur.test, test_proposees: evNew.test, motif: adopt ? 'adoptées : meilleur R moyen sur la période de test' : same ? 'identiques aux règles en place' : 'refusées : pas assez meilleures sur la période de test' });
/* contre-tendance (structure H4 contraire, ou sens inverse d'un trade ouvert) : gestion rapide 50 % à 1R + BE, reste 1re cible.
   Gardée tant qu'elle n'a pas prouvé le contraire : coupée si ≥ 30 trades réels clôturés avec une moyenne négative */
let CONTRE_ACTIF = (rd('rules.json', {}) || {}).contre_tendance !== false;
{ const H = rd('history.json', []) || [], reels = H.filter(h => h.contre_trade && h.statut === 'clos' && isFinite(h.r));
  const bt = S.filter(s => s.sx && s.base && s.sx.contre != null && ENGINE.etoiles(s.f).n >= 4 && s.f.fvg_m5 && !s.f.obst_majeur_2r && s.f.htf_contre);
  const moy = a => a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3) : null;
  const C = { reels: { n: reels.length, r_moyen: moy(reels.map(h => h.r)) }, backtest: { n: bt.length, gestion_rapide: moy(bt.map(s => s.sx.contre)), gestion_longue: moy(bt.map(s => s.sx.suivi_be15)) } };
  if (reels.length >= 30) CONTRE_ACTIF = C.reels.r_moyen >= 0;
  C.actif = CONTRE_ACTIF; report.contre_tendance = C; }
/* règle IV haute (validée le 14/12) : sortie complète à 3R quand l'IV dépasse 1,15 × sa médiane 90 j (or, BTC, pétrole).
   Réévaluée chaque semaine : coupée si, sur au moins 20 setups 4-5★ en IV haute, la sortie à 3R fait moins bien que la gestion longue. */
let IV_3R = (rd('rules.json', {}) || {}).iv_haute_3r !== false;
{ let IVD = null; try { IVD = JSON.parse(fs.readFileSync(process.argv[3] || '/tmp/iv.json', 'utf8')); } catch (e) { }
  if (IVD) { const haute = (sym, t) => { const L = IVD[sym]; if (!L || !Array.isArray(L)) return null; let k = -1; for (let j = 0; j < L.length && L[j][0] + 864e5 <= t; j++) k = j; if (k < 20) return null;
      const H = L.slice(0, k).filter(x => x[0] > L[k][0] - 90 * 864e5).map(x => x[1]).sort((a, b) => a - b); return H.length >= 20 ? L[k][1] > 1.15 * H[H.length >> 1] : null; };
    const A = S.filter(s => s.sx && s.sx.fixe3 != null && s.base && ENGINE.etoiles(s.f).n >= 4 && haute(s.actif, s.t) === true), moy = k => A.length ? +(A.reduce((x, s) => x + (s.sx[k] ?? 0), 0) / A.length).toFixed(3) : null;
    const OLV = !!(rd('rules.json', {}) || {}).gestion_olinvest, I = { n: A.length, longue: moy(OLV ? 'olv5' : 'suivi_be15'), sortie_3r: moy('fixe3'), reference: OLV ? 'gestion Olinvest' : 'gestion longue' };
    if (A.length >= 20) { const avant = IV_3R; IV_3R = I.sortie_3r > I.longue; if (avant !== IV_3R) I.changement = IV_3R ? 'réactivée' : 'coupée : la gestion longue fait mieux en IV haute'; }
    I.active = IV_3R; report.iv_haute = I; } }
fs.writeFileSync(path.join(OUT, 'rules.json'), JSON.stringify({ ...(rd('rules.json', {}) || {}), iv_haute_3r: IV_3R, contre_tendance: CONTRE_ACTIF, conditions: finalRules, mis_a_jour_le: new Date().toISOString(), version_variables: V, gestion_liquidite: GESTION_LIQ || 'stop_au_dela', gestion_sortie: SORTIE, be_r: BE_R, mode_qualite: (rd('rules.json', {}) || {}).mode_qualite !== false, marge_liquidite_atr: MARGE_LIQ, versions: versions.slice(-30) }, null, 1));
report.regles = { en_place: finalRules.map(c => c.libelle), adoptees_cette_semaine: adopt, proposees: learned.map(c => c.libelle),
  comparaison_test: { sans_filtre: evBase.test, regles_precedentes: evCur.test, regles_proposees: evNew.test },
  scanner_en_direct: stat(S.filter(s => ok(s, finalRules) && inHours(s.hr))), toutes_heures: stat(S.filter(s => ok(s, finalRules))), tous_les_setups: stat(S),
  echantillons: { entrainement: train.length, test: test.length } };

/* ---------- 5. modèle ML (en observation tant que la preuve est faible) ---------- */
const FE = ENGINE.FEATS.filter(k => !['biais_macro_aligne', 'gamma_confluence'].includes(k));
function fit(rows, l2 = 0.05, iters = 1500, lr = 0.1) {
  const X = rows.map(s => FE.map(k => +s.f[k] || 0)), y = rows.map(s => s.gagnant), m = FE.length;
  const mean = FE.map((_, j) => X.reduce((a, x) => a + x[j], 0) / X.length), sd = FE.map((_, j) => Math.sqrt(X.reduce((a, x) => a + (x[j] - mean[j]) ** 2, 0) / X.length) || 1);
  const Z = X.map(x => x.map((v, j) => (v - mean[j]) / sd[j])); let w = new Array(m).fill(0), b = 0;
  for (let it = 0; it < iters; it++) { const gw = new Array(m).fill(0); let gb = 0; for (let i = 0; i < Z.length; i++) { const p = 1 / (1 + Math.exp(-(b + Z[i].reduce((a, v, j) => a + v * w[j], 0)))), e = p - y[i]; gb += e; for (let j = 0; j < m; j++) gw[j] += e * Z[i][j]; } b -= lr * gb / Z.length; for (let j = 0; j < m; j++) w[j] -= lr * (gw[j] / Z.length + l2 * w[j]); }
  return { variables: FE, moyenne: mean, ecart: sd, poids: w, biais: b };
}
const prob = (M, s) => { let z = M.biais; M.variables.forEach((k, j) => { z += M.poids[j] * (((+s.f[k] || 0) - M.moyenne[j]) / (M.ecart[j] || 1)); }); return 1 / (1 + Math.exp(-z)); };
if (S.length >= 80) {
  const c2 = Math.floor(S.length * 0.7), tr = S.slice(0, c2), te = S.slice(c2), M = fit(tr);
  const ps = tr.map(s => prob(M, s)).sort((a, b) => a - b); let best = { seuil: 0, r: -9 };
  for (let q = 0; q <= 0.7; q += 0.05) { const th = ps[Math.floor(q * (ps.length - 1))], sel = tr.filter(s => prob(M, s) >= th); const r = stat(sel).r_moyen; if (sel.length >= 0.3 * tr.length && r > best.r) best = { seuil: th, r }; }
  const A = stat(te.filter(s => ok(s, finalRules))), C = stat(te.filter(s => ok(s, finalRules) && prob(M, s) >= best.seuil)), gain = A.n && C.n ? C.r_moyen - A.r_moyen : null;
  const actif = gain != null && gain >= 0.15 && C.n >= 30 && C.r_moyen > 0, FM = fit(S);
  fs.writeFileSync(path.join(OUT, 'model.json'), JSON.stringify({ ...FM, seuil: +best.seuil.toFixed(4), actif, affichage: true, base: stat(S.filter(s => ok(s, finalRules))).reussite || stat(S).reussite, entraine_le: new Date().toISOString(), echantillons: S.length }));
  report.modele = { actif, affichage: true, echantillons: { entrainement: tr.length, test: te.length }, test: { regles_seules: A, regles_plus_modele: C }, gain_r_moyen: gain != null ? +gain.toFixed(3) : null,
    decision: actif ? 'Modèle activé comme filtre : il améliore nettement le R moyen sur la période de test.' : `Modèle en observation : probabilité affichée dans les alertes, sans filtrage (gain sur le test ${gain != null ? (gain >= 0 ? '+' : '') + gain.toFixed(2) + ' R' : 'non mesurable'} sur ${C.n} trades ; il faut au moins +0,15 R sur 30 trades).`,
    importance: FM.variables.map((k, j) => ({ variable: k, libelle: LAB[k] || k, poids: +FM.poids[j].toFixed(3) })).sort((a, b) => Math.abs(b.poids) - Math.abs(a.poids)).slice(0, 10) };
} else report.modele = { actif: false, affichage: false, decision: `Pas assez de setups pour entraîner un modèle (${S.length}, minimum 80).` };
/* ---------- 6. Opening Range : retour au 50 % puis continuation ---------- */
report.opening_range = [];
for (const o of OPENING.OPENS) for (const sym of o.actifs) {
  if (!IN[sym]) continue;
  const m5 = toBars(IN[sym].m5), h1 = toBars(IN[sym].h1), days = [...new Set(m5.map(b => new Intl.DateTimeFormat('en-CA', { timeZone: o.tz }).format(b.t)))];
  let jours = 0, impulsions = 0, retours = 0; const trades = [];
  for (const day of days) {
    const ts = OPENING.openTs(o, Date.parse(day + 'T12:00:00Z')), wd = new Date(ts).getUTCDay(); if (wd === 0 || wd === 6) continue;
    const i0 = m5.findIndex(b => b.t >= ts - 6e4); if (i0 < 0 || m5[i0].t !== ts) continue;
    const hk = h1.filter(b => b.t + 36e5 <= ts).slice(-300); if (hk.length < 50) continue;
    let a = null; for (let i = hk.length - 14; i < hk.length; i++) { const tr = Math.max(hk[i].h - hk[i].l, Math.abs(hk[i].h - hk[i - 1].c), Math.abs(hk[i].l - hk[i - 1].c)); a = a === null ? tr : (a * 13 + tr) / 14; }
    jours++;
    const win = m5.slice(i0, i0 + 9 + 12), st = OPENING.state(win, ts, a);
    if (st.phase === 'trop_etroit' || st.phase === 'sans_impulsion' || st.phase === 'avant' || st.phase === 'en cours') continue;
    impulsions++;
    if (st.phase !== 'retour_50') continue;
    retours++;
    const P = st.plan, idx = i0 + st.idxEntree + 1, r = ENGINE.simulate(m5.slice(idx, idx + 288), { dir: P.dir, e: P.e, sl: P.sl, tp1: P.tp1, tp2: P.tp2, tp3: P.tp3, risk: P.risk, rr3: P.rr3 }, 288);
    if (r && r.issue !== 'expiré') trades.push(r);
  }
  report.opening_range.push({ ouverture: o.nom, actif: sym, jours, impulsions_nettes: impulsions, retours_au_50: retours, frequence_retour: impulsions ? +(retours / impulsions).toFixed(2) : null, resultats: stat(trades) });
}

report.limites = ['L\'archive grossit chaque semaine : les conclusions deviennent plus fiables avec le temps.', 'Biais macro et gamma absents du backtest (pas d\'historique gratuit), mais présents dans les signaux réels.', 'Annonces économiques non filtrées dans le passé.', 'Exécution simulée au cours de clôture, sans spread ni glissement ; une bougie qui touche le stop et un TP compte comme un stop.'];
report.duree_s = +((Date.now() - T0) / 1000).toFixed(1);
fs.writeFileSync(path.join(OUT, 'backtest.json'), JSON.stringify(report, null, 1));
console.error(`Backtest : ${fresh.length} nouveaux setups, archive ${all.length} · règles en place : ${finalRules.map(c => c.libelle).join(', ')} · ${adopt ? 'NOUVELLES RÈGLES ADOPTÉES' : 'règles conservées'} · direct ${JSON.stringify(report.regles.scanner_en_direct)} · ${report.duree_s} s`);
