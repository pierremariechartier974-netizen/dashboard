/* Lecture d'une alerte TradingView (texte libre ou JSON) → { sym, prix, sens, texte } pour scan.js (variable ALERTE_TV).
   Message conseillé dans TradingView : {{ticker}} {{close}} (et, si tu veux, achat / vente ou le nom de ta zone). */
const brut = String(process.env.MESSAGE || process.argv[2] || '').slice(0, 2000);
let txt = brut; try { const j = JSON.parse(brut); txt = [j.ticker, j.symbol, j.prix, j.price, j.close, j.sens, j.side, j.message, j.text].filter(x => x != null).join(' '); } catch (e) { }
const T = txt.toUpperCase().replace(/(\d)[\s  ](?=\d{3}\b)/g, '$1');
const ACTIFS = [['XAUUSD', /XAU\s*\/?\s*USD|GOLD|\bOR\b|GC1!/], ['EURUSD', /EUR\s*\/?\s*USD|6E1!/], ['GER40', /GER\s*40|DE\s*40|DAX|GER30|FDAX|DAXEUR/],
  ['BTCUSD', /BTC|BITCOIN|XBT/], ['USOIL', /USOIL|WTI|XTI|CL1!|CRUDE|P[ÉE]TROLE/], ['AUDUSD', /AUD\s*\/?\s*USD|6A1!/]];
const sym = (ACTIFS.find(([, r]) => r.test(T)) || [])[0] || null;
const prix = (() => { const m = T.match(/(?:PRIX|PRICE|CLOSE|@|=)\s*:?\s*(\d+(?:[.,]\d+)?)/) || T.replace(/[A-Z]+\d+!?/g, ' ').match(/(\d{1,6}(?:[.,]\d+)?)/); return m ? +m[1].replace(',', '.') : null; })();
const sens = /\b(BUY|ACHAT|ACHETER|LONG|HAUSSIER|BULLISH)\b/.test(T) ? 'ACHAT' : /\b(SELL|VENTE|VENDRE|SHORT|BAISSIER|BEARISH)\b/.test(T) ? 'VENTE' : null;
process.stdout.write(JSON.stringify({ sym, prix, sens, texte: brut.replace(/\s+/g, ' ').trim() }));
