/* Après l'apprentissage : compare les règles avant / après et prévient sur Telegram de chaque changement, avec les chiffres.
   Usage : node regles_notif.js <rules_avant.json> [signals/rules.json] [signals/backtest.json] */
const fs = require('fs'), path = require('path');
const rd = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
const A = rd(process.argv[2]) || {}, B = rd(process.argv[3] || 'signals/rules.json') || {}, REP = rd(process.argv[4] || 'signals/backtest.json') || {};
const LIQ = { stop_au_dela: 'stop placé au-delà de la liquidité', attendre_sweep: 'attendre le sweep de la liquidité avant d\'entrer', rien: 'aucune précaution' };
const SORT = { suivi: 'suivi de cible en cible (sans TP fixe)', fixe2: 'TP fixe à 2R', c1: '1re cible (obstacle)', c2: '2e cible', c3: '3e cible', mix: 'sortie mixte' };
const R = x => x == null ? '—' : (x > 0 ? '+' : '') + (+x).toFixed(2).replace('.', ',') + 'R';
const lignes = [];

if (A.gestion_liquidite !== B.gestion_liquidite) {
  const L = REP.liquidite || {}, v = L.variantes || {};
  lignes.push(`💧 Liquidité collée au stop : « ${LIQ[A.gestion_liquidite] || A.gestion_liquidite || 'non défini'} » → « ${LIQ[B.gestion_liquidite] || B.gestion_liquidite} »\n` +
    `   Backtest (${(L.avec_liquidite_collee || {}).n || '?'} trades concernés) : attendre le sweep ${R(v.attendre_sweep)}, stop au-delà ${R(v.stop_au_dela)}, rien ${R(v.rien)} par trade.`);
}
if (A.marge_liquidite_atr !== B.marge_liquidite_atr && B.gestion_liquidite === 'stop_au_dela') {
  const m = (REP.liquidite || {}).marges || {};
  lignes.push(`📏 Marge du stop au-delà de la liquidité : ${A.marge_liquidite_atr ?? '—'} → ${B.marge_liquidite_atr} ATR H1\n   Backtest : ${Object.entries(m).map(([k, x]) => `${k} ATR ${R(x)}`).join(', ')}.`);
}
const S = (REP.sorties || {}).qualite || {}, rS = k => S[k] && S[k].r_moyen;
if (A.gestion_sortie !== B.gestion_sortie) lignes.push(`🎯 Gestion de sortie : « ${SORT[A.gestion_sortie] || A.gestion_sortie} » → « ${SORT[B.gestion_sortie] || B.gestion_sortie} »\n   Trades qualité (${S.n || '?'}) : suivi BE 1,5R ${R(rS('suivi_be15'))}, TP 2R fixe ${R(rS('fixe2'))}, 1re cible ${R(rS('c1'))}.`);
if (A.be_r !== B.be_r) lignes.push(`🛡️ Break-even : à ${A.be_r ?? '—'}R → à ${B.be_r}R\n   Trades qualité : BE 1R ${R(rS('suivi_be1'))}, BE 1,5R ${R(rS('suivi_be15'))}, BE 2R ${R(rS('suivi_be2'))}.`);
if ((A.iv_haute_3r !== false) !== (B.iv_haute_3r !== false)) { const I = REP.iv_haute || {};
  lignes.push(`🌪️ Règle IV haute (sortie complète à 3R) : ${B.iv_haute_3r === false ? 'COUPÉE' : 'RÉACTIVÉE'}\n   ${I.n ?? '?'} setups 4-5★ en IV haute : sortie à 3R ${R(I.sortie_3r)} contre ${R(I.longue)} en gestion longue.`); }
if ((A.contre_tendance !== false) !== (B.contre_tendance !== false)) { const C = REP.contre_tendance || {};
  lignes.push(`↩️ Trades contre-tendance : ${B.contre_tendance === false ? 'COUPÉS' : 'RÉACTIVÉS'}\n   ${(C.reels || {}).n ?? '?'} trades réels, moyenne ${R((C.reels || {}).r_moyen)} ; backtest gestion rapide ${R((C.backtest || {}).gestion_rapide)} (${(C.backtest || {}).n ?? '?'} trades).`); }
for (const k of ['tp1_r', 'tp1_part', 'mode_qualite']) if (A[k] !== B[k]) lignes.push(`⚙️ ${k} : ${A[k]} → ${B[k]}`);
const lab = r => (r.conditions || []).map(c => c.libelle || c.v), ca = lab(A), cb = lab(B);
const plus = cb.filter(x => !ca.includes(x)), moins = ca.filter(x => !cb.includes(x));
if (plus.length || moins.length) {
  const c = ((REP.regles || {}).comparaison_test) || {};
  lignes.push(`📋 Conditions de setup modifiées${plus.length ? `\n   ajoutées : ${plus.join(', ')}` : ''}${moins.length ? `\n   retirées : ${moins.join(', ')}` : ''}\n` +
    `   Période de test : anciennes ${R((c.regles_precedentes || {}).r_moyen)} (${(c.regles_precedentes || {}).n ?? '?'} trades), nouvelles ${R((c.regles_proposees || {}).r_moyen)} (${(c.regles_proposees || {}).n ?? '?'} trades).`);
}

/* bilan de la semaine, envoyé chaque samedi même si aucune règle ne change */
const bilan = (() => {
  const L = [], f = x => x == null ? '—' : String(x).replace('.', ',');
  const P = REP.periode || {}, E = REP.echantillons || {};
  L.push(`📚 Données : ${E.utilisables ?? '?'} setups analysés du ${P.debut || '?'} au ${P.fin || '?'} (dont ${E.signaux_reels ?? 0} signaux réels du bot).`);
  const Q = (REP.sorties || {}).qualite || {}, rq = k => Q[k] && Q[k].r_moyen;
  if (Q.n) L.push(`🎯 Setups qualité (4-5★, FVG, sens H4, sans obstacle majeur) : ${Q.n} trades · gestion actuelle (BE 1,5R, TP1 2R, suivi) ${R(rq('suivi_be15'))} par trade · TP fixe 2R ${R(rq('fixe2'))}.`);
  const A = REP.par_actif || {}, act = Object.entries(A).filter(([, v]) => v.direct && v.direct.n).sort((x, y) => y[1].direct.r_moyen - x[1].direct.r_moyen);
  if (act.length) L.push('📊 Par actif (setups retenus) : ' + act.map(([k, v]) => `${k} ${R(v.direct.r_moyen)} (${v.direct.n})`).join(' · '));
  const V = (REP.liquidite || {}).variantes || {}; if (Object.keys(V).length) L.push(`💧 Liquidité collée au stop : attendre le sweep ${R(V.attendre_sweep)} · stop au-delà ${R(V.stop_au_dela)} · rien ${R(V.rien)} → règle : « ${LIQ[B.gestion_liquidite] || B.gestion_liquidite} ».`);
  const GO = REP.sorties && REP.sorties.olinvest; if (GO && GO.olinvest_5R != null) L.push(`⚖️ Gestions sur ${GO.n} setups 4-5★ : actuelle (25 % à 2R) ${R(GO.actuelle)} · Olinvest (20 % à 1R, 50 % à 5R) ${R(GO.olinvest_5R)} par trade.`);
  const IVr = REP.iv_haute; if (IVr) L.push(`🌪️ IV haute : ${IVr.n} setup(s) 4-5★ · sortie à 3R ${R(IVr.sortie_3r)} contre ${R(IVr.longue)} en gestion longue → ${IVr.active ? 'règle gardée' : 'règle coupée'}${IVr.n < 20 ? ' (décision à 20 setups)' : ''}.`);
  const C = REP.contre_tendance; if (C) L.push(`↩️ Contre-tendance : ${C.reels.n} trade(s) réel(s) ${R(C.reels.r_moyen)} · backtest gestion rapide ${R(C.backtest.gestion_rapide)} contre ${R(C.backtest.gestion_longue)} en gestion longue (${C.backtest.n}) → ${C.actif ? 'gardée' : 'coupée'}${C.reels.n < 30 ? ` (décision à 30 trades réels)` : ''}.`);
  try { const H = JSON.parse(fs.readFileSync(path.join('signals', 'history.json'), 'utf8')).filter(x => x.statut === 'clos' && isFinite(x.r) && (x.clos_le || x.t) > Date.now() - 7 * 864e5);
    if (H.length) { const tot = H.reduce((s, x) => s + x.r, 0), g = H.filter(x => x.r > 0).length; L.push(`🗓️ Semaine écoulée (signaux du bot) : ${H.length} trade(s) clôturé(s), ${g} gagnant(s), total ${R(tot)} — ${H.map(x => `${x.symbole} ${x.sens.toLowerCase()} ${R(x.r)}`).join(', ')}.`); }
    else L.push('🗓️ Semaine écoulée : aucun trade du bot clôturé.'); } catch (e) { }
  /* test des trades avec obstacle avant 2R sur la démo (15/12) */
  try { const H = JSON.parse(fs.readFileSync(path.join('signals', 'history.json'), 'utf8')).filter(x => x.statut === 'clos' && isFinite(x.r) && x.t >= Date.parse('2026-12-15'));
    if (B.obstacle_test_demo) { const O = H.filter(x => x.obstacle_test), N = H.filter(x => !x.obstacle_test), m = a => a.length ? a.reduce((s, x) => s + x.r, 0) / a.length : null;
      L.push(`🧪 Test obstacle avant 2R (démo seulement) : ${O.length} trade(s) ${R(m(O))} par trade, contre ${N.length} trade(s) ${R(m(N))} sans obstacle${O.length >= 15 && m(O) < m(N) ? ' → moins bons : je propose d\'arrêter le test' : O.length < 15 ? ' (bilan à 15 trades)' : ''}.`); } } catch (e) { }
  /* garde-fou session asiatique (or et EUR/USD rouverts le 15/12) : refermer si moins de 0R après 15 trades */
  try { const EA = B.entree || {}, depuis = Date.parse(EA.asie_autorisee_depuis || '2100-01-01'), SA = EA.sans_asie_utc || [0, 7];
    const H = JSON.parse(fs.readFileSync(path.join('signals', 'history.json'), 'utf8')).filter(x => x.statut === 'clos' && isFinite(x.r) && x.t >= depuis && (EA.asie_autorisee || []).includes(x.symbole) && new Date(x.t).getUTCHours() >= SA[0] && new Date(x.t).getUTCHours() < SA[1]);
    if (EA.asie_autorisee && EA.asie_autorisee.length) { const tot = H.reduce((s, x) => s + x.r, 0), m = H.length ? tot / H.length : null;
      L.push(`🌏 Session asiatique (${EA.asie_autorisee.join(', ')}) : ${H.length} trade(s) depuis la réouverture, ${R(m)} par trade${H.length >= 15 && m < 0 ? ' → ⚠️ sous 0R après 15 trades : je propose de refermer l\'Asie (dis-moi oui)' : H.length < 15 ? ` (bilan à 15 trades)` : ' → on garde'}.`); } } catch (e) { }
  const T = (REP.regles || {}).comparaison_test; if (!lignes.length && T && T.regles_proposees) L.push(`🔬 Nouvelles conditions testées : ${R(T.regles_proposees.r_moyen)} (${T.regles_proposees.n}) contre ${R(T.regles_precedentes.r_moyen)} (${T.regles_precedentes.n}) avec les règles actuelles → règles actuelles conservées.`);
  return L.join('\n');
})();
const texte = lignes.length
  ? `🧠 Apprentissage du samedi : ${lignes.length} règle(s) modifiée(s)\n\n${lignes.join('\n\n')}\n\nAppliqué dès le prochain scan. Si tu n'es pas d'accord, dis-le-moi et on revient en arrière.\n\n${bilan}`
  : `🧠 Apprentissage du samedi : aucune règle modifiée, la méthode actuelle reste la meilleure.\n\n${bilan}`;
module.exports = { texte };
if (require.main === module) (async () => {
  console.log(texte);
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (!tok || !chat) return console.error('[telegram] pas de token ou de chat');
  for (let i = 0; i < 4; i++) {
    try { const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: texte }) }); if (r.ok) return console.log('[telegram] envoyé'); console.error('[telegram]', r.status, await r.text()); }
    catch (e) { console.error('[telegram]', e.message); }
    await new Promise(r => setTimeout(r, 3000 * (i + 1)));
  }
  process.exitCode = 1;
})();
