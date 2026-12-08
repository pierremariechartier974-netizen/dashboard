/* Exécution automatique des signaux (Capital.com démo ou cTrader), avec garde-fous.
   Configuration : execution.json (à la racine). Journal : signals/executions.json. */
const fs = require('fs'), path = require('path'), CT = require('./ctrader.js');
const CONF = JSON.parse(fs.readFileSync(path.join(__dirname, 'execution.json'), 'utf8'));
const LOG = path.join('signals', 'executions.json');
const readJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const jour = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Indian/Reunion' }).format(t);
const CAPX = require('./capital_exec.js'), CAPITAL = CONF.broker === 'capital';
const ready = () => CAPITAL ? CONF.actif && CAPX.ready() : CONF.actif && CONF.compte_id && process.env.CTRADER_CLIENT_ID && process.env.CTRADER_CLIENT_SECRET && process.env.CTRADER_ACCESS_TOKEN;

/* garde-fous : renvoie une raison de refus, ou null */
function guards(sig, now) {
  if (!CONF.actif) return 'exécution automatique désactivée (execution.json)';
  if (!ready()) return CAPITAL ? 'connexion Capital.com non configurée (secrets manquants)' : 'connexion cTrader non configurée (secrets ou compte manquants)';
  if (!(CONF.actifs_autorises || []).includes(sig.symbole)) return `${sig.symbole} n'est pas dans la liste des actifs autorisés`;
  const ex = readJ(LOG, []), today = ex.filter(e => jour(e.t) === jour(now));
  if (today.length >= CONF.max_trades_jour) return `limite de ${CONF.max_trades_jour} trades par jour atteinte`;
  const hist = readJ(path.join('signals', 'history.json'), []), done = ex.map(e => hist.find(h => h.cle === e.cle && h.statut === 'clos')).filter(Boolean).sort((a, b) => a.clos_le - b.clos_le);
  const last = done.slice(-CONF.stop_apres_sl_consecutifs);
  if (last.length === CONF.stop_apres_sl_consecutifs && last.every(h => h.issue === 'stop') && jour(last[last.length - 1].clos_le) === jour(now)) return `${CONF.stop_apres_sl_consecutifs} stops consécutifs aujourd'hui : arrêt pour la journée (ta règle)`;
  const rJour = done.filter(h => jour(h.clos_le) === jour(now)).reduce((a, h) => a + h.r, 0);
  if (rJour * CONF.risque_pct <= -CONF.perte_max_jour_pct) return `perte du jour (${(rJour * CONF.risque_pct).toFixed(1)} %) au niveau de la limite de ${CONF.perte_max_jour_pct} %`;
  const lock = (sig.annonces || []).find(a => now >= a - 30 * 6e4 && now <= a + 15 * 6e4); if (lock) return 'annonce économique forte proche';
  if (ex.some(e => e.cle === sig.cle)) return 'signal déjà exécuté';
  return null;
}

async function execute(sig, plan, now = Date.now()) {
  const why = guards(sig, now); if (why) return { ok: false, msg: why };
  if (CAPITAL) return executeCapital(sig, plan, now);
  const live = !!CONF.compte_reel;
  if (!live) { const acc = (await CT.accounts()).find(a => String(a.ctidTraderAccountId) === String(CONF.compte_id)); if (!acc) return { ok: false, msg: 'compte introuvable avec ce jeton' }; if (acc.isLive && CONF.demo_seulement) return { ok: false, msg: 'ce compte est un compte RÉEL : refusé (demo_seulement = true)' }; }
  const c = await CT.session(CONF.compte_id, live);
  try {
    const sym = await CT.findSymbol(c, CONF.compte_id, CONF.symboles[sig.symbole] || [sig.symbole]); if (!sym) return { ok: false, msg: `symbole ${sig.symbole} introuvable sur le compte` };
    const tr = await CT.trader(c, CONF.compte_id), riskUsd = tr.balance * CONF.risque_pct / 100, dist = Math.abs(plan.e - plan.sl);
    const conv = sig.symbole === 'GER40' ? (sig.eurusd || 1.08) : 1, units = riskUsd / (dist * conv);
    const step = +sym.stepVolume || 1, minV = +sym.minVolume || step, total = units * 100;
    const parts = CONF.repartition.map(p => Math.floor(total * p / step) * step);
    const tps = [plan.tp1, plan.tp2, plan.tp3], legs = [];
    parts.forEach((v, i) => { if (v >= minV) legs.push({ v, tp: tps[i] }); else if (legs.length) legs[legs.length - 1].v += v; });
    if (!legs.length) { const v = Math.floor(total / step) * step; if (v < minV) return { ok: false, msg: `risque de ${riskUsd.toFixed(0)} $ trop faible pour le volume minimum du symbole` }; legs.push({ v, tp: plan.tp2 }); }
    const label = 'SDO-' + sig.t, fills = [];
    for (const L of legs) {
      const r = await CT.marketOrder(c, CONF.compte_id, sym.symbolId, sig.sens, L.v, dist, Math.abs(L.tp - plan.e), label);
      const pos = r.position || {}; fills.push({ positionId: pos.positionId, volume: L.v, prix: pos.price, tp: L.tp });
    }
    const rec = { cle: sig.cle, t: now, symbole: sig.symbole, sens: sig.sens, compte: CONF.compte_id, symbole_ct: sym.symbolName, entree_prevue: plan.e, stop: plan.sl, label, positions: fills, risque_usd: +riskUsd.toFixed(2), solde: tr.balance, be: false };
    const ex = readJ(LOG, []); ex.push(rec); fs.writeFileSync(LOG, JSON.stringify(ex.slice(-300), null, 1));
    return { ok: true, rec, msg: `${legs.length} position(s) ouverte(s) sur ${sym.symbolName}, volume total ${(legs.reduce((a, l) => a + l.v, 0) / 100).toLocaleString('fr-FR')} unités, risque ${riskUsd.toFixed(0)} $ (${CONF.risque_pct} % de ${tr.balance.toFixed(0)} $).` };
  } finally { c.close(); }
}

/* Capital.com : une seule position, TP unique à `tp_r` R (2 par défaut), stop du signal ; break-even à 1R géré par le scan */
async function executeCapital(sig, plan, now) {
  if (!CAPX.estDemo() || CONF.compte_reel) return { ok: false, msg: 'Capital.com : exécution limitée au compte démo' };
  if (!sig.epic) return { ok: false, msg: 'marché Capital.com inconnu pour ce signal (scan sur une autre source)' };
  const acc = await CAPX.compte(), dist = Math.abs(plan.e - plan.sl), dir = sig.sens === 'ACHAT' ? 1 : -1;
  const risque = acc.solde * CONF.risque_pct / 100, eurusd = sig.eurusd || 1.08;
  const T0 = await CAPX.taille(sig.epic, risque, dist, 1), fx = T0.devise === acc.devise ? 1 : T0.devise === 'EUR' && acc.devise === 'USD' ? eurusd : T0.devise === 'USD' && acc.devise === 'EUR' ? 1 / eurusd : 1;
  const T = fx === 1 ? T0 : await CAPX.taille(sig.epic, risque, dist, fx);
  if (T.taille < T.min) return { ok: false, msg: `risque de ${risque.toFixed(0)} ${acc.devise} trop faible : il faudrait ${T.brut.toFixed(3)} unités, minimum ${T.min} sur ${sig.epic}` };
  /* niveaux recalés sur le prix d'exécution probable (offre à l'achat, bid à la vente) */
  const px = dir > 0 ? +T.offer || plan.e : +T.bid || plan.e, stop = plan.sl, R = Math.abs(px - stop);
  if (dir > 0 ? px <= stop : px >= stop) return { ok: false, msg: 'le prix a déjà dépassé le stop' };
  const d = sig.symbole === 'EURUSD' ? 5 : sig.symbole === 'BTCUSD' ? 0 : sig.symbole === 'GER40' ? 1 : 2;
  const tp = +(px + dir * (CONF.tp_r || 2) * R).toFixed(d);
  const c = await CAPX.ouvrir(sig.epic, sig.sens, T.taille, +stop.toFixed(d), tp);
  const deal = (c.affectedDeals || [])[0] || {};
  if (c.dealStatus !== 'ACCEPTED') return { ok: false, msg: `ordre refusé par Capital.com (${c.dealStatus || '?'} ${c.reason || ''})` };
  const rec = { cle: sig.cle, t: now, symbole: sig.symbole, sens: sig.sens, broker: 'capital', compte: acc.id, epic: sig.epic, entree_prevue: plan.e, prix: c.level || px, stop, tp, taille: T.taille,
    dealId: deal.dealId || c.dealId, dealReference: c.dealReference, garanti: !!c.garanti, risque: +(T.taille * R * fx).toFixed(2), devise: acc.devise, solde: acc.solde };
  const ex = readJ(LOG, []); ex.push(rec); fs.writeFileSync(LOG, JSON.stringify(ex.slice(-300), null, 1));
  const lotTxt = sig.symbole === 'EURUSD' ? ` (${(T.taille / 100000).toFixed(2)} lot)` : sig.symbole === 'XAUUSD' ? ` (${(T.taille / 100).toFixed(3)} lot de 100 oz)` : '';
  return { ok: true, rec, msg: `${sig.sens} ${T.taille}${lotTxt} ${sig.epic} à ${rec.prix}, stop ${rec.stop}, TP ${tp} (${CONF.tp_r || 2}R), risque ≈ ${rec.risque} ${acc.devise} (${CONF.risque_pct} % de ${acc.solde.toFixed(0)} ${acc.devise})${c.garanti ? ', stop garanti (imposé par le compte)' : ''}` };
}

/* après le TP1 : stop au point d'entrée sur les positions restantes */
async function breakEven(cle) {
  if (!ready()) return null;
  const ex = readJ(LOG, []), rec = ex.find(e => e.cle === cle && !e.be); if (!rec) return null;
  if (rec.broker === 'capital') {
    if (CONF.break_even_a_1r === false) return null;
    const p = (await CAPX.positions()).find(x => x.position && x.position.dealId === rec.dealId); if (!p) { rec.be = Date.now(); rec.ferme = true; fs.writeFileSync(LOG, JSON.stringify(ex, null, 1)); return null; }
    await CAPX.stopAuPrix(rec.dealId, p.position.level, p.position.profitLevel || rec.tp, rec.garanti);
    rec.be = Date.now(); fs.writeFileSync(LOG, JSON.stringify(ex, null, 1)); return 1;
  }
  const c = await CT.session(CONF.compte_id, !!CONF.compte_reel);
  try {
    const pos = (await CT.positions(c, CONF.compte_id)).filter(p => p.tradeData && p.tradeData.label === rec.label);
    for (const p of pos) await CT.amendSL(c, CONF.compte_id, p.positionId, p.price, p.takeProfit);
    rec.be = Date.now(); fs.writeFileSync(LOG, JSON.stringify(ex, null, 1));
    return pos.length;
  } finally { c.close(); }
}

module.exports = { CONF, ready, guards, execute, breakEven };
