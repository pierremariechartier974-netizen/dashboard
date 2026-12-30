#!/usr/bin/env node
/* Module « Overdrive » (idée Quantis, d'après Zarattini, Aziz & Barbon 2024) — demande de Pierre du 30/12, TEST DÉMO UNIQUEMENT,
   sur le compte Capital.com « Test indicateur » (le même que l'indicateur VWAP), avec son propre journal, son propre bilan et sa propre limite du jour.
   Même logique que le backtest verif/overdrive_bt.js (variante « papier30 », 2 ans, frais Alpine compris : Nasdaq fort +171R PF 1,43, BTC +319R PF 1,14,
   DAX +110R PF 1,13, USD/JPY +123R PF 1,08, or fort +85R PF 1,11 ; EUR/USD perdant, exclu) :
   - zone de bruit du jour = ancrage (prix d'ouverture de la séance : minuit UTC, 7 h UTC pour le DAX, 13 h 30 UTC pour le Nasdaq) × (1 ± σ(heure)),
     σ = moyenne sur les 14 derniers jours de |prix / ancrage − 1| à la même minute de séance ;
   - toutes les 30 min de séance (à partir de 30 min après l'ouverture), clôture M1 au-dessus de la zone → achat, en dessous → vente ;
     « fort » (Nasdaq, or) : au moins 20 % au-delà du bord ;
   - stop = max(bord haut, VWAP du jour) pour un achat (min(bord bas, VWAP) pour une vente), remonté toutes les 30 min, jamais reculé ;
     si la clôture du point de contrôle repasse le stop, fermeture au marché ; fermeture de toutes les positions en fin de séance ; pas d'objectif.
   - un seul trade ouvert par actif à la fois ; nouvelle entrée possible au point de contrôle suivant.
   Risque 0,25 % ; limite du jour propre au module (pertes + risque ouvert). Bougies lues sur cTrader (Alpine, lecture seule) ; niveaux décalés de l'écart
   Alpine → Capital.com à l'ordre. Frais de stop garanti Capital.com non compris dans le backtest. Usage : node overdrive/overdrive_live.js (boucle ~5 h 40). */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const EXO = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8'));
const C = { ...(EXO.overdrive || {}) }, NOMC = 'Test indicateur';
const ETAT_F = path.join('signals', 'overdrive_etat.json'), JOURNAL_F = path.join('signals', 'overdrive_trades.json');
const lire = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EPIC = { XAUUSD: 'GOLD', GER40: 'DE40', BTCUSD: 'BTCUSD', USDJPY: 'USDJPY', NDX: 'US100' }, DEC = { XAUUSD: 2, GER40: 1, BTCUSD: 0, USDJPY: 3, NDX: 1 };
const CT_NOMS = { XAUUSD: ['XAUUSD', 'GOLD'], GER40: ['DAXEUR', 'GER40', 'DE40'], BTCUSD: ['BTCUSD'], USDJPY: ['USDJPY'], NDX: ['NDXUSD', 'NAS100', 'USTEC'] };
const SEANCE = { GER40: [7, 15.5, 15.9], NDX: [13.5, 19.5, 19.9], BTCUSD: [0, 23.5, 23.9] }, DEF = [0, 20.5, 20.9]; /* [début, fin des entrées, sortie] en heures UTC */
const fmt = (x, s) => (+x).toFixed(DEC[s] ?? 2), heureR = t => new Date(t).toLocaleTimeString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit' });
const jourR = t => Math.floor((t + 4 * 36e5) / 864e5);

/* zone de bruit : σ par minute de séance à partir des 14 séances précédentes ; renvoie l'état du jour à la dernière M1 close */
function zone(sym, B, now) {
  const [hDeb, hFinE, hSortie] = SEANCE[sym] || DEF, N = Math.round((hSortie - hDeb) * 60), J = new Map();
  for (const b of B) { const d = Math.floor(b.t / 864e5), h = (b.t % 864e5) / 36e5; if (h < hDeb || h >= hSortie) continue; if (!J.has(d)) J.set(d, []); J.get(d).push(b); }
  const auj = Math.floor((now - 6e4) / 864e5), jours = [...J.keys()].filter(d => d < auj && J.get(d).length >= 120).sort((a, b) => a - b).slice(-14);
  if (jours.length < 14 || !J.has(auj)) return null;
  const mvs = jours.map(d => { const L = J.get(d), a0 = L[0].o, t0 = d * 864e5 + hDeb * 36e5, mv = new Float64Array(N).fill(NaN);
    for (const b of L) { const k = Math.floor((b.t - t0) / 6e4); if (k >= 0 && k < N) mv[k] = Math.abs(b.c / a0 - 1); }
    if (isNaN(mv[0])) mv[0] = 0; for (let k = 1; k < N; k++) if (isNaN(mv[k])) mv[k] = mv[k - 1]; return mv; });
  const L = J.get(auj), a0 = L[0].o, t0 = auj * 864e5 + hDeb * 36e5, b = L[L.length - 1], k = Math.floor((b.t - t0) / 6e4); if (k < 0 || k >= N) return null;
  let s = 0; for (const mv of mvs) s += mv[k]; s /= mvs.length; if (!(s > 0)) return null;
  let sv = 0, spv = 0; for (const x of L) { const tp = (x.h + x.l + x.c) / 3, v = x.v || 1; sv += v; spv += v * tp; }
  const hh = ((b.t + 6e4) % 864e5) / 36e5 || 24;
  return { b, a0, s, up: a0 * (1 + s), lo: a0 * (1 - s), vw: spv / sv, controle: (k + 1) % 30 === 0, entreesOk: (b.t + 6e4 - t0) >= 30 * 6e4 && hh < hFinE, fin: auj * 864e5 + hSortie * 36e5 - 6e4 };
}

/* ---------- direct ---------- */
const ETAT = lire(ETAT_F, { ouverts: [] }), JOURNAL = lire(JOURNAL_F, []);
const DUREE = +(process.env.DUREE_MIN || 340) * 6e4, DEBUT = Date.now(), SIMU = !!process.env.SIMULATION;
async function tg(text) {
  console.log('[tg]', text.replace(/\n/g, ' | '));
  if (/^[⚠⛔]/.test(text) && typeof ETAT === 'object' && ETAT) { ETAT.alertes = [...(ETAT.alertes || []), { t: Date.now(), m: text.slice(0, 300) }].slice(-30); try { sauver('alerte'); } catch (e) { } }
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (tok && chat && !process.env.VERIF) try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: `🚀 Overdrive (démo « ${NOMC} »)\n` + text }) }); } catch (e) { }
}
function sauver(msg) {
  fs.writeFileSync(ETAT_F, JSON.stringify(ETAT, null, 1)); fs.writeFileSync(JOURNAL_F, JSON.stringify(JOURNAL, null, 1));
  if (!process.env.GITHUB_ACTIONS) return;
  try { execSync(`git add ${ETAT_F} ${JOURNAL_F} && (git diff --cached --quiet || git commit -q -m "Overdrive : ${msg || 'état'}") && for i in 1 2 3; do git pull -q --rebase -X theirs && git push -q && break; git rebase --abort 2>/dev/null || true; sleep 4; done`, { stdio: 'ignore', shell: '/bin/bash' }); } catch (e) { }
}
let CAP = null, CT = null, CTS = null, CTSYM = {};
const CT_COMPTE = (() => { try { return EXO.comptes_ctrader[0].compte; } catch (e) { return null; } })();
async function m1ct(sym, de, a) {
  if (!process.env.CTRADER_CLIENT_ID || !CT_COMPTE) return null;
  try { if (!CT) CT = require('../ctrader.js'); if (!CTS) { CTS = await CT.session(CT_COMPTE, false); CTSYM = {}; }
    if (!CTSYM[sym]) { const s = await CT.findSymbol(CTS, CT_COMPTE, CT_NOMS[sym] || [sym]); if (!s) return null; CTSYM[sym] = s; }
    const out = []; for (let t = de; t < a; t += 3 * 864e5) { out.push(...await CT.trendbars(CTS, CT_COMPTE, CTSYM[sym].symbolId, 1, t, Math.min(a, t + 3 * 864e5))); await sleep(260); }
    const vu = new Set(); return out.filter(b => !vu.has(b.t) && vu.add(b.t)).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 1 })).sort((x, y) => x.t - y.t);
  } catch (e) { console.error('[overdrive] cTrader', sym, e.message); try { CTS && CTS.close(); } catch (e2) { } CTS = null; return null; } }
const DATA = {}, LOGZ = {};
async function charger(sym, now) { /* 24 jours de M1 au démarrage (14 séances + week-ends), puis les dernières minutes ; uniquement les bougies closes */
  const D = DATA[sym] = DATA[sym] || { B: [] }, de = D.B.length ? D.B[D.B.length - 1].t - 5 * 6e4 : now - 24 * 864e5;
  const n = await m1ct(sym, de, now); if (!n) return null;
  const vu = new Map(D.B.map((b, i) => [b.t, i])); for (const b of n) { if (vu.has(b.t)) D.B[vu.get(b.t)] = b; else D.B.push(b); }
  D.B = D.B.filter(b => b.t > now - 25 * 864e5 && b.t + 6e4 <= now).sort((x, y) => x.t - y.t); return D; }

async function entrer(sym, Z, dir, now) {
  const acc = await CAP.compte(); if (!CAP.estDemo() || String(acc.id) !== String(C.capital_compte_id)) { await tg(`⛔ Refus : compte actif ${acc.id}, attendu « ${NOMC} ». Aucun ordre.`); return; }
  if (ETAT.ouverts.some(o => o.symbole === sym)) return;
  const epic = EPIC[sym], mk = await CAP.marche(epic), px = dir > 0 ? mk.offer : mk.bid, sens = dir > 0 ? 'ACHAT' : 'VENTE', off = px - Z.b.c, sp = Math.abs(mk.offer - mk.bid);
  const ec = await CAP.ecart(epic, (DATA[sym] || {}).B), glisse = off - (ec ?? 0);
  const stopA = dir > 0 ? Math.max(Z.up, Z.vw) : Math.min(Z.lo, Z.vw), R0 = Math.max(Math.abs(Z.b.c - stopA), 0.15 * Z.s * Z.a0, 3 * sp);
  if (Math.abs(glisse) > 0.8 * R0) { await tg(`⚠️ ${sym} : le prix a filé depuis le signal (${fmt(glisse, sym)} après correction du décalage Capital/Alpine), trade écarté.`); return; }
  let sl = px - dir * R0; const risque = acc.solde * (C.risque_pct || 0.25) / 100;
  const perdu = -Math.min(0, JOURNAL.filter(x => jourR(x.clos) === jourR(now)).reduce((a, x) => a + (x.usd || 0), 0)), ouvert = ETAT.ouverts.reduce((a, o) => a + o.risque, 0);
  if ((perdu + ouvert + risque) / acc.solde * 100 > (C.perte_max_jour_pct || 1.5)) { console.log(`[overdrive] ${sym} : limite du jour du module atteinte`); if (!ETAT.limite_annoncee || jourR(ETAT.limite_annoncee) !== jourR(now)) { ETAT.limite_annoncee = now; await tg(`⏸️ Limite du jour du module atteinte (${C.perte_max_jour_pct || 1.5} %) : plus de nouvelle entrée Overdrive aujourd'hui. L'indicateur VWAP n'est pas concerné.`); } return; }
  if (SIMU) { await tg(`🧪 (simulation) ${sens} ${sym} à ${fmt(px, sym)}, stop ${fmt(sl, sym)}`); return; }
  const T0 = await CAP.taille(epic, risque, 1, 1), fx = T0.devise === 'EUR' && acc.devise === 'USD' ? 1.08 : 1, T = await CAP.taille(epic, risque, R0, fx);
  if (!(T.taille >= T.min)) { console.log(`[overdrive] ${sym} : taille trop petite (${T.taille})`); return; }
  const d = DEC[sym] ?? 2; let r;
  try { r = await CAP.ouvrir(epic, sens, T.taille, +sl.toFixed(d), undefined); } catch (e) {
    const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/i.exec(e.message || '');
    if (!mm) { await tg(`⚠️ ${sym} : ordre en échec (${e.message})`); return; }
    const sl2 = +mm[2] - dir * Math.max(Math.pow(10, -d), 0.1 * R0), R2 = Math.abs(px - sl2), T2 = await CAP.taille(epic, risque, R2, fx);
    if (!(T2.taille >= T2.min) || R2 > 2 * R0) { console.log(`[overdrive] ${sym} : stop minimum Capital trop large (${fmt(R2, sym)} contre ${fmt(R0, sym)}), trade écarté`); return; }
    try { r = await CAP.ouvrir(epic, sens, T2.taille, +sl2.toFixed(d), undefined); sl = sl2; T.taille = T2.taille; } catch (e2) { await tg(`⚠️ ${sym} : ordre en échec (${e2.message})`); return; } }
  const id = r.affectedDeals && r.affectedDeals[0] ? r.affectedDeals[0].dealId : r.dealId;
  if (r.dealStatus !== 'ACCEPTED' || !id) { await tg(`⚠️ ${sym} : ordre refusé (${r.reason || r.dealStatus})`); return; }
  const e = +r.level || px, tr = { id: `${sym}|${Z.b.t}|${dir}`, symbole: sym, epic, sens, dir, t: now, e, sl, R: Math.abs(e - sl), off, dealId: id, garanti: !!r.garanti, taille: T.taille, risque: +risque.toFixed(2), fin: Z.fin, fort: Math.abs(Z.b.c / Z.a0 - 1) >= 1.2 * Z.s };
  ETAT.ouverts.push(tr);
  await tg(`${dir > 0 ? '🔵 ACHAT' : '🔴 VENTE'} ${sym} à ${fmt(e, sym)} (${heureR(now)}) — sortie de la zone de bruit ${dir > 0 ? 'par le haut' : 'par le bas'}${tr.fort ? ' (forte)' : ''}\n⛔ Stop suiveur ${fmt(sl, sym)} (bord de zone / VWAP) · risque ${risque.toFixed(0)} $ (${C.risque_pct} %)\n🏁 Pas d'objectif : sortie si retour dans la zone ou en fin de séance`);
  sauver(`entrée ${sym} ${sens}`);
}
async function cloturer(tr, sortie, pourquoi, now) {
  const r = tr.dir * (sortie - tr.e) / tr.R; JOURNAL.push({ ...tr, clos: now, sortie, raison: pourquoi, r: +r.toFixed(2), usd: +(r * tr.risque).toFixed(2) }); ETAT.ouverts = ETAT.ouverts.filter(x => x !== tr);
  let solde = ''; try { solde = ` · solde du compte ${(await CAP.compte()).solde.toFixed(0)} $`; } catch (e) { }
  const tot = JOURNAL.reduce((a, x) => a + x.r, 0), jj = JOURNAL.filter(x => jourR(x.clos) === jourR(now));
  await tg(`🏁 ${tr.symbole} ${tr.sens} ${fmt(tr.e, tr.symbole)} : ${pourquoi}, ${r >= 0 ? '+' : ''}${r.toFixed(2)}R (estimation)\nOverdrive : aujourd'hui ${jj.length} trade(s) ${jj.reduce((a, x) => a + x.r, 0).toFixed(1)}R · depuis le début ${JOURNAL.length} trade(s), ${tot >= 0 ? '+' : ''}${tot.toFixed(1)}R${solde}`);
  sauver(`clôture ${tr.symbole} ${r.toFixed(2)}R`);
}
async function gerer(now, ZS) { /* stops touchés chez le courtier, stop suiveur aux points de contrôle, fin de séance */
  if (!ETAT.ouverts.length) return;
  const P = await CAP.positions(), vivants = new Set(P.map(p => p.position && p.position.dealId));
  for (const tr of [...ETAT.ouverts]) {
    const mk = await CAP.marche(tr.epic), prix = tr.dir > 0 ? mk.bid : mk.offer;
    if (!vivants.has(tr.dealId)) { await cloturer(tr, tr.sl, 'stop touché', now); continue; }
    if (now >= tr.fin) { try { await CAP.fermer(tr.dealId); await cloturer(tr, prix, 'fin de séance', now); } catch (e) { console.error('[overdrive] fermeture', e.message); } continue; }
    const Z = ZS && ZS[tr.symbole]; if (!Z || !Z.controle) continue;
    const st = (tr.dir > 0 ? Math.max(Z.up, Z.vw) : Math.min(Z.lo, Z.vw)) + tr.off;
    if (tr.dir * (Z.b.c + tr.off - st) <= 0) { try { await CAP.fermer(tr.dealId); await cloturer(tr, prix, 'retour dans la zone de bruit (sous le stop suiveur)', now); } catch (e) { console.error('[overdrive] fermeture', e.message); } continue; }
    if (tr.dir * (st - tr.sl) > 0 && tr.dir * (prix - st) > 0) { const d = DEC[tr.symbole] ?? 2;
      try { await CAP.stopAuPrix(tr.dealId, +st.toFixed(d), undefined, tr.garanti); console.log(`[overdrive] ${tr.symbole} : stop remonté ${fmt(tr.sl, tr.symbole)} → ${fmt(st, tr.symbole)}`); tr.sl = st; sauver(`stop ${tr.symbole}`); } catch (e) { console.error('[overdrive] stop', e.message); } }
  }
}
(async () => {
  if (!C.actif) { console.log('module Overdrive désactivé'); return; }
  process.env.CAPITAL_ACCOUNT_ID = C.capital_compte_id; CAP = require('../capital_exec.js');
  if (!CAP.ready()) { console.log('secrets Capital.com manquants'); return; }
  const acc = await CAP.compte(); console.log(`[overdrive] compte ${acc.id} · solde ${acc.solde} · démo ${CAP.estDemo()}`);
  if (String(acc.id) !== String(C.capital_compte_id) || !CAP.estDemo()) { await tg(`⛔ Démarrage refusé : compte actif ${acc.id}, attendu « ${NOMC} » ${C.capital_compte_id}.`); return; }
  if (!ETAT.annonce_demarrage) { ETAT.annonce_demarrage = Date.now(); await tg(`Module démarré sur le compte de l'indicateur (journal et limite du jour séparés).\n${C.actifs.join(', ')} · sortie de la zone de bruit toutes les 30 min${(C.forts_seulement || []).length ? ` (sorties fortes seulement : ${C.forts_seulement.join(', ')})` : ''} · stop suiveur bord de zone / VWAP · fermeture en fin de séance · risque ${C.risque_pct} %, limite du jour du module ${C.perte_max_jour_pct} %.`); sauver('démarrage'); }
  let derniere = 0;
  while (Date.now() - DEBUT < DUREE) {
    const now = Date.now();
    try {
      const m = Math.floor(now / 6e4) * 6e4;
      if (m !== derniere && now - m >= 8e3) { derniere = m; const ZS = {};
        for (const sym of C.actifs) { try { const D = await charger(sym, now); if (!D) continue; const Z = zone(sym, D.B, now); if (Z && now - (Z.b.t + 6e4) <= 3 * 6e4) ZS[sym] = Z; if (Z && Z.controle) console.log(`[overdrive] ${sym} contrôle : prix ${fmt(Z.b.c, sym)} · zone ${fmt(Z.lo, sym)} – ${fmt(Z.up, sym)} · VWAP ${fmt(Z.vw, sym)}`); if (!Z && !LOGZ[sym]) { LOGZ[sym] = 1; console.log(`[overdrive] ${sym} : zone pas encore calculable (${D.B.length} bougies M1)`); } } catch (e) { console.error('[overdrive]', sym, e.message); } }
        await gerer(now, ZS); /* comme le backtest : d'abord stops et sorties, puis entrées au même point de contrôle */
        for (const [sym, Z] of Object.entries(ZS)) { try { if (!Z.controle || !Z.entreesOk || ETAT.ouverts.some(o => o.symbole === sym)) continue;
            const dir = Z.b.c > Z.up ? 1 : Z.b.c < Z.lo ? -1 : 0, fort = Math.abs(Z.b.c / Z.a0 - 1) >= 1.2 * Z.s;
            if (dir && (fort || !(C.forts_seulement || []).includes(sym))) await entrer(sym, Z, dir, now); } catch (e) { console.error('[overdrive]', sym, e.message); } } }
      else if (ETAT.ouverts.length && now % 30000 < 5000) await gerer(now, null);
    } catch (e) { console.error('[overdrive]', e.message); }
    await sleep(5000);
  }
  sauver('fin de boucle'); try { CTS && CTS.close(); } catch (e) { }
})();
