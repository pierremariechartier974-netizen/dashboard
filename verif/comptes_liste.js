/* Liste en lecture seule des comptes visibles : Capital.com (démo) et cTrader. Aucun ordre. */
(async () => {
  try { const CAP = require('../capital_exec.js'); const j = await CAP.api('GET', '/api/v1/accounts');
    for (const a of j.accounts || []) console.log(`Capital.com · ${a.accountName} · id ${a.accountId} · ${a.currency} · solde ${a.balance && a.balance.balance} · ${a.preferred ? 'préféré (bot actuel)' : ''} · type ${a.accountType}`);
  } catch (e) { console.log('Capital.com :', e.message); }
  try { const CT = require('../ctrader.js'); for (const a of await CT.accounts()) console.log(`cTrader · ${a.ctidTraderAccountId} · login ${a.traderLogin} · ${a.isLive ? 'réel' : 'démo'} · ${a.brokerTitleShort || ''}`); }
  catch (e) { console.log('cTrader :', e.message); }
  setTimeout(() => process.exit(), 500);
})();
