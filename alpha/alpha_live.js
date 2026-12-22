#!/usr/bin/env node
/* Module « Alpha Markets inversé » — demande de Pierre du 16/12, démo Capital.com « Test alpha market » UNIQUEMENT.
   Étude 2025-2026 (700 signaux rejoués sur M1 Alpine) : suivre leurs signaux −0,09R/trade ; l'inverse +0,06 à +0,08R ;
   l'inverse quand LEUR entrée tombe dans une zone SDO contraire (ils achètent dans une offre / vendent dans une demande) : +0,16R/trade (263 signaux).
   Règle : à chaque nouveau signal « PAIRE BUY|SELL prix » du canal, contexte SDO H1/H4 lu sur cTrader Alpine (lecture seule) ;
   si leur prix d'entrée est dans une zone de sens contraire au leur → on prend l'INVERSE au marché, stop 30 pips, TP 60 pips (2R), risque 1 %.
   Le contenu du canal est payant : rien en clair dans les journaux ni dans le dépôt (état chiffré avec une clé tirée des secrets). */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process');
const C = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')).alpha_inverse;
process.env.CAPITAL_ACCOUNT_ID = C.capital_compte_id;
const CAP = require('../capital_exec.js'), SDO = require('../sdo.js');
const sleep = ms => new Promise(r => setTimeout(r, ms)), DUREE = +(process.env.DUREE_MIN || 340) * 6e4, DEBUT = Date.now();
const ETAT_F = path.join('signals', 'alpha_etat.enc'), RESUME_F = path.join('signals', 'alpha_resume.json');
/* chiffrement de l'état : AES-256-GCM, clé dérivée des secrets Telegram (seul ce module peut le relire) */
const CLE = crypto.createHash('sha256').update(String(process.env.TG_SESSION || 'verif') + '|alpha-etat').digest();
const chiffrer = o => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', CLE, iv), d = Buffer.concat([c.update(JSON.stringify(o)), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]).toString('base64'); };
const dechiffrer = s => { const b = Buffer.from(s, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', CLE, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString()); };
let ETAT = { dernier: 0, ouverts: [], journal: [] }; try { ETAT = dechiffrer(fs.readFileSync(ETAT_F, 'utf8')); } catch (e) { }
async function tg(text) {
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (process.env.VERIF) console.log('[tg]', text.replace(/\n/g, ' | ')); /* en production, le texte (contenu dérivé du canal payant) n'est jamais écrit dans les journaux */
  if (tok && chat && !process.env.VERIF) try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: '🧪 Alpha Markets inversé (démo « Test alpha market »)\n' + text }) }); } catch (e) { }
}
function sauver(msg) {
  fs.writeFileSync(ETAT_F, chiffrer(ETAT));
  const J = ETAT.journal; fs.writeFileSync(RESUME_F, JSON.stringify({ maj: Date.now(), trades: J.length, total_r: +J.reduce((a, x) => a + (x.r || 0), 0).toFixed(2), ouverts: ETAT.ouverts.length, gagnants: J.filter(x => x.r > 0).length }, null, 1));
  if (!process.env.GITHUB_ACTIONS) return;
  try { execFileSync('/bin/bash', ['-c', `git add ${ETAT_F} ${RESUME_F} && (git diff --cached --quiet || git commit -q -m "Alpha inversé : ${msg || 'état'}") && for i in 1 2 3; do git pull -q --rebase -X theirs && git push -q && break; git rebase --abort 2>/dev/null; sleep 4; done`], { stdio: 'ignore' }); } catch (e) { }
}
const pipDe = p => /JPY/.test(p) ? 0.01 : 0.0001, dec = p => /JPY/.test(p) ? 3 : 5;
let CT = null, CTS = null; const CTC = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')).comptes_ctrader[0].compte; } catch (e) { return null; } })();
async function contexteSDO(paire, prix, leurDir) { /* zone SDO H1/H4 contenant leur prix d'entrée (même calcul que l'étude) */
  if (!CT) CT = require('../ctrader.js'); if (!CTS) CTS = await CT.session(CTC, false);
  const s = await CT.findSymbol(CTS, CTC, [paire]); if (!s) return null;
  const fin = Date.now(), B = []; for (let f = fin - 200 * 864e5; f < fin; f += 60 * 864e5) { B.push(...await CT.trendbars(CTS, CTC, s.symbolId, 9, f, Math.min(fin, f + 60 * 864e5))); await sleep(260); }
  const vu = new Set(), h1 = B.filter(b => !vu.has(b.t) && vu.add(b.t)).sort((a, b) => a.t - b.t).filter(b => b.t + 36e5 <= fin).slice(-1000);
  if (h1.length < 300) return null; const sd = SDO.analyze(h1, prix), a = sd.atr;
  const dans = sd.zones.filter(z => prix >= z.lo - 0.2 * a && prix <= z.hi + 0.2 * a), pro = z => (z.type === 'demand') === (leurDir > 0);
  return { contre: dans.filter(z => !pro(z)), pour: dans.filter(pro) };
}
async function traiter(m, opt = {}) {
  const x = /^\s*([A-Z]{6})\s+(BUY|SELL)\s*([\d.]+)/m.exec(m.texte || ''); if (!x) return;
  const paire = x[1], leurDir = x[2] === 'BUY' ? 1 : -1, nous = -leurDir, sens = nous > 0 ? 'ACHAT' : 'VENTE', pip = pipDe(paire), d = dec(paire);
  const PB = C.pullback && C.pullback.actif ? C.pullback : null;
  if (Date.now() - m.t > (opt.rattrapage && PB ? (PB.validite_h || 4) * 36e5 : 15 * 6e4)) return; /* signal trop ancien (redémarrage) ; rattrapage du pull-back : tant que l'ordre en attente serait encore valable */
  let mk; try { mk = await CAP.marche(paire); } catch (e) { await tg(`⚠️ ${paire} introuvable sur Capital.com : signal ignoré.`); return; }
  const leurPrix = leurDir > 0 ? mk.offer : mk.bid; let ctx = null;
  try { ctx = await contexteSDO(paire, (mk.bid + mk.offer) / 2, leurDir); } catch (e) { CTS = null; }
  if (!ctx) { await tg(`ℹ️ Signal ${paire} reçu : contexte SDO indisponible (cTrader), pas de trade.`); return; }
  if (C.mode === 'principal') { /* 22/12 (Pierre) : le signal ne sert qu'à désigner la paire ; on applique les règles du compte principal, dans un sens ou dans l'autre */
    const H = C.surveillance_h || 8; ETAT.surv = (ETAT.surv || []).filter(w => w.paire !== paire); ETAT.surv.push({ paire, t: Date.now(), fin: Date.now() + H * 36e5, origine: x[2] }); sauver('surveillance');
    await tg(`👀 Signal ${paire} ${x[2]} reçu : on ne le copie pas et on ne l'inverse pas. ${paire} est surveillé ${H} h avec les règles du compte principal, dans les deux sens (zone H1/H4 de qualité touchée, rejet M15 confirmé, stop au-delà de l'extrême, 2R minimum sans obstacle, pas d'annonce forte ni de session asiatique).`); return; }
  const z = ctx.contre[0];
  if (!z && opt.rattrapage) { await tg(`ℹ️ Rattrapage ${paire} ${x[2]} : leur entrée n'est pas dans une zone contraire, pas d'inverse (règle inchangée).`); return; }
  if (!z) { const H = C.surveillance_h || 4; ETAT.surv = (ETAT.surv || []).filter(w => w.paire !== paire); ETAT.surv.push({ paire, t: Date.now(), fin: Date.now() + H * 36e5, origine: x[2] }); sauver('surveillance');
    await tg(`👀 Signal ${paire} ${x[2]} : leur entrée n'est pas dans une zone contraire${ctx.pour.length ? ` (elle est dans une ${ctx.pour[0].type} ${ctx.pour[0].tf} de leur sens)` : ''}. On ne les suit pas : ${paire} est surveillé ${H} h avec notre règle (zone H1/H4 touchée + rejet M5 confirmé).`); return; }
  if (PB) { /* 21/12 (Pierre) : on attend le pull-back dans LEUR sens avant de prendre l'inverse (entrée simulée en ordre limite) */
    const tps = [...(m.texte || '').matchAll(/TP\s*([\d.]+)/g)].map(t => +t[1]), sl0 = (/SL\s*([\d.]+)/.exec(m.texte || '') || [])[1];
    const e0 = +x[3]; if (tps.length < 2 || !sl0) { await tg(`ℹ️ Signal ${paire} : TP/SL illisibles, pas de pull-back.`); return; }
    const lim = +(e0 + leurDir * (PB.frac_tp1 || 0.5) * Math.abs(tps[0] - e0)).toFixed(d), stop = +(tps[1] + leurDir * (PB.marge_pips || 2) * pip).toFixed(d);
    if (opt.rattrapage) { const M1 = (await barres(paire, 1, m.t)) || []; if (M1.some(b => leurDir > 0 ? b.h >= lim : b.l <= lim)) { await tg(`ℹ️ ${paire} : le pull-back vers ${lim} a déjà eu lieu pendant la coupure Telegram, pas de rattrapage.`); return; }
      if (M1.some(b => leurDir > 0 ? b.l <= +sl0 : b.h >= +sl0)) return; }
    ETAT.attentes = (ETAT.attentes || []).filter(w => w.paire !== paire);
    ETAT.attentes.push({ paire, nous, lim, stop, t0: m.t, fib: true, annul: +sl0, fin: m.t + (PB.validite_h || 4) * 36e5, origine: x[2], zone: `${z.type} ${z.tf} ${z.lo.toFixed(d)}–${z.hi.toFixed(d)}` }); sauver('pull-back en attente');
    const F0 = await niveauFib(ETAT.attentes[ETAT.attentes.length - 1]);
    await tg(`⏳ ${paire} : INVERSE de leur ${x[2]} en attente du pull-back${opt.rattrapage ? ' (rattrapage après la coupure Telegram)' : ''}.\n${F0 ? `${sens} au retracement ${PB.fib || 0.618} de l'impulsion ${F0.H.toFixed(d)} → ${F0.L.toFixed(d)} : ${F0.lim.toFixed(d)} (recalculé si le prix fait un nouvel extrême)` : `${sens} si le prix revient à ${lim} (impulsion trop petite pour Fibonacci)`} · stop ${PB.stop_min_pips || 10}–${PB.stop_max_pips || 20} pips · TP 2R · valable ${PB.validite_h || 4} h, annulé si leur SL est touché avant.`); return; }
  await passer(paire, nous, (C.stop_pips || 30) * pip, `INVERSE de leur ${x[2]} (leur entrée est dans une ${z.type} ${z.tf} ${z.lo.toFixed(d)}–${z.hi.toFixed(d)})`, 'inverse');
}
/* ordre au marché commun (inverse ou règle propre) : stop à distPrix, TP 2R, risque du module, limite du jour, une position par paire */
async function passer(paire, nous, distPrix, libelle, regle, cible) {
  const sens = nous > 0 ? 'ACHAT' : 'VENTE', pip = pipDe(paire), d = dec(paire);
  if (ETAT.ouverts.some(o => o.paire === paire)) { await tg(`ℹ️ ${paire} : déjà une position ouverte, pas de nouvelle entrée.`); return false; }
  const acc = await CAP.compte(); if (!CAP.estDemo() || String(acc.id) !== String(C.capital_compte_id)) { await tg(`⛔ Refus : compte actif ${acc.id}, attendu « Test alpha market ».`); return false; }
  const jour = t => Math.floor((t + 4 * 36e5) / 864e5), perdu = -Math.min(0, ETAT.journal.filter(j => jour(j.clos) === jour(Date.now())).reduce((a, j) => a + (j.usd || 0), 0));
  const risque = acc.solde * (C.risque_pct || 1) / 100; if ((perdu + ETAT.ouverts.length * risque + risque) / acc.solde * 100 > (C.perte_max_jour_pct || 2.5)) { await tg(`⏸️ ${paire} : limite du jour, pas de trade.`); return false; }
  const mk = await CAP.marche(paire), px = nous > 0 ? mk.offer : mk.bid; let dist = distPrix;
  for (let essai = 0; essai < 2; essai++) {
    const sl = px - nous * dist, tp = px + nous * (C.tp_r || 2) * dist;
    /* 22/12 (mode principal) : gestion du compte principal — TP1 25 % à 2R, le reste vers la prochaine zone opposée (2R mini, 4R si aucune), BE à 1,5R */
    const PRINC = C.mode === 'principal', tpR = PRINC ? (cible && nous * (cible - px) >= 2 * dist ? cible : px + nous * 4 * dist) : tp;
    const T0 = await CAP.taille(paire, risque, 1, 1), fx = T0.devise && T0.devise !== 'USD' && acc.devise === 'USD' ? (await taux(T0.devise)) : 1;
    const T = await CAP.taille(paire, risque, dist, fx); if (!(T.taille >= T.min)) { await tg(`⚠️ ${paire} : taille trop petite.`); return false; }
    try {
      const idDe = r => r.affectedDeals && r.affectedDeals[0] ? r.affectedDeals[0].dealId : r.dealId;
      let jambes = [], e = px;
      if (PRINC) { const pas = T.step || T.min || 0.01, t1 = Math.max(T.min, Math.round(T.taille * 0.25 / pas) * pas), t2 = +(T.taille - t1).toFixed(6);
        if (t2 >= T.min) { const r1 = await CAP.ouvrir(paire, sens, +t1.toFixed(6), +sl.toFixed(d), +tp.toFixed(d)); if (r1.dealStatus === 'ACCEPTED' && idDe(r1)) { jambes.push({ dealId: idDe(r1), part: t1 / T.taille, tp, role: 'tp1' }); e = +r1.level || px; }
          const r2 = await CAP.ouvrir(paire, sens, t2, +sl.toFixed(d), +tpR.toFixed(d)); if (r2.dealStatus === 'ACCEPTED' && idDe(r2)) jambes.push({ dealId: idDe(r2), part: t2 / T.taille, tp: tpR, role: 'suite' }); } }
      if (!jambes.length) { const r = await CAP.ouvrir(paire, sens, T.taille, +sl.toFixed(d), +(PRINC ? tpR : tp).toFixed(d)); if (r.dealStatus !== 'ACCEPTED' || !idDe(r)) { await tg(`⚠️ ${paire} : ordre refusé (${r.reason || r.dealStatus}).`); return false; } jambes.push({ dealId: idDe(r), part: 1, tp: PRINC ? tpR : tp, role: 'unique' }); e = +r.level || px; }
      ETAT.ouverts.push({ paire, dir: nous, sens, e, sl, tp: jambes[jambes.length - 1].tp, R: dist, dealId: jambes[0].dealId, jambes, t: Date.now(), risque: +risque.toFixed(2), regle });
      const rr = x => (nous * (x - e) / dist).toFixed(1);
      await tg(`${nous > 0 ? '🔵 ACHAT' : '🔴 VENTE'} ${paire} à ${e.toFixed(d)} — ${libelle}\n⛔ Stop ${sl.toFixed(d)} (${(dist / pip).toFixed(1)} pips) · ${jambes.length > 1 ? `🎯 TP1 25 % ${tp.toFixed(d)} (2R) · suite ${tpR.toFixed(d)} (${rr(tpR)}R${cible && nous * (cible - px) >= 2 * dist ? ', prochaine zone opposée' : ''}) · BE à 1,5R` : `🎯 TP ${(PRINC ? tpR : tp).toFixed(d)} (${rr(PRINC ? tpR : tp)}R)`} · risque ${risque.toFixed(0)} $`);
      sauver('entrée'); return true;
    } catch (e) { const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/.exec(e.message); if (mm && essai === 0) { dist = Math.abs(+mm[2] - px) + pip; continue; } await tg(`⚠️ ${paire} : ordre en échec (${e.message}).`); return false; } }
  return false;
}
/* 19/12 (Pierre) : signal sans incohérence nette → on ne les suit pas (−0,19R/trade sur 706 signaux) ; on surveille l'actif annoncé
   pendant quelques heures avec NOTRE règle : zone SDO H1 touchée, rejet M5 confirmé, stop resserré au-delà de l'extrême atteint dans la zone, TP 2R */
const ZONES = {};
async function barres(paire, periode, depuis) {
  if (!CT) CT = require('../ctrader.js'); if (!CTS) CTS = await CT.session(CTC, false);
  const s = await CT.findSymbol(CTS, CTC, [paire]); if (!s) return null;
  const B = await CT.trendbars(CTS, CTC, s.symbolId, periode, depuis, Date.now()), vu = new Set();
  return B.filter(b => !vu.has(b.t) && vu.add(b.t)).sort((a, b) => a.t - b.t);
}
let ANN = { t: 0, L: [] };
async function annonceProche(paire, now) {
  try { if (now - ANN.t > 30 * 6e4) { const L = []; for (const wk of ['thisweek', 'nextweek']) { try { const r = await fetch(`https://nfs.faireconomy.media/ff_calendar_${wk}.json`); if (r.ok) L.push(...(await r.json())); } catch (e) { } } if (L.length) ANN = { t: now, L }; }
    const cs = [paire.slice(0, 3), paire.slice(3, 6)];
    return ANN.L.some(e => e.impact === 'High' && cs.includes(e.country) && now >= Date.parse(e.date) - 60 * 6e4 && now <= Date.parse(e.date) + 15 * 6e4);
  } catch (e) { return false; }
}
async function surveiller() {
  const now = Date.now(); ETAT.surv = (ETAT.surv || []).filter(w => now < w.fin && !w.fait);
  for (const w of ETAT.surv) {
    if (ETAT.ouverts.some(o => o.paire === w.paire)) continue;
    try {
      if (!ZONES[w.paire] || now - ZONES[w.paire].t > 36e5) { const h = await barres(w.paire, 9, now - 60 * 864e5); if (!h || h.length < 300) continue; const h1 = h.filter(b => b.t + 36e5 <= now).slice(-1000); ZONES[w.paire] = { t: now, sd: SDO.analyze(h1, h1[h1.length - 1].c) }; }
      const sd = ZONES[w.paire].sd, M1 = (await barres(w.paire, 1, w.t)) || []; if (M1.length < 10) continue;
      const rngs = M1.slice(-30).map(b => b.h - b.l).sort((a, b) => a - b), rng = rngs[rngs.length >> 1] || 0, last = M1[M1.length - 1];
      const PRINC = C.mode === 'principal', hU = new Date(now).getUTCHours();
      if (PRINC && hU < 7) continue; /* pas d'entrée en session asiatique (4 h–11 h La Réunion), comme le compte principal hors or/EUR */
      if (PRINC && await annonceProche(w.paire, now)) continue; /* annonce forte : d'1 h avant à 15 min après */
      for (const z of sd.zones.filter(z => (z.tf === 'H1' || z.tf === 'H4') && (!PRINC || (z.q || 0) >= 2))) {
        const dir = z.type === 'demand' ? 1 : -1, iT = M1.findIndex(b => dir > 0 ? b.l <= z.hi : b.h >= z.lo); if (iT < 0) continue;
        const zStop = dir > 0 ? z.lo - 0.1 * (z.hi - z.lo) : z.hi + 0.1 * (z.hi - z.lo);
        if (M1.slice(iT).some(b => dir > 0 ? b.c < zStop : b.c > zStop)) continue; /* zone cassée */
        const UT = PRINC ? 9e5 : 3e5; /* rejet M15 confirmé (compte principal) ; M5 dans l'ancien mode */
        const M5 = []; for (const b of M1.slice(iT)) { const q = Math.floor(b.t / UT) * UT, Z = M5[M5.length - 1]; if (Z && Z.t === q) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.fin = b.t; } else M5.push({ t: q, o: b.o, h: b.h, l: b.l, c: b.c, fin: b.t }); }
        const clos = M5.filter(c => c.fin >= c.t + (UT / 6e4 - 1) * 6e4); let rj = null, conf = null;
        for (const c of clos) { if (rj && c.t > rj.t && (dir > 0 ? c.c > rj.h : c.c < rj.l)) { conf = c; break; } if (!rj && (dir > 0 ? c.l <= z.hi && c.c > z.hi && c.c > c.o : c.h >= z.lo && c.c < z.lo && c.c < c.o)) rj = c; }
        if (!conf || last.t - conf.fin > 3 * 6e4) continue; /* confirmation trop ancienne : on ne court pas après le prix */
        const ex = M1.slice(iT).filter(b => b.t <= conf.fin).reduce((a, b) => dir > 0 ? Math.min(a, b.l) : Math.max(a, b.h), dir > 0 ? Infinity : -Infinity);
        let sl = ex - dir * Math.max(0.5 * rng, 0.05 * Math.abs(conf.c - zStop)); if (dir > 0 ? sl < zStop : sl > zStop) sl = zStop;
        const dist = Math.abs(last.c - sl); if (!(dist > 0) || (dir > 0 ? last.c <= sl : last.c >= sl)) continue;
        if (PRINC) { /* obstacle majeur (zone opposée H1/H4) avant 2R : pas de trade, comme sur le compte principal */
          const cible = last.c + dir * 2 * dist, obst = sd.zones.find(o => o.type !== z.type && (o.tf === 'H1' || o.tf === 'H4') && (dir > 0 ? o.lo > last.c && o.lo < cible : o.hi < last.c && o.hi > cible));
          if (obst) { w.fait = now; await tg(`ℹ️ ${w.paire} : setup ${dir > 0 ? 'ACHAT' : 'VENTE'} confirmé sur ${z.type} ${z.tf}, mais ${obst.type} ${obst.tf} ${obst.lo.toFixed(dec(w.paire))}–${obst.hi.toFixed(dec(w.paire))} avant 2R : pas de trade.`); sauver('obstacle'); break; } }
        const opp = sd.zones.filter(o => o.type !== z.type && (o.tf === 'H1' || o.tf === 'H4') && (dir > 0 ? o.lo > last.c : o.hi < last.c)).sort((a, b) => dir > 0 ? a.lo - b.lo : b.hi - a.hi)[0];
        const cible = opp ? (dir > 0 ? opp.lo : opp.hi) : null;
        w.fait = now; await passer(w.paire, dir, dist, `${PRINC ? 'règles du compte principal' : 'NOTRE règle'} sur l'actif annoncé (signal ${w.origine} du canal, ${dir > 0 === (w.origine === 'BUY') ? 'même sens' : 'sens inverse'}) : ${z.type} ${z.tf} ${z.lo.toFixed(dec(w.paire))}–${z.hi.toFixed(dec(w.paire))} touchée, rejet ${PRINC ? 'M15' : 'M5'} confirmé, stop au-delà de l'extrême`, 'propre', cible);
        sauver('surveillance'); break;
      }
    } catch (e) { CTS = null; console.error('[alpha] surveillance', e.message.slice(0, 80)); }
  }
}
/* 21/12 (Pierre) : niveau du pull-back = retracement de Fibonacci de l'impulsion qui a amené le prix à leur entrée.
   Impulsion (pour notre vente) : plus haut des 24 h avant le signal → plus bas atteint depuis ; entrée au retracement PB.fib (0,618),
   stop au-delà du 0,786 + 2 pips, borné entre stop_min_pips et stop_max_pips (10–20 pips). Impulsion < impulsion_min_pips → repli sur la moitié du chemin vers leur TP1. */
const FIBC = {};
async function niveauFib(w) {
  const PB = C.pullback || {}, pip = pipDe(w.paire), cle = w.paire + w.t0;
  if (!FIBC[cle] || Date.now() - FIBC[cle].t > 4.5 * 6e4) { const B = await barres(w.paire, 5, w.t0 - 24 * 36e5); if (!B || B.length < 20) return null; FIBC[cle] = { t: Date.now(), B }; }
  const B = FIBC[cle].B, av = B.filter(b => b.t < w.t0); if (av.length < 10) return null;
  const iH = w.nous < 0 ? av.reduce((a, b, i) => b.h > av[a].h ? i : a, 0) : av.reduce((a, b, i) => b.l < av[a].l ? i : a, 0);
  const H = w.nous < 0 ? av[iH].h : av[iH].l, apres = B.filter(b => b.t > av[iH].t);
  const L = apres.reduce((a, b) => w.nous < 0 ? Math.min(a, b.l) : Math.max(a, b.h), w.nous < 0 ? Infinity : -Infinity);
  if (!isFinite(L) || Math.abs(H - L) < (PB.impulsion_min_pips || 15) * pip) return null;
  const lim = L + (H - L) * (PB.fib || 0.618), s786 = L + (H - L) * 0.786 - w.nous * 2 * pip;
  const dist = Math.min((PB.stop_max_pips || 20) * pip, Math.max((PB.stop_min_pips || 10) * pip, Math.abs(s786 - lim)));
  return { H, L, lim, stop: lim - w.nous * dist, invalide: w.nous < 0 ? apres.some(b => b.h > H) : apres.some(b => b.l < H) };
}
async function attentes() {
  const now = Date.now(); ETAT.attentes = (ETAT.attentes || []).filter(w => !w.fait);
  for (const w of ETAT.attentes) {
    const d = dec(w.paire);
    if (now > w.fin) { w.fait = 'expiré'; await tg(`⌛ ${w.paire} : pas de pull-back à ${w.lim.toFixed(d)} en ${C.pullback.validite_h || 4} h, ordre annulé.`); sauver('pull-back expiré'); continue; }
    let mk; try { mk = await CAP.marche(w.paire); } catch (e) { continue; }
    const px = w.nous > 0 ? mk.offer : mk.bid; /* leur sens = -nous */
    if (!w.t0) w.t0 = w.fin - (C.pullback.validite_h || 4) * 36e5;
    let F = null; try { F = await niveauFib(w); } catch (e) { CTS = null; }
    if (F && F.invalide) { w.fait = 'invalidé'; await tg(`🚫 ${w.paire} : le prix a dépassé l'origine de l'impulsion (${F.H.toFixed(d)}), pull-back invalidé, ordre annulé.`); sauver('pull-back invalidé'); continue; }
    if (F) { w.lim = +F.lim.toFixed(d); w.stop = +F.stop.toFixed(d); }
    else { const pip = pipDe(w.paire), mx = (C.pullback.stop_max_pips || 20) * pip; if (Math.abs(w.stop - w.lim) > mx) w.stop = +(w.lim - w.nous * mx).toFixed(d); }
    if (w.nous < 0 ? px <= w.annul : px >= w.annul) { w.fait = 'annulé'; await tg(`🚫 ${w.paire} : leur SL est atteint sans pull-back, ordre annulé (le mouvement est parti sans nous).`); sauver('pull-back annulé'); continue; }
    if (w.nous < 0 ? px >= w.lim : px <= w.lim) {
      w.fait = 'déclenché';
      if (w.nous < 0 ? px >= w.stop : px <= w.stop) { await tg(`🚫 ${w.paire} : prix déjà au-delà du stop prévu, pas d'entrée.`); sauver('pull-back raté'); continue; }
      await passer(w.paire, w.nous, Math.abs(w.stop - px), `INVERSE de leur ${w.origine} sur pull-back${F ? ` Fibonacci ${C.pullback.fib || 0.618}` : ''} (${w.zone})`, 'inverse-pullback'); sauver('pull-back déclenché');
    }
  }
}
async function taux(dev) { try { const p = await CAP.marche(dev + 'USD'); return (p.bid + p.offer) / 2; } catch (e) { try { const p = await CAP.marche('USD' + dev); return 2 / (p.bid + p.offer); } catch (e2) { return 1; } } }
const kzAvant30 = t => { const E = require('../engine.js'), a = E.killzones(t), b = E.killzones(t + 30 * 6e4); return b.londres && !a.londres ? 'Londres' : b.us && !a.us ? 'New York' : null; }; /* 16/12 : 30 min avant une kill zone */
async function gerer() {
  if (!ETAT.ouverts.length) return;
  const P = await CAP.positions(), vivants = new Set(P.map(p => p.position && p.position.dealId));
  /* 22/12 : positions en plusieurs jambes (TP1 + suite) ; BE à 1,5R sur ce qui reste */
  for (const o of ETAT.ouverts) { if (!o.jambes) o.jambes = [{ dealId: o.dealId, part: 1, tp: o.tp, role: 'unique' }];
    for (const j of o.jambes) if (!j.fin && !vivants.has(j.dealId)) { j.fin = Date.now(); }
    const rest = o.jambes.filter(j => !j.fin); if (!rest.length || o.be15) continue;
    try { const mk = await CAP.marche(o.paire), prix = o.dir > 0 ? mk.bid : mk.offer;
      if (o.dir * (prix - o.e) >= 1.5 * o.R) { const be = +(o.e + o.dir * 1.1 * Math.abs(mk.offer - mk.bid)).toFixed(dec(o.paire)); for (const j of rest) await CAP.stopAuPrix(j.dealId, be, j.tp); o.be15 = o.be = be; await tg(`🔒 ${o.paire} ${o.sens} : 1,5R atteint, stop au break-even (${be}).`); sauver('BE 1,5R'); } } catch (e) { } }
  const kzS = kzAvant30(Date.now());
  if (kzS) for (const o of ETAT.ouverts) { if (o.be || !vivants.has(o.dealId)) continue; const mk = await CAP.marche(o.paire), prix = o.dir > 0 ? mk.bid : mk.offer, cur = o.dir * (prix - o.e) / o.R;
    if (cur >= 0.3) { const be = +(o.e + o.dir * 1.1 * Math.abs(mk.offer - mk.bid)).toFixed(dec(o.paire)); try { await CAP.stopAuPrix(o.dealId, be, o.tp); o.be = be; await tg(`⏰ ${o.paire} ${o.sens} en gain, kill zone de ${kzS} dans moins de 30 min : stop au break-even.`); sauver('BE kill zone'); } catch (e) { } } }
  for (const o of [...ETAT.ouverts]) { if ((o.jambes || []).some(j => !j.fin)) continue;
    const mk = await CAP.marche(o.paire), prix = o.dir > 0 ? mk.bid : mk.offer, d = dec(o.paire);
    const rj = j => { const vise = o.dir * (j.tp - o.e) / o.R; return o.dir * (prix - j.tp) >= -0.3 * o.R ? vise : o.be && o.dir * (prix - o.be) <= 0.3 * o.R ? o.dir * (o.be - o.e) / o.R : o.dir * (prix - o.sl) <= 0.3 * o.R ? -1 : o.dir * (prix - o.e) / o.R; };
    const r = +(o.jambes || [{ part: 1, tp: o.tp }]).reduce((a, j) => a + j.part * rj(j), 0).toFixed(2);
    ETAT.journal.push({ ...o, clos: Date.now(), r, usd: +(r * o.risque).toFixed(2) }); ETAT.ouverts = ETAT.ouverts.filter(x => x !== o);
    const tot = ETAT.journal.reduce((a, x) => a + x.r, 0); let solde = ''; try { solde = ` · solde ${(await CAP.compte()).solde.toFixed(0)} $`; } catch (e) { }
    await tg(`🏁 ${o.paire} ${o.sens} ${o.e.toFixed(d)} clôturé : ${r > 0 ? '+' : ''}${r}R (estimation)\nModule : ${ETAT.journal.length} trade(s), total ${tot >= 0 ? '+' : ''}${tot.toFixed(1)}R${solde}`); sauver('clôture'); }
}
(async () => {
  if (!C || !C.actif) { console.log('module désactivé'); return; }
  const acc = await CAP.compte(); console.log(`[alpha] démo ${CAP.estDemo()} · compte attendu ${String(acc.id) === String(C.capital_compte_id) ? 'oui' : 'NON'}`);
  if (String(acc.id) !== String(C.capital_compte_id) || !CAP.estDemo()) { await tg(`⛔ Démarrage refusé : compte actif ${acc.id}.`); return; }
  if (!ETAT.annonce) { ETAT.annonce = Date.now(); await tg(`Module démarré sur « Test alpha market » (solde ${acc.solde.toFixed(0)} $).\nÀ chaque signal du canal : si leur entrée tombe dans une zone SDO contraire, on prend l'INVERSE au marché, stop ${C.stop_pips} pips, TP 2R, risque ${C.risque_pct} %.`); sauver('démarrage'); }
  /* 19/12 : le hachage du canal (entier 64 bits) perdait sa précision en passant par JSON → ChannelInvalidError à chaque lecture. Il est maintenant gardé en texte ; l'ancien cache est jeté. */
  if (ETAT.canal && typeof ETAT.canal[1] !== 'string') { delete ETAT.canal; sauver('cache canal réinitialisé'); }
  while (Date.now() - DEBUT < DUREE) {
    try {
      await gerer(); await surveiller(); if (C.pullback && C.pullback.actif) await attentes();
      if (C.pullback && C.pullback.actif && ETAT.dernier && ETAT.pb_relu !== C.pullback.rattrapage_id) { /* rattrapage unique des signaux récents (coupure Telegram du 21/12) */
        ETAT.pb_relu = C.pullback.rattrapage_id; sauver('rattrapage pull-back');
        try { const R = JSON.parse(execFileSync('python3', [path.join(__dirname, 'lire.py'), String(Math.max(0, ETAT.dernier - 10)), ...(ETAT.canal || [])].map(String), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 }));
          for (const m of (R.messages || []).sort((a, b) => a.id - b.id)) if (m.id <= ETAT.dernier) try { await traiter(m, { rattrapage: true }); } catch (e) { console.error('[alpha] rattrapage', e.message.slice(0, 80)); } } catch (e) { } }
      let L = []; try { const R = JSON.parse(execFileSync('python3', [path.join(__dirname, 'lire.py'), String(ETAT.dernier || 0), ...(ETAT.canal || [])].map(String), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 }));
        if (R.canal) ETAT.canal = R.canal.map(String); L = R.messages || []; if (R.erreur) { console.error('[alpha] lecture Telegram :', R.erreur); if (R.erreur === 'ChannelInvalidError') delete ETAT.canal; } } catch (e) { L = []; }
      if (Array.isArray(L) && L.length) { L.sort((a, b) => a.id - b.id);
        if (!ETAT.dernier) { ETAT.dernier = L[L.length - 1].id; sauver('point de départ'); } /* premier passage : on part du dernier message, sans rejouer l'historique */
        else for (const m of L) { if (m.id <= ETAT.dernier) continue; ETAT.dernier = m.id; if (Date.now() - m.t > 30 * 6e4) continue; /* jamais de trade sur un signal de plus de 30 min (rattrapage après une panne) */ try { await traiter(m); } catch (e) { console.error('[alpha] erreur de traitement'); } sauver('lecture'); } }
    } catch (e) { console.error('[alpha] boucle', e.message.slice(0, 80)); }
    await sleep(60000);
  }
  sauver('fin de boucle');
})();
