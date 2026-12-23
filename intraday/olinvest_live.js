#!/usr/bin/env node
/* Module intraday « Olinvest » — à part du bot principal, sur le compte démo Capital.com « Test Olinvest » uniquement.
   Règles (backtest du 14/12 sur 4 mois de M1 Alpine, validées par Pierre) :
   - or (XAUUSD), de 6 h à 18 h UTC (10 h – 22 h La Réunion), jours ouvrés ;
   - zone M15 ou M30 touchée pour la 1re fois dans l'heure, et zones de ≥ 3 unités de temps (M5, M15, M30, H1) alignées sur le plus haut / bas des 10 dernières minutes ;
   - déclencheur : bougie M1 de retournement (clôture sous le plus bas précédent pour une vente, au-dessus du plus haut pour un achat) ;
   - stop 5 $ (doit rester au-delà du plus haut / bas des 10 min + 0,3 $), risque 1 % ;
   - gestion : 20 % fermés à 1R + stop au BE (spread compris), 50 % fermés au TP2 dynamique (juste avant le 1er obstacle entre 2R et 5R, sinon 4R ; stop du reste à +2R dès 3R — 16/12), le reste jusqu'au mur suivant ou 8 h ;
   - pas d'entrée d'1 h avant à 15 min après une annonce forte en USD (30 min après la Fed), 6 trades / jour maxi, arrêt du jour à −3 %.
   Tourne en boucle (~5 h 40) puis le workflow se relance. */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const CONF_ALL = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')), C = CONF_ALL.intraday_olinvest;
process.env.CAPITAL_ACCOUNT_ID = C.capital_compte_id; /* avant tout appel : la session Capital.com bascule sur Test Olinvest */
const CAP = require('../capital_exec.js'), { zonesTF, actives } = require('./zones.js');
const ETAT_F = path.join('signals', 'intraday_etat.json'), JOURNAL_F = path.join('signals', 'intraday_trades.json');
const lire = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const ETAT = lire(ETAT_F, { ouverts: [], zones_prises: {}, derniere_entree: 0, derniere_bougie: 0 }), JOURNAL = lire(JOURNAL_F, []);
const DUREE = +(process.env.DUREE_MIN || 340) * 6e4, DEBUT = Date.now(), DIST = C.stop_dollars || 5, TOL = 0.6, epic = C.epic || 'GOLD';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmt = x => (+x).toFixed(2), heureR = t => new Date(t).toLocaleTimeString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit' });

async function tg(text) {
  console.log('[tg]', text.replace(/\n/g, ' | '));
  /* 23/12 : les alertes (⚠️ ⛔) sont aussi gardées dans l'état du module, pour pouvoir les relire sans les journaux Actions */
  if (/^[⚠⛔]/.test(text) && typeof ETAT === 'object' && ETAT) { ETAT.alertes = [...(ETAT.alertes || []), { t: Date.now(), m: text.slice(0, 300) }].slice(-30); try { sauver('alerte'); } catch (e) { } }
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (tok && chat) try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: '🧪 Intraday Olinvest (démo Test Olinvest)\n' + text }) }); } catch (e) { }
}
function sauver(msg) {
  fs.writeFileSync(ETAT_F, JSON.stringify(ETAT, null, 1)); fs.writeFileSync(JOURNAL_F, JSON.stringify(JOURNAL, null, 1));
  if (!process.env.GITHUB_ACTIONS) return;
  try { execSync(`git add ${ETAT_F} ${JOURNAL_F} && (git diff --cached --quiet || git commit -q -m "Intraday Olinvest : ${msg || 'état'}") && for i in 1 2 3; do git pull -q --rebase -X theirs && git push -q && break; git rebase --abort 2>/dev/null; sleep 4; done`, { stdio: 'ignore', shell: '/bin/bash' }); } catch (e) { console.error('[git]', e.message); }
}

/* ---------- prix Capital.com (milieu bid/ask) ---------- */
async function bougies(res, max) {
  const j = await CAP.api('GET', `/api/v1/prices/${epic}?resolution=${res}&max=${max}`);
  return (j.prices || []).map(p => { const m = k => (p[k].bid + p[k].ask) / 2; return { t: Date.parse(p.snapshotTimeUTC + (p.snapshotTimeUTC.endsWith('Z') ? '' : 'Z')), o: m('openPrice'), h: m('highPrice'), l: m('lowPrice'), c: m('closePrice'), v: p.lastTradedVolume || 0 }; }).sort((a, b) => a.t - b.t);
}
const HTF = { M5: [5, 'MINUTE_5', 2], M15: [15, 'MINUTE_15', 2], M30: [30, 'MINUTE_30', 2], H1: [60, 'HOUR', 3] }, cacheZ = {};
async function zones(now) {
  for (const [tf, [min, res, k]] of Object.entries(HTF)) {
    if (cacheZ[tf] && now - cacheZ[tf].le < Math.min(5, min) * 6e4) continue;
    const B = (await bougies(res, 1000)).filter(b => b.t + min * 6e4 <= now); /* bougies closes seulement */
    cacheZ[tf] = { le: now, Z: zonesTF(B, min, k), B }; if (!cacheZ[tf].vu) { cacheZ[tf].vu = 1; console.log(`[intraday] ${tf} : ${B.length} bougies, ${cacheZ[tf].Z.length} zones, dernière ${new Date(B[B.length - 1].t).toISOString()}`); }
  }
  return cacheZ;
}

/* ---------- annonces (calendrier publié par le tableau de bord) ---------- */
let ANN = { le: 0, L: [] };
async function annonceProche(now) {
  if (now - ANN.le > 30 * 6e4) { try { const d = await (await fetch('https://pierremariechartier974-netizen.github.io/dashboard/data.json')).json(); ANN = { le: now, L: (d.annonces || []).filter(a => a.impact === 'fort' && /USD/.test(a.devise || '')) }; } catch (e) { ANN.le = now; } }
  return ANN.L.find(a => { const t = Date.parse(a.heure_utc), fed = /FOMC|Fed|Powell|Federal Funds/i.test(a.annonce || ''); return now >= t - 60 * 6e4 && now <= t + (fed ? 30 : 15) * 6e4; });
}

/* 17/12 (Pierre) : trace des refus et des déclencheurs écartés, lue par le bilan du samedi (signaux Olinvest face au module) */
function noter(t, sens, e, raison) { const L = ETAT.diag = ETAT.diag || []; const last = L[L.length - 1]; if (last && last.t === t && last.sens === sens) return;
  L.push({ t, sens, e: +(+e).toFixed(2), raison }); const lim = Date.now() - 10 * 864e5; while (L.length && (L[0].t < lim || L.length > 3000)) L.shift(); }
/* ---------- détection ---------- */
async function detecter(now, M1) {
  const ferme = M1.filter(b => b.t + 6e4 <= now); if (ferme.length < 15) return null;
  const b = ferme[ferme.length - 1], p = ferme[ferme.length - 2];
  if (b.t <= ETAT.derniere_bougie) return null; ETAT.derniere_bougie = b.t;
  const d = new Date(b.t), h = d.getUTCHours(); if (h < C.heures_utc[0] || h > C.heures_utc[1] || d.getUTCDay() === 0 || d.getUTCDay() === 6) return null;
  const Zc = await zones(now), out = [];
  for (const dir of [-1, 1]) {
    if (dir < 0 ? !(b.c < b.o && b.c < p.l) : !(b.c > b.o && b.c > p.h)) continue;
    const W = ferme.slice(-11), ext = dir < 0 ? Math.max(...W.map(x => x.h)) : Math.min(...W.map(x => x.l)), type = dir < 0 ? 'supply' : 'demand';
    let n = 0, frais = null;
    for (const tf of Object.keys(HTF)) { const A = actives(Zc[tf].Z, b.t, type).filter(z => ext >= z.lo - TOL && ext <= z.hi + TOL); if (A.length) n++;
      const F = A.filter(z => z.touch >= b.t - 60 * 6e4); /* comme le backtest : 1er contact dans l'heure (ou en cours) */ if (F.length && (tf === 'M15' || tf === 'M30') && !frais) frais = F[0]; }
    if (!frais || n < (C.confluence_min || 3)) { noter(b.t, dir < 0 ? 'VENTE' : 'ACHAT', b.c, !n ? 'aucune zone sur le plus haut / bas des 10 min' : !frais ? `zone M15/M30 pas touchée pour la 1re fois dans l'heure (${n} unité(s) de temps)` : `confluence ${n}/${C.confluence_min || 3} unités de temps`); continue; }
    const opp = dir < 0 ? 'demand' : 'supply', murs = [];
    for (const tf of ['H1', 'M30']) for (const z of actives(Zc[tf].Z, b.t, opp)) murs.push(dir < 0 ? z.hi : z.lo);
    const H1 = Zc.H1.B, j0 = Math.floor(b.t / 864e5) * 864e5; for (let dd = 1; dd < 5; dd++) { const V = H1.filter(x => x.t >= j0 - dd * 864e5 && x.t < j0 - (dd - 1) * 864e5); if (V.length > 10) { murs.push(dir < 0 ? Math.min(...V.map(x => x.l)) : Math.max(...V.map(x => x.h))); break; } }
    out.push({ dir, e: b.c, ext, t: b.t, zone: frais, nconf: n, murs: murs.filter(x => dir < 0 ? x < b.c : x > b.c).sort((x, y) => dir < 0 ? y - x : x - y) });
  }
  return out;
}

/* ---------- exécution ---------- */
const jourUTC = t => Math.floor(t / 864e5);
async function entrer(s, now) {
  const cleZ = `${s.zone.tf}|${s.zone.lo.toFixed(2)}|${s.zone.hi.toFixed(2)}`, sens = s.dir > 0 ? 'ACHAT' : 'VENTE';
  const refus = r => { console.log(`[intraday] ${sens} ${fmt(s.e)} non pris : ${r}`); noter(s.t, sens, s.e, r); return null; };
  if (ETAT.zones_prises[cleZ]) return refus('zone déjà jouée');
  if (now - ETAT.derniere_entree < 15 * 6e4) return refus('moins de 15 min depuis la dernière entrée');
  if (Math.abs(s.ext - s.e) + 0.3 > DIST) return refus(`plus haut / bas récent à ${fmt(Math.abs(s.ext - s.e))} $ : stop de ${DIST} $ trop court`);
  if (ETAT.ouverts.length >= 2) return refus('déjà 2 trades ouverts');
  const auj = JOURNAL.filter(x => jourUTC(x.t) === jourUTC(now)), rJour = auj.reduce((a, x) => a + (x.r || 0), 0);
  if (auj.length + ETAT.ouverts.filter(x => jourUTC(x.t) === jourUTC(now)).length >= (C.max_trades_jour || 6)) return refus('nombre de trades du jour atteint');
  if (rJour * (C.risque_pct || 1) <= -(C.perte_max_jour_pct || 3)) return refus('perte maximale du jour atteinte');
  { const kz = require('../engine.js').killzones(now).avant; if (kz) return refus(`kill zone de ${kz.nom} dans ${kz.dans} min (règle du 15/12)`); }
  const ann = await annonceProche(now); if (ann) return refus(`annonce forte : ${ann.annonce} à ${heureR(Date.parse(ann.heure_utc))}`);
  if (process.env.SIMULATION) { await tg(`(simulation, aucun ordre) ${sens} OR à ${fmt(s.e)} · zone ${s.zone.tf} ${fmt(s.zone.lo)}–${fmt(s.zone.hi)} · ${s.nconf} UT`); ETAT.zones_prises[cleZ] = now; ETAT.derniere_entree = now; return null; }
  /* garde-fous : compte démo Test Olinvest uniquement */
  const acc = await CAP.compte();
  if (!CAP.estDemo() || String(acc.id) !== String(C.capital_compte_id)) { await tg(`⛔ Refus : le compte actif n'est pas Test Olinvest (${acc.id}). Aucun ordre passé.`); return null; }
  let D = DIST, mk, px, risque, T, t1, t2, t3, sl, r1, r5, mur, tp2R = C.gestion.r2, jambes = [];
  for (let essai = 0; essai < 2; essai++) { let reessai = false;
  mk = await CAP.marche(epic); px = s.dir > 0 ? mk.offer : mk.bid; risque = acc.solde * (C.risque_pct || 1) / 100;
  T = await CAP.taille(epic, risque, D + (mk.prime || 0), 1); if (!(T.taille >= T.min)) return refus(`taille trop petite (${T.taille})`);
  const pas = T.step || T.min, arr = x => +(Math.floor(x / pas + 1e-9) * pas).toFixed(6);
  t1 = arr(T.taille * C.gestion.p1); t2 = arr(T.taille * C.gestion.p2); t3 = +(T.taille - t1 - t2).toFixed(6);
  if (t1 < T.min || t3 < T.min) { t1 = 0; t2 = arr(T.taille * 0.6); t3 = +(T.taille - t2).toFixed(6); } /* trop petit pour 3 morceaux : 60 % / 40 % */
  /* 16/12 (Pierre) : TP2 dynamique entre 3R et 5R au lieu de 5R fixe — juste avant le 1er obstacle (mur H1/M30, plus haut/bas des jours
     précédents) situé entre 2R et 5R ; sans obstacle, 4R. Le reste vise l'obstacle suivant. */
  const dR = m => Math.abs(m - px) / D, obst = s.murs.filter(m => s.dir * (m - px) > 0).sort((a, b) => dR(a) - dR(b)), o1 = obst.find(m => dR(m) >= 2 && dR(m) <= 5);
  tp2R = o1 != null ? Math.max(1.9, Math.min(5, +(dR(o1) - 0.1).toFixed(2))) : (C.gestion.tp2_defaut || 4);
  sl = +(px - s.dir * D).toFixed(2), r1 = +(px + s.dir * D).toFixed(2), r5 = +(px + s.dir * tp2R * D).toFixed(2);
  mur = obst.find(m => dR(m) >= tp2R + 0.5);
  jambes = [];
  for (const [part, taille, tp, nom] of [[C.gestion.p1, t1, r1, '1R'], [C.gestion.p2, t2, r5, '5R'], [1 - C.gestion.p1 - C.gestion.p2, t3, mur ? +mur.toFixed(2) : undefined, mur ? 'mur' : 'libre']]) {
    if (!(taille > 0)) continue;
    try { const c = await CAP.ouvrir(epic, sens, taille, sl, tp); const id = c.affectedDeals && c.affectedDeals[0] ? c.affectedDeals[0].dealId : c.dealId;
      if (c.dealStatus !== 'ACCEPTED' || !id) { await tg(`⚠️ Ordre ${nom} refusé : ${c.reason || c.dealStatus}`); continue; }
      jambes.push({ nom, part, taille, tp: tp ?? null, dealId: id, niveau: +c.level || px, garanti: !!c.garanti });
    } catch (e) { const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/.exec(e.message);
      /* distance minimale du stop imposée par Capital.com (stop garanti) : on élargit juste ce qu'il faut et on recalcule la taille (même risque en $) */
      if (mm && !jambes.length && essai === 0) { const D2 = +(Math.abs(+mm[2] - px) + 0.2).toFixed(2);
        if (D2 <= 1.6 * DIST) { console.error(`[intraday] stop minimum Capital.com ${mm[2]} : stop élargi à ${D2} $`); D = D2; reessai = true; break; }
        await tg(`⚠️ Ordre refusé : Capital.com impose un stop d'au moins ${fmt(D2)} $ (plus de 1,6 × ${DIST} $). Trade abandonné.`); return null; }
      await tg(`⚠️ Ordre ${nom} en échec : ${e.message}`); }
  }
    if (!reessai) break; }
  if (!jambes.length) return null;
  const e = jambes[0].niveau, tr = { id: `${s.t}|${sens}`, t: now, sens, dir: s.dir, e, sl, r1, r5, tp2R, mur: mur ?? null, fin: now + 8 * 36e5, jambes, be: false, tp5: false, maxFav: 0, zone: s.zone, nconf: s.nconf, risque: +risque.toFixed(2), taille: T.taille, spread: mk.spread, R: D };
  ETAT.ouverts.push(tr); ETAT.zones_prises[cleZ] = now; ETAT.derniere_entree = now;
  await tg(`${s.dir < 0 ? '🔴 VENTE' : '🔵 ACHAT'} OR à ${fmt(e)} (${heureR(now)})\nZone ${s.zone.tf} ${s.zone.type === 'supply' ? 'd\'offre' : 'de demande'} ${fmt(s.zone.lo)}–${fmt(s.zone.hi)} touchée pour la 1re fois · ${s.nconf} unités de temps alignées\n⛔ Stop ${fmt(sl)} (${fmt(D)} $${D > DIST ? ', minimum Capital.com' : ''}) · risque ${fmt(risque)} $ (${C.risque_pct} %) · ${T.taille} unités\n✅ ${Math.round(C.gestion.p1 * 100)} % à 1R : ${fmt(r1)} puis stop au BE\n✅ ${Math.round(C.gestion.p2 * 100)} % au TP2 ${String(tp2R).replace('.', ',')}R : ${fmt(r5)} (${tp2R === (C.gestion.tp2_defaut || 4) ? 'pas d\'obstacle avant 5R' : 'juste avant l\'obstacle'}) · stop du reste à +2R dès 3R\n🏃 reste : ${mur ? `jusqu'au mur ${fmt(mur)} (${(Math.abs(mur - e) / D).toFixed(1)}R)` : 'sans mur au-delà → fermeture au bout de 8 h'}`);
  sauver(`entrée ${sens} ${fmt(e)}`);
  return tr;
}

const kzAvant30 = t => { const E = require('../engine.js'), a = E.killzones(t), b = E.killzones(t + 30 * 6e4); return b.londres && !a.londres ? 'Londres' : b.us && !a.us ? 'New York' : null; }; /* 16/12 : 30 min avant une kill zone */
async function gerer(now, M1) {
  if (!ETAT.ouverts.length) return;
  const P = await CAP.positions(), vivants = new Set(P.map(p => p.position && p.position.dealId)), mk = await CAP.marche(epic);
  for (const tr of [...ETAT.ouverts]) {
    const R = tr.R || DIST, prix = tr.dir > 0 ? mk.bid : mk.offer, depuis = M1.filter(b => b.t >= tr.t - 6e4);
    const fav = Math.max(tr.dir * (prix - tr.e) / R, ...depuis.map(b => tr.dir > 0 ? (b.h - tr.e) / R : (tr.e - b.l) / R));
    tr.maxFav = Math.max(tr.maxFav, fav);
    for (const j of tr.jambes) if (!j.ferme && !vivants.has(j.dealId)) { j.ferme = now; j.prix_sortie = prix; }
    const ouvertes = tr.jambes.filter(j => !j.ferme);
    const kzS = kzAvant30(now), cur = tr.dir * (prix - tr.e) / R;
    if (!tr.be && ouvertes.length && ((kzS && cur >= 0.3) || tr.maxFav >= 1 || (tr.maxFav >= 0.9 && tr.jambes.some(j => j.nom === '1R' && j.ferme)))) { /* jambe 1R fermée seulement si le prix est vraiment allé à 1R (sinon c'est le stop : bug du 15/12) */
      /* 16/12 (Pierre) : BE = entrée + frais (spread) + une petite marge de gain, 2 à 5 pips d'or (0,20 à 0,50 $) selon l'heure :
         5 aux ouvertures de Londres et New York (7 h-10 h et 13 h-16 h UTC), 3 en séance, 2 le reste du temps */
      const hU = new Date(now).getUTCHours(), marge = (hU >= 7 && hU < 10) || (hU >= 13 && hU < 16) ? 0.5 : (hU >= 10 && hU < 20) ? 0.3 : 0.2;
      const be = +(tr.e + tr.dir * (1.1 * mk.spread + marge)).toFixed(2);
      /* si Capital.com refuse un stop aussi proche du prix (distance minimale du stop garanti), on le met à la limite autorisée et on réessaie le BE à la boucle suivante */
      let place = be;
      for (const j of ouvertes) { try { await CAP.stopAuPrix(j.dealId, be, j.tp ?? undefined, j.garanti); j.stop = be; } catch (e) { const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/.exec(e.message); console.error('[BE]', e.message);
        if (mm) { const lim = +(+mm[2] + tr.dir * -0.05).toFixed(2); if (tr.dir * (lim - (j.stop ?? tr.sl)) > 0) { try { await CAP.stopAuPrix(j.dealId, lim, j.tp ?? undefined, j.garanti); j.stop = lim; place = lim; } catch (e2) { console.error('[BE limite]', e2.message); } } } } }
      if (ouvertes.every(j => j.stop === be)) { tr.be = be; await tg(`${tr.maxFav >= 1 ? `✅ OR ${tr.sens} ${fmt(tr.e)} : 1R atteint, ${Math.round(C.gestion.p1 * 100)} % encaissés,` : `⏰ OR ${tr.sens} ${fmt(tr.e)} en gain, kill zone de ${kzS} dans moins de 30 min :`} stop au BE ${fmt(be)} (entrée + frais + ${Math.round(marge * 10)} pips de marge)`); sauver('BE'); }
      else if (!tr.be_partiel) { tr.be_partiel = true; await tg(`✅ OR ${tr.sens} ${fmt(tr.e)} : 1R atteint, ${Math.round(C.gestion.p1 * 100)} % encaissés. Capital.com refuse un stop si proche : stop avancé à ${fmt(place)}, BE à ${fmt(be)} dès que le prix s'éloigne`); sauver('BE partiel'); }
    }
    /* à partir de 3R (ou au TP2), le reste est protégé : stop à +2R (16/12, pour ne plus rendre un beau gain jusqu'au BE) */
    const T2 = tr.tp2R || C.gestion.r2;
    if (!tr.lock2 && ouvertes.length && tr.maxFav >= Math.min(3, T2)) { const lv = +(tr.e + tr.dir * Math.min(2, T2 - 1) * R).toFixed(2);
      for (const j of ouvertes) { try { await CAP.stopAuPrix(j.dealId, lv, j.tp ?? undefined, j.garanti); } catch (e) { console.error('[+2R]', e.message); } }
      tr.lock2 = lv; await tg(`🔒 OR ${tr.sens} ${fmt(tr.e)} : ${Math.min(3, T2).toFixed(1).replace('.', ',')}R atteint, stop du reste remonté à +${String(Math.min(2, +(T2 - 1).toFixed(1))).replace('.', ',')}R (${fmt(lv)})`); sauver('+2R'); }
    if (!tr.tp5 && tr.maxFav >= T2) { tr.tp5 = true; await tg(`🔥 OR ${tr.sens} ${fmt(tr.e)} : TP2 ${String(T2).replace('.', ',')}R atteint, ${Math.round(C.gestion.p2 * 100)} % encaissés${tr.mur ? `, le reste vise le mur ${fmt(tr.mur)}` : ', le reste court (8 h maxi)'}`); sauver('5R'); }
    /* 22/12 : un seul message ; si Capital refuse la fermeture (marché fermé, pause quotidienne), on réessaie en silence à chaque tour */
    if (now >= tr.fin && ouvertes.length) { let ok = 0, err = '';
      for (const j of ouvertes) { try { await CAP.fermer(j.dealId); j.ferme = now; j.prix_sortie = prix; ok++; } catch (e) { err = (e.message || '').slice(0, 80); } }
      if (!tr.fin_annonce) { tr.fin_annonce = now; await tg(ok === ouvertes.length ? `⏱️ OR ${tr.sens} ${fmt(tr.e)} : 8 h écoulées, le reste est fermé à ${fmt(prix)}` : `⏱️ OR ${tr.sens} ${fmt(tr.e)} : 8 h écoulées, fermeture refusée par Capital.com pour l'instant (${err}) ; nouvel essai automatique à chaque minute, sans autre message`); sauver('8 h'); } }
    if (tr.jambes.every(j => j.ferme)) {
      /* résultat en R (estimation à partir des niveaux) */
      let r = 0; for (const j of tr.jambes) { let rj;
        if (j.nom === '1R') rj = tr.maxFav >= 1 ? 1 : -1;
        else if (j.nom === '5R') rj = tr.maxFav >= (tr.tp2R || C.gestion.r2) ? (tr.tp2R || C.gestion.r2) : tr.lock2 ? Math.min(2, (tr.tp2R || 5) - 1) : tr.be ? 0 : -1;
        else rj = tr.mur && tr.maxFav >= Math.abs(tr.mur - tr.e) / R ? Math.abs(tr.mur - tr.e) / R : j.ferme >= tr.fin ? tr.dir * (j.prix_sortie - tr.e) / R : tr.lock2 ? Math.min(2, (tr.tp2R || 5) - 1) : tr.be ? 0 : -1;
        r += j.part * rj; }
      const fin = { ...tr, clos: now, r: +r.toFixed(2) }; JOURNAL.push(fin); ETAT.ouverts = ETAT.ouverts.filter(x => x !== tr);
      const CORR = lire(path.join('signals', 'intraday_corrections.json'), {}), tot = JOURNAL.reduce((a, x) => a + (CORR[x.id] ? CORR[x.id].r : x.r), 0); let solde = ''; try { solde = ` · solde du compte ${fmt((await CAP.compte()).solde)} $`; } catch (e) { }
      await tg(`🏁 OR ${tr.sens} ${fmt(tr.e)} clôturé : ${r >= 0 ? '+' : ''}${r.toFixed(2)}R (estimation ; plus haut atteint ${tr.maxFav.toFixed(1)}R)\nModule : ${JOURNAL.length} trade(s), total ${tot >= 0 ? '+' : ''}${tot.toFixed(1)}R${solde}`);
      sauver(`clôture ${r.toFixed(2)}R`);
    }
  }
}

(async () => {
  if (!C || !C.actif) { console.log('module intraday désactivé'); return; }
  if (!CAP.ready()) { console.log('secrets Capital.com manquants'); return; }
  const acc = await CAP.compte(); console.log(`[intraday] compte ${acc.id} · solde ${acc.solde} ${acc.devise} · démo ${CAP.estDemo()}`);
  if (String(acc.id) !== String(C.capital_compte_id) || !CAP.estDemo()) { await tg(`⛔ Démarrage refusé : compte actif ${acc.id}, attendu Test Olinvest ${C.capital_compte_id}.`); return; }
  if (!ETAT.annonce_demarrage) { ETAT.annonce_demarrage = Date.now(); await tg(`Module démarré sur Test Olinvest (solde ${fmt(acc.solde)} $).\nOr, 10 h – 22 h La Réunion · stop ${DIST} $ · risque ${C.risque_pct} % · 20 % à 1R + BE, 50 % à 5R, reste jusqu'au mur ou 8 h.`); sauver('démarrage'); }
  while (Date.now() - DEBUT < DUREE) {
    const now = Date.now();
    try {
      const d = new Date(now), h = d.getUTCHours(), ouvre = d.getUTCDay() >= 1 && d.getUTCDay() <= 5 && h >= C.heures_utc[0] - 1 && h <= C.heures_utc[1] + 1;
      if (ouvre || ETAT.ouverts.length) {
        const M1 = await bougies('MINUTE', 120);
        await gerer(now, M1);
        if (ouvre) { const S = await detecter(now, M1); for (const s of S || []) await entrer(s, now); }
      }
    } catch (e) { console.error('[intraday]', e.message); }
    await sleep(ETAT.ouverts.length ? 15000 : 20000);
  }
  sauver('fin de boucle');
})();
