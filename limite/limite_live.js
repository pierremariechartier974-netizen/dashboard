#!/usr/bin/env node
/* Module « ordre limite au bord de la zone » — test demandé par Pierre le 15/12, compte démo Capital.com « Test ordre limit » UNIQUEMENT.
   Backtest 2 ans conditions réelles (M1 Alpine, 3 échantillons) : 4× plus de trades que l'entrée M15 confirmée, +0,21R/trade,
   environ +97 à +122 % en 2 ans à 1 %, mais creux d'environ −30 % : d'où un compte de test séparé, sans toucher à Alpine ni au bot principal.
   Règles (identiques au backtest) :
   - zones 4-5★ envoyées par le scan (signals/zones_limite.json), y compris avec un obstacle avant 2R ;
   - entrée au 1er contact avec la zone (équivalent d'un ordre limite au bord), au marché ;
   - stop au-delà de TOUTE la zone (+10 % de sa hauteur) ;
   - pas d'entrée en session asiatique (4 h – 11 h La Réunion), dans les 15 min avant une kill zone, d'1 h avant à 30 min après une annonce forte ;
   - risque 1 %, 0,5 % si contre la structure H4, contre l'EMA200 H1 ou flux contraire ; limite du jour −2,5 % (pertes + risque ouvert) ;
   - gestion normale : 25 % à 2R, break-even à 1,5R, le reste suit les cibles (stop sur la cible précédente), 72 h maxi ;
     contre-tendance (H4 contraire ou trade inverse ouvert) : 50 % à 1R + break-even, le reste à la 1re cible ;
     volatilité implicite haute (or, BTC, pétrole) : break-even à 1R, tout à 3R.
   Tourne en boucle (~5 h 40) puis le workflow se relance. */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const CONF_ALL = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')), C = CONF_ALL.limite_bord;
process.env.CAPITAL_ACCOUNT_ID = C.capital_compte_id; /* avant tout appel : la session Capital.com bascule sur « Test ordre limit » */
const CAP = require('../capital_exec.js'), ENGINE = require('../engine.js');
const ETAT_F = path.join('signals', 'limite_etat.json'), JOURNAL_F = path.join('signals', 'limite_trades.json'), ZONES_F = path.join('signals', 'zones_limite.json');
const lire = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const ETAT = lire(ETAT_F, { ouverts: [], zones: {} }), JOURNAL = lire(JOURNAL_F, []);
const RULES = lire(path.join('signals', 'rules.json'), {});
const DUREE = +(process.env.DUREE_MIN || 340) * 6e4, DEBUT = Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const heureR = t => new Date(t).toLocaleTimeString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit' });
const DEC = { EURUSD: 5, GBPUSD: 5, USDJPY: 3, BTCUSD: 0, GER40: 1, USOIL: 2, XAUUSD: 2 }, fmt = (x, s) => (+x).toFixed(DEC[s] ?? 2);
const jourR = t => Math.floor((t + 4 * 36e5) / 864e5);

async function tg(text) {
  console.log('[tg]', text.replace(/\n/g, ' | '));
  /* 23/12 : les alertes (⚠️ ⛔) sont aussi gardées dans l'état du module, pour pouvoir les relire sans les journaux Actions */
  if (/^[⚠⛔]/.test(text) && typeof ETAT === 'object' && ETAT) { ETAT.alertes = [...(ETAT.alertes || []), { t: Date.now(), m: text.slice(0, 300) }].slice(-30); try { sauver('alerte'); } catch (e) { } }
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (tok && chat && !process.env.VERIF) try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: '🧪 Ordre limite (démo « Test ordre limit »)\n' + text }) }); } catch (e) { }
}
function sauver(msg) {
  fs.writeFileSync(ETAT_F, JSON.stringify(ETAT, null, 1)); fs.writeFileSync(JOURNAL_F, JSON.stringify(JOURNAL, null, 1));
  if (!process.env.GITHUB_ACTIONS) return;
  try { execSync(`git add ${ETAT_F} ${JOURNAL_F} && (git diff --cached --quiet || git commit -q -m "Ordre limite : ${msg || 'état'}") && for i in 1 2 3; do git pull -q --rebase -X theirs && git push -q && break; git rebase --abort 2>/dev/null; sleep 4; done`, { stdio: 'ignore', shell: '/bin/bash' }); } catch (e) { }
}
function rafraichir() { if (process.env.GITHUB_ACTIONS) try { execSync('git pull -q --rebase --autostash -X theirs', { stdio: 'ignore' }); } catch (e) { try { execSync('git rebase --abort', { stdio: 'ignore' }); } catch (e2) { } } }

/* volatilité implicite haute (même règle que la veille) */
const ivHaute = sym => { try { const L = JSON.parse(fs.readFileSync(path.join('signals', 'iv.json'), 'utf8'))[sym]; if (!L || L.length < 30) return false;
  const [t, iv] = L[L.length - 1]; if (Date.now() - t > 4 * 864e5) return false; const H = L.filter(x => x[0] < t && x[0] > t - 90 * 864e5).map(x => x[1]).sort((a, b) => a - b); if (H.length < 20) return false;
  return iv > 1.15 * H[H.length >> 1]; } catch (e) { return false; } };

/* ---------- entrée ---------- */
async function examiner(Z, now) {
  const dir = Z.sens === 'ACHAT' ? 1 : -1, lo = Z.zone[0], hi = Z.zone[1], w = hi - lo, sym = Z.symbole;
  const fini = m => { ETAT.zones[Z.cle + '|' + Z.t] = { t: now, issue: m }; console.log(`[limite] ${sym} ${Z.sens} ${lo}–${hi} : ${m}`); return null; };
  if (now > (Z.fin_veille || Z.t + 6 * 36e5)) return fini('fin de la fenêtre sans contact');
  if (!(C.actifs || []).includes(sym)) return fini('actif non suivi par le module');
  const mk = await CAP.marche(Z.epic), px = dir > 0 ? mk.offer : mk.bid, mid = (mk.bid + mk.offer) / 2;
  let sl = dir > 0 ? lo - 0.1 * w : hi + 0.1 * w;
  if (dir > 0 ? mid <= sl : mid >= sl) return fini('zone traversée (au-delà du stop) avant l\'entrée');
  const contact = dir > 0 ? mid <= hi : mid >= lo; if (!contact) return null; /* pas encore touchée : on attend */
  /* filtres au moment du contact (comme le backtest : un contact refusé ne se rattrape pas) */
  const h = new Date(now).getUTCHours(), SA = (RULES.entree || {}).sans_asie_utc || [0, 7];
  if (h >= SA[0] && h < SA[1]) return fini('contact en session asiatique');
  const kz = ENGINE.killzones(now).avant; if (kz) { console.log(`[limite] ${sym} ${Z.sens} ${lo}–${hi} : kill zone de ${kz.nom} dans ${kz.dans} min, contact remis à l'ouverture`); return null; } /* 16/12 : zone reprise dès l'ouverture de la kill zone */
  const ann = (Z.annonces || []).find(a => now >= a - 60 * 6e4 && now <= a + 30 * 6e4); if (ann) return fini(`annonce forte à ${heureR(ann)}`);
  const V = Z.variables || {}, inverse = ETAT.ouverts.some(o => o.symbole === sym && o.dir !== dir);
  if (V.htf_contre && RULES.contre_tendance === false) return fini('contre-tendance coupée');
  const raisons = []; if (V.htf_contre) raisons.push('contre H4'); if (V.ema200_h1_aligne === 0) raisons.push('contre EMA200 H1'); if (V.flux_contre) raisons.push('flux contre'); if (inverse) raisons.push('trade inverse ouvert');
  const contre = !!V.htf_contre || inverse, iv = !contre && ['XAUUSD', 'BTCUSD', 'USOIL'].includes(sym) && ivHaute(sym);
  if (iv && C.sans_iv_haute !== false) return fini('volatilité implicite haute : aucun avantage sur 2 ans (−0,01R/trade sur 354 contacts)'); /* 19/12 : bilan hebdo + backtest 2 ans */
  const acc = await CAP.compte(); if (!CAP.estDemo() || String(acc.id) !== String(C.capital_compte_id)) { await tg(`⛔ Refus : le compte actif n'est pas « Test ordre limit » (${acc.id}). Aucun ordre.`); return fini('mauvais compte'); }
  const facteur = raisons.length ? 0.5 : 1, risque = acc.solde * (C.risque_pct || 1) / 100 * facteur;
  /* limite du jour : pertes clôturées du jour + risque ouvert (trades pas encore au BE) + ce trade */
  const perdu = -Math.min(0, JOURNAL.filter(x => jourR(x.clos) === jourR(now)).reduce((a, x) => a + (x.usd || 0), 0)), ouvert = ETAT.ouverts.filter(o => !o.be).reduce((a, o) => a + o.risque, 0);
  if ((perdu + ouvert + risque) / acc.solde * 100 > (C.perte_max_jour_pct || 2.5)) return fini(`limite du jour (${(perdu / acc.solde * 100).toFixed(1)} % perdus, ${ouvert.toFixed(0)} $ en risque)`);
  if (ETAT.ouverts.length >= (C.max_ouverts || 6)) return null; /* on attend qu'une place se libère */
  /* cibles : obstacles au-delà de 2R (zones opposées, liquidité, murs gamma) ; sinon extensions 3R et 5R */
  /* 29/12 (Pierre, backtest 2 ans EUR/USD : +61R → +76R, positif les deux années) : stop ramené entre 10 et 20 pips depuis le prix d'entrée (risque en $ inchangé) */
  { const B = ((CONF_ALL.stop_bornes_pips || {})[sym] || {}).limite; if (B) { const pip = sym.endsWith('JPY') ? 0.01 : 0.0001, d0 = Math.abs(px - sl) / pip, d1 = Math.min(B[1] ?? Infinity, Math.max(B[0] ?? 0, d0));
    if (Math.abs(d1 - d0) > 0.05) { console.log(`[limite] ${sym} : stop ${d0.toFixed(1)} pips ramené à ${d1.toFixed(1)} pips (règle du 29/12)`); sl = px - dir * d1 * pip; } } }
  let R = Math.abs(px - sl);
  const cibles = () => { const L = (Z.obstacles || []).map(o => o.p).filter(p => (p - px) * dir >= 2 * R).sort((a, b) => dir * (a - b)).filter((p, i, a) => i === 0 || Math.abs(p - a[i - 1]) > 0.25 * R); return L.length ? L.slice(0, 6) : [3, 5].map(k => px + dir * k * R); };
  const T0 = await CAP.taille(Z.epic, risque, 1, 1), fx = T0.devise === 'EUR' && acc.devise === 'USD' ? (Z.eurusd || 1.08) : 1;
  let stop = sl, T, jambes = [], CIB;
  for (let essai = 0; essai < 3; essai++) {
    R = Math.abs(px - stop); CIB = cibles();
    T = await CAP.taille(Z.epic, risque, R, fx); if (!(T.taille >= T.min)) return fini(`taille trop petite (${T.taille})`);
    const pas = T.step || T.min, arr = x => +(Math.floor(x / pas + 1e-9) * pas).toFixed(6);
    const part1 = contre ? 0.5 : iv ? 0 : 0.25, r1 = contre ? 1 : 2, t1 = part1 ? arr(T.taille * part1) : 0, t2 = +(T.taille - t1).toFixed(6);
    const legs = t1 >= T.min && t2 >= T.min ? [[t1, px + dir * r1 * R, 'TP1'], [t2, iv ? px + dir * 3 * R : contre ? CIB[0] : CIB[CIB.length - 1], 'reste']] : [[T.taille, iv ? px + dir * 3 * R : CIB[CIB.length - 1], 'reste']];
    const d = DEC[sym] ?? 2; jambes = []; let reessai = false;
    for (const [taille, tp, nom] of legs) {
      try { const c = await CAP.ouvrir(Z.epic, Z.sens, taille, +stop.toFixed(d), +tp.toFixed(d)); const id = c.affectedDeals && c.affectedDeals[0] ? c.affectedDeals[0].dealId : c.dealId;
        if (c.dealStatus !== 'ACCEPTED' || !id) { await tg(`⚠️ ${sym} : ordre ${nom} refusé (${c.reason || c.dealStatus})`); continue; }
        jambes.push({ nom, taille, tp: +tp.toFixed(d), dealId: id, niveau: +c.level || px, garanti: !!c.garanti });
      } catch (e) { const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/.exec(e.message);
        if (mm && !jambes.length && essai < 2) { stop = +mm[2] - dir * 0.15 * w; reessai = true; break; } /* distance minimale imposée : stop un peu plus loin, taille recalculée */
        await tg(`⚠️ ${sym} : ordre ${nom} en échec (${e.message})`); }
    }
    if (!reessai) break;
  }
  if (!jambes.length) return fini('ordres refusés');
  const e = jambes[0].niveau, tr = { reprise: !!(ETAT.reprises || {})[Z.cle + '|' + Z.t], id: Z.cle + '|' + Z.t, symbole: sym, epic: Z.epic, sens: Z.sens, dir, t: now, e, sl: stop, stop, R: Math.abs(e - stop), cibles: CIB, k: 0,
    gestion: contre ? 'contre' : iv ? 'iv' : 'normale', be: false, maxFav: 0, fin: now + 72 * 36e5, jambes, risque: +risque.toFixed(2), zone: Z.zone, raisons };
  ETAT.ouverts.push(tr); ETAT.zones[tr.id] = { t: now, issue: 'trade' };
  const G = tr.gestion === 'contre' ? `50 % à 1R (${fmt(e + dir * tr.R, sym)}) + break-even, reste à ${fmt(CIB[0], sym)}` : tr.gestion === 'iv' ? `volatilité implicite haute : break-even à 1R, tout à 3R (${fmt(e + dir * 3 * tr.R, sym)})` : `25 % à 2R (${fmt(e + dir * 2 * tr.R, sym)}), break-even à 1,5R, le reste suit les cibles : ${CIB.map(p => fmt(p, sym)).join(' · ')}`;
  await tg(`${dir > 0 ? '🔵 ACHAT' : '🔴 VENTE'} ${sym} à ${fmt(e, sym)} (${heureR(now)}) — contact avec la zone ${fmt(Z.zone[0], sym)}–${fmt(Z.zone[1], sym)} ${Z.etoiles ? '★'.repeat(Z.etoiles) : ''}\n⛔ Stop ${fmt(stop, sym)} (derrière toute la zone) · risque ${risque.toFixed(0)} $ (${facteur} %${raisons.length ? ' : ' + raisons.join(', ') : ''})\n${G}`);
  sauver(`entrée ${sym} ${Z.sens}`);
  /* 19/12 (Pierre) : même entrée sur les comptes principaux (démo « Account » : or, BTC ; Alpine : or) à 0,25 % de risque */
  const VP = C.vers_principal || {};
  const EXJ = JSON.parse(fs.readFileSync('execution.json', 'utf8')), LT = [...(EXJ.comptes_test || []), ...(EXJ.comptes_ctrader || []).filter(a => a.actif !== false)].flatMap(P => P.limite || []); /* 21/12 : + comptes cTrader (Upcomers) */
  if (VP.actif && ([...(VP.demo || []), ...(VP.alpine || []), ...LT]).includes(sym) && !process.env.SIMULATION) {
    const SIG = { cle: Z.cle, t: now, symbole: sym, sens: Z.sens, entree: +e.toFixed(DEC[sym] ?? 2), stop: +stop.toFixed(DEC[sym] ?? 2), zone: Z.zone, epic: Z.epic, eurusd: Z.eurusd, etoiles: Z.etoiles, variables: Z.variables, obstacles: Z.obstacles, dec: DEC[sym] ?? 2, risque_facteur: (VP.risque_pct || 0.25) * facteur };
    await new Promise(res => require('child_process').execFile('node', [path.join(__dirname, 'vers_principal.js')], { env: { ...process.env, SIG_LIMITE: JSON.stringify(SIG) }, timeout: 180000 }, (err, out, errout) => { if (err) console.error('[limite] vers comptes principaux :', (errout || err.message).slice(0, 200)); res(); }));
  }
  return tr;
}

/* ---------- gestion des trades ouverts ---------- */
const kzAvant30 = t => { const E = require('../engine.js'), a = E.killzones(t), b = E.killzones(t + 30 * 6e4); return b.londres && !a.londres ? 'Londres' : b.us && !a.us ? 'New York' : null; }; /* 16/12 : 30 min avant une kill zone */

async function gerer(now) {
  if (!ETAT.ouverts.length) return;
  const P = await CAP.positions(), vivants = new Map(P.map(p => [p.position && p.position.dealId, p]));
  for (const tr of [...ETAT.ouverts]) {
    const mk = await CAP.marche(tr.epic), prix = tr.dir > 0 ? mk.bid : mk.offer, R = tr.R, d = DEC[tr.symbole] ?? 2;
    let ext = prix; try { const j = await CAP.api('GET', `/api/v1/prices/${tr.epic}?resolution=MINUTE&max=3`); for (const p of j.prices || []) ext = tr.dir > 0 ? Math.max(ext, p.highPrice.bid) : Math.min(ext, p.lowPrice.ask); } catch (e) { }
    tr.maxFav = Math.max(tr.maxFav, tr.dir * (ext - tr.e) / R);
    for (const j of tr.jambes) if (!j.ferme && !vivants.has(j.dealId)) { j.ferme = now; j.sortie = j.tp != null && tr.dir * (ext - j.tp) >= 0 ? j.tp : tr.stop; }
    const ouvertes = tr.jambes.filter(j => !j.ferme);
    /* nouveau stop : break-even, puis cible précédente quand une cible est franchie */
    let niveau = null;
    const beR = tr.gestion === 'normale' ? (RULES.be_r || 1.5) : 1;
    const kzS = kzAvant30(now), cur = tr.dir * (prix - tr.e) / R;
    if (kzS && cur >= 1 && !tr.kz_tp1) { const j1 = tr.jambes.find(j => j.nom === 'TP1' && !j.ferme); tr.kz_tp1 = true; if (j1) { try { await CAP.fermer(j1.dealId); j1.ferme = now; j1.sortie = prix; await tg(`⏰ ${tr.symbole} ${tr.sens} à ${cur.toFixed(1)}R, kill zone de ${kzS} dans moins de 30 min : TP1 encaissé maintenant.`); } catch (e) { } } }
    if (!tr.be && ((kzS && cur >= 0.3) || tr.maxFav >= beR || (tr.gestion === 'contre' && tr.jambes.some(j => j.nom === 'TP1' && j.ferme)))) { niveau = tr.e + tr.dir * 1.1 * Math.abs(mk.offer - mk.bid); tr.be = true; if (kzS && tr.maxFav < beR) tr.kz_be = now; if (kzS && tr.maxFav < beR) await tg(`⏰ ${tr.symbole} ${tr.sens} en gain, kill zone de ${kzS} dans moins de 30 min : stop au break-even.`); }
    if (tr.gestion === 'normale') while (tr.k < tr.cibles.length && tr.dir * (ext - tr.cibles[tr.k]) >= 0) { const nv = tr.k === 0 ? tr.e + tr.dir * R : tr.cibles[tr.k - 1]; if (niveau == null || tr.dir * (nv - niveau) > 0) niveau = nv; tr.k++; }
    if (niveau != null && tr.dir * (niveau - tr.stop) > 0 && ouvertes.length) {
      for (const j of ouvertes) { try { await CAP.stopAuPrix(j.dealId, +niveau.toFixed(d), j.tp ?? undefined, j.garanti); } catch (e) {
        const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/.exec(e.message); console.error('[limite] stop', e.message);
        if (mm) { const lim = +mm[2] - tr.dir * Math.abs(mk.offer - mk.bid); if (tr.dir * (lim - tr.stop) > 0) try { await CAP.stopAuPrix(j.dealId, +lim.toFixed(d), j.tp ?? undefined, j.garanti); niveau = lim; } catch (e2) { } } } }
      if (tr.dir * (niveau - tr.stop) > 0) { tr.stop = niveau; await tg(`🔒 ${tr.symbole} ${tr.sens} ${fmt(tr.e, tr.symbole)} : stop avancé à ${fmt(niveau, tr.symbole)} (${(tr.dir * (niveau - tr.e) / R).toFixed(1)}R)`); sauver('stop'); }
    }
    if (now >= tr.fin && ouvertes.length) { for (const j of ouvertes) { try { await CAP.fermer(j.dealId); j.ferme = now; j.sortie = prix; } catch (e) { } } }
    if (tr.jambes.every(j => j.ferme)) {
      const tot = tr.jambes.reduce((a, j) => a + j.taille, 0), r = tr.jambes.reduce((a, j) => a + j.taille / tot * tr.dir * (j.sortie - tr.e) / R, 0);
      const fin = { ...tr, clos: now, r: +r.toFixed(2), usd: +(r * tr.risque).toFixed(2) }; JOURNAL.push(fin); ETAT.ouverts = ETAT.ouverts.filter(x => x !== tr);
      if (tr.kz_be && !tr.reprise && r > -0.2) { delete ETAT.zones[tr.id]; (ETAT.reprises = ETAT.reprises || {})[tr.id] = now; await tg(`🔁 ${tr.symbole} ${tr.sens} sorti au break-even avant la kill zone : la zone reste surveillée, nouvelle entrée au prochain contact.`); } /* 16/12 */
      const acc = await CAP.compte(), T = JOURNAL.reduce((a, x) => a + x.r, 0);
      await tg(`🏁 ${tr.symbole} ${tr.sens} ${fmt(tr.e, tr.symbole)} clôturé : ${r >= 0 ? '+' : ''}${r.toFixed(2)}R (estimation ; plus loin atteint ${tr.maxFav.toFixed(1)}R)\nModule : ${JOURNAL.length} trade(s), total ${T >= 0 ? '+' : ''}${T.toFixed(1)}R · solde du compte ${acc.solde.toFixed(0)} $`);
      sauver(`clôture ${tr.symbole} ${r.toFixed(2)}R`);
    }
  }
}

(async () => {
  if (!C || !C.actif) { console.log('module ordre limite désactivé'); return; }
  if (!CAP.ready()) { console.log('secrets Capital.com manquants'); return; }
  const acc = await CAP.compte(); console.log(`[limite] compte ${acc.id} · solde ${acc.solde} ${acc.devise} · démo ${CAP.estDemo()}`);
  if (String(acc.id) !== String(C.capital_compte_id) || !CAP.estDemo()) { await tg(`⛔ Démarrage refusé : compte actif ${acc.id}, attendu « Test ordre limit » ${C.capital_compte_id}.`); return; }
  if (!ETAT.annonce_demarrage) { ETAT.annonce_demarrage = Date.now(); await tg(`Module démarré sur « Test ordre limit » (solde ${acc.solde.toFixed(0)} $).\nEntrée au 1er contact avec les zones 4-5★ du scan, stop derrière toute la zone, risque ${C.risque_pct} %, gestion du bot principal. Pas d'entrée 4 h – 11 h, ni avant une kill zone ou une annonce forte.`); sauver('démarrage'); }
  let dernierPull = 0;
  while (Date.now() - DEBUT < DUREE) {
    const now = Date.now();
    try {
      if (now - dernierPull > 60e3) { rafraichir(); dernierPull = now; }
      await gerer(now);
      const Z = lire(ZONES_F, []).filter(z => z.t > now - 12 * 36e5 && !ETAT.zones[z.cle + '|' + z.t]), n0 = Object.keys(ETAT.zones).length;
      for (const z of Z) { try { await examiner(z, now); } catch (e) { console.error('[limite] zone', z.symbole, e.message); } }
      if (Object.keys(ETAT.zones).length !== n0) sauver('zones');
    } catch (e) { console.error('[limite]', e.message); }
    await sleep(ETAT.ouverts.length ? 15000 : 20000);
  }
  /* ménage : zones traitées de plus de 3 jours */
  for (const [k, v] of Object.entries(ETAT.zones)) if (Date.now() - v.t > 3 * 864e5) delete ETAT.zones[k];
  for (const [k, v] of Object.entries(ETAT.reprises || {})) if (Date.now() - v > 3 * 864e5) delete ETAT.reprises[k];
  sauver('fin de boucle');
})();
