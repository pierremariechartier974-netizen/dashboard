#!/usr/bin/env node
/* Module « Entrée sniper » (scalping, vidéo YouTube oBm8O-hn8wE) — demande de Pierre du 19/12, TEST DÉMO UNIQUEMENT.
   Compte démo Capital.com dédié (execution.json → sniper.capital_compte_id) ; refus de tout autre compte, refus si l'identifiant est vide.
   Même logique que le backtest verif/sniper_bt.js (version « fidèle à la vidéo ») :
   1. zone d'offre / de demande M15 (moteur SDO, zones recalculées chaque heure) touchée ;
   2. réaction M15 dans les 4 bougies : clôture hors zone dans le sens du rebond (zone cassée → abandon) ET de l'autre côté de l'EMA 9 M15 ;
   3. dans les 3 h : accumulation M1 autour de l'EMA 9 (≥ 3 croisements sur 12 bougies, ≥ 6 petits corps, range ≤ 6 × bougie médiane),
      puis prise de liquidité sous / sur l'accumulation avec réintégration, ou englobante qui en sort → entrée au marché ;
   4. stop au-delà de l'extrémité (ou de la mèche) ; TP fixe (3R BTC / DAX, 2R or : meilleur réglage du backtest pour l'or) ;
      pas de zone opposée M15 / H1 avant l'objectif ; uniquement 9 h-11 h, 13 h-15 h, 15 h 30-18 h (heure de Paris) ;
   5. une position par actif, fermeture au bout de 8 h ; risque 0,25 % ; limite du jour −2,5 % (pertes + risque ouvert).
   Pas de sécurisation avant kill zone ni de break-even : le backtest n'en a pas, le test doit mesurer la stratégie telle quelle.
   Bougies lues sur cTrader (Alpine, lecture seule) comme le backtest ; niveaux décalés de l'écart Alpine → Capital.com à l'ordre.
   Usage : node sniper/sniper_live.js (boucle ~5 h 40) ; REJOUER=/chemin/ct.json → rejoue l'historique sans aucun ordre. */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process'), SDO = require('../sdo.js');
const C = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')).sniper || {};
const ETAT_F = path.join('signals', 'sniper_etat.json'), JOURNAL_F = path.join('signals', 'sniper_trades.json');
const lire = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EPIC = { XAUUSD: 'GOLD', GER40: 'DE40', BTCUSD: 'BTCUSD' }, DEC = { XAUUSD: 2, GER40: 1, BTCUSD: 0 };
const fmt = (x, s) => (+x).toFixed(DEC[s] ?? 2), heureR = t => new Date(t).toLocaleTimeString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit' });
const jourR = t => Math.floor((t + 4 * 36e5) / 864e5);

/* ---------- logique pure (partagée avec le rejeu) ---------- */
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const ema = (B, n) => { const k = 2 / (n + 1), o = new Array(B.length); let e = 0; for (let i = 0; i < B.length; i++) { e = i ? B[i].c * k + e * (1 - k) : B[i].c; o[i] = e; } return o; };
const parisH = t => { const d = new Date(t), y = d.getUTCFullYear(), dst = t >= Date.UTC(y, 2, 31 - new Date(Date.UTC(y, 2, 31)).getUTCDay(), 1) && t < Date.UTC(y, 9, 31 - new Date(Date.UTC(y, 9, 31)).getUTCDay(), 1);
  return (d.getUTCHours() + d.getUTCMinutes() / 60 + (dst ? 2 : 1)) % 24; };
const session = t => { const h = parisH(t); return (h >= 9 && h < 11) || (h >= 13 && h < 15) || (h >= 15.5 && h < 18); };
const tpDe = sym => (C.tp_r || {})[sym] || 3;

/* S = état par actif { vues: {cle: t}, attente: [...], armes: [...] } ; m1 = bougies M1 closes ; appelée à chaque nouvelle M1 close.
   Renvoie la liste des entrées déclenchées sur la dernière bougie. */
function pas(sym, S, m1) {
  const out = [], n = m1.length; if (n < 3000) return out;
  const m15 = agr(m1, 9e5), last = m1[n - 1], finM15 = (last.t + 6e4) % 9e5 === 0; /* la dernière M1 ferme une M15 */
  const q = finM15 ? m15.length - 1 : -1;
  if (finM15) {
    const e9q = ema(m15, 9), c = m15[q];
    if (!S.zt || Math.floor(c.t / 36e5) !== S.zt) { S.zt = Math.floor(c.t / 36e5); /* zones recalculées chaque heure sur les bougies closes avant cette M15 */
      S.zones = SDO.detect(m15.slice(Math.max(0, q - 600), q), 'M15', 2).zones;
      const h1 = agr(m1, 36e5).filter(b => b.t + 36e5 <= c.t); S.zH1 = SDO.detect(h1.slice(-500), 'H1', 3).zones; }
    /* zones en attente de réaction : cassées / réaction / délai de 4 bougies */
    for (const z of S.zones || []) { const dir = z.type === 'demand' ? 1 : -1, cle = `${z.type}|${z.lo.toFixed(5)}|${z.hi.toFixed(5)}`;
      if (S.vues[cle] || S.attente.some(a => a.cle === cle)) continue;
      const touche = dir > 0 ? c.l <= z.hi && c.l >= z.lo - (z.hi - z.lo) : c.h >= z.lo && c.h <= z.hi + (z.hi - z.lo);
      if (touche) S.attente.push({ cle, z, dir, q0: c.t }); }
    for (const a of [...S.attente]) { const { z, dir } = a, w = z.hi - z.lo;
      if (c.t > a.q0 + 3 * 9e5) { S.attente = S.attente.filter(x => x !== a); continue; }
      if (dir > 0 ? c.c < z.lo - 0.2 * w : c.c > z.hi + 0.2 * w) { S.attente = S.attente.filter(x => x !== a); continue; }
      if (dir > 0 ? c.c > z.hi && c.c > c.o : c.c < z.lo && c.c < c.o) { S.attente = S.attente.filter(x => x !== a); S.vues[a.cle] = c.t;
        const croise = dir > 0 ? c.c > e9q[q] : c.c < e9q[q];
        if (croise) S.armes.push({ cle: a.cle, z, dir, tR: c.t + 9e5, croise, zones: S.zones, zH1: S.zH1 });
        else console.log(`[sniper] ${sym} réaction sur ${a.cle} sans croisement de l'EMA 9 M15 : écarté`); } }
  }
  /* accumulation + confirmation en M1 pour les setups armés */
  if (!S.armes.length) return out;
  const W60 = m1.slice(-260), e9 = ema(W60, 9), e20 = ema(W60, 20), i = W60.length - 1, b = W60[i], p = W60[i - 1];
  for (const A of [...S.armes]) { const dir = A.dir, ext0 = dir > 0 ? A.z.lo : A.z.hi;
    if (b.t < A.tR + 11 * 6e4) continue;
    if (b.t > A.tR + 180 * 6e4 || (dir > 0 ? b.c < ext0 : b.c > ext0)) { S.armes = S.armes.filter(x => x !== A); continue; }
    const W = W60.slice(i - 12, i), E = e9.slice(i - 12, i); let cr = 0; for (let k = 1; k < 12; k++) if ((W[k].c - E[k]) * (W[k - 1].c - E[k - 1]) < 0) cr++;
    const hi = Math.max(...W.map(x => x.h)), lo = Math.min(...W.map(x => x.l)), rgs = W60.slice(i - 60, i).map(x => x.h - x.l).sort((x, y) => x - y), med = rgs[30] || 0;
    const petits = W.filter(x => Math.abs(x.c - x.o) < 0.6 * (x.h - x.l || 1e-9)).length;
    if (cr < 3 || hi - lo > 6 * med || petits < 6) continue;
    const sweep = dir > 0 ? b.l < lo && b.c > lo && b.c > b.o : b.h > hi && b.c < hi && b.c < b.o;
    const engl = dir > 0 ? b.c > b.o && b.c > p.h && b.o <= p.c && b.c > hi : b.c < b.o && b.c < p.l && b.o >= p.c && b.c < lo;
    if (!sweep && !engl) continue;
    const e = b.c, sl = dir > 0 ? Math.min(lo, b.l) - 0.1 * med : Math.max(hi, b.h) + 0.1 * med, R = Math.abs(e - sl); if (!(R > 0)) continue;
    S.armes = S.armes.filter(x => x !== A); /* un seul essai par setup, comme le backtest */
    const opp = [...A.zones, ...A.zH1].filter(y => (y.type === 'demand') !== (dir > 0)).map(y => dir > 0 ? y.lo : y.hi).filter(v => (v - e) * dir > 0).sort((x, y) => dir * (x - y))[0];
    const oppR = opp != null ? Math.abs(opp - e) / R : null, tp = tpDe(sym);
    const sig = { sym, t: b.t, dir, e, sl, R, tp, conf: sweep ? 'prise de liquidité' : 'englobante', oppR, session: session(b.t), e20: dir > 0 ? e > e20[i] : e < e20[i], zone: A.cle };
    if (!sig.session) { console.log(`[sniper] ${sym} confirmation hors horaires : écarté`); continue; }
    if (oppR != null && oppR < tp) { console.log(`[sniper] ${sym} zone opposée à ${oppR.toFixed(1)}R avant l'objectif ${tp}R : écarté`); continue; }
    out.push(sig);
  }
  return out;
}

/* ---------- rejeu historique (contrôle de cohérence avec le backtest, aucun ordre) ---------- */
if (process.env.REJOUER) {
  const D = JSON.parse(fs.readFileSync(process.env.REJOUER, 'utf8')), lim = +(process.env.REJOUER_N || 6000);
  for (const [sym, X] of Object.entries(D.symboles)) { if (!EPIC[sym]) continue;
    const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })), S = { vues: {}, attente: [], armes: [] }; let occupe = 0, nb = 0;
    const deb = Math.max(3000, m1.length - lim);
    for (let n = deb; n <= m1.length; n++) { const L = m1.slice(Math.max(0, n - 32000), n); for (const s of pas(sym, S, L)) { if (s.t < occupe) continue; nb++;
        let r = null, j = n; for (; j < Math.min(m1.length, n + 480); j++) { const k = m1[j]; if (s.dir > 0 ? k.l <= s.sl : k.h >= s.sl) { r = -1; break; } if (s.dir > 0 ? k.h >= s.e + s.tp * s.R : k.l <= s.e - s.tp * s.R) { r = s.tp; break; } }
        occupe = m1[Math.min(m1.length - 1, j)].t; console.log(JSON.stringify({ sym, t: new Date(s.t).toISOString(), dir: s.dir, conf: s.conf, r })); } }
    console.error(`${sym} : ${nb} entrée(s) sur les ${m1.length - deb} dernières minutes`); }
  return;
}

/* ---------- direct ---------- */
const ETAT = lire(ETAT_F, { ouverts: [], S: {} }), JOURNAL = lire(JOURNAL_F, []);
const DUREE = +(process.env.DUREE_MIN || 340) * 6e4, DEBUT = Date.now();
async function tg(text) {
  console.log('[tg]', text.replace(/\n/g, ' | '));
  /* 23/12 : les alertes (⚠️ ⛔) sont aussi gardées dans l'état du module, pour pouvoir les relire sans les journaux Actions */
  if (/^[⚠⛔]/.test(text) && typeof ETAT === 'object' && ETAT) { ETAT.alertes = [...(ETAT.alertes || []), { t: Date.now(), m: text.slice(0, 300) }].slice(-30); try { sauver('alerte'); } catch (e) { } }
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (tok && chat && !process.env.VERIF) try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: '🎯 Sniper scalping (démo « Test sniper »)\n' + text }) }); } catch (e) { }
}
function sauver(msg) {
  for (const S of Object.values(ETAT.S)) { for (const [k, v] of Object.entries(S.vues || {})) if (Date.now() - v > 10 * 864e5) delete S.vues[k]; }
  const E = { ...ETAT, S: Object.fromEntries(Object.entries(ETAT.S).map(([k, S]) => [k, { vues: S.vues }])) }; /* zones et setups recalculés au démarrage */
  fs.writeFileSync(ETAT_F, JSON.stringify(E, null, 1)); fs.writeFileSync(JOURNAL_F, JSON.stringify(JOURNAL, null, 1));
  if (!process.env.GITHUB_ACTIONS) return;
  try { execSync(`git add ${ETAT_F} ${JOURNAL_F} && (git diff --cached --quiet || git commit -q -m "Sniper : ${msg || 'état'}") && for i in 1 2 3; do git pull -q --rebase -X theirs && git push -q && break; git rebase --abort 2>/dev/null || true; sleep 4; done`, { stdio: 'ignore', shell: '/bin/bash' }); } catch (e) { }
}
let CAP = null, CT = null, CTS = null, CTSYM = {}; const CT_NOMS = { XAUUSD: ['XAUUSD', 'GOLD'], GER40: ['DAXEUR', 'GER40', 'DE40'], BTCUSD: ['BTCUSD'] };
const CT_COMPTE = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')).comptes_ctrader[0].compte; } catch (e) { return null; } })();
async function m1ct(sym, de, a) {
  if (!process.env.CTRADER_CLIENT_ID || !CT_COMPTE) return null;
  try { if (!CT) CT = require('../ctrader.js'); if (!CTS) { CTS = await CT.session(CT_COMPTE, false); CTSYM = {}; }
    if (!CTSYM[sym]) { const s = await CT.findSymbol(CTS, CT_COMPTE, CT_NOMS[sym] || [sym]); if (!s) return null; CTSYM[sym] = s; }
    const out = []; for (let t = de; t < a; t += 3 * 864e5) { out.push(...await CT.trendbars(CTS, CT_COMPTE, CTSYM[sym].symbolId, 1, t, Math.min(a, t + 3 * 864e5))); await sleep(260); }
    const vu = new Set(); return out.filter(b => !vu.has(b.t) && vu.add(b.t)).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c })).sort((x, y) => x.t - y.t);
  } catch (e) { console.error('[sniper] cTrader', sym, e.message); try { CTS && CTS.close(); } catch (e2) { } CTS = null; return null; } }
const DATA = {};
async function charger(sym, now) { /* 22 jours de M1 au démarrage (zones H1), puis les dernières minutes ; uniquement les bougies closes */
  const D = DATA[sym] = DATA[sym] || { B: [] }, de = D.B.length ? D.B[D.B.length - 1].t - 5 * 6e4 : now - 22 * 864e5;
  const n = await m1ct(sym, de, now); if (!n) return null;
  const vu = new Map(D.B.map((b, i) => [b.t, i])); for (const b of n) { if (vu.has(b.t)) D.B[vu.get(b.t)] = b; else D.B.push(b); }
  D.B = D.B.filter(b => b.t > now - 23 * 864e5 && b.t + 6e4 <= now).sort((x, y) => x.t - y.t); return D; }
async function entrer(s, now) {
  const sym = s.sym, acc = await CAP.compte(); if (!CAP.estDemo() || String(acc.id) !== String(C.capital_compte_id)) { await tg(`⛔ Refus : compte actif ${acc.id}, attendu « Test sniper ». Aucun ordre.`); return; }
  if (ETAT.ouverts.some(o => o.symbole === sym)) { console.log('[sniper] déjà une position sur', sym); return; }
  if (now - (s.t + 6e4) > 3 * 6e4) { console.log('[sniper] signal trop ancien'); return; }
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
  const e = +r.level || px, tr = { id: `${sym}|${s.t}|${s.dir}`, symbole: sym, epic, sens, dir: s.dir, t: now, e, sl, R: Math.abs(e - sl), tp, tp_r: s.tp, dealId: id, taille: T.taille, risque: +risque.toFixed(2), fin: now + 8 * 36e5, conf: s.conf, oppR: s.oppR, e20: s.e20, zone: s.zone };
  ETAT.ouverts.push(tr);
  await tg(`${s.dir > 0 ? '🔵 ACHAT' : '🔴 VENTE'} ${sym} à ${fmt(e, sym)} (${heureR(now)}) — réaction M15 + EMA 9, accumulation M1, ${s.conf}\n⛔ Stop ${fmt(sl, sym)} · risque ${risque.toFixed(0)} $ (${C.risque_pct} %)\n🎯 TP ${fmt(tp, sym)} (${s.tp}R)${s.oppR != null ? ` · zone opposée à ${s.oppR.toFixed(1)}R` : ''}`);
  sauver(`entrée ${sym} ${sens}`);
}
async function gerer(now) {
  if (!ETAT.ouverts.length) return;
  const P = await CAP.positions(), vivants = new Set(P.map(p => p.position && p.position.dealId));
  for (const tr of [...ETAT.ouverts]) {
    const mk = await CAP.marche(tr.epic), prix = tr.dir > 0 ? mk.bid : mk.offer; let sortie = null, pourquoi = '';
    if (!vivants.has(tr.dealId)) { sortie = tr.dir * (prix - tr.tp) >= -0.3 * tr.R ? tr.tp : tr.sl; pourquoi = sortie === tr.tp ? 'objectif atteint' : 'stop touché'; }
    else if (now >= tr.fin) { try { await CAP.fermer(tr.dealId); sortie = prix; pourquoi = 'fermeture au bout de 8 h'; } catch (e) { console.error('[sniper] fermeture', e.message); } }
    if (sortie == null) continue;
    const r = tr.dir * (sortie - tr.e) / tr.R; JOURNAL.push({ ...tr, clos: now, sortie, r: +r.toFixed(2), usd: +(r * tr.risque).toFixed(2) }); ETAT.ouverts = ETAT.ouverts.filter(x => x !== tr);
    let solde = ''; try { solde = ` · solde ${(await CAP.compte()).solde.toFixed(0)} $`; } catch (e) { }
    const tot = JOURNAL.reduce((a, x) => a + x.r, 0);
    await tg(`🏁 ${tr.symbole} ${tr.sens} ${fmt(tr.e, tr.symbole)} : ${pourquoi}, ${r >= 0 ? '+' : ''}${r.toFixed(2)}R (estimation)\nModule : ${JOURNAL.length} trade(s), total ${tot >= 0 ? '+' : ''}${tot.toFixed(1)}R${solde}`);
    sauver(`clôture ${tr.symbole} ${r.toFixed(2)}R`);
  }
}
(async () => {
  if (!C.actif) { console.log('module sniper désactivé'); return; }
  if (!C.capital_compte_id) { console.log('[sniper] compte démo « Test sniper » pas encore renseigné : aucun ordre'); return; }
  process.env.CAPITAL_ACCOUNT_ID = C.capital_compte_id; CAP = require('../capital_exec.js');
  if (!CAP.ready()) { console.log('secrets Capital.com manquants'); return; }
  const acc = await CAP.compte(); console.log(`[sniper] compte ${acc.id} · solde ${acc.solde} · démo ${CAP.estDemo()}`);
  if (String(acc.id) !== String(C.capital_compte_id) || !CAP.estDemo()) { await tg(`⛔ Démarrage refusé : compte actif ${acc.id}, attendu « Test sniper » ${C.capital_compte_id}.`); return; }
  if (!ETAT.annonce_demarrage) { ETAT.annonce_demarrage = Date.now(); await tg(`Module démarré (solde ${acc.solde.toFixed(0)} $).\n${C.actifs.join(', ')} · zone M15 + réaction avec EMA 9, accumulation M1, prise de liquidité ou englobante · TP ${C.actifs.map(s => `${s} ${tpDe(s)}R`).join(', ')} · risque ${C.risque_pct} % · horaires 9-11 h, 13-15 h, 15 h 30-18 h (Paris).`); sauver('démarrage'); }
  let derniere = 0;
  while (Date.now() - DEBUT < DUREE) {
    const now = Date.now();
    try {
      await gerer(now);
      const m = Math.floor(now / 6e4) * 6e4; /* une analyse par bougie M1 close, 8 s après la clôture */
      if (m !== derniere && now - m >= 8e3) { derniere = m;
        for (const sym of C.actifs) { try { const D = await charger(sym, now); if (!D) continue; const S = ETAT.S[sym] = ETAT.S[sym] || { vues: {} }; S.attente = S.attente || []; S.armes = S.armes || [];
            for (const s of pas(sym, S, D.B)) await entrer(s, now); } catch (e) { console.error('[sniper]', sym, e.message); } } }
    } catch (e) { console.error('[sniper]', e.message); }
    await sleep(5000);
  }
  sauver('fin de boucle'); try { CTS && CTS.close(); } catch (e) { }
})();
