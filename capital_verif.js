/* Vérification sans ordre : compte démo, devise, solde et taille calculée pour 1 % de risque sur chaque marché */
const X = require('./capital_exec.js');
(async () => {
  console.log('serveur démo :', X.estDemo());
  const a = await X.compte(); console.log(`compte ${a.id} · devise ${a.devise} · solde ${a.solde} · disponible ${a.dispo}`);
  const ex = { GOLD: 8, EURUSD: 0.0012, DE40: 30, BTCUSD: 600, OIL_CRUDE: 0.6, AUDUSD: 0.0012 };
  for (const epic of Object.keys(ex)) { try { const M = await X.marche(epic); console.log(`${epic.padEnd(7)} spread ${M.spread.toFixed(5)} · prime stop garanti ${JSON.stringify(M.prime_brute)}`); if (epic === 'BTCUSD') console.log('CHAMPS', JSON.stringify(M.champs)); } catch (e) { console.log(epic, 'marché ERREUR', e.message); } }
  for (const [epic, dist] of Object.entries(ex)) {
    try { const fx = epic === 'DE40' && a.devise === 'USD' ? 1.08 : 1, t = await X.taille(epic, a.solde / 100, dist, fx);
      console.log(`${epic.padEnd(7)} stop ${dist} → taille ${t.taille} (brut ${t.brut.toFixed(4)}, minimum ${t.min}, pas ${t.step}, devise ${t.devise}, prix ${t.bid}/${t.offer}, marge ${t.marge_pct} %)`); }
    catch (e) { console.log(epic, 'ERREUR', e.message); }
  }
})().catch(e => { console.error('ERREUR', e.message); process.exit(1); });
