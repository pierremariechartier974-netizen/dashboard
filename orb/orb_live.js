#!/usr/bin/env node
/* Module « ORB 5 min » (vidéo YouTube Olinvest « scalping M5 sur l'open de New York ») — demande de Pierre du 20/12, TEST DÉMO UNIQUEMENT.
   Compte démo Capital.com dédié « Test ORB » (execution.json → orb.capital_compte_id) ; refus de tout autre compte.
   Même logique que le backtest verif/amd_bt.js (modèle ORB5_R2, 2 ans : BTC +71R / 448 trades, DAX +39R / 406 trades) :
   range = bougie M5 de 15 h 30 (heure de Paris) ; première clôture M1 hors du range avant 17 h → sens ; entrée sur déplacement : FVG M1 dans ce sens
   (bas de la 3e bougie > haut de la 1re pour un achat) formé entre la bougie d'avant la cassure et les 3 suivantes → entrée au marché à la clôture
   de la 3e bougie ; stop de l'autre côté du range ; TP 2R ; fermeture à 21 h 45 Paris. Un seul essai par actif et par jour.
   Risque 0,25 % ; limite du jour −2,5 % (pertes + risque ouvert). Pas de break-even ni de sécurisation avant kill zone (non testés).
   Bougies lues sur cTrader (Alpine, lecture seule) comme le backtest ; niveaux décalés de l'écart Alpine → Capital.com à l'ordre.
   20/12 (Pierre) : or ajouté et séance de Londres (9 h Paris) ajoutée sur les 3 actifs, en test (Londres non validée en backtest au moment de l'ajout).
   Usage : node orb/orb_live.js (boucle ~5 h 40). */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process'), SDO = require('../sdo.js');
const EXO = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8'));
/* 23/12 (Pierre) : seconde instance de l'ORB sur le compte « Test sniper » (ORB + sniper ensemble sur un même compte) : ORB_PROFIL=sniper */
const PROF = process.env.ORB_PROFIL ? ((EXO.orb || {}).profils || {})[process.env.ORB_PROFIL] : null;
const C = { ...(EXO.orb || {}), ...(PROF ? { capital_compte_id: PROF.capital_compte_id } : {}) }, NOMC = PROF ? PROF.nom : 'Test ORB', SUF = PROF ? '_' + process.env.ORB_PROFIL : '';
const ETAT_F = path.join('signals', `orb${SUF}_etat.json`), JOURNAL_F = path.join('signals', `orb${SUF}_trades.json`);
const lire = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EPIC = { XAUUSD: 'GOLD', GER40: 'DE40', BTCUSD: 'BTCUSD' }, DEC = { XAUUSD: 2, GER40: 1, BTCUSD: 0 };
const fmt = (x, s) => (+x).toFixed(DEC[s] ?? 2), heureR = t => new Date(t).toLocaleTimeString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit' });
const jourR = t => Math.floor((t + 4 * 36e5) / 864e5);

const dstP = t => { const y = new Date(t).getUTCFullYear(); return t >= Date.UTC(y, 2, 31 - new Date(Date.UTC(y, 2, 31)).getUTCDay(), 1) && t < Date.UTC(y, 9, 31 - new Date(Date.UTC(y, 9, 31)).getUTCDay(), 1); };

/* S = état par actif { jour, fait, dir, ict } ; m1 = bougies M1 closes ; appelée à chaque nouvelle M1 close. */
function pas(sym, S, m1, H0 = 15.5, nomS = 'New York') {
  const n = m1.length; if (n < 30) return [];
  const last = m1[n - 1], d = new Date(last.t + (dstP(last.t) ? 2 : 1) * 36e5), j = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const wd = new Date(j).getUTCDay(); if (wd === 0 || wd === 6) return [];
  const off = (dstP(j + 12 * 36e5) ? 2 : 1) * 36e5, P = h => j + h * 36e5 - off;
  if (S.jour !== j) { S.jour = j; S.fait = false; S.dir = 0; S.ict = null; }
  if (S.fait || last.t < P(H0 + 5 / 60)) return [];
  const R0 = m1.filter(b => b.t >= P(H0) && b.t < P(H0 + 5 / 60)); if (R0.length < 4) { S.fait = true; return []; }
  const hi = Math.max(...R0.map(b => b.h)), lo = Math.min(...R0.map(b => b.l));
  if (!S.dir) {
    const B = m1.filter(b => b.t >= P(H0 + 5 / 60) && b.t < P(H0 + 1.5));
    const c = B.find(b => b.c > hi || b.c < lo);
    if (!c) { if (last.t >= P(H0 + 1.5) - 6e4) S.fait = true; return []; }
    S.dir = c.c > hi ? 1 : -1; S.ict = c.t; console.log(`[orb] ${sym} ${nomS} : cassure ${S.dir > 0 ? 'haussière' : 'baissière'} du range ${hi} / ${lo}`);
  }
  const dir = S.dir, ic = m1.findIndex(b => b.t === S.ict); if (ic < 0) { S.fait = true; return []; }
  /* FVG dont la 3e bougie est la dernière close (ou la cassure elle-même, si elle vient de clôturer) */
  for (let k = Math.max(ic - 1, 2); k <= Math.min(n - 1, ic + 3); k++) {
    const a = m1[k - 2], c = m1[k], fvg = dir > 0 ? c.l > a.h : c.h < a.l; if (!fvg) continue;
    if (k < n - 1 && !(k <= ic && ic === n - 1)) continue; /* déjà passé : pas de rattrapage */
    S.fait = true;
    const e = last.c, sl = dir > 0 ? lo : hi, R = Math.abs(e - sl); if (!(R > 0) || (sl - e) * dir >= 0) return [];
    return [{ sym, t: last.t, dir, e, sl, R, tp: 2, fin: P(H0 + 6.25), conf: `${nomS} : cassure du range de ${String(H0).replace('.5', ' h 30').replace(/^(\d+)$/, '$1 h')} (${fmt(hi, sym)} / ${fmt(lo, sym)}) avec déplacement (FVG M1)` }];
  }
  if (n - 1 >= ic + 3) { S.fait = true; console.log(`[orb] ${sym} ${nomS} : pas de déplacement après la cassure : pas de trade`); }
  return [];
}

/* ---------- direct ---------- */
const ETAT = lire(ETAT_F, { ouverts: [], S: {} }), JOURNAL = lire(JOURNAL_F, []);
const DUREE = +(process.env.DUREE_MIN || 340) * 6e4, DEBUT = Date.now();
async function tg(text) {
  console.log('[tg]', text.replace(/\n/g, ' | '));
  /* 23/12 : les alertes (⚠️ ⛔) sont aussi gardées dans l'état du module, pour pouvoir les relire sans les journaux Actions */
  if (/^[⚠⛔]/.test(text) && typeof ETAT === 'object' && ETAT) { ETAT.alertes = [...(ETAT.alertes || []), { t: Date.now(), m: text.slice(0, 300) }].slice(-30); try { sauver('alerte'); } catch (e) { } }
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (tok && chat && !process.env.VERIF) try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: `⏱️ ORB 5 min (démo « ${NOMC} »)\n` + text }) }); } catch (e) { }
}
function sauver(msg) {
  const E = ETAT; /* l'état du jour (cassure, essai fait) est gardé : une relance de la boucle ne rejoue pas le même jour */
  fs.writeFileSync(ETAT_F, JSON.stringify(E, null, 1)); fs.writeFileSync(JOURNAL_F, JSON.stringify(JOURNAL, null, 1));
  if (!process.env.GITHUB_ACTIONS) return;
  try { execSync(`git add ${ETAT_F} ${JOURNAL_F} && (git diff --cached --quiet || git commit -q -m "ORB : ${msg || 'état'}") && for i in 1 2 3; do git pull -q --rebase -X theirs && git push -q && break; git rebase --abort 2>/dev/null || true; sleep 4; done`, { stdio: 'ignore', shell: '/bin/bash' }); } catch (e) { }
}
let CAP = null, CT = null, CTS = null, CTSYM = {}; const CT_NOMS = { XAUUSD: ['XAUUSD', 'GOLD'], GER40: ['DAXEUR', 'GER40', 'DE40'], BTCUSD: ['BTCUSD'] };
const CT_COMPTE = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')).comptes_ctrader[0].compte; } catch (e) { return null; } })();
async function m1ct(sym, de, a) {
  if (!process.env.CTRADER_CLIENT_ID || !CT_COMPTE) return null;
  try { if (!CT) CT = require('../ctrader.js'); if (!CTS) { CTS = await CT.session(CT_COMPTE, false); CTSYM = {}; }
    if (!CTSYM[sym]) { const s = await CT.findSymbol(CTS, CT_COMPTE, CT_NOMS[sym] || [sym]); if (!s) return null; CTSYM[sym] = s; }
    const out = []; for (let t = de; t < a; t += 3 * 864e5) { out.push(...await CT.trendbars(CTS, CT_COMPTE, CTSYM[sym].symbolId, 1, t, Math.min(a, t + 3 * 864e5))); await sleep(260); }
    const vu = new Set(); return out.filter(b => !vu.has(b.t) && vu.add(b.t)).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c })).sort((x, y) => x.t - y.t);
  } catch (e) { console.error('[orb] cTrader', sym, e.message); try { CTS && CTS.close(); } catch (e2) { } CTS = null; return null; } }
const DATA = {};
async function charger(sym, now) { /* 2 jours de M1 au démarrage, puis les dernières minutes ; uniquement les bougies closes */
  const D = DATA[sym] = DATA[sym] || { B: [] }, de = D.B.length ? D.B[D.B.length - 1].t - 5 * 6e4 : now - 2 * 864e5;
  const n = await m1ct(sym, de, now); if (!n) return null;
  const vu = new Map(D.B.map((b, i) => [b.t, i])); for (const b of n) { if (vu.has(b.t)) D.B[vu.get(b.t)] = b; else D.B.push(b); }
  D.B = D.B.filter(b => b.t > now - 3 * 864e5 && b.t + 6e4 <= now).sort((x, y) => x.t - y.t); return D; }
async function entrer(s, now) {
  const sym = s.sym, acc = await CAP.compte(); if (!CAP.estDemo() || String(acc.id) !== String(C.capital_compte_id)) { await tg(`⛔ Refus : compte actif ${acc.id}, attendu « ${NOMC} ». Aucun ordre.`); return; }
  if (ETAT.ouverts.some(o => o.symbole === sym)) { console.log('[orb] déjà une position sur', sym); return; }
  if (now - (s.t + 6e4) > 3 * 6e4) { console.log('[orb] signal trop ancien'); return; }
  const epic = EPIC[sym], mk = await CAP.marche(epic), px = s.dir > 0 ? mk.offer : mk.bid, sens = s.dir > 0 ? 'ACHAT' : 'VENTE', off = px - s.e;
  /* 21/12 : le signal vient des bougies Alpine ; on retire le décalage structurel Capital − Alpine avant de juger si le prix a filé (avant : le simple écart de courtier faisait écarter le trade) */
  const ec = await CAP.ecart(epic, (DATA[sym] || {}).B), glisse = off - (ec ?? 0);
  if (Math.abs(glisse) > 0.8 * s.R) { await tg(`⚠️ ${sym} : le prix a filé depuis le signal (${fmt(glisse, sym)} après correction du décalage Capital/Alpine ${ec == null ? 'inconnu' : fmt(ec, sym)}), trade écarté.`); return; }
  let sl = s.sl + off; const R = Math.abs(px - sl); let tp = px + s.dir * s.tp * R; const risque = acc.solde * (C.risque_pct || 0.25) / 100;
  const perdu = -Math.min(0, JOURNAL.filter(x => jourR(x.clos) === jourR(now)).reduce((a, x) => a + (x.usd || 0), 0)), ouvert = ETAT.ouverts.reduce((a, o) => a + o.risque, 0);
  if ((perdu + ouvert + risque) / acc.solde * 100 > (C.perte_max_jour_pct || 2.5)) { await tg(`⏸️ ${sym} ${sens} : signal valide mais limite du jour atteinte.`); return; }
  const T0 = await CAP.taille(epic, risque, 1, 1), fx = T0.devise === 'EUR' && acc.devise === 'USD' ? 1.08 : 1, T = await CAP.taille(epic, risque, R, fx);
  if (!(T.taille >= T.min)) { await tg(`⚠️ ${sym} : taille trop petite (${T.taille}) pour un risque de ${risque.toFixed(0)} $.`); return; }
  const d = DEC[sym] ?? 2; let r;
  try { r = await CAP.ouvrir(epic, sens, T.taille, +sl.toFixed(d), +tp.toFixed(d)); } catch (e) {
    /* 21/12 : stop trop proche pour Capital (distance minimale) → stop porté au minimum demandé, taille recalculée au même risque, un seul essai */
    const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/i.exec(e.message || '');
    if (!mm) { await tg(`⚠️ ${sym} : ordre en échec (${e.message})`); return; }
    const sl2 = +mm[2] - s.dir * Math.max(Math.pow(10, -d), 0.1 * R), /* 23/12 : marge de 0,1R au-delà du minimum (le minimum bouge avec le prix, surtout sur le BTC) */ R2 = Math.abs(px - sl2), tp2 = px + s.dir * s.tp * R2, T2 = await CAP.taille(epic, risque, R2, fx);
    if (!(T2.taille >= T2.min) || R2 > 2 * R) { await tg(`⚠️ ${sym} : stop minimum Capital trop large (${fmt(R2, sym)} contre ${fmt(R, sym)} prévu), trade écarté.`); return; }
    try { r = await CAP.ouvrir(epic, sens, T2.taille, +sl2.toFixed(d), +tp2.toFixed(d)); sl = sl2; tp = tp2; T.taille = T2.taille; } catch (e2) { await tg(`⚠️ ${sym} : ordre en échec (${e2.message})`); return; } }
  const id = r.affectedDeals && r.affectedDeals[0] ? r.affectedDeals[0].dealId : r.dealId;
  if (r.dealStatus !== 'ACCEPTED' || !id) { await tg(`⚠️ ${sym} : ordre refusé (${r.reason || r.dealStatus})`); return; }
  const e = +r.level || px, tr = { id: `${sym}|${s.t}|${s.dir}`, symbole: sym, epic, sens, dir: s.dir, t: now, e, sl, R: Math.abs(e - sl), tp, tp_r: s.tp, dealId: id, taille: T.taille, risque: +risque.toFixed(2), fin: s.fin, conf: s.conf };
  ETAT.ouverts.push(tr);
  await tg(`${s.dir > 0 ? '🔵 ACHAT' : '🔴 VENTE'} ${sym} à ${fmt(e, sym)} (${heureR(now)}) — ${s.conf}\n⛔ Stop ${fmt(sl, sym)} · risque ${risque.toFixed(0)} $ (${C.risque_pct} %)\n🎯 TP ${fmt(tp, sym)} (${s.tp}R)`);
  sauver(`entrée ${sym} ${sens}`);
}
async function gerer(now) {
  if (!ETAT.ouverts.length) return;
  const P = await CAP.positions(), vivants = new Set(P.map(p => p.position && p.position.dealId));
  for (const tr of [...ETAT.ouverts]) {
    const mk = await CAP.marche(tr.epic), prix = tr.dir > 0 ? mk.bid : mk.offer; let sortie = null, pourquoi = '';
    if (!vivants.has(tr.dealId)) { sortie = tr.dir * (prix - tr.tp) >= -0.3 * tr.R ? tr.tp : tr.sl; pourquoi = sortie === tr.tp ? 'objectif atteint' : 'stop touché'; }
    else if (now >= tr.fin) { try { await CAP.fermer(tr.dealId); sortie = prix; pourquoi = 'fermeture de fin de séance (6 h 15 après l\'ouverture)'; } catch (e) { console.error('[orb] fermeture', e.message); } }
    if (sortie == null) continue;
    const r = tr.dir * (sortie - tr.e) / tr.R; JOURNAL.push({ ...tr, clos: now, sortie, r: +r.toFixed(2), usd: +(r * tr.risque).toFixed(2) }); ETAT.ouverts = ETAT.ouverts.filter(x => x !== tr);
    let solde = ''; try { solde = ` · solde ${(await CAP.compte()).solde.toFixed(0)} $`; } catch (e) { }
    const tot = JOURNAL.reduce((a, x) => a + x.r, 0);
    await tg(`🏁 ${tr.symbole} ${tr.sens} ${fmt(tr.e, tr.symbole)} : ${pourquoi}, ${r >= 0 ? '+' : ''}${r.toFixed(2)}R (estimation)\nModule : ${JOURNAL.length} trade(s), total ${tot >= 0 ? '+' : ''}${tot.toFixed(1)}R${solde}`);
    sauver(`clôture ${tr.symbole} ${r.toFixed(2)}R`);
  }
}
(async () => {
  if (!C.actif) { console.log('module ORB désactivé'); return; }
  if (!C.capital_compte_id) { console.log('[orb] compte démo « Test ORB » pas encore renseigné : aucun ordre'); return; }
  process.env.CAPITAL_ACCOUNT_ID = C.capital_compte_id; CAP = require('../capital_exec.js');
  if (!CAP.ready()) { console.log('secrets Capital.com manquants'); return; }
  const acc = await CAP.compte(); console.log(`[orb] compte ${acc.id} · solde ${acc.solde} · démo ${CAP.estDemo()}`);
  if (String(acc.id) !== String(C.capital_compte_id) || !CAP.estDemo()) { await tg(`⛔ Démarrage refusé : compte actif ${acc.id}, attendu « ${NOMC} » ${C.capital_compte_id}.`); return; }
  if (!ETAT.annonce_demarrage) { ETAT.annonce_demarrage = Date.now(); await tg(`Module démarré (solde ${acc.solde.toFixed(0)} $).\n${C.actifs.join(', ')} · range de la 1re bougie M5 de chaque séance, heure de Paris (${C.actifs.map(a => a + ' : ' + ((C.sessions_par_actif || {})[a] || C.sessions || []).map(x => x.nom).join(' + ')).join(' ; ')}), cassure en M1 avec déplacement (FVG) · stop de l'autre côté du range · TP 2R · risque ${C.risque_pct} % · fermeture 6 h 15 après l'ouverture.`); sauver('démarrage'); }
  let derniere = 0;
  while (Date.now() - DEBUT < DUREE) {
    const now = Date.now();
    try {
      await gerer(now);
      const m = Math.floor(now / 6e4) * 6e4; /* une analyse par bougie M1 close, 8 s après la clôture */
      if (m !== derniere && now - m >= 8e3) { derniere = m;
        for (const sym of C.actifs) { try { const D = await charger(sym, now); if (!D) continue; for (const se of ((C.sessions_par_actif || {})[sym] || C.sessions || [{ nom: 'New York', h: 15.5 }])) { const S = ETAT.S[sym + '|' + se.nom] = ETAT.S[sym + '|' + se.nom] || {};
            for (const s of pas(sym, S, D.B, se.h, se.nom)) await entrer(s, now); } } catch (e) { console.error('[orb]', sym, e.message); } } }
    } catch (e) { console.error('[orb]', e.message); }
    await sleep(5000);
  }
  sauver('fin de boucle'); try { CTS && CTS.close(); } catch (e) { }
})();
