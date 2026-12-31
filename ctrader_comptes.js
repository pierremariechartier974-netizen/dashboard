/* Exécution et gestion sur les comptes cTrader des prop firms (PTB, Alpine…), en plus de la démo Capital.com.
   Configuration : execution.json → "comptes_ctrader". Journal : signals/executions_ct.json. État (soldes) : signals/comptes_etat.json.
   Chaque compte a ses propres garde-fous : risque par trade, perte du jour, perte maximale (fixe ou qui suit le plus haut solde),
   clôture du soir (PTB), fermeture avant les annonces fortes (Alpine Standard), pas de trade en sens inverse si interdit. */
const fs = require('fs'), path = require('path'), CT = require('./ctrader.js');
const CONF = JSON.parse(fs.readFileSync(path.join(__dirname, 'execution.json'), 'utf8'));
const LOG = path.join('signals', 'executions_ct.json'), ETATF = path.join('signals', 'comptes_etat.json');
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const wr = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 1));
const COMPTES = (CONF.comptes_ctrader || []).filter(a => a.actif !== false && a.compte);
/* 21/12 : un processus lancé avant un changement de configuration (veille sur toute la session, scan en boucle) gardait l'ancienne
   liste de comptes (trade DAX manqué sur Upcomers OR DAX). Avant chaque exécution / gestion : relecture d'execution.json sur origin/main (cache 60 s). */
let FRAIS_T = 0;
function rafraichirComptes() {
  if (process.env.VERIF || Date.now() - FRAIS_T < 6e4) return; FRAIS_T = Date.now();
  try { const { execSync } = require('child_process'); execSync('git fetch -q origin main', { stdio: 'ignore', timeout: 20000 });
    const N = JSON.parse(execSync('git show origin/main:execution.json', { encoding: 'utf8', timeout: 10000 }));
    const L = (N.comptes_ctrader || []).filter(a => a.actif !== false && a.compte); if (!L.length) return;
    const avant = COMPTES.map(a => a.compte).join(','); COMPTES.splice(0, COMPTES.length, ...L); CONF.symboles = N.symboles || CONF.symboles; CONF.jours_sans_trade_reel = N.jours_sans_trade_reel || []; CONF.jours_sans_trade_exceptions = N.jours_sans_trade_exceptions || []; CONF.blocages_reels = N.blocages_reels || [];
    if (avant !== L.map(a => a.compte).join(',')) console.error('[cTrader] comptes mis à jour depuis origin/main :', L.map(a => a.nom).join(', '));
  } catch (e) { /* hors dépôt git ou réseau : on garde la configuration chargée */ }
}
const pret = () => COMPTES.length && process.env.CTRADER_CLIENT_ID && process.env.CTRADER_CLIENT_SECRET && process.env.CTRADER_ACCESS_TOKEN;
const jour = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Indian/Reunion' }).format(t);
const heureNY = t => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(t).split(':'); return +p[0] * 60 + +p[1]; };
const noms = (A, sym) => (A.symboles && A.symboles[sym]) || CONF.symboles[sym] || [sym];
const SIDE = { 1: 'ACHAT', 2: 'VENTE', BUY: 'ACHAT', SELL: 'VENTE' };

/* soirée PTB : pas de nouveau trade après 16 h 30 (New York), tout est fermé à partir de 16 h 45, reprise à 18 h */
function soir(A, t) { if (!A.cloture_soir) return null; const m = heureNY(t); return m >= 16 * 60 + 30 && m < 18 * 60 ? (m >= 16 * 60 + 45 ? 'fermer' : 'bloquer') : null; }

/* solde du jour (début de journée, heure de La Réunion) et plus haut solde, pour les limites de perte */
function suivreSolde(A, solde, t) {
  const E = rd(ETATF, {}), k = String(A.compte), e = E[k] = E[k] || {};
  if (e.jour !== jour(t)) { e.jour = jour(t); e.debut = solde; }
  e.max = Math.max(e.max || A.depart || solde, solde); e.solde = solde; e.le = t; wr(ETATF, E); return e;
}

/* risque encore ouvert sur le compte : trades du bot toujours ouverts et pas encore sécurisés (stop pas encore au break-even) */
function risqueOuvert(A, pos) {
  const ouverts = new Set(pos.map(p => p.tradeData.label));
  return rd(LOG, []).filter(r => String(r.compte) === String(A.compte) && !r.ferme && r.stop_actuel == null && ouverts.has(r.label)).reduce((s, r) => s + (r.risque_usd || 0), 0);
}

function garde(A, sig, plan, now, solde, e, pos) {
  if (A.pause_jusqu_au && now < Date.parse(A.pause_jusqu_au)) return `compte en pause (cool-down) jusqu'au ${new Date(Date.parse(A.pause_jusqu_au)).toLocaleString('fr-FR', { timeZone: 'Indian/Reunion', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`;
  if (!(A.actifs || CONF.actifs_autorises).includes(sig.symbole)) return `${sig.symbole} non autorisé sur ce compte`;
  { /* 26/12 (Pierre) : pas de nouveau trade sur les comptes réels les 24 et 31 décembre (liquidité faible, Francfort fermée) ; date de La Réunion */
    const jj = new Date(now + 4 * 36e5).toISOString().slice(0, 10), j = jj.slice(5); if ((CONF.jours_sans_trade_reel || []).includes(j) && !(CONF.jours_sans_trade_exceptions || []).includes(jj)) /* 31/12/2026 : exception datée, levée par Pierre */ return `pas de nouveau trade le ${j.slice(3)}/${j.slice(0, 2)} sur les comptes réels (veille de fête, liquidité faible)`; }
  { /* 31/12 (Pierre) : périodes datées sans nouveau trade sur les comptes réels, sauf actifs exclus (ex. BTC) */
    const B = (CONF.blocages_reels || []).find(b => now >= Date.parse(b.de) && now < Date.parse(b.a) && !(b.sauf || []).includes(sig.symbole));
    if (B) return `pas de nouveau trade sur les comptes réels jusqu'au ${new Date(Date.parse(B.a)).toLocaleString('fr-FR', { timeZone: 'Indian/Reunion', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} (${B.raison || 'décision de Pierre'})`; }
  if ((sig.exclure_comptes || []).includes(+A.compte)) return 'trade d\'origine déjà pris sur ce compte (pas de reprise en double)';
  if (sig.limite && !(A.limite || []).includes(sig.symbole)) return `ordre limite ${sig.symbole} non prévu sur ce compte`; /* 21/12 : ordres limites par compte (Alpine : or ; Upcomers : leurs actifs) */
  const s = soir(A, now); if (s) return 'fin de journée PTB (positions fermées le soir) : pas de nouveau trade avant 18 h New York';
  const ann = (sig.annonces || []).find(a => now >= a - (A.annonce_avant_min || 60) * 6e4 && now <= a + (A.annonce_apres_min || 30) * 6e4); if (ann) return 'annonce forte proche';
  if (A.inverse_autorise === false && pos.some(p => p.tradeData.label && p.tradeData.label.startsWith('SDO') && SIDE[p.tradeData.tradeSide] !== sig.sens && p._sym === sig.symbole)) return 'position en sens inverse déjà ouverte (interdit sur ce compte)';
  return null;
}

/* volume cTrader (centièmes d'unité) pour risquer `risque` dollars sur `dist` de prix */
const volume = (sym, risque, dist, conv) => { const step = +sym.stepVolume || 100, v = Math.floor(risque / (dist * conv) * 100 / step) * step; return v; };
const rel = (sym, d) => { const dg = sym.digits != null ? +sym.digits : 5; return Math.round(d * Math.pow(10, dg)) * Math.pow(10, 5 - dg) / 100000; };

async function executerCompte(A, sig, plan, now) {
  const c = await CT.session(A.compte, false);
  try {
    const sym = await CT.findSymbol(c, A.compte, noms(A, sig.symbole)); if (!sym) return { ok: false, msg: `symbole ${sig.symbole} introuvable` };
    const tr = await CT.trader(c, A.compte), solde = tr.balance, e = suivreSolde(A, solde, now);
    const pos = await CT.positions(c, A.compte); for (const p of pos) if (+p.tradeData.symbolId === +sym.symbolId) p._sym = sig.symbole;
    const why = garde(A, sig, plan, now, solde, e, pos); if (why) return { ok: false, msg: why };
    /* position du bot en sens inverse déjà ouverte sur ce compte : gestion contre-tendance obligatoire, même si le signal ne l'a pas prévue
       (risque 0,5 % au plus, 50 % fermés à 1R + break-even, reste à la 1re cible) */
    const inverse = pos.some(p => p.tradeData.label && p.tradeData.label.startsWith('SDO') && p._sym === sig.symbole && SIDE[p.tradeData.tradeSide] !== sig.sens);
    if (inverse && !sig.contre_trade) sig = { ...sig, contre_trade: 'position inverse sur ' + A.nom, risque_facteur: Math.min(sig.risque_facteur || 1, 0.5), tp1_r: 1, tp1_part: 0.5, tp2_r: undefined, tp2_part: undefined, cibles: sig.tp2_part ? [{ p: plan.e + (sig.sens === 'ACHAT' ? 1 : -1) * 2 * Math.abs(plan.e - plan.sl), n: '2R', rr: 2 }] : (sig.cibles || []).slice(0, 1) };
    /* gestion propre au compte (15/12, Alpine) : 20 % à 1R + break-even, 50 % à 3R puis stop à +2R, le reste suit les cibles ;
       pas pour la contre-tendance ni la volatilité implicite haute, qui gardent leur gestion */
    if (A.gestion === 'olv3' && !sig.contre_trade && !sig.iv_haute) sig = { ...sig, tp1_r: 1, tp1_part: 0.2, tp2_r: 3, tp2_part: 0.5, gestion_compte: 'olv3' };
    /* 19/12 (Pierre, après le backtest 2 ans Alpine : +55R contre +35R en olv3) : « 1R25 » = 25 % fermés à 1R + break-even, le reste suit les cibles, plus de 50 % à 3R */
    if (A.gestion === '1R25' && !sig.contre_trade && !sig.iv_haute) sig = { ...sig, tp1_r: 1, tp1_part: 0.25, tp2_r: undefined, tp2_part: undefined, gestion_compte: '1R25' };
    const conv = /EUR$/.test(sym.symbolName) || sig.symbole === 'GER40' ? (sig.eurusd || 1.08) : 1;
    let dist = Math.abs(plan.e - plan.sl);
    /* 21/12 (Pierre, Upcomers EUR BTC : 1 BTC minimum) : stop plafonné ; trade refusé si le stop naturel est trop large
       (backtest 2 ans : plafond 500 $ et stop naturel ≤ 900 $ → +0,13 à +1,11R/trade, creux −4,6 à −6,6R ; « qualité au lieu de quantité ») */
    const SP = (A.stop_plafond || {})[sig.symbole];
    if (SP && dist > SP.naturel_max) return { ok: false, msg: `stop naturel ${dist.toFixed(0)} trop large (max ${SP.naturel_max} sur ce compte)` };
    if (SP && dist > SP.max) dist = SP.max;
    /* 23/12 (Pierre) : risque propre aux ordres limites sur certains comptes / actifs (ex. DAX sur OR DAX à 0,5 % pour permettre la prise partielle) */
    const LR = sig.limite && A.limite_risque_pct ? A.limite_risque_pct[sig.symbole] : null;
    let risquePct = Math.min(LR != null ? LR : A.risque_pct * (sig.risque_facteur || 1), A.max_risque_trade_pct || 99), risque = solde * risquePct / 100;
    /* limites de perte : perte du jour + risque déjà ouvert + ce trade ; perte maximale (fixe ou suiveuse) */
    const ouvert = risqueOuvert(A, pos);
    const perteJour = (e.debut - solde) + ouvert + risque, limJour = (e.debut || solde) * A.perte_max_jour_pct / 100;
    if (perteJour > limJour) return { ok: false, msg: `limite du jour du compte (${A.perte_max_jour_pct} %) : ${(e.debut - solde).toFixed(0)} $ perdus, ${ouvert.toFixed(0)} $ en risque` };
    const plancher = A.perte_max_type === 'suiveuse' ? e.max * (1 - A.perte_max_pct / 100) : A.depart * (1 - A.perte_max_pct / 100);
    /* coussin anti-plancher (15/12) : le risque d'un trade ne dépasse jamais 1/N de la marge restante au-dessus du plancher
       (trades ouverts déduits) ; après des pertes, la taille baisse d'elle-même et N pertes de suite ne suffisent pas à toucher le plancher */
    if (A.tampon_pertes) { const marge = solde - ouvert - plancher, maxi = marge / A.tampon_pertes;
      if (risque > maxi) { risque = Math.max(0, maxi); risquePct = risque / solde * 100; } }
    if (solde - ouvert - risque < plancher + (A.marge_securite || 0)) return { ok: false, msg: `trop près de la perte maximale du compte (plancher ${plancher.toFixed(0)} $)` };
    const V = Math.min(volume(sym, risque, dist, conv), +sym.maxVolume || Infinity), min = +sym.minVolume || +sym.stepVolume || 100; /* volume maxi du courtier (DAX Alpine : 0,2 lot) : on plafonne, le risque est alors plus petit */
    if (V < min) return { ok: false, msg: `risque de ${risque.toFixed(0)} $ trop faible pour le volume minimum` };
    /* deux positions comme sur la démo : part TP1 (au niveau du signal) + reste jusqu'à la dernière cible */
    const dir = sig.sens === 'ACHAT' ? 1 : -1, part = sig.tp1_part && sig.tp1_r ? sig.tp1_part : 0, step = +sym.stepVolume || 100;
    const v1 = part ? Math.floor(V * part / step) * step : 0, avec1 = v1 >= min && V - v1 >= min;
    const part2 = sig.tp2_part && sig.tp2_r ? sig.tp2_part : 0, v2 = part2 ? Math.floor(V * part2 / step) * step : 0, avec2 = avec1 && v2 >= min && V - v1 - v2 >= min; /* gestion Olinvest : TP2 à 5R */
    const fin = sig.cibles && sig.cibles.length ? sig.cibles[sig.cibles.length - 1].p : plan.e + dir * 2 * dist;
    const label = 'SDO-' + sig.t, legs = [], sl = rel(sym, dist);
    const vReste = V - (avec1 ? v1 : 0) - (avec2 ? v2 : 0);
    if (process.env.CT_SIMULATION) return { ok: true, msg: `SIMULATION (aucun ordre) : ${sym.symbolName} ${(V / (+sym.lotSize || 100)).toFixed(2)} lot(s), risque ${risque.toFixed(0)} $ (${risquePct.toFixed(2)} %), stop ${dist}` };
    const r = await CT.marketOrder(c, A.compte, sym.symbolId, sig.sens, vReste, sl, rel(sym, Math.abs(fin - plan.e)), label);
    legs.push({ positionId: (r.position || {}).positionId, volume: vReste, role: 'reste', prix: (r.position || {}).price });
    if (avec2) { try { const r2 = await CT.marketOrder(c, A.compte, sym.symbolId, sig.sens, v2, sl, rel(sym, sig.tp2_r * dist), label);
      legs.push({ positionId: (r2.position || {}).positionId, volume: v2, role: 'tp2', prix: (r2.position || {}).price }); } catch (err) { } }
    if (avec1) { try { const r1 = await CT.marketOrder(c, A.compte, sym.symbolId, sig.sens, v1, sl, rel(sym, sig.tp1_r * dist), label);
      legs.push({ positionId: (r1.position || {}).positionId, volume: v1, role: 'tp1', prix: (r1.position || {}).price }); } catch (err) { } }
    const rec = { compte: A.compte, nom: A.nom, gestion_compte: sig.gestion_compte || undefined, contre: sig.contre_trade || undefined, cle: sig.cle, signal_t: sig.t, t: now, symbole: sig.symbole, sens: sig.sens, symbole_ct: sym.symbolName, symbolId: sym.symbolId, entree: plan.e, stop: plan.sl, label, legs, risque_usd: +risque.toFixed(2), risque_pct: +risquePct.toFixed(2), solde };
    const L = rd(LOG, []); L.push(rec); wr(LOG, L.slice(-400));
    return { ok: true, rec, msg: `${sig.contre_trade ? '⚠️ contre-tendance · ' : ''}${sym.symbolName} ${sig.sens} ${(V / 100).toLocaleString('fr-FR')} unités${avec1 ? ` (dont ${(v1 / 100).toLocaleString('fr-FR')} avec TP1${avec2 ? ` et ${(v2 / 100).toLocaleString('fr-FR')} avec TP2 à ${sig.tp2_r}R` : ''})` : ''}, risque ${risque.toFixed(0)} $ (${String(+risquePct.toFixed(2)).replace('.', ',')} %)` };
  } finally { c.close(); }
}

/* exécution sur tous les comptes cTrader configurés ; renvoie une ligne de compte rendu par compte */
async function executer(sig, plan, now = Date.now()) {
  rafraichirComptes(); if (!pret()) return [];
  const out = [];
  for (const A of COMPTES) { try { const r = await executerCompte(A, sig, plan, now); out.push(`${r.ok ? '✅' : '⏸️'} ${A.nom} : ${r.msg}`); } catch (e) { out.push(`⚠️ ${A.nom} : ${e.message}`); } }
  return out;
}

/* gestion : stop déplacé (jamais en arrière) ; si le suivi a compté le TP1 et que la position TP1 est encore ouverte, encaissée au marché */
const DIGITS = {};
async function deplacer(cle, signalT, niveau, tp1Pris, tp2Pris) {
  rafraichirComptes();
  if (!pret()) return [];
  const L = rd(LOG, []), out = [];
  for (const rec of L.filter(r => r.cle === cle && (!signalT || r.signal_t === signalT) && !r.ferme)) {
    const A = COMPTES.find(a => String(a.compte) === String(rec.compte)); if (!A) continue;
    const c = await CT.session(rec.compte, false);
    try {
      const pos = (await CT.positions(c, rec.compte)).filter(p => p.tradeData.label === rec.label), dir = rec.sens === 'ACHAT' ? 1 : -1;
      if (!pos.length) { rec.ferme = true; continue; }
      for (const p of pos) {
        const leg = rec.legs.find(l => String(l.positionId) === String(p.positionId));
        if (leg && leg.role === 'tp1' && tp1Pris) { await CT.closePosition(c, rec.compte, p.positionId, p.tradeData.volume); out.push(`${A.nom} : TP1 encaissé au marché`); continue; }
        if (leg && leg.role === 'tp2' && tp2Pris) { await CT.closePosition(c, rec.compte, p.positionId, p.tradeData.volume); out.push(`${A.nom} : TP2 encaissé au marché`); continue; }
        /* 22/12 : le BE se cale sur le prix d'exécution RÉEL de chaque position (+ petite marge pour les frais), pas sur l'entrée du signal :
           avant, le stop « BE » à 3 612,4 laissait −0,2 $ sur OR DAX et −5 $ sur les reprises exécutées à 3 607 / 3 606 */
        const Rr = Math.abs(rec.entree - rec.stop) || 0, estBE = Rr > 0 && Math.abs(niveau - rec.entree) < 0.05 * Rr;
        let dg = DIGITS[rec.compte + '|' + rec.symbole]; if (dg == null) { try { const sy = await CT.findSymbol(c, rec.compte, [rec.symbole_ct || rec.symbole]); dg = DIGITS[rec.compte + '|' + rec.symbole] = sy && sy.digits != null ? sy.digits : 2; } catch (e) { dg = 2; } }
        /* arrondi au nombre de décimales du symbole (sinon TRADING_BAD_STOPS), toujours du côté protecteur */
        const arr = x => { const f = Math.pow(10, dg); return dir < 0 ? Math.floor(x * f) / f : Math.ceil(x * f) / f; };
        const lvl = estBE && p.price ? arr(p.price + dir * Math.max(0.02 * Rr, 0)) : +(+niveau).toFixed(dg);
        if (p.stopLoss != null && (dir > 0 ? lvl <= p.stopLoss : lvl >= p.stopLoss)) continue;
        try { await CT.amendSL(c, rec.compte, p.positionId, lvl, p.takeProfit); out.push(`${A.nom} : stop ${estBE ? 'au BE réel' : 'à'} ${lvl}`); } catch (e) { console.error('[cTrader] stop', A.nom, e.message); const kr = String(p.positionId) + '|' + lvl; if (rec.refus !== kr) { rec.refus = kr; out.push(`⚠️ ${A.nom} : stop ${lvl} refusé pour l'instant (${(e.message || '').slice(0, 60)}), nouvel essai toutes les 5 min`); } }
      }
      rec.stop_actuel = niveau;
    } finally { c.close(); }
  }
  wr(LOG, L); return out;
}

/* fermeture de ce qui reste ouvert pour un signal (le suivi l'a clôturé) */
async function fermer(cle, signalT) {
  rafraichirComptes();
  if (!pret()) return [];
  const L = rd(LOG, []), out = [];
  for (const rec of L.filter(r => r.cle === cle && (!signalT || r.signal_t === signalT) && !r.ferme)) {
    const c = await CT.session(rec.compte, false);
    try { const pos = (await CT.positions(c, rec.compte)).filter(p => p.tradeData.label === rec.label);
      for (const p of pos) await CT.closePosition(c, rec.compte, p.positionId, p.tradeData.volume);
      rec.ferme = true; if (pos.length) out.push(`${rec.nom} : ${pos.length} position(s) fermée(s)`);
    } catch (e) { console.error('[cTrader] fermeture', e.message); } finally { c.close(); }
  }
  wr(LOG, L); return out;
}

/* contrôles à chaque scan : clôture du soir (PTB), fermeture 10 min avant une annonce forte (Alpine Standard), soldes à jour */
async function controles(annonces, CURS, now = Date.now()) {
  rafraichirComptes();
  if (!pret()) return [];
  const out = [], L = rd(LOG, []);
  for (const A of COMPTES) {
    const s = soir(A, now), proche = (annonces || []).filter(a => A.fermer_avant_annonce_min && a.t > now && a.t - now <= A.fermer_avant_annonce_min * 6e4);
    let c; try {
      c = await CT.session(A.compte, false); const tr = await CT.trader(c, A.compte); suivreSolde(A, tr.balance, now);
      /* gestion « olv3 » du compte : la position TP1 (1R) fermée par son TP → stop au break-even ; la position TP2 (3R) fermée → stop à +2R */
      const mesRecs = L.filter(r => String(r.compte) === String(A.compte) && !r.ferme && ['olv3', '1R25'].includes(r.gestion_compte));
      if (mesRecs.length) { const P = await CT.positions(c, A.compte);
        for (const rec of mesRecs) { const vivantes = P.filter(p => p.tradeData.label === rec.label); if (!vivantes.length) { rec.ferme = true; continue; }
          const ids = new Set(vivantes.map(p => String(p.positionId))), dir = rec.sens === 'ACHAT' ? 1 : -1, R = Math.abs(rec.entree - rec.stop);
          const parti = role => rec.legs.some(l => l.role === role && l.positionId && !ids.has(String(l.positionId)));
          /* 16/12 : quand le volume est trop petit pour découper les positions (or avec un stop large : 0,02-0,03 lot), la gestion se fait au prix :
             +1R → on ferme 20 % si le volume le permet et stop au break-even ; +3R → on ferme 50 % si possible et stop à +2R */
          const aTP1 = rec.legs.some(l => l.role === 'tp1' && l.positionId), aTP2 = rec.legs.some(l => l.role === 'tp2' && l.positionId);
          if (!aTP1 || (!aTP2 && rec.gestion_compte === 'olv3')) { try { const B = await CT.trendbars(c, A.compte, rec.symbolId, 1, Math.max(rec.t, Date.now() - 3 * 864e5), Date.now());
              for (const b of B) rec.max_fav = Math.max(rec.max_fav || 0, dir * ((dir > 0 ? b.h : b.l) - rec.entree) / R); } catch (e) { console.error('[cTrader] prix olv3', e.message); } }
          const fav = rec.max_fav || 0, v0 = rec.legs.reduce((a, l) => a + (l.volume || 0), 0);
          const partiel = async (part, cle) => { if (rec[cle]) return; rec[cle] = true; try { const sy = await CT.findSymbol(c, A.compte, [rec.symbole_ct]), min = +sy.minVolume || 100, step = +sy.stepVolume || 100;
              const p = vivantes.slice().sort((a, b) => +b.tradeData.volume - +a.tradeData.volume)[0], v = Math.floor(v0 * part / step) * step;
              if (p && v >= min && +p.tradeData.volume - v >= min) { await CT.closePosition(c, A.compte, p.positionId, v); out.push(`${A.nom} : ${rec.symbole} ${Math.round(part * 100)} % fermés (${(v / 100).toLocaleString('fr-FR')} unités)`); } } catch (e) { console.error('[cTrader] fermeture partielle', e.message); } };
          const g25 = rec.gestion_compte === '1R25';
          if (!aTP1 && fav >= 1) await partiel(g25 ? 0.25 : 0.2, 'olv_p1');
          if (!g25 && !aTP2 && fav >= 3) await partiel(0.5, 'olv_p2');
          const e1 = parti('tp1') || (!aTP1 && fav >= 1), e2 = !g25 && (parti('tp2') || (!aTP2 && fav >= 3));
          const niveau = e2 ? rec.entree + dir * 2 * R : e1 ? rec.entree : null;
          if (niveau == null || (rec.stop_compte != null && dir * (niveau - rec.stop_compte) <= 0)) continue;
          for (const p of vivantes) if (p.stopLoss == null || dir * (niveau - p.stopLoss) > 0) { try { await CT.amendSL(c, A.compte, p.positionId, +niveau.toFixed(5), p.takeProfit); } catch (e) { console.error('[cTrader] gestion olv3', e.message); } }
          rec.stop_compte = niveau; rec.stop_actuel = rec.stop_actuel ?? niveau;
          out.push(`${A.nom} : ${rec.symbole} ${e2 ? '3R atteint, stop à +2R' : '1R atteint, stop au break-even'} (${+niveau.toFixed(5)})`); } }
      if (s !== 'fermer' && !proche.length) continue;
      /* le soir : tout ; avant une annonce : seulement les actifs concernés par la devise de l'annonce */
      const recs = L.filter(r => String(r.compte) === String(A.compte) && !r.ferme), visé = r => s === 'fermer' || proche.some(a => ((CURS || {})[r.symbole] || []).includes(a.cur));
      const labels = new Set(recs.filter(visé).map(r => r.label)), avantNews = proche[0] && proche[0].t;
      const pos = (await CT.positions(c, A.compte)).filter(p => labels.has(p.tradeData.label));
      for (const p of pos) await CT.closePosition(c, A.compte, p.positionId, p.tradeData.volume);
      for (const rec of recs.filter(visé)) rec.ferme = true;
      if (pos.length) out.push(`${A.nom} : ${pos.length} position(s) fermée(s) — ${s === 'fermer' ? 'clôture du soir (PTB)' : `annonce forte à ${new Date(avantNews).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' })} (règle des 5 min d'Alpine)`}`);
    } catch (e) { console.error('[cTrader] contrôles', A.nom, e.message); } finally { if (c) c.close(); }
  }
  wr(LOG, L); return out;
}

/* positions ouvertes à la main (sans étiquette SDO) sur chaque compte, pour la surveillance */
async function positionsManuelles() {
  if (!pret()) return [];
  const out = [];
  for (const A of COMPTES) {
    let c; try {
      c = await CT.session(A.compte, false);
      const tr = await CT.trader(c, A.compte), pos = (await CT.positions(c, A.compte)).filter(p => !(p.tradeData.label || '').startsWith('SDO'));
      if (!pos.length) continue;
      const L = (await c.send(CT.PT.SYMBOLS, { ctidTraderAccountId: +A.compte })).symbol || [], up = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const nomDe = id => (L.find(s => +s.symbolId === +id) || {}).symbolName;
      const symDe = n => Object.keys(CONF.symboles).find(k => noms(A, k).some(x => up(x) === up(n))) || null;
      const ids = [...new Set(pos.map(p => +p.tradeData.symbolId))], det = ((await c.send(CT.PT.SYMBOL_BY_ID, { ctidTraderAccountId: +A.compte, symbolId: ids })).symbol || []);
      for (const p of pos) { const n = nomDe(p.tradeData.symbolId), dg = (det.find(s => +s.symbolId === +p.tradeData.symbolId) || {}).digits;
        out.push({ compte: A.compte, nom: A.nom, solde: tr.balance, positionId: p.positionId, symbole_ct: n, sym: symDe(n), sens: p.tradeData.tradeSide === 1 ? 'ACHAT' : 'VENTE',
          volume: p.tradeData.volume, unites: p.tradeData.volume / 100, entree: p.price, stop: p.stopLoss ?? null, tp: p.takeProfit ?? null, ouverte_t: +p.tradeData.openTimestamp || null, digits: dg != null ? +dg : 2 }); }
    } catch (e) { console.error('[cTrader] positions manuelles', A.nom, e.message); } finally { if (c) c.close(); }
  }
  return out;
}

/* stop de secours sur une position manuelle (le take profit éventuel est conservé) */
async function placerStop(compte, positionId, niveau, tp) {
  const c = await CT.session(compte, false);
  try { await CT.amendSL(c, compte, positionId, niveau, tp); return true; } finally { c.close(); }
}

module.exports = { pret, executer, deplacer, fermer, controles, COMPTES, soir, positionsManuelles, placerStop };
