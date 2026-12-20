#!/usr/bin/env node
/* 20/12 (Pierre) : les zones du scan sont calculées sur les bougies Alpine (cTrader, LECTURE SEULE, aucun ordre), celles sur lesquelles toute la
   stratégie a été validée en backtest (2 ans : or +15R contre +9R, BTC +34R contre +17R avec les bougies Capital.com).
   Écrit /tmp/alpine.json : { SYM: { m5: [[t,o,h,l,c]], h1: [...], m1: [...] } } en prix Alpine (bid). Le recalage sur le prix Capital.com
   (que suivent les comptes démo et l'historique) est fait par scan_fetch.py / veille.js avec l'écart mesuré sur les dernières bougies communes.
   Cache /tmp/alpine_cache.json : la boucle de scan ne relit que les dernières heures.
   Usage : node alpine_bougies.js /tmp/alpine.json XAUUSD,EURUSD,GER40,BTCUSD [m1] */
const fs = require('fs'), path = require('path');
const NOMS = { XAUUSD: ['XAUUSD', 'GOLD'], GER40: ['DAXEUR', 'GER40', 'DE40'], EURUSD: ['EURUSD'], BTCUSD: ['BTCUSD'], USOIL: ['XTIUSD', 'USOIL', 'WTI'] };
const PER = { m1: [1, 6e4, 2 * 864e5, 864e5], m5: [5, 3e5, 4 * 864e5, 3 * 864e5], h1: [9, 36e5, 45 * 864e5, 30 * 864e5] }; /* période cTrader, durée, profondeur, tranche */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lire = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
module.exports.lire = async function lireAlpine(syms, tfs, cacheF) {
  if (!process.env.CTRADER_CLIENT_ID) return {};
  const compte = JSON.parse(fs.readFileSync(path.join(__dirname, 'execution.json'), 'utf8')).comptes_ctrader[0].compte;
  const CT = require('./ctrader.js'), cache = cacheF ? lire(cacheF, {}) : {}, now = Date.now(), out = {};
  let s = null;
  try {
    s = await CT.session(compte, false);
    for (const sym of syms) {
      try {
        const S = await CT.findSymbol(s, compte, NOMS[sym] || [sym]); if (!S) continue;
        out[sym] = {};
        for (const tf of tfs) {
          const [p, ms, prof, tr] = PER[tf], old = ((cache[sym] || {})[tf] || []).filter(b => b[0] > now - prof);
          const de = old.length ? old[old.length - 1][0] - 3 * ms : now - prof, B = new Map(old.map(b => [b[0], b]));
          for (let t = de; t < now; t += tr) { for (const b of await CT.trendbars(s, compte, S.symbolId, p, t, Math.min(now, t + tr))) B.set(b.t, [b.t, b.o, b.h, b.l, b.c]); await sleep(250); }
          out[sym][tf] = [...B.values()].sort((a, b) => a[0] - b[0]);
        }
      } catch (e) { console.error('[alpine]', sym, e.message); }
    }
  } catch (e) { console.error('[alpine] session', e.message); }
  try { s && s.close(); } catch (e) { }
  if (cacheF) fs.writeFileSync(cacheF, JSON.stringify({ ...cache, ...out }));
  return out;
};
/* écart Capital − Alpine : médiane sur les dernières clôtures communes (même horodatage), 0 si moins de 5 bougies communes */
module.exports.ecart = function ecart(cap, alp, n = 24) {
  const A = new Map(alp.map(b => [b[0], b[4]])), d = cap.filter(b => A.has(b[0])).slice(-n).map(b => b[4] - A.get(b[0])).sort((x, y) => x - y);
  return d.length >= 5 ? d[d.length >> 1] : null;
};
if (require.main === module) (async () => {
  const [, , outF, syms, ...tf] = process.argv;
  const r = await module.exports.lire((syms || '').split(',').filter(Boolean), tf.length ? tf : ['m5', 'h1'], '/tmp/alpine_cache.json');
  fs.writeFileSync(outF || '/tmp/alpine.json', JSON.stringify(r));
  console.error('[alpine] ' + Object.entries(r).map(([k, v]) => `${k} ${Object.entries(v).map(([t, b]) => `${t}:${b.length}`).join('/')}`).join(' · '));
})();
