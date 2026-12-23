/* 23/12 : lecture seule de l'activité Capital.com d'un compte (ordres acceptés / rejetés et leur raison) sur les dernières heures */
const CAP = require('../capital_exec.js');
(async () => {
  await CAP.compte(); const h = +(process.env.HEURES || 12), de = new Date(Date.now() - h * 36e5).toISOString().slice(0, 19);
  const j = await CAP.api('GET', `/api/v1/history/activity?from=${de}&detailed=true`);
  for (const a of j.activities || []) console.log('[act]', a.dateUTC, a.epic, a.type, a.status, a.source, JSON.stringify(a.details || {}).slice(0, 300));
  try { const k = await CAP.api('GET', `/api/v1/history/transactions?from=${de}`); for (const t of k.transactions || []) console.log('[tx]', t.dateUtc || t.date, t.instrumentName, t.transactionType, t.size, t.profitAndLoss); } catch (e) { console.log('[tx] ', e.message); }
})().catch(e => { console.error('échec', e.message); process.exit(1); });
