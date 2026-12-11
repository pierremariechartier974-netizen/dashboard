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

const texte = lignes.length ? `🧠 Apprentissage : ${lignes.length} règle(s) modifiée(s) par le backtest\n\n${lignes.join('\n\n')}\n\nAppliqué dès le prochain scan. Si tu n'es pas d'accord, dis-le-moi et on revient en arrière.` : null;
module.exports = { texte };
if (require.main === module) (async () => {
  if (!texte) return console.log('Aucune règle modifiée.');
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
