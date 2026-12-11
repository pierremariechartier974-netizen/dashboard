/* Exploration : résultats de la méthode par actif (setups 4-5 étoiles, filtre qualité, gestion « suivi ») */
const E = require('../engine.js'), S = require('../signals/samples.json').filter(s => s.v === E.FEATVER && s.sx && s.base);
const jours = new Set(S.map(s => new Date(s.t).toISOString().slice(0, 10))).size || 1;
const q = s => E.etoiles(s.f).n >= 4 && s.f.fvg_m5 && !s.f.htf_contre && !s.f.obst_majeur_2r;
const st = a => { const v = a.map(s => s.sx.suivi_be15).sort((x, y) => y - x); const t = v.reduce((x, y) => x + y, 0);
  return { n: v.length, par_semaine: +(v.length / jours * 5).toFixed(1), r_moyen: v.length ? +(t / v.length).toFixed(2) : null, sans_meilleur: v.length > 1 ? +((t - v[0]) / (v.length - 1)).toFixed(2) : null, total: +t.toFixed(1), stops: v.filter(x => x <= -0.99).length }; };
const out = {};
for (const a of [...new Set(S.map(s => s.actif))]) { const A = S.filter(s => s.actif === a); out[a] = { tous_4_5: st(A.filter(s => E.etoiles(s.f).n >= 4)), qualite: st(A.filter(q)) }; }
console.log('jours', jours); console.table(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { n45: v.tous_4_5.n, r45: v.tous_4_5.r_moyen, nQ: v.qualite.n, sem: v.qualite.par_semaine, rQ: v.qualite.r_moyen, rQ_sans_top: v.qualite.sans_meilleur, totQ: v.qualite.total, stops: v.qualite.stops }])));
console.log(JSON.stringify(out));
/* contre-tendance (structure H4 contraire) : gestion longue vs gestion rapide (50 % à 1R + BE, reste 1re cible) */
const base = s => E.etoiles(s.f).n >= 4 && s.f.fvg_m5 && !s.f.obst_majeur_2r;
const g = (nom, A) => { const m = k => A.length ? +(A.reduce((x, s) => x + (s.sx[k] ?? 0), 0) / A.length).toFixed(2) : null;
  const sansTop = k => { const v = A.map(s => s.sx[k] ?? 0).sort((x, y) => y - x); return v.length > 1 ? +((v.reduce((x, y) => x + y, 0) - v[0]) / (v.length - 1)).toFixed(2) : null; };
  return { groupe: nom, n: A.length, suivi_be15: m('suivi_be15'), contre_rapide: m('contre'), contre_sans_top: sansTop('contre'), fixe2: m('fixe2'), stops_rapide: A.filter(s => (s.sx.contre ?? 0) <= -0.99).length }; };
const CT = S.filter(s => base(s) && s.f.htf_contre), AV = S.filter(s => base(s) && !s.f.htf_contre), CT3 = S.filter(s => E.etoiles(s.f).n >= 3 && s.f.fvg_m5 && !s.f.obst_majeur_2r && s.f.htf_contre);
console.table([g('contre H4 (4-5★, FVG, sans obstacle majeur)', CT), g('contre H4, 3★ et plus', CT3), g('dans le sens H4 (référence)', AV)]);
for (const a of [...new Set(CT.map(s => s.actif))]) console.log('  contre H4', a, JSON.stringify(g(a, CT.filter(s => s.actif === a))));
