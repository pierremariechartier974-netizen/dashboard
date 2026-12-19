/* Exécution automatique des signaux (Capital.com démo ou cTrader), avec garde-fous.
   Configuration : execution.json (à la racine). Journal : signals/executions.json. */
const fs = require('fs'), path = require('path'), CT = require('./ctrader.js');
const CONF0 = JSON.parse(fs.readFileSync(path.join(__dirname, 'execution.json'), 'utf8'));
/* 19/12 : comptes de test par association d'actifs (execution.json → comptes_test), choisis par EXEC_PROFIL (un processus par compte) */
const PROFIL = process.env.EXEC_PROFIL ? (CONF0.comptes_test || []).find(p => p.nom === process.env.EXEC_PROFIL) : null;
if (process.env.EXEC_PROFIL && !PROFIL) throw new Error(`profil ${process.env.EXEC_PROFIL} absent de execution.json`);
if (PROFIL) process.env.CAPITAL_ACCOUNT_ID = PROFIL.compte;
const CONF = PROFIL ? { ...CONF0, ...PROFIL.conf, capital_compte_id: PROFIL.compte, profil: PROFIL.nom } : CONF0;
const LOG = PROFIL ? path.join('signals', `executions_${PROFIL.nom}.json`) : path.join('signals', 'executions.json');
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
  /* compteurs remis à zéro à minuit, heure de La Réunion (un trade compte pour le jour de son ouverture) */
  const rJour = done.filter(h => jour(h.t) === jour(now)).reduce((a, h) => a + h.r * (h.risque_facteur || 1), 0);
  if (rJour * CONF.risque_pct - CONF.risque_pct * (sig.risque_facteur || 1) < -CONF.perte_max_jour_pct - 1e-9) return `perte du jour (${(rJour * CONF.risque_pct).toFixed(1)} %) au niveau de la limite de ${CONF.perte_max_jour_pct} %`;
  const lock = (sig.annonces || []).find(a => now >= a - 60 * 6e4 && now <= a + 30 * 6e4); if (lock) return 'annonce économique forte proche';
  /* même zone : déjà exécuté seulement si c'est le même signal (même heure de confirmation) ou un ordre passé sur cette zone il y a moins de 2 h */
  if (ex.some(e => e.cle === sig.cle && (e.t === sig.t || e.signal_t === sig.t))) return 'signal déjà exécuté';
  if (ex.filter(e => e.cle === sig.cle && !e.ferme && now - e.t < 3 * 864e5).length >= 2) return 'déjà 2 positions ouvertes sur cette zone (position de la même zone encore ouverte)'; /* 17/12 : 2e entrée permise à demi-risque */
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
    const rec = { cle: sig.cle, signal_t: sig.t, t: now, symbole: sig.symbole, sens: sig.sens, compte: CONF.compte_id, symbole_ct: sym.symbolName, entree_prevue: plan.e, stop: plan.sl, label, positions: fills, risque_usd: +riskUsd.toFixed(2), solde: tr.balance, be: false };
    const ex = readJ(LOG, []); ex.push(rec); fs.writeFileSync(LOG, JSON.stringify(ex.slice(-300), null, 1));
    return { ok: true, rec, msg: `${legs.length} position(s) ouverte(s) sur ${sym.symbolName}, volume total ${(legs.reduce((a, l) => a + l.v, 0) / 100).toLocaleString('fr-FR')} unités, risque ${riskUsd.toFixed(0)} $ (${CONF.risque_pct} % de ${tr.balance.toFixed(0)} $).` };
  } finally { c.close(); }
}

/* Capital.com : une seule position, TP unique à `tp_r` R (2 par défaut), stop du signal ; break-even à 1R géré par le scan */
async function executeCapital(sig, plan, now) {
  if (!CAPX.estDemo() || CONF.compte_reel) return { ok: false, msg: 'Capital.com : exécution limitée au compte démo' };
  if (!sig.epic) return { ok: false, msg: 'marché Capital.com inconnu pour ce signal (scan sur une autre source)' };
  /* position ouverte en sens inverse sur ce marché : sans mode couverture, l'ordre FERMERAIT la position existante.
     On active le mode couverture (achat et vente coexistent) ; si c'est impossible, on ne passe pas l'ordre */
  let POS = []; try { POS = await CAPX.positions(); } catch (e) { }
  const opp = POS.find(p => p.market && p.market.epic === sig.epic && p.position && p.position.direction === (sig.sens === 'ACHAT' ? 'SELL' : 'BUY'));
  if (opp) {
    let couv = false; try { couv = !!(await CAPX.api('GET', '/api/v1/accounts/preferences')).hedgingMode; if (!couv) { await CAPX.api('PUT', '/api/v1/accounts/preferences', { hedgingMode: true }); couv = !!(await CAPX.api('GET', '/api/v1/accounts/preferences')).hedgingMode; } } catch (e) { console.error('[démo] mode couverture', e.message); }
    if (!couv) return { ok: false, msg: `position ${opp.position.direction === 'SELL' ? 'VENTE' : 'ACHAT'} déjà ouverte sur ${sig.epic} et mode couverture impossible à activer : l'ordre la fermerait, ordre non passé` };
  }
  const acc = await CAPX.compte(), dir = sig.sens === 'ACHAT' ? 1 : -1, eurusd = sig.eurusd || 1.08; let risque = acc.solde * CONF.risque_pct / 100 * (sig.risque_facteur || 1);
  if (PROFIL && String(acc.id) !== String(PROFIL.compte)) return { ok: false, msg: `compte actif ${acc.id} différent du compte du profil ${PROFIL.nom} : aucun ordre` };
  /* règles du challenge simulées : plancher fixe (solde de départ − perte max), risque ≤ 1/tampon de la marge restante ; gestion olv3 */
  if (PROFIL && CONF.solde_depart) { const plancher = CONF.solde_depart * (1 - (CONF.perte_max_pct || 6) / 100), marge = acc.solde - plancher;
    if (marge <= 0) return { ok: false, msg: `plancher du challenge atteint (${plancher.toFixed(0)} $)` };
    risque = Math.min(risque, marge / (CONF.tampon_pertes || 3)); }
  if (PROFIL && CONF.gestion === 'olv3' && !sig.contre_trade && !sig.iv_haute) sig = { ...sig, tp1_r: 1, tp1_part: 0.2, tp2_r: 3, tp2_part: 0.5 };
  const d = ({ EURUSD: 5, AUDUSD: 5, BTCUSD: 0, GER40: 1 })[sig.symbole] ?? 2, tick = Math.pow(10, -d);
  let stop = plan.sl, notes = [], c = null, T = null, px = null, R = null, tp = null, fx = 1, spr = 0;
  /* jusqu'à 4 essais : si Capital.com impose une distance minimale de stop ou de TP (stop garanti notamment), on élargit le stop
     jusqu'à la limite indiquée et on RÉDUIT la taille pour garder exactement 1 % de risque ; le TP reste à 2R du stop réel */
  for (let essai = 1; essai <= 4; essai++) {
    const T0 = await CAPX.taille(sig.epic, risque, 1, 1);
    fx = T0.devise === acc.devise ? 1 : T0.devise === 'EUR' && acc.devise === 'USD' ? eurusd : T0.devise === 'USD' && acc.devise === 'EUR' ? 1 / eurusd : 1;
    px = dir > 0 ? +T0.offer || plan.e : +T0.bid || plan.e; spr = T0.offer && T0.bid ? Math.abs(T0.offer - T0.bid) : 0;
    if (dir > 0 ? px <= stop : px >= stop) return { ok: false, msg: 'le prix a déjà dépassé le stop' };
    R = Math.abs(px - stop);
    let prime = 0; try { prime = require('./frais.js').cout(sig.epic, px, spr).prime; } catch (e) { }
    T = await CAPX.taille(sig.epic, risque, R + prime, fx); /* perte au stop, prime du stop garanti comprise = risque prévu */
    /* marge : si la taille demande plus de 80 % de la marge disponible (levier limité, ex. crypto 2:1), on la réduit et on le signale */
    if (T.marge_pct && acc.dispo > 0) { const marge = T.taille * px * T.marge_pct / 100 * fx, maxi = acc.dispo * 0.8;
      if (marge > maxi) { const t2 = Math.floor(T.taille * maxi / marge / T.step + 1e-9) * T.step; notes.push(`taille réduite de ${T.taille} à ${+t2.toFixed(6)} : marge disponible insuffisante (levier limité sur ${sig.epic})`); T.taille = +t2.toFixed(6); } }
    if (T.taille < T.min) return { ok: false, msg: `taille trop faible : il faudrait ${T.brut.toFixed(3)} unités pour risquer ${risque.toFixed(0)} ${acc.devise}, minimum ${T.min} sur ${sig.epic}` };
    tp = +(sig.gestion === 'suivi' && sig.cibles && sig.cibles.length ? (dir > 0 ? Math.max(sig.cibles[sig.cibles.length - 1].p, px + 2 * R) : Math.min(sig.cibles[sig.cibles.length - 1].p, px - 2 * R)) : px + dir * (CONF.tp_r || 2) * R).toFixed(d);
    /* TP1 partiel (ex. 25 % à 2R) : position « TP1 » + position « reste » qui suit les cibles */
    const part = sig.tp1_part && sig.tp1_r ? sig.tp1_part : 0, t1 = part ? Math.floor(T.taille * part / T.step + 1e-9) * T.step : 0, avecTP1 = t1 >= T.min && T.taille - t1 >= T.min;
    /* gestion Olinvest : 3e position « TP2 » (50 % à 5R) */
    const part2 = sig.tp2_part && sig.tp2_r ? sig.tp2_part : 0, t2 = part2 ? Math.floor(T.taille * part2 / T.step + 1e-9) * T.step : 0, avecTP2 = t2 >= T.min && T.taille - t1 - t2 >= T.min;
    try { c = await CAPX.ouvrir(sig.epic, sig.sens, +(T.taille - (avecTP1 ? t1 : 0) - (avecTP2 ? t2 : 0)).toFixed(6), +stop.toFixed(d), tp);
      if (avecTP2) { try { c.tp2 = await CAPX.ouvrir(sig.epic, sig.sens, +t2.toFixed(6), +stop.toFixed(d), +(plan.e + dir * sig.tp2_r * Math.abs(plan.e - plan.sl)).toFixed(d)); c.tp2.taille = +t2.toFixed(6); } catch (e3) { notes.push('position TP2 non ouverte (' + e3.message + ')'); } }
      if (avecTP1) { try { c.tp1 = await CAPX.ouvrir(sig.epic, sig.sens, +t1.toFixed(6), +stop.toFixed(d), +(plan.e + dir * sig.tp1_r * Math.abs(plan.e - plan.sl)).toFixed(d)); /* même niveau que le suivi (prix du signal) */ c.tp1.taille = +t1.toFixed(6); } catch (e2) { notes.push('position TP1 non ouverte (' + e2.message + '), tout suit les cibles'); } }
      break; }
    catch (e) {
      const m = /stoploss\.(max|min)value:\s*([\d.]+)/.exec(e.message), mt = /(takeprofit|profit)\.(max|min)value:\s*([\d.]+)/.exec(e.message);
      if (m && essai < 4) { const lim = +m[2], avant = stop; stop = dir > 0 ? Math.min(stop, lim - tick) : Math.max(stop, lim + tick);
        notes.push(`stop élargi de ${avant.toFixed(d)} à ${stop.toFixed(d)} (distance minimale imposée par Capital.com), taille réduite pour rester à ${CONF.risque_pct} %`); continue; }
      if (mt && essai < 4) { notes.push('TP recalé sur la distance minimale de Capital.com'); CONF.tp_r = Math.max(CONF.tp_r || 2, 2) + 0.5; continue; }
      return { ok: false, msg: `ordre refusé par Capital.com (${e.message})` };
    }
  }
  if (!c) return { ok: false, msg: 'ordre non passé après 4 essais' };
  const deal = (c.affectedDeals || [])[0] || {};
  if (c.dealStatus !== 'ACCEPTED') return { ok: false, msg: `ordre refusé par Capital.com (${c.dealStatus || '?'} ${c.reason || c.status || ''}) : souvent marge insuffisante ou marché fermé` };
  const rec = { cle: sig.cle, signal_t: sig.t, t: now, symbole: sig.symbole, sens: sig.sens, broker: 'capital', compte: acc.id, epic: sig.epic, entree_prevue: plan.e, prix: c.level || px, stop: +stop.toFixed(d), stop_signal: plan.sl, tp, taille: T.taille,
    dealId: deal.dealId || c.dealId, dealReference: c.dealReference, garanti: !!c.garanti, dealIdTP1: c.tp1 && c.tp1.dealStatus === 'ACCEPTED' ? ((c.tp1.affectedDeals || [])[0] || {}).dealId || c.tp1.dealId : null, tailleTP1: c.tp1 ? c.tp1.taille : 0, dealIdTP2: c.tp2 && c.tp2.dealStatus === 'ACCEPTED' ? ((c.tp2.affectedDeals || [])[0] || {}).dealId || c.tp2.dealId : null, tailleTP2: c.tp2 ? c.tp2.taille : 0, risque: +(T.taille * R * fx).toFixed(2), devise: acc.devise, solde: acc.solde, notes };
  const ex = readJ(LOG, []); ex.push(rec); fs.writeFileSync(LOG, JSON.stringify(ex.slice(-300), null, 1));
  const lotTxt = sig.symbole === 'EURUSD' || sig.symbole === 'AUDUSD' ? ` (${(T.taille / 100000).toFixed(2)} lot)` : sig.symbole === 'XAUUSD' ? ` (${(T.taille / 100).toFixed(3)} lot de 100 oz)` : sig.symbole === 'USOIL' ? ` (${(T.taille / 100).toFixed(2)} lot de 100 barils)` : '';
  return { ok: true, rec, msg: `${sig.sens} ${T.taille}${lotTxt}${rec.dealIdTP1 ? ` (dont ${rec.tailleTP1} avec TP1 à ${String(sig.tp1_r).replace('.', ',')}R${rec.dealIdTP2 ? ` et ${rec.tailleTP2} avec TP2 à ${sig.tp2_r}R` : ''})` : ''} ${sig.epic} à ${rec.prix}, stop ${rec.stop}, TP ${tp} (${sig.gestion === 'suivi' ? 'dernière cible, stop suiveur sur les cibles' : (CONF.tp_r || 2) + 'R'}), risque ≈ ${rec.risque} ${acc.devise} (${CONF.risque_pct * (sig.risque_facteur || 1)} % de ${acc.solde.toFixed(0)} ${acc.devise})${c.garanti ? ', stop garanti (imposé par le compte)' : ''}${notes.length ? '. ' + notes.join(' ; ') : ''}` };
}

/* après le TP1 : stop au point d'entrée sur les positions restantes */
async function breakEven(cle) {
  if (!ready()) return null;
  const ex = readJ(LOG, []), rec = ex.find(e => e.cle === cle && !e.be); if (!rec) return null;
  if (rec.broker === 'capital') {
    if (CONF.break_even_a_1r === false) return null;
    const p = (await CAPX.positions()).find(x => x.position && x.position.dealId === rec.dealId); if (!p) { rec.be = Date.now(); rec.ferme = true; fs.writeFileSync(LOG, JSON.stringify(ex, null, 1)); return null; }
    const dirB = rec.sens === 'ACHAT' ? 1 : -1, lvl = rec.prix ? (await niveauBE({ ...rec, prix: p.position.level })).lvl : p.position.level;
    try { await CAPX.stopAuPrix(rec.dealId, lvl, p.position.profitLevel || rec.tp, rec.garanti); }
    catch (e) { /* distance minimale : stop placé au plus près du prix d'entrée autorisé */
      const m = /stoploss\.(max|min)value:\s*([\d.]+)/.exec(e.message); if (!m) throw e;
      const lim = +m[2]; if (dirB > 0 ? lim <= rec.stop : lim >= rec.stop) throw e;
      await CAPX.stopAuPrix(rec.dealId, lim, p.position.profitLevel || rec.tp, rec.garanti); rec.be_partiel = lim; }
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

/* gestion « suivi » : déplace le stop de la position (break-even, +1R, cibles) ; au plus près si Capital.com impose une distance minimale */
/* break-even « réel » : prix d'exécution + spread du moment (+ prime du stop garanti) + 10 % du spread,
   pour qu'un retour au break-even ne se termine pas en perte une fois les frais payés */
async function niveauBE(rec, niveauSuivi) {
  const dir = rec.sens === 'ACHAT' ? 1 : -1, d = ({ EURUSD: 5, AUDUSD: 5, BTCUSD: 0, GER40: 1 })[rec.symbole] ?? 2;
  try {
    const M = await CAPX.marche(rec.epic), now = Date.now();
    /* frais de nuit déjà payés depuis l'ouverture (taux négatif = coût), convertis en points de prix */
    const taux = dir > 0 ? M.nuit.achat : M.nuit.vente; let nuits = 0;
    if (taux < 0 && M.nuit.t0 && rec.t) { const pas = M.nuit.pas, k = t => Math.floor((t - M.nuit.t0) / pas); nuits = Math.max(0, k(now) - k(rec.t)); }
    const nuit = nuits * Math.abs(taux) / 100 * rec.prix;
    const cout = M.spread * 1.1 + (rec.garanti ? M.prime : 0) + nuit;
    let lvl = rec.prix + dir * cout;
    /* jamais plus serré que le break-even du suivi (prix d'entrée du signal, côté exécution) : sinon la démo sort alors que le trade court encore */
    if (niveauSuivi != null) { const lvlSuivi = niveauSuivi - dir * M.spread / 2; lvl = dir > 0 ? Math.min(lvl, lvlSuivi) : Math.max(lvl, lvlSuivi); }
    if (dir > 0 ? lvl >= M.bid : lvl <= M.offer) lvl = rec.prix; /* le prix est trop près : break-even simple, on réessaiera au prochain déplacement */
    return { lvl: +lvl.toFixed(d), spread: M.spread, prime: rec.garanti ? M.prime : 0, nuits, frais_nuit: nuit };
  } catch (e) { return { lvl: rec.prix, spread: null, prime: 0 }; }
}

async function deplacerStop(cle, niveau, be, tp1Pris, tp2Pris) {
  if (!ready() || !CAPITAL) return null;
  const ex = readJ(LOG, []), rec = ex.find(e => e.cle === cle && !e.ferme); if (!rec) return null;
  const toutes = await CAPX.positions(), pTP1 = rec.dealIdTP1 ? toutes.find(x => x.position && x.position.dealId === rec.dealIdTP1) : null;
  let infoBE = null; if (be && rec.prix) { infoBE = await niveauBE(rec, niveau); niveau = infoBE.lvl; }
  /* TP1 atteint selon le suivi mais la position TP1 encore ouverte (son TP n'a pas été servi) : on l'encaisse au marché
     plutôt que de lui mettre un stop serré (qui coûterait la prime du stop garanti pour un gain minime) */
  if (pTP1 && tp1Pris) { try { await CAPX.fermer(rec.dealIdTP1); rec.tp1_marche = Date.now(); } catch (e) { console.error('[démo] TP1 au marché', e.message); } }
  else if (pTP1) { try { await CAPX.stopAuPrix(rec.dealIdTP1, niveau, pTP1.position.profitLevel, rec.garanti); } catch (e) { } }
  const pTP2 = rec.dealIdTP2 ? toutes.find(x => x.position && x.position.dealId === rec.dealIdTP2) : null;
  if (pTP2 && tp2Pris) { try { await CAPX.fermer(rec.dealIdTP2); rec.tp2_marche = Date.now(); } catch (e) { console.error('[démo] TP2 au marché', e.message); } }
  else if (pTP2) { try { await CAPX.stopAuPrix(rec.dealIdTP2, niveau, pTP2.position.profitLevel, rec.garanti); } catch (e) { } }
  const p = toutes.find(x => x.position && x.position.dealId === rec.dealId);
  if (!p) { rec.ferme = true; fs.writeFileSync(LOG, JSON.stringify(ex, null, 1)); return null; }
  const dir = rec.sens === 'ACHAT' ? 1 : -1; let lvl = niveau;
  if (dir > 0 ? lvl <= (rec.stop_actuel ?? rec.stop) : lvl >= (rec.stop_actuel ?? rec.stop)) return null; /* ne recule jamais */
  try { await CAPX.stopAuPrix(rec.dealId, lvl, p.position.profitLevel || rec.tp, rec.garanti); }
  catch (e) { const m = /stoploss\.(max|min)value:\s*([\d.]+)/.exec(e.message); if (!m) throw e; lvl = +m[2]; if (dir > 0 ? lvl <= (rec.stop_actuel ?? rec.stop) : lvl >= (rec.stop_actuel ?? rec.stop)) return null; await CAPX.stopAuPrix(rec.dealId, lvl, p.position.profitLevel || rec.tp, rec.garanti); }
  rec.stop_actuel = lvl; rec.be = rec.be || Date.now(); if (infoBE) rec.be_couts = infoBE; fs.writeFileSync(LOG, JSON.stringify(ex, null, 1)); return { niveau: lvl, be: infoBE };
}

/* le suivi a clôturé le trade (stop suiveur, break-even, dernière cible, 72 h) : on aligne le compte démo en fermant ce qui reste ouvert.
   Indispensable quand le prix franchit une cible puis revient entre deux scans : le stop du broker n'a pas eu le temps d'être remonté. */
async function fermerPosition(cle, depuis) {
  if (!ready() || !CAPITAL) return null;
  const ex = readJ(LOG, []), rec = ex.find(e => e.cle === cle && !e.ferme && (!depuis || !e.signal_t || e.signal_t === depuis)); if (!rec) return null;
  const toutes = await CAPX.positions(); let n = 0;
  for (const id of [rec.dealIdTP1, rec.dealIdTP2, rec.dealId].filter(Boolean)) if (toutes.some(x => x.position && x.position.dealId === id)) { try { await CAPX.fermer(id); n++; } catch (e) { console.error('[démo] fermeture', id, e.message); } }
  rec.ferme = true; fs.writeFileSync(LOG, JSON.stringify(ex, null, 1)); return n;
}

module.exports = { deplacerStop, fermerPosition, CONF, ready, guards, execute, breakEven, LOG, PROFIL, CAPX };
