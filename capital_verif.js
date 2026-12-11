/* Vérification sans ordre : compte démo, devise, solde et taille calculée pour 1 % de risque sur chaque marché */
const X = require('./capital_exec.js');
(async () => {
  try { const p = await X.api('GET', '/api/v1/accounts/preferences'); console.log('PREFS', JSON.stringify(p)); } catch (e) { console.log('PREFS ERREUR', e.message); }
  try { const tr = await X.api('GET', `/api/v1/history/transactions?from=${new Date(Date.now() - 30 * 36e5).toISOString().slice(0, 19)}`); for (const x of (tr.transactions || [])) console.log('TRANS', x.dateUtc || x.date, x.instrumentName, x.transactionType, x.note, x.size, x.currency); } catch (e) { console.log('TRANS ERREUR', e.message); }
  try { const a = await X.api('GET', `/api/v1/history/activity?from=${new Date(Date.now() - 20 * 36e5).toISOString().slice(0, 19)}&detailed=true`); for (const x of (a.activities || [])) console.log('ACT', x.dateUTC, x.epic, x.type, x.status, x.source, JSON.stringify(x.details && { dir: x.details.direction, size: x.details.size, lvl: x.details.level, actions: x.details.actions }).slice(0, 300)); } catch (e) { console.log('ACT ERREUR', e.message); }
  console.log('serveur démo :', X.estDemo());
  const a = await X.compte(); console.log(`compte ${a.id} · devise ${a.devise} · solde ${a.solde} · disponible ${a.dispo}`);
  const ex = { GOLD: 8, EURUSD: 0.0012, DE40: 30, BTCUSD: 600, OIL_CRUDE: 0.6, AUDUSD: 0.0012 };
  for (const epic of Object.keys(ex)) { try { const M = await X.marche(epic); console.log(`${epic.padEnd(7)} spread ${M.spread.toFixed(5)} · frais de nuit achat ${M.nuit.achat} % / vente ${M.nuit.vente} %`); } catch (e) { console.log(epic, 'marché ERREUR', e.message); } }
  for (const [epic, dist] of Object.entries(ex)) {
    try { const fx = epic === 'DE40' && a.devise === 'USD' ? 1.08 : 1, t = await X.taille(epic, a.solde / 100, dist, fx);
      console.log(`${epic.padEnd(7)} stop ${dist} → taille ${t.taille} (brut ${t.brut.toFixed(4)}, minimum ${t.min}, pas ${t.step}, devise ${t.devise}, prix ${t.bid}/${t.offer}, marge ${t.marge_pct} %)`); }
    catch (e) { console.log(epic, 'ERREUR', e.message); }
  }
})().catch(e => { console.error('ERREUR', e.message); process.exit(1); });
