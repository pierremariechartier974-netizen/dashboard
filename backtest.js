#!/usr/bin/env node
/* Backtest du scanner SDO et entraînement du modèle.
   Usage : node backtest.js <historique.json>  ->  signals/backtest.json (rapport) et signals/model.json (modèle) */
const fs = require('fs'), path = require('path');
const SDO = require('./sdo.js'), ENGINE = require('./engine.js');
const IN = JSON.parse(fs.readFileSync(process.argv[2] || '/tmp/bt.json', 'utf8'));
const OUT = 'signals'; fs.mkdirSync(OUT, { recursive: true });
const toBars = a => a.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] }));
const hourR = t => (new Date(t).getUTCHours() + 4) % 24;
const T0 = Date.now();

/* ---------- 1. rejouer le scanner ---------- */
const samples = [];
for (const sym of Object.keys(IN)) {
  const m5 = toBars(IN[sym].m5), h1all = toBars(IN[sym].h1);
  let hIdx = 0, sd = null, b4 = 0, b1 = 0, lastKey = {}, evals = 0;
  for (let i = 60; i < m5.length - 12; i += 3) {
    const t = m5[i].t + 5 * 60e3; /* instant de clôture de la bougie i */
    if (m5[i].t - m5[i - 24].t > 3 * 36e5) continue; /* trou de cotation (week-end, nuit du DAX) */
    let k = hIdx; while (k < h1all.length && h1all[k].t + 36e5 <= t) k++;
    if (k !== hIdx || !sd) {
      hIdx = k; if (hIdx < 300) continue;
      const h1 = h1all.slice(Math.max(0, hIdx - 1000), hIdx);
      sd = SDO.analyze(h1, m5[i].c); b4 = ENGINE.lastBOS(SDO.resample(h1, 4), 2); b1 = ENGINE.lastBOS(h1, 3);
    }
    if (!sd) continue;
    evals++;
    const r = ENGINE.findSetups(m5.slice(i - 59, i + 1), sd, { bias4: b4, bias1: b1, mb: 0, walls: [], minRR: 2, hourReunion: hourR(t) });
    for (const c of r.cands) {
      const key = c.dir + '|' + c.zone.lo.toFixed(5);
      if (lastKey[key] && t - lastKey[key] < 4 * 36e5) continue;
      lastKey[key] = t;
      const o = ENGINE.simulate(m5.slice(i + 1, i + 1 + 288), c, 288);
      if (!o) continue;
      samples.push({ actif: sym, t, hr: hourR(t), dir: c.dir, strict: c.strict, base: c.base, contre: c.against, f: c.f, ...o });
    }
  }
  console.error(`${sym} : ${evals} passages simulés, ${samples.filter(s => s.actif === sym).length} setups`);
}

/* ---------- 2. statistiques ---------- */
const stat = arr => { const n = arr.length, w = arr.filter(s => s.gagnant).length, R = arr.reduce((a, s) => a + s.r, 0); return { n, reussite: n ? +(w / n).toFixed(3) : null, r_moyen: n ? +(R / n).toFixed(3) : null, r_total: +R.toFixed(2), stops: arr.filter(s => s.issue === 'stop').length }; };
const live = s => s.strict && (s.hr >= 11 && s.hr < 14 || s.hr >= 16 || s.hr < 1); /* kill zone de Londres + session de New York */
const report = { genere_le: new Date().toISOString(), periode: null, regles: {}, par_actif: {}, par_session: {}, par_confirmation: [], par_nombre: {}, modele: null, limites: [] };
const ts = samples.map(s => s.t); if (ts.length) report.periode = { debut: new Date(Math.min(...ts)).toISOString().slice(0, 10), fin: new Date(Math.max(...ts)).toISOString().slice(0, 10) };
report.regles = { scanner_en_direct: stat(samples.filter(live)), regles_strictes_toutes_heures: stat(samples.filter(s => s.strict)), tous_les_setups: stat(samples) };
for (const a of Object.keys(IN)) report.par_actif[a] = { direct: stat(samples.filter(s => s.actif === a && live(s))), tous: stat(samples.filter(s => s.actif === a)) };
report.par_session = { kill_zone_londres: stat(samples.filter(s => s.f.kz_londres)), kill_zone_us: stat(samples.filter(s => s.f.kz_us)), new_york_apres_19h: stat(samples.filter(s => s.hr >= 19 || s.hr < 1)), hors_horaires: stat(samples.filter(s => !(s.hr >= 11 && s.hr < 14 || s.hr >= 16 || s.hr < 1))) };
const LAB = { achat: 'Achat (vs vente)', zone_h4: 'Zone H4', zone_fraiche: 'Zone fraîche', zone_fvg: 'FVG dans la zone', zone_h1_h4: 'Zone vue en H1 et H4', sweep: 'Sweep de liquidité', sweep_asie: 'Sweep du range asiatique', sweep_jour: 'Sweep PDH/PDL', sweep_semaine: 'Sweep PWH/PWL', sweep_eq: 'Sweep equal highs/lows', fvg_m5: 'FVG M5', htf_aligne: 'Structure H4/H1 alignée', htf_contre: 'Structure H4/H1 contraire', kz_londres: 'Kill zone de Londres', kz_us: 'Kill zone US' };
for (const k of Object.keys(LAB)) { const a = samples.filter(s => s.f[k]), b = samples.filter(s => !s.f[k]); if (a.length >= 5) report.par_confirmation.push({ variable: k, libelle: LAB[k], avec: stat(a), sans: stat(b), ecart_r: a.length && b.length ? +(stat(a).r_moyen - stat(b).r_moyen).toFixed(3) : null }); }
report.par_confirmation.sort((x, y) => (y.ecart_r || 0) - (x.ecart_r || 0));
{ const sorted = samples.slice().sort((a, b) => a.t - b.t), cut = sorted[Math.floor(sorted.length * 0.7)] ? sorted[Math.floor(sorted.length * 0.7)].t : 0;
  const V = { 'Règles d\'origine (toutes heures)': s => s.base, 'Origine + FVG M5 obligatoire': s => s.base && s.f.fvg_m5, 'Origine + pas de sweep PDH/PDL': s => s.base && !s.f.sweep_jour, 'Règles actuelles : FVG M5 + pas de sweep PDH/PDL (toutes heures)': s => s.strict, 'Règles actuelles, horaires du scanner (Londres 11h-14h + New York 16h-01h)': live };
  report.variantes = Object.entries(V).map(([k, fn]) => ({ variante: k, tout: stat(samples.filter(fn)), periode_recente: stat(samples.filter(s => s.t >= cut && fn(s))) })); }
for (let n = 0; n <= 5; n++) { const a = samples.filter(s => s.f.nb_confirmations === n); if (a.length) report.par_nombre[n] = stat(a); }

/* ---------- 3. modèle : régression logistique, validation walk-forward ---------- */
const FE = ENGINE.FEATS.filter(k => !['biais_macro_aligne', 'gamma_confluence'].includes(k)); /* pas d'historique gratuit pour ces deux-là */
function fit(rows, l2 = 0.05, iters = 1500, lr = 0.1) {
  const X = rows.map(s => FE.map(k => +s.f[k] || 0)), y = rows.map(s => s.gagnant), m = FE.length;
  const mean = FE.map((_, j) => X.reduce((a, x) => a + x[j], 0) / X.length), sd = FE.map((_, j) => Math.sqrt(X.reduce((a, x) => a + (x[j] - mean[j]) ** 2, 0) / X.length) || 1);
  const Z = X.map(x => x.map((v, j) => (v - mean[j]) / sd[j])); let w = new Array(m).fill(0), b = 0;
  for (let it = 0; it < iters; it++) { const gw = new Array(m).fill(0); let gb = 0; for (let i = 0; i < Z.length; i++) { const p = 1 / (1 + Math.exp(-(b + Z[i].reduce((a, v, j) => a + v * w[j], 0)))), e = p - y[i]; gb += e; for (let j = 0; j < m; j++) gw[j] += e * Z[i][j]; } b -= lr * gb / Z.length; for (let j = 0; j < m; j++) w[j] -= lr * (gw[j] / Z.length + l2 * w[j]); }
  return { variables: FE, moyenne: mean, ecart: sd, poids: w, biais: b };
}
const prob = (M, s) => { let z = M.biais; M.variables.forEach((k, j) => { z += M.poids[j] * (((+s.f[k] || 0) - M.moyenne[j]) / (M.ecart[j] || 1)); }); return 1 / (1 + Math.exp(-z)); };
const rows = samples.filter(s => s.issue !== 'expiré').sort((a, b) => a.t - b.t);
if (rows.length >= 80) {
  const cut = Math.floor(rows.length * 0.7), train = rows.slice(0, cut), test = rows.slice(cut);
  const M = fit(train);
  /* seuil choisi sur l'entraînement uniquement : meilleur R moyen en gardant au moins 30 % des setups */
  const ps = train.map(s => prob(M, s)).sort((a, b) => a - b); let best = { seuil: 0, r: -9 };
  for (let q = 0; q <= 0.7; q += 0.05) { const th = ps[Math.floor(q * (ps.length - 1))], sel = train.filter(s => prob(M, s) >= th); const r = stat(sel).r_moyen; if (sel.length >= 0.3 * train.length && r > best.r) best = { seuil: th, r }; }
  const tStrict = test.filter(s => s.strict), tStrictM = tStrict.filter(s => prob(M, s) >= best.seuil), tAllM = test.filter(s => prob(M, s) >= best.seuil);
  const A = stat(tStrict), C = stat(tStrictM), B = stat(tAllM), gain = C.n && A.n ? C.r_moyen - A.r_moyen : null;
  const actif = gain != null && gain >= 0.15 && C.n >= 30 && C.r_moyen > 0; /* filtre seulement avec une preuve solide ; sinon la probabilité est juste affichée */
  const FM = fit(rows);
  const imp = FM.variables.map((k, j) => ({ variable: k, poids: +FM.poids[j].toFixed(3) })).sort((a, b) => Math.abs(b.poids) - Math.abs(a.poids));
  const model = { ...FM, seuil: +best.seuil.toFixed(4), actif, affichage: true, base: stat(rows.filter(s => s.strict)).reussite || stat(rows).reussite, entraine_le: new Date().toISOString(), echantillons: rows.length };
  fs.writeFileSync(path.join(OUT, 'model.json'), JSON.stringify(model));
  report.modele = { actif, echantillons: { entrainement: train.length, test: test.length }, seuil: model.seuil,
    test: { regles_seules: A, regles_plus_modele: C, modele_sur_tous_les_setups: B }, gain_r_moyen: gain != null ? +gain.toFixed(3) : null,
    decision: actif ? 'Modèle activé comme filtre : il améliore nettement le R moyen sur la période de test.' : `Modèle en observation : la probabilité est affichée dans les alertes, mais il ne filtre pas encore (gain sur le test ${gain != null ? (gain >= 0 ? '+' : '') + gain.toFixed(2) + ' R' : 'non mesurable'} sur ${C.n} trades ; il faut au moins +0,15 R sur 30 trades).`,
    importance: imp };
} else report.modele = { actif: false, affichage: false, decision: `Pas assez de setups pour entraîner un modèle (${rows.length}, minimum 80).` };
report.limites = ['Historique M5 limité à 60 jours (Yahoo).', 'Biais macro et gamma absents du backtest : pas d\'historique gratuit.', 'Annonces économiques non filtrées dans le passé.', 'Exécution simulée au cours de clôture, sans spread ni glissement.', 'Une bougie qui touche le stop et un TP compte comme un stop (prudent).'];
report.duree_s = +((Date.now() - T0) / 1000).toFixed(1);
fs.writeFileSync(path.join(OUT, 'backtest.json'), JSON.stringify(report, null, 1));
console.error(`Backtest : ${samples.length} setups · direct ${JSON.stringify(report.regles.scanner_en_direct)} · modèle ${report.modele.actif ? 'ACTIVÉ' : 'non activé'} · ${report.duree_s} s`);
