#!/usr/bin/env node
/* Scan automatique SDO : détecte les setups, suit leurs résultats et envoie les alertes Telegram.
   Usage : node scan.js <entree.json>   (écrit signals/history.json et signals/status.json)
   Variables : TELEGRAM_TOKEN (secret GitHub), TELEGRAM_CHAT_ID (optionnel, sinon découvert via le bot). */
const fs = require('fs'), path = require('path');
const SDO = require('./sdo.js');
const IN = JSON.parse(fs.readFileSync(process.argv[2] || '/tmp/scan_in.json', 'utf8'));
const DIR = 'signals', HIST = path.join(DIR, 'history.json'), STAT = path.join(DIR, 'status.json'), CHAT = path.join(DIR, 'telegram_chat.txt');
fs.mkdirSync(DIR, { recursive: true });
const hist = fs.existsSync(HIST) ? JSON.parse(fs.readFileSync(HIST, 'utf8')) : [];
const now = IN.maintenant || Date.now();
/* alerte TradingView (workflow alerte-tv) : { sym, prix, sens, texte } → analyse de cette seule zone, rien d'autre */
const TV = process.env.ALERTE_TV ? (() => { try { return JSON.parse(process.env.ALERTE_TV); } catch (e) { return null; } })() : null;
const TVR = [];
/* base des signaux : compte Alpine 5 000 $ pour les lots affichés (1 % de risque par trade) ; limite du bot 2,5 % par jour */
/* lots affichés dans les messages : compte Alpine Funded Standard 5 000 $ (tailles de contrat Alpine : DAXEUR 10 €/point, WTIUSD 1 000 barils) */
const BASE = { nom: 'Alpine 5 000 $', cap: 5000, perte_max_jour_pct: 3 };
const CFG = { XAUUSD: { name: 'Or', cap: BASE.cap, acct: BASE.nom, cs: 100, curs: ['USD'] }, EURUSD: { name: 'EUR/USD', cap: BASE.cap, acct: BASE.nom, cs: 100000, curs: ['EUR', 'USD'] },
  GER40: { name: 'DAX', cap: BASE.cap, acct: BASE.nom, cs: 10, curs: ['EUR', 'USD'], eur: true }, BTCUSD: { name: 'BTC', cap: BASE.cap, acct: BASE.nom, cs: 1, curs: ['USD'] },
  /* ajoutés le 10/12/2026 après exploration (backtest 60 j, filtre qualité) : pétrole WTI +2,1R/trade, AUD/USD +1,0R/trade */
  USOIL: { name: 'Pétrole WTI', cap: BASE.cap, acct: BASE.nom, cs: 1000, curs: ['USD'] } }; /* AUDUSD retiré le 15/12 (Pierre ne le trade pas) */
const RISK_PCT = 1, MIN_RR = 2, MIN_ETOILES = 4, MEMOIRE_J = 5, NEWS_BEFORE = 60, NEWS_AFTER = 15, NEWS_AFTER_FED = 30, EXPIRE_H = 24;
const fmt = (v, d) => v == null ? '—' : (+v).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const hm = t => new Date(t).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' });
const toBars = a => (a || []).map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] }));

/* ---------- détection d'un setup (moteur partagé avec le backtest) ---------- */
const ENGINE = require('./engine.js');
let CONTRE_ACTIF = true; try { CONTRE_ACTIF = JSON.parse(fs.readFileSync(path.join(DIR, 'rules.json'), 'utf8')).contre_tendance !== false; } catch (e) { }
const RULES = fs.existsSync(path.join(DIR, 'rules.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'rules.json'), 'utf8')).conditions : ENGINE.DEFAULT_RULES;
const MODEL = fs.existsSync(path.join(DIR, 'model.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'model.json'), 'utf8')) : null;
/* séries intermarché (DXY, taux 10 ans, S&P 500, Nasdaq, VIX) en M5 */
const CORR = {}; for (const [k, v] of Object.entries(IN.correlations || {})) CORR[k] = toBars(v);
function detect(sym, A, ctx, news) {
  const m5 = toBars(A.m5), h1 = toBars(A.h1), d = A.decimales, C = CFG[sym];
  if (m5.length < 60 || h1.length < 200) return { reason: 'données insuffisantes' };
  if (now - m5[m5.length - 1].t > 40 * 60e3) return { reason: 'marché fermé ou données en retard' };
  const P = m5[m5.length - 1].c, sd = SDO.analyze(h1, P);
  if (!sd) return { reason: 'zones SDO indisponibles' };
  const macro = ctx && ctx.actifs && ctx.actifs[sym] ? ctx.actifs[sym] : null;
  const hr = +new Date(now).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Indian/Reunion' });
  const h4 = SDO.resample(h1, 4);
  const r = ENGINE.findSetups(m5, sd, { bias4: ENGINE.lastBOS(h4, 2), bias1: ENGINE.lastBOS(h1, 3), mb: macro && macro.biais ? macro.biais.score : 0, walls: macro && macro.gamma ? macro.gamma.murs : [], minRR: MIN_RR, hourReunion: hr, ind: ENGINE.htf(h1, h4), rules: RULES, sym, corr: CORR, flux: A.flux || null });
  const why = r.why.slice();
  r.cands.forEach(c => { const sd_ = c.dir > 0 ? 'achat' : 'vente'; if (c.against) why.push('contre la structure HTF et le biais macro'); else if (!c.base) why.push(`setup ${sd_} avec seulement ${c.f.nb_confirmations} confirmation(s) en plus`); else if (c.echec) why.push(`setup ${sd_} écarté par les règles apprises : ${c.echec.libelle || c.echec.v}`); });
  let best = r.cands.filter(c => c.strict);
  if (MODEL && (MODEL.actif || MODEL.affichage)) best.forEach(c => c.p = ENGINE.predict(MODEL, c.f));
  if (MODEL && MODEL.actif) {
    const low = best.filter(c => c.p < MODEL.seuil); low.forEach(c => why.push(`setup filtré par le modèle (probabilité ${Math.round(c.p * 100)} %)`));
    best = best.filter(c => c.p >= MODEL.seuil);
  }
  if (!best.length) return { reason: why.length ? why.slice(0, 2).join(' ; ') : 'aucun setup', prix: P };
  const s = best.sort((a, b) => (b.p || 0) - (a.p || 0) || b.score - a.score)[0];
  s.conf = s.conf.map(t => t.replace(/(\d+\.\d+)/g, m => fmt(+m, d)));
  const usd = C.cap * RISK_PCT / 100, eurusd = ctx && ctx.actifs && ctx.actifs.EURUSD ? ctx.actifs.EURUSD.prix_reference : 1.08;
  s.usd = usd; s.lots = usd / (C.eur ? eurusd : 1) / (s.risk * C.cs);
  if (news.lock) return { reason: `setup trouvé mais annonce ${news.lock.cur} ${news.lock.title} à ${hm(news.lock.t)} : pas de trade`, prix: P };
  return { setup: s, prix: P, d };
}

/* ---------- annonces ---------- */
function newsFor(sym) {
  const cs = CFG[sym].curs, ev = (IN.annonces || []).filter(e => cs.includes(e.cur));
  const nyDay = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(t);
  /* pas de trade d'1 h avant à 15 min après une annonce forte (30 min après la Fed) ; le reste de la journée reste ouvert, même un jour de Fed */
  const fedT = e => /Federal Funds Rate|FOMC|Fed Chair|Powell/i.test(e.title);
  const lock = ev.find(e => e.imp === 'High' && now >= e.t - NEWS_BEFORE * 6e4 && now <= e.t + (fedT(e) ? NEWS_AFTER_FED : NEWS_AFTER) * 6e4);
  const next = ev.find(e => e.imp === 'High' && e.t > now);
  return { lock, next };
}

/* ---------- suivi des signaux ouverts ---------- */
function track(s) {
  if (s.gestion === 'suivi' && s.cibles) return trackSuivi(s);
  const A = IN.actifs[s.symbole]; if (!A) return null;
  const B = toBars(A.m5).filter(b => b.t > s.t), dir = s.sens === 'ACHAT' ? 1 : -1, hit = (b, p) => dir > 0 ? b.h >= p : b.l <= p, stop = (b, p) => dir > 0 ? b.l <= p : b.h >= p;
  let st = s.etapes || 0, sl = st >= 1 ? s.entree : s.stop, ev = null;
  for (const b of B) {
    if (stop(b, sl)) { ev = st === 0 ? 'stop' : st === 1 ? 'break-even après TP1' : 'break-even après TP2'; break; }
    if (st < 1 && hit(b, s.tp1)) { st = 1; sl = s.entree; }
    if (st < 2 && hit(b, s.tp2)) st = 2;
    if (st < 3 && hit(b, s.tp3)) { st = 3; ev = 'TP3 atteint'; break; }
  }
  const r3 = Math.abs(s.tp3 - s.entree) / Math.abs(s.entree - s.stop), R = { 0: -1, 1: 0.25, 2: 0.25 + 0.55 * 2, 3: 0.25 + 1.1 + 0.2 * r3 };
  const changed = st !== (s.etapes || 0);
  s.etapes = st;
  if (ev) { s.statut = 'clos'; s.issue = ev; s.r = +(ev === 'stop' ? -1 : R[st]).toFixed(2); s.clos_le = now; return { msg: `${ev === 'stop' ? 'Stop touché' : ev}`, s }; }
  if (now - s.t > EXPIRE_H * 36e5) { s.statut = 'clos'; s.issue = 'expiré'; s.r = +(st ? R[st] : 0).toFixed(2); s.clos_le = now; return { msg: 'signal expiré après 24 h', s }; }
  if (changed) return { msg: st === 1 ? 'TP1 atteint : stop au break-even' : 'TP2 atteint', s };
  return null;
}

/* gestion « suivi » (choisie par le backtest) : break-even à s.be_r R (1,5 par défaut), puis stop remonté à +1R à la 1re cible, puis sur chaque cible précédente ;
   clôture au stop, à la dernière cible, ou après 72 h */
function trackSuivi(s) {
  const A = IN.actifs[s.symbole]; if (!A) return null;
  if (s.stop_initial == null) s.stop_initial = s.stop;
  const B = toBars(A.m5).filter(b => b.t > s.t), dir = s.sens === 'ACHAT' ? 1 : -1, R = Math.abs(s.entree - s.stop_initial);
  const C = s.cibles, hit = (b, p) => dir > 0 ? b.h >= p : b.l <= p, touche = (b, p) => dir > 0 ? b.l <= p : b.h >= p;
  /* on rejoue TOUJOURS depuis l'entrée avec le stop initial : sinon une mèche antérieure au déplacement du stop
     (prix passé sous l'entrée avant d'atteindre 1,5R) serait comparée au nouveau stop et fermerait le trade à tort */
  const avant = s.etapes || 0, tp1Avant = !!s.tp1_pris, tp2Avant = !!s.tp2_pris; s.tp1_pris = false; s.tp2_pris = false;
  let st = 0, sl = s.stop_initial, ev = null, r = null, msg = null;
  const BE = s.be_r || 1;
  const niveau = k => k === 0 ? s.stop_initial : k === 1 ? s.entree : k === 2 ? s.entree + dir * R : C[k - 3].p;
  /* 16/12 (Pierre, backtest 2 ans) : sortie sur retournement — une fois +1R atteint, rejet M15 sur une zone SDO opposée (au-delà de l'entrée)
     puis clôture M15 au-delà de l'extrême de ce rejet → on ferme tout ce qui reste (démo et Alpine) au lieu de laisser le stop suiveur */
  let OPP = s.zones_opp; if (!OPP) { try { const X = sdFor(s.symbole); OPP = X && X.sd ? X.sd.zones.filter(z => (z.type === 'demand') !== (dir > 0) && (dir > 0 ? z.lo > s.entree : z.hi < s.entree)).map(z => ({ lo: z.lo, hi: z.hi, tf: z.tf })) : []; } catch (e) { OPP = []; } s.zones_opp = OPP; }
  let mf = 0, m15 = null, rjz = null;
  for (const b of B) {
    mf = Math.max(mf, dir * ((dir > 0 ? b.h : b.l) - s.entree) / R);
    { const q = Math.floor(b.t / 9e5) * 9e5; if (!m15 || m15.t !== q) m15 = { t: q, o: b.o, h: b.h, l: b.l, c: b.c }; else { m15.h = Math.max(m15.h, b.h); m15.l = Math.min(m15.l, b.l); m15.c = b.c; }
      if ((b.t + 3e5) % 9e5 === 0 && mf >= 1 && OPP.length) { const c = m15;
        if (rjz && (dir > 0 ? c.c < rjz.l : c.c > rjz.h)) { if (!touche(b, sl)) { r = (c.c - s.entree) * dir / R; ev = `retournement : rejet M15 confirmé sur la zone ${rjz.z.tf} ${fmt(rjz.z.lo, IN.actifs[s.symbole].decimales || 2)}–${fmt(rjz.z.hi, IN.actifs[s.symbole].decimales || 2)}, position fermée`; s.retournement = true; break; } }
        else if (!rjz) { const z = OPP.find(z => dir > 0 ? c.h >= z.lo && c.c < z.lo && c.c < c.o : c.l <= z.hi && c.c > z.hi && c.c > c.o); if (z) rjz = { l: c.l, h: c.h, z }; } } }
    if (((s.geo_be_t && b.t >= s.geo_be_t) || (s.kz_be_t && b.t >= s.kz_be_t)) && st < 1) { st = 1; sl = niveau(1); }
    if (touche(b, sl)) { r = (sl - s.entree) * dir / R; ev = st === 0 ? 'stop' : st === 1 ? 'break-even' : `stop suiveur après la cible ${st - 1}`; break; }
    if (st < 1 && hit(b, s.entree + dir * BE * R)) { st = 1; sl = niveau(1); msg = `${String(BE).replace('.', ',')}R atteint : stop au break-even`; }
    if (s.tp1_part && !s.tp1_pris && hit(b, s.entree + dir * s.tp1_r * R)) { s.tp1_pris = true; msg = `TP1 ${String(s.tp1_r).replace('.', ',')}R atteint : ${Math.round(s.tp1_part * 100)} % encaissés, le reste suit les cibles`; }
    /* gestion Olinvest : TP2 (5R) → 50 % encaissés, stop remonté à TP2 − 1R */
    if (s.tp2_part && !s.tp2_pris && hit(b, s.entree + dir * s.tp2_r * R)) { s.tp2_pris = true; const nv = s.entree + dir * (s.tp2_r - 1) * R; if ((nv - sl) * dir > 0) sl = nv; if (st < 1) st = 1; msg = `TP2 ${s.tp2_r}R atteint : ${Math.round(s.tp2_part * 100)} % encaissés, stop remonté à ${s.tp2_r - 1}R, le reste court`; }
    while (st >= 1 && st - 1 < C.length && hit(b, C[st - 1].p)) {
      st++; if (st - 1 === C.length) { r = C[C.length - 1].rr; ev = `dernière cible atteinte (${C[C.length - 1].n})`; break; }
      { const nv = niveau(st); if (!s.tp2_part || (nv - sl) * dir > 0) sl = nv; } msg = `cible ${st - 1} (${C[st - 2].n}, ${String(C[st - 2].rr).replace('.', ',')}R) franchie : stop remonté à ${fmt(sl, IN.actifs[s.symbole].decimales || 2)}`;
    }
    if (ev) break;
  }
  if (tp1Avant && !s.tp1_pris) s.tp1_pris = true; /* un TP1 déjà encaissé reste encaissé */
  if (tp2Avant && !s.tp2_pris) s.tp2_pris = true;
  const changed = st > avant || (s.tp1_pris && !s.tp1_annonce) || (s.tp2_pris && !s.tp2_annonce); if (s.tp1_pris) s.tp1_annonce = true; if (s.tp2_pris) s.tp2_annonce = true; s.etapes = st; s.stop_courant = sl;
  const mix = x => { const p1 = s.tp1_pris ? s.tp1_part : 0, p2 = s.tp2_pris ? s.tp2_part : 0; return p1 * (s.tp1_r || 0) + p2 * (s.tp2_r || 0) + (1 - p1 - p2) * x; };
  if (ev) { s.statut = 'clos'; s.issue = ev; s.r = +mix(r).toFixed(2); s.clos_le = now; return { msg: ev === 'stop' ? 'Stop touché' : ev, s }; }
  if (!s.sans_72h && now - s.t > 72 * 36e5) { const last = B[B.length - 1]; s.statut = 'clos'; s.issue = 'clôturé après 72 h'; s.r = +mix(last ? (last.c - s.entree) * dir / R : 0).toFixed(2); s.clos_le = now; return { msg: 'clôturé après 72 h', s }; }
  if (changed) { s.nouveau_stop = sl; return { msg, s }; }
  return null;
}

/* ---------- géopolitique ---------- */
const GEO = (IN.geopolitique && IN.geopolitique.actifs) || {};
const geoTxt = g => `${g.niveau === 'extrême' ? '🔴' : '🟠'} ${g.nom} : risque géopolitique ${g.niveau}${g.pic_couverture ? ` (couverture ×${String(g.pic_couverture).replace('.', ',')} vs ${g.reference || '7 j'})` : ''}${g.sens_probable ? ` → pression ${g.sens_probable > 0 ? 'haussière' : 'baissière'} probable (${g.escalade >= g.apaisement ? 'escalade' : 'apaisement'})` : ''}`;
const geoTitre = g => (g.titres || [])[0] ? `   « ${g.titres[0].titre.replace(/ - [^-]+$/, '').slice(0, 110)} »` : '';
/* trades ouverts : alerte quand le risque géopolitique de l'actif monte ; si le trade va contre la pression probable et a déjà 1R, stop au break-even */
function geoOuverts(msgs, moves) {
  for (const s of hist.filter(x => x.statut === 'ouvert')) {
    const g = GEO[s.symbole]; if (!g || !['élevé', 'extrême'].includes(g.niveau)) continue;
    const k = `geo|${s.cle}|${s.t}`, rang = g.niveau === 'extrême' ? 2 : 1; if (ETAT[k] && ETAT[k].rang >= rang) continue; ETAT[k] = { t: now, rang };
    const A = IN.actifs[s.symbole], dir = s.sens === 'ACHAT' ? 1 : -1, R = Math.abs(s.entree - (s.stop_initial ?? s.stop));
    const last = A && A.m5 && A.m5.length ? A.m5[A.m5.length - 1][4] : null, rNow = last != null && R ? (last - s.entree) * dir / R : null, contre = g.sens_probable && g.sens_probable * dir < 0;
    let action = contre ? 'le trade va CONTRE la pression probable : surveille-le de près.' : 'la pression probable va dans le sens du trade.';
    if (contre && rNow != null && rNow >= 1 && (s.etapes || 0) < 1) { s.geo_be_t = now; s.etapes = 1; s.stop_courant = s.entree; action = `trade à ${rNow.toFixed(1).replace('.', ',')}R et contre la pression probable : je sécurise, stop au break-even.`; moves.push(s); }
    msgs.push([`🌍 ${CFG[s.symbole] ? CFG[s.symbole].name : s.symbole} ${s.sens} en cours : ${geoTxt(g).replace(/^\S+ /, '')}`, geoTitre(g), `→ ${action}`].filter(Boolean).join('\n'));
  }
}

/* 16/12 (Pierre) : dans les 30 min qui précèdent une kill zone (Londres, New York), les trades du bot en gain (≥ 0,3R) pas encore au
   break-even y passent ; s'ils sont à 1R ou plus et que le TP1 n'est pas pris, le TP1 est encaissé tout de suite (au niveau atteint). */
function kzAvant30(t) { const a = ENGINE.killzones(t), b = ENGINE.killzones(t + 30 * 6e4); return b.londres && !a.londres ? 'Londres' : b.us && !a.us ? 'New York' : null; }
function kzSecurite(msgs, moves) {
  const kz = kzAvant30(now); if (!kz) return;
  for (const s of hist.filter(x => x.statut === 'ouvert')) {
    const k = `kzsec|${s.cle}|${s.t}|${Math.floor(now / 36e5)}`; if (ETAT[k]) continue;
    const A = IN.actifs[s.symbole], dir = s.sens === 'ACHAT' ? 1 : -1, R = Math.abs(s.entree - (s.stop_initial ?? s.stop));
    const last = A && A.m5 && A.m5.length ? A.m5[A.m5.length - 1][4] : null, rNow = last != null && R ? (last - s.entree) * dir / R : null; if (rNow == null || rNow < 0.3) continue;
    const L = [];
    if ((s.etapes || 0) < 1) { s.kz_be_t = now; s.etapes = 1; s.stop_courant = s.entree; L.push('stop au break-even'); }
    if (rNow >= 1 && s.tp1_part && !s.tp1_pris) { s.tp1_r = Math.max(1, +Math.floor(rNow * 10) / 10); s.tp1_pris = true; L.push(`TP1 encaissé maintenant à ${String(s.tp1_r).replace('.', ',')}R (${Math.round(s.tp1_part * 100)} %)`); }
    if (!L.length) continue; ETAT[k] = now; moves.push(s);
    msgs.push(`⏰ ${CFG[s.symbole] ? CFG[s.symbole].name : s.symbole} ${s.sens} à ${rNow.toFixed(1).replace('.', ',')}R, kill zone de ${kz} dans moins de 30 min : ${L.join(' + ')}.`);
  }
}

/* 16/12 (Pierre) : une zone écartée juste avant une kill zone (refus de la veille, ou trade sorti au break-even par la sécurité kill zone)
   redevient disponible dès que la kill zone a commencé : son épisode est effacé, la prochaine visite du prix relance une veille complète
   (nouvelle confirmation M15 exigée). Fenêtre : 4 h après le refus ou la sortie, zone non cassée. */
function kzReprises(msgs) {
  if (kzAvant30(now) || ENGINE.killzones(now).avant) return;
  const cand = [], D = path.join(DIR, 'zones_kz');
  if (fs.existsSync(D)) for (const f of fs.readdirSync(D)) { const F = path.join(D, f); try { const r = JSON.parse(fs.readFileSync(F, 'utf8')); fs.unlinkSync(F); if (r.zone && now - r.t < 4 * 36e5) cand.push(r); } catch (e) { try { fs.unlinkSync(F); } catch (_) { } } }
  for (const h of hist) if (h.statut === 'clos' && h.kz_be_t && !h.kz_libere && h.zone && now - (h.clos_le || 0) < 4 * 36e5 && (h.r || 0) > -0.2) { h.kz_libere = now; cand.push({ symbole: h.symbole, sens: h.sens, zone: h.zone, motif: 'be' }); }
  for (const c of cand) {
    const A = IN.actifs[c.symbole], X = A ? sdFor(c.symbole) : null, a = X && X.sd ? X.sd.atr : 0, [lo, hi] = c.zone, dem = c.sens === 'ACHAT', P = X ? X.P : null;
    if (P != null && (dem ? P < lo - 0.1 * a : P > hi + 0.1 * a)) continue; /* zone cassée entre-temps : rien à reprendre */
    let n = 0; for (const k of Object.keys(ETAT)) { const p = k.split('|'); if ((p[0] === 'ep' || p[0] === 're') && p[1] === c.symbole && +p[3] <= hi + 0.1 * a && +p[4] >= lo - 0.1 * a) { delete ETAT[k]; n++; } }
    const d = X ? X.d : 2;
    msgs.push(`🔁 ${CFG[c.symbole] ? CFG[c.symbole].name : c.symbole} : kill zone ouverte, la zone ${dem ? 'd\'achat' : 'de vente'} ${fmt(lo, d)}–${fmt(hi, d)} ${c.motif === 'be' ? '(trade sorti au break-even avant la kill zone)' : '(écartée juste avant la kill zone)'} est de nouveau surveillée : nouvelle entrée si le prix y revient et confirme.`);
  }
}

/* ---------- canaux Telegram suivis (Olinvest, Kasper, Quantis) : confluences, jamais exécutés ---------- */
const CANAUX_BRUT = (() => { try { return JSON.parse(fs.readFileSync('/tmp/canaux.json', 'utf8')); } catch (e) { return []; } })();
/* niveaux incohérents avec le prix (faute de frappe du canal, ex. 66200 au lieu de 46200 sur le BTC) : le message est écarté et signalé */
let CANAUX = CANAUX_BRUT;
function canauxCoherents(prixDe) {
  CANAUX = CANAUX_BRUT.filter(m => { const P = m.actif && prixDe(m.actif); if (!P) return true;
    if (m.fut_ref && !m.converti && Math.abs(m.fut_ref - P) / P < 0.05) { /* niveaux donnés sur un future (MGC…) : ramenés au prix CFD */
      const d = m.fut_ref - P, cv = x => x == null ? x : +(x - d).toFixed(2); m.stop = cv(m.stop); m.entree = cv(m.entree); m.tps = (m.tps || []).map(cv); if (m.zone) m.zone = m.zone.map(cv); m.converti = `niveaux ${m.contrat || 'future'} décalés de ${d >= 0 ? '−' : '+'}${Math.abs(d).toFixed(1)}`; }
    const niv = [m.stop, m.entree, ...(m.tps || [])].filter(x => x > 0);
    const ok = niv.every(x => Math.abs(x - P) / P < 0.12); if (!ok) m.incoherent = true; return ok; });
}
const canalTxt = m => `${m.canal} : ${m.type === 'signal' ? `signal ${m.sens}` : `analyse${m.sens ? ' ' + (m.sens === 'ACHAT' ? 'haussière' : 'baissière') : ''}`}${m.entree ? ` @ ${m.entree}` : ''}${m.zone ? ` (zone ${m.zone[0]}–${m.zone[1]})` : ''}${m.stop ? ` · SL ${m.stop}` : m.stop_pips ? ` · SL ≈ ${m.stop_pips} pips` : ''}${m.tps && m.tps.length ? ` · TP ${m.tps.join(' / ')}` : ''}${m.converti ? ` (${m.converti})` : ''}`;
/* lignes de confluence pour une zone : ce que les canaux disent du même actif depuis 12 h */
function canauxZone(sym, sens) {
  const M = CANAUX.filter(m => m.actif === sym && m.sens && now - m.t < 12 * 36e5).slice(-3);
  return M.map(m => `${m.sens === sens ? '✅ dans ton sens' : '⚠️ sens opposé'} · ${canalTxt(m)}`);
}
/* nouveau signal d'un canal sur un actif où un trade du bot est ouvert : confirmation ou alerte */
function canauxOuverts(msgs) {
  const dej = ETAT.canaux_t || now - 15 * 6e4; ETAT.canaux_t = now;
  for (const m of CANAUX.filter(x => x.t > dej && x.sens && x.type === 'signal'))
    for (const s of hist.filter(x => x.statut === 'ouvert' && x.symbole === m.actif))
      msgs.push(`📡 ${CFG[s.symbole] ? CFG[s.symbole].name : s.symbole} ${s.sens} en cours · ${m.sens === s.sens ? '✅ confirmé par' : '⚠️ CONTREDIT par'} ${canalTxt(m)}`);
}

/* 16/12 (Pierre) : veille continue des canaux (Olinvest, Kasper, Quantis) → « idée de setup » à chaque nouveau signal,
   avec la lecture du bot au même prix (zone SDO dans le même sens ou non, structure H4, zone déjà surveillée). Jamais exécuté. */
function canauxIdees(msgs) {
  const dej = ETAT.idees_t || now - 15 * 6e4; ETAT.idees_t = now; ETAT.idees_n = ETAT.idees_n || 0;
  for (const m of CANAUX.filter(x => x.t > dej && x.sens && x.type === 'signal' && CFG[x.actif])) {
    const S = sdFor(m.actif), dir = m.sens === 'ACHAT' ? 1 : -1, L = [];
    if (S && S.sd) { const a = S.sd.atr || 0, prix = m.entree || (m.zone ? (m.zone[0] + m.zone[1]) / 2 : S.P), fx = x => (+x).toFixed(S.d ?? 2);
      const zs = S.sd.zones.filter(z => (z.type === 'demand') === (dir > 0) && prix >= z.lo - 0.3 * a && prix <= z.hi + 0.3 * a);
      const contre = S.sd.zones.filter(z => (z.type === 'demand') !== (dir > 0) && prix >= z.lo - 0.3 * a && prix <= z.hi + 0.3 * a);
      L.push(zs.length ? `✅ le bot a une zone ${zs[0].type === 'demand' ? 'de demande' : "d'offre"} ${zs[0].tf} ${fx(zs[0].lo)}–${fx(zs[0].hi)} au même endroit` : contre.length ? `⚠️ le bot voit au contraire une zone ${contre[0].type === 'demand' ? 'de demande' : "d'offre"} ${contre[0].tf} ${fx(contre[0].lo)}–${fx(contre[0].hi)} à ce prix` : '❔ pas de zone SDO du bot à ce prix');
      try { const h1b = toBars(IN.actifs[m.actif].h1 || []), b4 = h1b.length > 200 ? ENGINE.lastBOS(SDO.resample(h1b, 4), 2) : 0; if (b4) L.push(b4 === dir ? 'structure H4 dans le même sens' : 'structure H4 contraire'); } catch (e) { } }
    const suivi = Object.keys(ETAT).some(k => k.startsWith('ep|' + m.actif + '|' + (dir > 0 ? 'demand' : 'supply'))) || hist.some(x => x.statut === 'ouvert' && x.symbole === m.actif && x.sens === m.sens);
    if (suivi) L.push('le bot surveille déjà ce secteur');
    ETAT.idees_n++;
    msgs.push(`💡 Idée de setup · ${canalTxt(m)}\nLecture du bot : ${L.join(' · ') || 'indisponible'}\n(Pour info seulement : le bot ne copie jamais un canal.)`);
  }
}

/* ---------- 21/12 (Pierre) : reprise sur Alpine après un obstacle ----------
   Trade confirmé avec un obstacle majeur avant 2R (rec.obstacle_test) : le prix touche l'obstacle, puis revient sur l'entrée d'origine sans avoir touché
   le stop, dans les 24 h après le contact → ordre sur Alpine au marché, stop d'origine, demi-risque, gestion Alpine 1R25. Une seule fois par trade ;
   si le retour sur l'entrée date de plus de 10 min (scan manqué), pas de rattrapage. */
/* 22/12 : une reprise est suivie comme un trade à part (même entrée, même stop, mêmes cibles, départ à l'heure de la reprise) :
   stop dynamique, BE, TP1, retournement et 72 h s'appliquent aussi à ses positions sur les comptes cTrader (avant : non gérées) */
function suivreReprise(h, tSig) {
  const cle = h.cle + '|reprise'; if (hist.some(x => x.cle === cle)) return;
  const { statut, etapes, issue, r, clos_le, tp1_pris, tp2_pris, tp1_annonce, tp2_annonce, nouveau_stop, reprise, reprise_t, obstacle_test, ...base } = h;
  hist.push({ ...base, cle, t: tSig, type: 'REPRISE', reprise_de: h.t, gestion: 'suivi', statut: 'ouvert', etapes: 0, stop_initial: h.stop_initial ?? h.stop, stop_courant: h.stop_initial ?? h.stop });
}
async function repriseObstacle(msgs, CTX) {
  /* rattrapage unique : reprises déjà déclenchées avant ce suivi (ex. or du 22/12 à 10 h 05) */
  try { let LCT = JSON.parse(fs.readFileSync(path.join(DIR, 'executions_ct.json'), 'utf8')); LCT = Array.isArray(LCT) ? LCT : (LCT.trades || []);
    for (const h of hist) if (h.reprise === 'déclenchée' && h.statut !== 'clos' && !hist.some(x => x.cle === h.cle + '|reprise')) { const rec = LCT.find(x => x.cle === h.cle + '|reprise'); if (rec) suivreReprise(h, rec.signal_t); } } catch (e) { }
  let C = null; try { C = JSON.parse(fs.readFileSync(path.join(DIR, 'rules.json'), 'utf8')).reprise_obstacle; } catch (e) { } if (!C) return;
  for (const h of hist) {
    if (!h.obstacle_test || h.reprise || !(C.actifs || []).includes(h.symbole) || now - h.t > ((C.fenetre_h || 24) + 72) * 36e5) continue;
    const A = IN.actifs && IN.actifs[h.symbole]; if (!A || !A.m5) continue;
    const dir = h.sens === 'ACHAT' ? 1 : -1, sl0 = h.stop_initial ?? h.stop, ob = h.obstacle_test.p, B = toBars(A.m5).filter(b => b.t >= h.t);
    const stopTouche = b => dir > 0 ? b.l <= sl0 : b.h >= sl0;
    let iT = -1; for (let i = 0; i < B.length; i++) { if (stopTouche(B[i])) { h.reprise = 'stop touché avant l\'obstacle'; break; } if (dir > 0 ? B[i].h >= ob : B[i].l <= ob) { iT = i; break; } }
    if (iT < 0) continue;
    for (let i = iT + 1; i < B.length; i++) { const b = B[i];
      if (b.t > B[iT].t + (C.fenetre_h || 24) * 36e5) { h.reprise = 'pas de retour sur l\'entrée en 24 h'; break; }
      if (stopTouche(b)) { h.reprise = 'stop touché'; break; }
      if (dir > 0 ? b.l <= h.entree : b.h >= h.entree) {
        if (now - b.t > 15 * 6e4) { h.reprise = 'retour sur l\'entrée manqué (scan en retard)'; break; }
        /* 22/12 (Pierre) : on garde le trade d'origine ET la reprise, mais la reprise à risque réduit (rules.reprise_obstacle.risque_facteur),
           et pas de reprise si contre-tendance, trade d'origine déjà jugé risqué (lot réduit), risque géopolitique élevé, annonce forte proche */
        const V = h.variables || {}, GA = GEO[h.symbole], NW = newsFor(h.symbole), raisons = [];
        if (V.htf_contre || V.ema200_h1_aligne === 0 || h.contre) raisons.push('contre-tendance');
        if ((h.risque_facteur ?? 1) < 1 && !h.reprise_limite) raisons.push('trade d\'origine à risque réduit'); /* un ordre limite est à risque réduit par construction */
        if (GA && ['élevé', 'extrême'].includes(GA.niveau)) raisons.push(`risque géopolitique ${GA.niveau}`);
        if (NW.lock || (NW.next && NW.next.t - now < 60 * 6e4)) raisons.push(`annonce ${(NW.lock || NW.next).cur} ${(NW.lock || NW.next).title || ''} proche`);
        if (raisons.length) { h.reprise = 'écartée : ' + raisons.join(', '); msgs.push(`🔁 Reprise après obstacle · ${CFG[h.symbole] ? CFG[h.symbole].name : h.symbole} ${h.sens} : retour sur l'entrée ${fmt(h.entree, A.decimales)}, mais pas de reprise (${raisons.join(', ')}).`); break; }
        h.reprise = 'déclenchée'; h.reprise_t = now;
        const sig = { ...h, cle: h.cle + '|reprise', t: now, risque_facteur: Math.min(h.risque_facteur || 1, C.risque_facteur || 0.5), obstacle_test: undefined, reprise_de: h.t };
        const L = await CTX.executer(sig, { e: h.entree, sl: sl0, tp1: h.tp1, tp2: h.tp2, tp3: h.tp3 || h.tp2 });
        if ((L || []).some(x => /^✅/.test(x))) suivreReprise(h, sig.t);
        msgs.push(`🔁 Reprise après obstacle · ${CFG[h.symbole] ? CFG[h.symbole].name : h.symbole} ${h.sens} : l'obstacle ${h.obstacle_test.n} (${fmt(ob, A.decimales)}) a été touché et le prix est revenu sur l'entrée ${fmt(h.entree, A.decimales)} sans toucher le stop. Reprise sur Alpine à demi-risque, stop d'origine ${fmt(sl0, A.decimales)}.` + (L.length ? '\n' + L.join('\n') : '\nAucun ordre passé (garde-fous du compte).'));
        break; } }
  }
}

/* ---------- surveillance des positions ouvertes À LA MAIN sur les comptes cTrader (Alpine) ----------
   Alertes une seule fois par sujet : position détectée (lecture SDO), stop absent (stop de secours au bout de 10 min),
   risque > 1,2 %, paliers 1R / 1,5R / 2R, annonce forte proche (règle des ±5 min), limite du jour proche, canal qui contredit. */
async function surveillerManuelles(msgs) {
  const CTX = require('./ctrader_comptes.js'); if (!CTX.pret()) return;
  const L = await CTX.positionsManuelles(), E = (() => { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'comptes_etat.json'), 'utf8')); } catch (e) { return {}; } })();
  const eur = IN.contexte && IN.contexte.actifs && IN.contexte.actifs.EURUSD ? IN.contexte.actifs.EURUSD.prix_reference : 1.08;
  for (const p of L) {
    const k = `man|${p.compte}|${p.positionId}`, S = ETAT[k] = ETAT[k] || { t: now, f: {} }; S.t = now;
    const dir = p.sens === 'ACHAT' ? 1 : -1, conv = p.sym === 'GER40' ? eur : 1, nm = p.sym && CFG[p.sym] ? CFG[p.sym].name : p.symbole_ct, dg = p.digits;
    const X = p.sym ? sdFor(p.sym) : null, P = X ? X.P : null, a = X && X.sd ? X.sd.atr : p.entree * 0.004;
    /* 21/12 : R mesuré sur le stop INITIAL (mémorisé à la première lecture) : une fois le stop au break-even, R ne tombe pas à 0 */
    if (p.stop != null && S.r0 == null && dir * (p.entree - p.stop) > 0) S.r0 = Math.abs(p.entree - p.stop);
    const R = S.r0 != null ? S.r0 : p.stop != null && dir * (p.entree - p.stop) > 0 ? Math.abs(p.entree - p.stop) : null, perteStop = p.stop != null ? (p.entree - p.stop) * dir * p.unites * conv : null;
    const risquePct = perteStop != null && perteStop > 0 ? perteStop / p.solde * 100 : 0, rNow = R && P != null ? (P - p.entree) * dir / R : null;
    const tete = `👁️ ${p.nom} · ${nm} ${p.sens} manuel ${p.unites.toLocaleString('fr-FR')} unités @ ${fmt(p.entree, dg)}`;
    /* demande de Pierre du 16/12 : positions manuelles = un seul message, au passage de +1R ; restent seulement les alertes de sécurité
       (position sans stop / stop de secours, perte du jour proche de la limite Alpine) */
    const MIN = (() => { try { return (JSON.parse(fs.readFileSync('execution.json', 'utf8')).manuelles_alertes || 'minimal') === 'minimal'; } catch (e) { return true; } })();
    if (MIN) S.f.vue = S.f.vue || 1;
    if (!S.f.vue) { S.f.vue = 1;
      const L2 = [`${tete} · stop ${p.stop != null ? fmt(p.stop, dg) : 'AUCUN'} · TP ${p.tp != null ? fmt(p.tp, dg) : '—'}${p.stop != null ? ` · risque ${risquePct.toFixed(2).replace('.', ',')} %` : ''}`];
      if (X && X.sd) { const sd = X.sd, z = sd.zones.find(z => p.entree >= z.lo - 0.3 * a && p.entree <= z.hi + 0.3 * a);
        L2.push(z ? `${(z.type === 'demand') === (dir > 0) ? '✅' : '⚠️'} entrée dans une ${z.type} ${z.tf} ${fmt(z.lo, dg)}–${fmt(z.hi, dg)}${(z.type === 'demand') === (dir > 0) ? '' : ' (zone de sens opposé)'}` : '⚠️ entrée hors zone SDO H1/H4');
        try { const h1b = toBars(IN.actifs[p.sym].h1 || []), b4 = h1b.length > 200 ? ENGINE.lastBOS(SDO.resample(h1b, 4), 2) : 0; if (b4) L2.push(b4 === dir ? '✅ dans le sens de la structure H4' : '⚠️ CONTRE la structure H4 : gestion rapide conseillée (50 % à 1R + BE)'); } catch (e) { }
        if (p.stop != null) { const liq = sd.liq.find(q => (dir > 0 ? q.p < p.stop && q.p > p.stop - 0.3 * a : q.p > p.stop && q.p < p.stop + 0.3 * a)); if (liq) L2.push(`⚠️ liquidité ${liq.name} ${fmt(liq.p, dg)} juste derrière ton stop : risque de chasse au stop`); }
        if (R) { const obs = sd.zones.filter(o => o.type === (dir > 0 ? 'supply' : 'demand') && (dir > 0 ? o.lo > p.entree && o.lo < p.entree + 2 * R : o.hi < p.entree && o.hi > p.entree - 2 * R) && ENGINE.obstacleMajeur(o)); if (obs.length) L2.push(`⚠️ obstacle majeur avant 2R : ${obs[0].type} ${obs[0].tf} ${fmt(obs[0].lo, dg)}–${fmt(obs[0].hi, dg)}`); } }
      msgs.push(L2.join('\n')); }
    /* stop absent : alerte, puis stop de secours au bout de 10 min (risque 1 % du compte, au moins 0,3 ATR H1) */
    if (p.stop == null) {
      if (!S.f.sans_sl) { S.f.sans_sl = now; msgs.push(`🚨 ${tete} SANS STOP. Si tu n'en mets pas, je place un stop de secours dans 10 minutes (1 % du compte).`); }
      else if (now - S.f.sans_sl >= 10 * 6e4 && !S.f.sl_place && P != null) {
        let dist = 0.01 * p.solde / (p.unites * conv), note = '';
        if (dist < 0.3 * a) { dist = 0.3 * a; note = ` ⚠️ taille trop grosse : ce stop représente ${(dist * p.unites * conv / p.solde * 100).toFixed(1).replace('.', ',')} % du compte.`; }
        let niv = p.entree - dir * dist; if (dir > 0 ? niv >= P - 0.1 * a : niv <= P + 0.1 * a) { niv = P - dir * 0.3 * a; note += ' Le prix était déjà au-delà : stop placé à 0,3 ATR du prix actuel.'; }
        niv = +niv.toFixed(dg);
        try { await CTX.placerStop(p.compte, p.positionId, niv, p.tp); S.f.sl_place = now; msgs.push(`🛡️ ${tete} : stop de secours placé à ${fmt(niv, dg)}.${note}`); }
        catch (e) { msgs.push(`🚨 ${tete} : impossible de placer le stop de secours (${e.message}). Mets un stop toi-même.`); S.f.sl_place = now; } }
    }
    if (!MIN && risquePct > 1.2 && !S.f.risque) { S.f.risque = 1; msgs.push(`⚠️ ${tete} : risque au stop ${risquePct.toFixed(2).replace('.', ',')} % du compte (> 1 %).`); }
    /* paliers de gestion (suggestions, la position n'est pas touchée) */
    if (rNow != null) for (const [seuil, cle, txt] of (MIN ? [[1, 'r1', 'pense à sécuriser (break-even)']] : [[1, 'r1', 'pense à sécuriser'], [1.5, 'r15', 'break-even conseillé (ta règle : BE à 1,5R)'], [2, 'r2', 'TP1 conseillé : 25 % (ou 50 % si contre-tendance) et laisse courir le reste']]))
      if (rNow >= seuil && !S.f[cle] && !(cle !== 'r2' && p.stop != null && dir * (p.stop - p.entree) >= 0)) { S.f[cle] = 1; msgs.push(`📈 ${tete} : +${String(seuil).replace('.', ',')}R atteint (prix ${fmt(P, dg)}) → ${txt}.`); }
    /* annonce forte dans les 10 min (règle Alpine des ±5 min : la position manuelle n'est PAS fermée automatiquement) */
    const ann = (IN.annonces || []).find(e => e.imp === 'High' && p.sym && CFG[p.sym].curs.includes(e.cur) && e.t > now && e.t - now <= 10 * 6e4);
    if (!MIN && ann && S.f.annonce !== ann.t) { S.f.annonce = ann.t; msgs.push(`📰 ${tete} : annonce forte ${ann.cur} ${ann.title || ''} à ${new Date(ann.t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' })}. Règle Alpine : rien d'ouvert ni de fermé à ±5 min. Ta position manuelle n'est pas fermée automatiquement.`); }
    /* limite du jour proche (perte réalisée + perte latente) */
    const e = E[String(p.compte)], latente = P != null ? (P - p.entree) * dir * p.unites * conv : 0;
    if (e && e.debut) { const perte = (e.debut - p.solde - latente) / e.debut * 100; if (perte >= 2.2 && S.f.jour !== e.jour) { S.f.jour = e.jour; msgs.push(`🛑 ${p.nom} : perte du jour à ${perte.toFixed(2).replace('.', ',')} % (limite 3 %, blocage Alpine). Position ${nm} ${p.sens} encore ouverte.`); } }
    /* canal qui contredit la position */
    if (!MIN) for (const m of CANAUX.filter(m => m.actif === p.sym && m.type === 'signal' && m.sens && m.sens !== p.sens && m.t > (p.ouverte_t || now - 864e5)))
      if (!(S.f.canaux || []).includes(m.id)) { S.f.canaux = [...(S.f.canaux || []), m.id]; msgs.push(`📡 ${tete} : ⚠️ CONTREDIT par ${canalTxt(m)}`); }
  }
}

/* ---------- Telegram ---------- */
async function tg(text) {
  const tok = process.env.TELEGRAM_TOKEN; if (!tok) { console.error('[telegram] pas de token :', text.split('\n')[0]); return; }
  let chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(CHAT) ? fs.readFileSync(CHAT, 'utf8').trim() : '');
  if (!chat) {
    try { const u = await (await fetch(`https://api.telegram.org/bot${tok}/getUpdates`)).json(); const m = (u.result || []).map(x => x.message || x.channel_post).filter(Boolean).pop(); if (m) { chat = String(m.chat.id); fs.writeFileSync(CHAT, chat); await send(tok, chat, 'Scanner SDO connecté. Tu recevras ici les setups de la session asiatique, de la kill zone de Londres et de la session de New York (horaires ajustés aux changements d\'heure de Londres et New York), et le BTC le week-end.'); } } catch (e) { }
    if (!chat) { try { const me = await (await fetch(`https://api.telegram.org/bot${tok}/getMe`)).json(); const up = await (await fetch(`https://api.telegram.org/bot${tok}/getUpdates`)).json(); console.error('[telegram] diagnostic : getMe', me.ok ? '@' + me.result.username : 'ERREUR ' + me.description, '· getUpdates', up.ok ? (up.result || []).length + ' message(s)' : 'ERREUR ' + up.description); } catch (e) { console.error('[telegram] diagnostic impossible', e.message); } console.error('[telegram] aucun chat trouvé : envoie /start à ton bot'); return; }
  }
  if (text) await send(tok, chat, text);
}
async function send(tok, chat, text) { try { const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) }); if (!r.ok) console.error('[telegram]', r.status, await r.text()); } catch (e) { console.error('[telegram]', e.message); } }

/* ---------- principal ---------- */
/* ---------- Opening Range et briefing avant les kill zones ---------- */
const OPENING = require('./opening.js');
const BT = fs.existsSync(path.join(DIR, 'backtest.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'backtest.json'), 'utf8')) : {};
const ETAT_F = path.join(DIR, 'etat.json'), ETAT = fs.existsSync(ETAT_F) ? JSON.parse(fs.readFileSync(ETAT_F, 'utf8')) : {};
const jourR = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'Indian/Reunion' }).format(t);
const hhmm = t => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(t); return (+p.find(x => x.type === 'hour').value % 24) * 60 + +p.find(x => x.type === 'minute').value; };
const sdCache = {};
/* 20/12 (Pierre, cours Olinvest) : biais du jour PDH/PDL, en information / confluence seulement (n'entre PAS dans la note : testé sur 2 ans, il annonce
   l'objectif du jour 59-67 % du temps contre 31-35 % pour l'opposé, mais filtrer nos trades avec ferait perdre +23R). Jours coupés à 22 h UTC.
   La veille prend le plus haut de l'avant-veille et clôture dessous → baissier ; au-dessus → haussier ; symétrique pour le plus bas ; sinon sens de la bougie de la veille. */
function biaisJour(h1b, now) {
  const D = []; for (const b of h1b) { const k = Math.floor((b.t + 2 * 36e5) / 864e5) * 864e5 - 2 * 36e5, Z = D[D.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else D.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); }
  const auj = Math.floor((now + 2 * 36e5) / 864e5) * 864e5 - 2 * 36e5, P = D.filter(x => x.t < auj); if (P.length < 2) return null;
  const p2 = P[P.length - 2], p = P[P.length - 1];
  const b = p.h > p2.h && p.c < p2.h ? -1 : p.l < p2.l && p.c > p2.l ? 1 : p.h > p2.h ? 1 : p.l < p2.l ? -1 : (p.c >= p.o ? 1 : -1);
  const P0 = h1b.length ? h1b[h1b.length - 1].c : null;
  return { dir: b, cible: b > 0 ? p.h : p.l, box: P0 != null && p.h > p.l ? { p: (P0 - p.l) / (p.h - p.l), h: p.h, l: p.l } : null }; /* 20/12 : position du prix dans la « box » de la veille (vidéo Box Theory) */
}
function sdFor(sym) { if (sym in sdCache) return sdCache[sym]; const A = IN.actifs[sym]; if (!A || !A.h1 || !A.m5 || A.m5.length < 2) return sdCache[sym] = null; const h1 = toBars(A.h1), P = A.m5[A.m5.length - 1][4]; return sdCache[sym] = { sd: SDO.analyze(h1, P), P, d: A.decimales }; }

/* zones M15 opposées : obstacles MINEURS (backtest : +0,38 R avec une zone M15 avant 2R, contre +0,91 R sans ; −0,31 R pour un obstacle majeur H1/H4) */
function zonesM15(sym, P, sup) {
  try { const A = IN.actifs[sym]; const b15 = ENGINE.bucket(toBars(A.m5), 15); if (b15.length < 80) return [];
    return ENGINE.analyze15(b15, P).filter(z => z.type === (sup ? 'demand' : 'supply') && (sup ? z.hi < P : z.lo > P)).map(z => ({ p: sup ? z.hi : z.lo, n: `${z.type} M15`, zone: 1, majeur: false })); }
  catch (e) { return []; }
}
/* informations communes transmises à la veille : source des prix (Capital.com…), liquidité, ATR et obstacles pour la gestion « suivi » */
function extrasVeille(sym, dir) {
  const A = IN.actifs[sym] || {}, X = sdFor(sym), ctx = IN.contexte && IN.contexte.actifs ? IN.contexte.actifs[sym] : null;
  const o = { source: A.source || 'Yahoo', epic: A.epic || null };
  if (!X || !X.sd) return o;
  const { sd, P } = X, sup = dir < 0;
  o.liq = sd.liq.map(q => ({ name: q.name, p: q.p })); o.atr = sd.atr;
  o.obstacles = [...sd.zones.filter(z => z.type === (sup ? 'demand' : 'supply') && (sup ? z.hi < P : z.lo > P)).map(z => ({ p: sup ? z.hi : z.lo, n: `${z.type} ${z.tf}`, zone: 1, majeur: ENGINE.obstacleMajeur(z) })),
    ...sd.liq.filter(q => sup ? q.p < P : q.p > P).map(q => ({ p: q.p, n: q.name })),
    ...((ctx && ctx.gamma && ctx.gamma.murs) || []).filter(w => sup ? w.prix < P : w.prix > P).map(w => ({ p: w.prix, n: 'mur gamma ' + w.name })), ...zonesM15(sym, P, sup)];
  return o;
}

/* mémoire des zones déjà signalées : une zone qui recoupe une zone déjà envoyée (même actif, même sens) n'est pas renvoyée.
   Clés : zv|actif|type|bas|haut (message envoyé, 5 jours) et vz|actif|type|bas|haut|fin (veille en cours jusqu'à fin) */
function recoupe(prefix, sym, type, lo, hi, tol, maxAge) {
  return Object.keys(ETAT).some(k => {
    const p = k.split('|'); if (p[0] !== prefix || p[1] !== sym || p[2] !== type) return false;
    const a = +p[3], b = +p[4]; if (!isFinite(a) || !isFinite(b)) return false;
    if (prefix === 'vz' ? now > +p[5] : now - ETAT[k] > maxAge) return false;
    return lo <= b + tol && hi >= a - tol;
  });
}
const POTS = [], ENG = {};
/* session en cours : la veille dure jusqu'à sa fin ; un même setup n'est proposé qu'une fois par session */
const SESS = (IN.sessions || []).find(s => now >= s.debut && now < s.fin) || null;
/* veille sur toute la session (consigne de Pierre) : jusqu'à la fin de la session en cours ; si elle se termine dans moins de 2 h,
   on enchaîne jusqu'à la fin de la session suivante (ex. 11 h 50 en fin d'Asie → toute la kill zone de Londres) */
const SESS_SUIV = SESS ? (IN.sessions || []).find(s => s.debut >= SESS.fin && s.setups) : null;
const FIN_VEILLE = SESS ? (SESS.fin - now < 2 * 36e5 && SESS_SUIV ? SESS_SUIV.fin : SESS.fin) : now + 60 * 6e4, hFin = new Date(FIN_VEILLE).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' }).replace(':', 'h'); /* setups potentiels à confirmer par la veille M5/M3/M1 */
function openings(msgs) {
  const wd = new Date(now).getUTCDay(); if (wd === 0 || wd === 6) return;
  for (const o of OPENING.OPENS) {
    const ts = OPENING.openTs(o, now); if (now < ts + 14 * 6e4 || now > ts + 75 * 6e4) continue;
    for (const sym of o.actifs) {
      const X = sdFor(sym); if (!X || !X.sd) continue;
      const B = toBars(IN.actifs[sym].m5), st = OPENING.state(B, ts, X.sd.atr), d = X.d, key = `${jourR(ts)}|${o.cle}|${sym}`, E = ETAT[key] = ETAT[key] || {}, C = CFG[sym];
      if (st.phase === 'avant' || st.phase === 'en cours') continue;
      const sens = st.dir > 0 ? 'haussière' : 'baissière';
      if (!E.defini) {
        E.defini = now;
        const btO = (BT.opening_range || []).find(x => x.ouverture === o.nom && x.actif === sym), utile = !(btO && btO.resultats.n >= 15 && btO.resultats.r_moyen <= 0);
        if (st.phase === 'trop_etroit' || st.phase === 'sans_impulsion' || !utile) { /* pas de message : rien d'exploitable */ }
        else msgs.push([`${C.name} · ${o.nom} : OPR (Opening Range) défini`, `Impulsion ${sens} sur les 15 premières minutes : haut ${fmt(st.hi, d)}, bas ${fmt(st.lo, d)}.`,
          `Scénario : retour au 50 % (${fmt(st.mid, d)}) dans les 30 prochaines minutes, puis reprise ${sens}.`, ...(() => { const bt = (BT.opening_range || []).find(x => x.ouverture === o.nom && x.actif === sym); return bt && bt.resultats.n ? [`Backtest de cet OPR : retour au 50 % dans ${Math.round((bt.frequence_retour || 0) * 100)} % des cas, ${bt.resultats.n} trades, ${bt.resultats.r_moyen > 0 ? '+' : ''}${fmt(bt.resultats.r_moyen, 2)} R en moyenne.`] : []; })(), `Invalidation : clôture M5 ${st.dir > 0 ? 'sous ' + fmt(st.lo, d) : 'au-dessus de ' + fmt(st.hi, d)}.`].join('\n'));
      }
      if (st.phase === 'retour_50' && !E.retour) {
        E.retour = now; const P_ = st.plan, N = newsFor(sym);
        const bt = (BT.opening_range || []).find(x => x.ouverture === o.nom && x.actif === sym);
        if (bt && bt.resultats.n >= 15 && bt.resultats.r_moyen <= 0) continue; /* OPR négatif en backtest : pas de message */
        if (N.lock) { msgs.push(`${C.name} · ${o.nom} : retour au 50 % touché, mais annonce ${N.lock.cur} ${N.lock.title} à ${hm(N.lock.t)} : pas de trade.`); continue; }
        const obst = X.sd.zones.filter(z => z.type === (P_.dir > 0 ? 'supply' : 'demand')).map(z => P_.dir > 0 ? z.lo : z.hi).filter(p => P_.dir > 0 ? p > P_.e && p < P_.tp2 : p < P_.e && p > P_.tp2);
        const usd = C.cap * RISK_PCT / 100, eurusd = IN.contexte && IN.contexte.actifs && IN.contexte.actifs.EURUSD ? IN.contexte.actifs.EURUSD.prix_reference : 1.08, lots = usd / (C.eur ? eurusd : 1) / (P_.risk * C.cs);
        const rec = { cle: key, type: 'OR', t: B[st.idxEntree].t + 5 * 6e4, symbole: sym, sens: P_.dir > 0 ? 'ACHAT' : 'VENTE', entree: +P_.e.toFixed(d), stop: +P_.sl.toFixed(d), tp1: +P_.tp1.toFixed(d), tp2: +P_.tp2.toFixed(d), tp3: +P_.tp3.p.toFixed(d), cible3: P_.tp3.n,
          lots: +lots.toFixed(lots < 1 ? 3 : 2), zone: P_.dir > 0 ? [+(st.mid - 0.2 * st.range).toFixed(d), +(st.mid + 0.05 * st.range).toFixed(d)] : [+(st.mid - 0.05 * st.range).toFixed(d), +(st.mid + 0.2 * st.range).toFixed(d)], fvg: null, decalage: IN.actifs[sym].decalage || 0, confirmations: [`OPR (${o.nom}) : impulsion ${sens}`, `Retour au 50 % (${fmt(st.mid, d)})`], fenetre: o.nom, statut: 'ouvert', etapes: 0, v: ENGINE.FEATVER };
        rec.t = now; rec.compte = C.acct; rec.usd = usd; rec.fin_veille = FIN_VEILLE; Object.assign(rec, extrasVeille(sym, P_.dir)); POTS.push(rec);
        msgs.push([`SETUP POTENTIEL · ${C.name} ${rec.sens} (OPR ${o.nom})`, '', `Retour au 50 % de l'OR touché (${fmt(st.mid, d)}), impulsion ${sens}.`,
          obst.length ? `Attention : zone opposée à ${fmt(obst[0], d)} avant le TP2` : 'Pas de zone opposée avant le TP2', '',
          `Je surveille en M5, M3 et M1 jusqu'à ${new Date(rec.fin_veille).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' }).replace(':', 'h')}. Signal ${rec.sens} complet seulement si un CHoCH M1 confirme la reprise ${sens} depuis ${fmt(rec.zone[0], d)} – ${fmt(rec.zone[1], d)}.`,
          `Invalidation : clôture ${rec.sens === 'VENTE' ? 'au-dessus de' : 'sous'} ${fmt(rec.stop, d)}.`].join('\n'));
      }
    }
  }
}
/* alerte quand le prix arrive sur une zone, pendant toutes les sessions suivies (une fois par zone et par jour) */
/* Zones : un seul message à l'ENTRÉE dans une zone 4-5 étoiles, puis la veille M5/M3/M1 lance BUY NOW / SELL NOW si la réaction se confirme.
   Épisode de zone (ETAT ep|actif|type|bas|haut) : ouvert à l'entrée, fermé quand le prix sort de la zone (réaction > 0,5 ATR H1) ou la casse.
   Une zone qui recoupe un épisode ouvert, ou fermé depuis moins de 3 h, ne redéclenche rien. */
let FORCEES = []; try { FORCEES = JSON.parse(fs.readFileSync(path.join(DIR, 'zones_forcees.json'), 'utf8')).filter(f => !f.utilisee && now < f.jusqu); } catch (e) { } /* 16/12 : zones forcées par Pierre, reprises sans attendre 3 h */
function zoneAlerts(msgs, status) {
  for (const sym of TV ? [TV.sym] : IN.actifs_scannes || []) {
    const X = sdFor(sym); if (!X || !X.sd) continue;
    const A = IN.actifs[sym]; if (!A || now - A.m5[A.m5.length - 1][0] > 40 * 60e3) continue;
    const { sd, P, d } = X, a = sd.atr, C = CFG[sym], ctx = IN.contexte && IN.contexte.actifs ? IN.contexte.actifs[sym] : null;
    /* 1. mise à jour des épisodes ouverts : sortie de zone ou cassure */
    for (const k of Object.keys(ETAT)) {
      const p = k.split('|'); if (p[0] !== 'ep' || p[1] !== sym || ETAT[k].sortie) continue;
      const lo = +p[3], hi = +p[4], dem = p[2] === 'demand';
      if (dem ? P > hi + 0.5 * a : P < lo - 0.5 * a) ETAT[k].sortie = now, ETAT[k].issue = 'réaction';
      else if (dem ? P < lo - 0.1 * a : P > hi + 0.1 * a) ETAT[k].sortie = now, ETAT[k].issue = 'cassée';
      /* trade de cette zone stoppé alors que la zone n'est pas cassée : on la réarme UNE fois pour une 2e entrée (nouvelle veille M1) */
      if (!ETAT[k] || ETAT[k].sortie) continue;
      const stoppe = hist.find(h => h.symbole === sym && h.statut === 'clos' && h.issue === 'stop' && !h.kz_be_t && (h.clos_le || 0) > ETAT[k].entree && h.zone && h.zone[0] <= hi + 0.1 * a && h.zone[1] >= lo - 0.1 * a);
      const dejaRearme = Object.keys(ETAT).some(r => { const q = r.split('|'); return q[0] === 're' && q[1] === sym && q[2] === p[2] && +q[3] <= hi + 0.1 * a && +q[4] >= lo - 0.1 * a; });
      if (stoppe && !dejaRearme) { ETAT[`re|${sym}|${p[2]}|${p[3]}|${p[4]}`] = { t: now }; delete ETAT[k];
        msgs.push(`↩️ ${C.name} : le trade de la ${p[2]} ${fmt(lo, d)}–${fmt(hi, d)} a été stoppé, mais la zone n'est pas cassée. Zone désormais mitigée : 2e entrée (une seule) UNIQUEMENT si tout est aligné (5/5, sens H4, intermarché, EMA200), avec une nouvelle confirmation M1.`); }
    }
    const actif = (type, lo, hi) => Object.keys(ETAT).some(k => { const p = k.split('|'); if (p[0] !== 'ep' || p[1] !== sym || p[2] !== type) return false;
      const E = ETAT[k]; if (E.sortie && now - E.sortie > 3 * 36e5) return false; if (E.sortie && FORCEES.some(f => f.symbole === sym && lo <= f.zone[1] && hi >= f.zone[0])) return false; return lo <= +p[4] + 0.1 * a && hi >= +p[3] - 0.1 * a; });
    const asie = {}; sd.liq.forEach(q => { if (q.name === 'AH' || q.name === 'AL') asie[q.name] = q.p; });
    /* 2. entrée dans une nouvelle zone */
    for (const z of sd.zones) {
      const tol = TV ? 0.3 * a : 0.05 * a, dedans = x => x != null && x >= z.lo - tol && x <= z.hi + tol;
      const sup = z.type === 'supply', inside = TV && TV.prix != null ? dedans(TV.prix) || (Math.abs(P - TV.prix) < 0.5 * a && dedans(P)) : dedans(P);
      if (!inside) continue;
      const nomZ = `${z.flip ? 'zone flip' : sup ? 'supply' : 'demand'} ${z.tf} ${fmt(z.lo, d)}–${fmt(z.hi, d)}`;
      if (actif(z.type, z.lo, z.hi)) { if (TV) TVR.push(`${nomZ} : déjà signalée, la veille M1 est en cours ou vient de se terminer.`); continue; }
      /* 17/12 : au plus 2 trades ouverts par zone */
      if (hist.filter(h => h.statut === 'ouvert' && h.symbole === sym && Array.isArray(h.zone) && (h.sens === 'ACHAT') === (z.type === 'demand') && h.zone[0] <= z.hi && h.zone[1] >= z.lo).length >= 2) { if (TV) TVR.push(`${nomZ} : déjà 2 trades ouverts sur cette zone.`); continue; } /* 17/12 : 2e entrée permise (demi-risque, décidé par la veille) */
      const dirZ = sup ? -1 : 1, FB = ENGINE.fibCheck(z, dirZ, sd); if (z.flip && !FB.hit) { if (TV) TVR.push(`${nomZ} : zone flip hors du retracement Fibonacci 50–88,6 %.`); continue; }
      const h1b = toBars(A.h1 || []), b4 = h1b.length > 200 ? ENGINE.lastBOS(SDO.resample(h1b, 4), 2) : 0, I = h1b.length > 200 ? ENGINE.htf(h1b, SDO.resample(h1b, 4)) : null;
      const IMz = ENGINE.intermarket(sym, toBars(A.m5), dirZ, null, CORR), bz = ctx && ctx.biais ? ctx.biais.score : 0;
      const gz = ctx && ctx.gamma ? ctx.gamma.murs.find(w => (sup ? w.name[0] === 'R' : w.name[0] === 'S') && w.prix >= z.lo - 0.15 * sd.atrD && w.prix <= z.hi + 0.15 * sd.atrD) : null;
      const VPz = A.flux ? ENGINE.vpin(A.flux, now) : null;
      const FZ = ({ vpin_eleve: VPz && VPz.pct >= 0.8 ? 1 : 0, flux_aligne: VPz && VPz.desequilibre * dirZ >= 0.08 ? 1 : 0, flux_contre: VPz && VPz.desequilibre * dirZ <= -0.08 ? 1 : 0, zone_h4: z.tf === 'H4' ? 1 : 0, zone_h1_h4: z.multi ? 1 : 0, zone_fraiche: z.fresh ? 1 : 0, zone_fvg: z.fvg ? 1 : 0, zone_fib: FB.hit ? 1 : 0, htf_aligne: b4 === dirZ ? 1 : 0, htf_contre: b4 === -dirZ ? 1 : 0,
        ema50_h1_aligne: I ? (dirZ > 0 ? P > I.ema50 : P < I.ema50) ? 1 : 0 : 0, ema200_h1_aligne: I ? (dirZ > 0 ? P > I.ema200 : P < I.ema200) ? 1 : 0 : 0, inter_aligne: IMz.aligne, inter_contre: IMz.contre, biais_macro_aligne: bz * dirZ >= 0.35 ? 1 : 0, gamma_confluence: gz ? 1 : 0, achat: dirZ > 0 ? 1 : 0, zone_flip: z.flip ? 1 : 0 });
      const ETz = ENGINE.etoiles(FZ);
      if (ETz.n < MIN_ETOILES) { if (TV) TVR.push(`${nomZ} : note ${ETz.n}/5 seulement (minimum ${MIN_ETOILES}/5)${ETz.raisons.length ? ' : ' + ETz.raisons.join(', ') : ''}.`); continue; }
      /* contre la structure H4 : zone signalée en CONTRE-TENDANCE (gestion rapide à 0,5 %) tant que l'apprentissage ne l'a pas coupée */
      /* zone déjà jouée et stoppée (mitigée) : 2e entrée seulement si TOUT est aligné — 5 étoiles, sens H4, intermarché non contre */
      const mitigee = Object.keys(ETAT).some(r => { const q = r.split('|'); return q[0] === 're' && q[1] === sym && q[2] === z.type && +q[3] <= z.hi + 0.1 * a && +q[4] >= z.lo - 0.1 * a; });
      if (mitigee && (ETz.n < 5 || FZ.htf_contre || FZ.inter_contre || FZ.ema200_h1_aligne === 0)) { if (TV) TVR.push(`${nomZ} : zone déjà jouée (stoppée) ; 2e entrée seulement si tout est aligné (5/5, sens H4, intermarché, EMA200) : ${ETz.n}/5.`); continue; }
      if (FZ.htf_contre && !CONTRE_ACTIF) { if (TV) TVR.push(`${nomZ} : contre la structure H4 (contre-tendance coupée par l'apprentissage).`); continue; }
      if (TV) TV.ok = true;
      ETAT[`ep|${sym}|${z.type}|${z.lo.toFixed(d)}|${z.hi.toFixed(d)}`] = { entree: now };
      /* plan de référence : stop au-delà de la zone, cibles sur la liquidité opposée (la veille resserre le stop sur la structure M1) */
      const stop = sup ? z.hi + 0.1 * a : z.lo - 0.1 * a, risk = Math.abs(P - stop);
      const cibles = sd.liq.filter(q => sup ? q.p < P - 0.5 * a : q.p > P + 0.5 * a).map(q => q.p).sort((x, y) => sup ? y - x : x - y);
      const tp1 = P + dirZ * risk, tp2 = cibles[0] != null ? cibles[0] : P + dirZ * 2 * risk, tp3 = cibles[1] != null ? cibles[1] : P + dirZ * 3 * risk;
      const usd = C.cap * RISK_PCT / 100, eurusd = ctx && IN.contexte.actifs.EURUSD ? IN.contexte.actifs.EURUSD.prix_reference : 1.08, lots = usd / (C.eur ? eurusd : 1) / (risk * C.cs);
      const E = ENG[sym] && (ENG[sym].s.dir === dirZ) && ENG[sym].s.zone.lo <= z.hi && ENG[sym].s.zone.hi >= z.lo ? ENG[sym].s : null;
      const sens = sup ? 'VENTE' : 'ACHAT', fin = SESS ? FIN_VEILLE : now + 3 * 36e5;
      const plus = [z.fresh ? 'zone fraîche' : `retestée ${z.touches}×`, z.fvg ? 'FVG' : null, z.multi ? 'vue en H1 et H4' : null,
        FB.hit ? (FB.ote ? 'OTE Fibonacci 61,8–78,6 %' : 'retracement Fibonacci 50–88,6 %') : null,
        [asie.AH, asie.AL].some(p => p && p >= z.lo - 0.25 * a && p <= z.hi + 0.25 * a) ? 'alignée sur le haut/bas asiatique' : null, gz ? 'confluence gamma' : null].filter(Boolean);
      const BJ = (() => { try { return biaisJour(toBars(A.h1 || []), now); } catch (e) { return null; } })();
      if (BJ && BJ.dir === dirZ) plus.push(`biais du jour ${dirZ > 0 ? 'haussier' : 'baissier'} (PDH/PDL, objectif ${fmt(BJ.cible, d)})`);
      if (TV) msgs.push(`📈 Ton alerte TradingView (« ${String(TV.texte || '').slice(0, 120)} ») : ✅ PERTINENTE${TV.sens && TV.sens !== sens ? ` — attention, tu parlais d'un ${TV.sens.toLowerCase()}, la zone donne un${sens === 'VENTE' ? 'e' : ''} ${sens.toLowerCase()}` : ''}. Détails ci-dessous, la veille M1 démarre.`);
      msgs.push([`📍 ${sym} · ${sens} · ${lots.toFixed(lots < 1 ? 3 : 2)} lot (si entrée à la zone) · DANS LA ZONE ${ETz.txt}${FZ.htf_contre ? ' · ⚠️ CONTRE-TENDANCE' : ''}`, `ATTENTE DE CONFIRMATION : ne rentre pas encore.`, ...canauxZone(sym, dirZ > 0 ? 'ACHAT' : 'VENTE').map(l => '📡 ' + l), ...(GEO[sym] && ['élevé', 'extrême'].includes(GEO[sym].niveau) ? [geoTxt(GEO[sym]) + (GEO[sym].sens_probable && GEO[sym].sens_probable * dirZ < 0 ? ' · CONTRE cette zone' : ''), geoTitre(GEO[sym])].filter(Boolean) : []), ...(FZ.htf_contre ? [`⚠️ Contre la structure H4 : trade plus risqué. Si confirmé : 0,5 % de risque, 50 % fermés à 1R + break-even, le reste à la 1re cible.`] : []), '',
        `${z.flip ? 'Zone flip ' + z.tf + ' (' + (sup ? 'résistance' : 'support') + ')' : (sup ? 'Supply ' : 'Demand ') + z.tf} ${fmt(z.lo, d)} – ${fmt(z.hi, d)}, prix ${fmt(P, d)}`,
        `Note ${ETz.n}/5 : ${ETz.raisons.join(', ')}`, plus.length ? 'Atouts : ' + plus.join(', ') : '', ...IMz.lignes.map(l => '◦ ' + l), ...(VPz ? [`◦ VPIN ${fmt(VPz.vpin, 2)} (${Math.round(VPz.pct * 100)}e percentile sur 3 j${VPz.pct >= 0.8 ? ', flux informé élevé' : ''}) · flux sur 1 h : ${VPz.desequilibre > 0.08 ? 'acheteurs agressifs dominants' : VPz.desequilibre < -0.08 ? 'vendeurs agressifs dominants' : 'équilibré'}`] : []),
        bz * dirZ <= -0.35 ? 'Attention : contre le biais macro.' : '', BJ && BJ.box && (dirZ > 0 ? BJ.box.p >= 2 / 3 : BJ.box.p <= 1 / 3) ? `◦ Box de la veille : ${dirZ > 0 ? 'achat dans le tiers haut' : 'vente dans le tiers bas'} (${Math.round(BJ.box.p * 100)} %) — sur 2 ans ces trades n'ont rapporté que +0,07R en moyenne (contre +0,62R pour les autres) : information seulement.` : '', BJ && BJ.dir === -dirZ ? `◦ Biais du jour PDH/PDL ${BJ.dir > 0 ? 'haussier' : 'baissier'} (objectif ${fmt(BJ.cible, d)}) : contre ce trade — information seulement, la note n'en tient pas compte.` : '', '',
        `Je surveille la réaction en M5, M3 et M1 jusqu'à ${new Date(fin).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' }).replace(':', 'h')}.`,
        `Dès que c'est confirmé, tu reçois 🟢🟢 BUY NOW ou 🔴🔴 SELL NOW avec l'entrée, le stop, les TP et la taille.`,
        `Zone invalidée si clôture ${sup ? 'au-dessus de' : 'sous'} ${fmt(stop, d)}.`, '',
        `Plan indicatif si tu entres maintenant (stop derrière la zone) : entrée ≈ ${fmt(P, d)} · stop ${fmt(stop, d)} · TP1 ${fmt(P + dirZ * 2 * risk, d)} (2R)`,
        ...cibles.filter(c => Math.abs(c - P) >= 2 * risk).slice(0, 2).map((c, i) => `TP${i + 2} ${fmt(c, d)} (${(Math.abs(c - P) / risk).toFixed(1).replace('.', ',')}R)`),
        `Taille ${BASE.nom} (1 %) : ${(lots).toFixed(lots < 1 ? 3 : 2)} lot · le BUY/SELL NOW donnera un stop plus serré, donc une taille plus grosse.`].filter((l, i, arr) => l !== '' || (arr[i - 1] !== '' && i > 0)).join('\n'));
      const rec = { cle: `${sym}|${dirZ}|${z.lo.toFixed(d)}`, t: now, symbole: sym, sens, entree: +P.toFixed(d), stop: +stop.toFixed(d), tp1: +tp1.toFixed(d), tp2: +tp2.toFixed(d), tp3: +tp3.toFixed(d), cible3: 'liquidité',
        lots: +lots.toFixed(lots < 1 ? 3 : 2), zone: [+z.lo.toFixed(d), +z.hi.toFixed(d)], fib: FB.hit ? (L => { const R = L.hi - L.lo, lv = r => +(dirZ > 0 ? L.hi - r * R : L.lo + r * R).toFixed(d); return { tf: L.tf, f618: lv(0.618), f764: lv(0.764), f786: lv(0.786), f886: lv(0.886) }; })(FB.hit) : null, fvg: null, decalage: A.decalage || 0, confirmations: [`${z.flip ? 'Zone flip' : sup ? 'Supply' : 'Demand'} ${z.tf} ${fmt(z.lo, d)} – ${fmt(z.hi, d)} (${ETz.n}/5)`, ...ETz.raisons, ...(E ? E.conf : [])],
        indicateurs: IMz.lignes, v: ENGINE.FEATVER, variables: E ? E.f : FZ, etoiles: ETz.n, fenetre: IN.fenetre, compte: C.acct, usd, fin_veille: fin, type: 'ZONE', source: A.source || 'Yahoo', epic: A.epic || null, liq: sd.liq.map(q => ({ name: q.name, p: q.p })), atr: a,
        obstacles: [...sd.zones.filter(o => o.type === (sup ? 'demand' : 'supply') && (sup ? o.hi < P : o.lo > P)).map(o => ({ p: sup ? o.hi : o.lo, n: `${o.type} ${o.tf}`, zone: 1, majeur: ENGINE.obstacleMajeur(o) })),
          ...sd.liq.filter(q => sup ? q.p < P : q.p > P).map(q => ({ p: q.p, n: q.name })),
          ...((ctx && ctx.gamma && ctx.gamma.murs) || []).filter(w => sup ? w.prix < P : w.prix > P).map(w => ({ p: w.prix, n: 'mur gamma ' + w.name })), ...zonesM15(sym, P, sup)] };
      POTS.push(rec);
      status.actifs[sym] = `dans la zone ${sens} ${fmt(z.lo, d)} – ${fmt(z.hi, d)} : veille M1 lancée`;
      break; /* une zone à la fois par actif */
    }
  }
}
function briefing(msgs) {
  /* briefing 30 min avant chaque session ; s'il a été manqué (scanner arrêté), rattrapage dans les 2 premières heures */
  const hR = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' }).replace(':', 'h');
  /* 23/12 (Pierre) : le briefing de New York part 30 min avant la kill zone US (ouverture de Wall Street, 18 h 30 La Réunion), pas avant le début de session */
  const kzUS = s => { for (let t = s.debut; t < s.fin; t += 5 * 6e4) if (ENGINE.killzones(t).us) return t; return s.debut; };
  const avant = s => s.k === 'newyork' ? kzUS(s) - 30 * 6e4 : s.debut - 35 * 6e4;
  const S_ = (IN.sessions || []).filter(s => s.k !== 'londres_pm').find(s => now >= avant(s) && now < Math.min(s.fin, s.debut + 2 * 36e5, avant(s) + 2 * 36e5));
  if (!S_) return; const sess = { k: S_.k, n: `${S_.nom} (${hR(S_.debut)}–${hR(S_.fin)})` }; const key = `${jourR(S_.debut)}|briefing|${sess.k}`; if (ETAT[key]) return;
  const lines = [now < S_.debut ? `Briefing avant la ${sess.n}` : `Briefing ${sess.n}, session en cours`, ''];
  for (const sym of IN.actifs_scannes || []) {
    const X = sdFor(sym); if (!X || !X.sd) continue; const d = X.d, P = X.P, C = CFG[sym], ctx = IN.contexte && IN.contexte.actifs ? IN.contexte.actifs[sym] : null;
    const lv = [];
    X.sd.zones.forEach(z => lv.push({ p: z.type === 'supply' ? z.lo : z.hi, t: `${z.type === 'supply' ? 'supply' : 'demand'} ${z.tf} ${fmt(z.lo, d)}–${fmt(z.hi, d)}`, s: z.type === 'supply' ? 1 : -1 }));
    X.sd.liq.filter(q => ['AH', 'AL', 'PDH', 'PDL', 'EQH', 'EQL'].includes(q.name)).forEach(q => lv.push({ p: q.p, t: `${{ AH: 'haut asiatique', AL: 'bas asiatique', PDH: 'PDH', PDL: 'PDL', EQH: 'EQH', EQL: 'EQL' }[q.name]} ${fmt(q.p, d)}`, s: q.p > P ? 1 : -1 }));
    if (ctx && ctx.gamma) ctx.gamma.murs.forEach(w => lv.push({ p: w.prix, t: `${w.name} gamma ${fmt(w.prix, d)}`, s: w.prix > P ? 1 : -1 }));
    const up = lv.filter(l => l.p > P).sort((a, b) => a.p - b.p).slice(0, 4), dn = lv.filter(l => l.p <= P).sort((a, b) => b.p - a.p).slice(0, 4);
    lines.push(`${C.name} ${fmt(P, d)}${ctx && ctx.biais ? ' · biais ' + ctx.biais.lecture : ''}`, `  Au-dessus : ${up.map(l => l.t).join(' · ') || '—'}`, `  En dessous : ${dn.map(l => l.t).join(' · ') || '—'}`, '');
  }
  /* intermarché : où en sont le DXY, les taux, les indices US et le VIX sur les 3 dernières heures */
  const im = Object.keys(ENGINE.NOMS).map(k => { const B = CORR[k]; if (!B || B.length < 40) return null; const j = ENGINE.idxAt(B, now); if (j < 37 || now - B[j].t > 2 * 36e5) return null; const mv = ENGINE.zmove(B, j, 36); if (!mv) return null;
    const sens = Math.abs(mv.z) < 0.5 ? 'stable' : mv.z > 0 ? 'en hausse' : 'en baisse';
    return k === 'US10Y' ? `Taux 10 ans US ${sens}` : `${ENGINE.NOMS[k]} ${fmt(B[j].c, 2)} (${mv.pct > 0 ? '+' : ''}${fmt(mv.pct, 2)} %, ${sens})`; }).filter(Boolean);
  if (im.length) { lines.push('Intermarché sur 3 h : ' + im.join(' · ')); const dxy = CORR.DXY && ENGINE.idxAt(CORR.DXY, now) > 37 ? ENGINE.zmove(CORR.DXY, ENGINE.idxAt(CORR.DXY, now), 36) : null; if (dxy && Math.abs(dxy.z) >= 1) lines.push(`→ Dollar ${dxy.z > 0 ? 'fort : pression baissière sur l\'or et l\'EUR/USD' : 'faible : soutien pour l\'or et l\'EUR/USD'}.`); lines.push(''); }
  const N = (IN.annonces || []).filter(e => e.imp === 'High' && e.t > now && e.t < now + 10 * 36e5);
  { const G = Object.entries(GEO).filter(([k, g]) => CFG[k] && ['élevé', 'extrême'].includes(g.niveau)); lines.push(G.length ? ['🌍 Géopolitique :', ...G.flatMap(([, g]) => [geoTxt(g), geoTitre(g)].filter(Boolean))].join('\n') : (IN.geopolitique ? '🌍 Géopolitique : rien d\'inhabituel sur tes actifs.' : '🌍 Géopolitique : données indisponibles.')); lines.push(''); }
  lines.push(N.length ? 'Annonces fortes à venir : ' + N.map(e => `${e.cur} ${e.title} ${hm(e.t)}`).join(' ; ') : 'Pas d\'annonce forte dans les 10 prochaines heures.');
  const opens = OPENING.OPENS.map(o => ({ o, ts: OPENING.openTs(o, now) })).filter(x => x.ts > now && x.ts < now + 4 * 36e5);
  if (opens.length) lines.push('Ouvertures : ' + opens.map(x => `${x.o.nom} à ${new Date(x.ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' })}`).join(' ; ') + ' (OPR suivi en direct).');
  if (lines.length > 3) { msgs.unshift(lines.join('\n')); ETAT[key] = now; }
}

async function lancerVeilles() {
  for (const s of POTS) {
    if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPOSITORY) { console.error('[veille] pas de jeton GitHub'); continue; }
    const sig = { ...s, type: s.type || 'SDO', annonces: (IN.annonces || []).filter(e => e.imp === 'High' && CFG[s.symbole].curs.includes(e.cur) && e.t > now - 30 * 6e4 && e.t < Math.max(now + 3 * 36e5, s.fin_veille || 0) + 36e5).map(e => e.t), eurusd: IN.contexte && IN.contexte.actifs && IN.contexte.actifs.EURUSD ? IN.contexte.actifs.EURUSD.prix_reference : 1.08 };
    /* zones transmises au module de test « ordre limite au bord de la zone » (démo « Test ordre limit », 15/12) */
    if (sig.type === 'ZONE' && sig.zone) { try { const F = path.join('signals', 'zones_limite.json'); let L = []; try { L = JSON.parse(fs.readFileSync(F, 'utf8')); } catch (e) { }
      L = L.filter(z => now - z.t < 2 * 864e5 && !(z.cle === sig.cle && z.t === sig.t)); L.push({ cle: sig.cle, t: sig.t, symbole: sig.symbole, sens: sig.sens, zone: sig.zone, stop: sig.stop, epic: sig.epic, etoiles: sig.etoiles, variables: sig.variables, obstacles: sig.obstacles, annonces: sig.annonces, fin_veille: sig.fin_veille, eurusd: sig.eurusd });
      fs.writeFileSync(F, JSON.stringify(L.slice(-60), null, 1)); } catch (e) { console.error('[limite] zones', e.message); } }
    try { const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/veille.yml/dispatches`, { method: 'POST', headers: { authorization: 'Bearer ' + process.env.GITHUB_TOKEN, accept: 'application/vnd.github+json', 'content-type': 'application/json' }, body: JSON.stringify({ ref: 'main', inputs: { signal: JSON.stringify(sig) } }) }); console.error('[veille]', s.symbole, r.status); } catch (e) { console.error('[veille]', e.message); }
  }
}

/* alerte TradingView : verdict sur la zone de l'alerte ; si pertinente, message de zone + veille M1 (même filtres que le scan) */
async function modeTV() {
  const msgs = [], status = { actifs: {} };
  if (!TV || !TV.sym || !CFG[TV.sym]) { await tg(`📈 Alerte TradingView reçue (« ${String((TV && TV.texte) || '').slice(0, 150)} ») mais je n'ai pas reconnu l'actif. Actifs suivis : ${Object.keys(CFG).join(', ')}.`); return; }
  const X = sdFor(TV.sym), A = IN.actifs[TV.sym];
  if (!X || !X.sd || !A || !A.m5 || !A.m5.length || now - A.m5[A.m5.length - 1][0] > 40 * 60e3) { await tg(`📈 Alerte TradingView sur ${TV.sym} : pas de cotation récente (marché fermé ?), analyse impossible pour l'instant.`); return; }
  try { zoneAlerts(msgs, status); } catch (e) { console.error('[tv]', e.message); }
  if (!TV.ok) {
    const { sd, P, d } = X, a = sd.atr, ref = TV.prix || P;
    const proches = sd.zones.map(z => ({ z, dist: ref < z.lo ? z.lo - ref : ref > z.hi ? ref - z.hi : 0 })).sort((x, y) => x.dist - y.dist).slice(0, 3);
    const liq = sd.liq.filter(q => Math.abs(q.p - ref) <= 0.5 * a).map(q => `${q.name} ${fmt(q.p, d)}`);
    msgs.push([`📈 Ton alerte TradingView (« ${String(TV.texte || '').slice(0, 120)} ») : ❌ PAS PERTINENTE pour la méthode SDO, pas de veille lancée.`,
      `${CFG[TV.sym].name} ${fmt(P, d)}${TV.prix ? ` (alerte à ${fmt(TV.prix, d)})` : ''}`,
      ...(TVR.length ? TVR.map(r => '• ' + r) : ['• Aucune zone supply/demand H1/H4 à ce niveau (tolérance 0,3 ATR H1).']),
      liq.length ? `Liquidité à proximité : ${liq.join(' · ')} (risque de mèche avant la réaction)` : '',
      proches.length ? 'Zones les plus proches : ' + proches.map(({ z, dist }) => `${z.type} ${z.tf} ${fmt(z.lo, d)}–${fmt(z.hi, d)}${z.fresh ? ' fraîche' : ` (${z.touches}× testée)`}${z.fvg ? ' FVG' : ''} à ${(dist / a).toFixed(1).replace('.', ',')} ATR`).join(' · ') : ''].filter(Boolean).join('\n'));
  }
  for (const m of msgs) await tg(m);
  await lancerVeilles();
  fs.writeFileSync(ETAT_F, JSON.stringify(ETAT)); /* l'épisode de zone est mémorisé : le scan ne relancera pas la même veille */
}

(async () => {
  try { canauxCoherents(sym => { const A = IN.actifs && IN.actifs[sym], m = A && (A.m5 || A.bars); const x = m && m[m.length - 1]; return x ? (Array.isArray(x) ? x[4] : x.c) : null; }); } catch (e) { console.error('[canaux]', e.message); }
  if (TV) return modeTV();
  const status = { le: now, fenetre: IN.fenetre, setups: IN.setups !== false, actifs: {}, sources: Object.fromEntries(Object.entries(IN.actifs || {}).map(([k, v]) => [k, v.source || 'Yahoo'])), bougies: Object.fromEntries(Object.entries(IN.actifs || {}).map(([k, v]) => [k, v.bougies ? { source: v.bougies, ecart: v.ecart_alpine ?? null } : null])) }, msgs = [];
  /* signaux confirmés par la veille (fichiers écrits par veille.js) */
  const CF = path.join(DIR, 'confirmes');
  if (fs.existsSync(CF)) for (const f of fs.readdirSync(CF)) { try { const r = JSON.parse(fs.readFileSync(path.join(CF, f), 'utf8')); if (!r.statut) r.statut = 'ouvert'; if (!hist.some(h => h.cle === r.cle && h.t === r.t)) hist.push(r); } catch (e) { } }
  /* 23/12 : les trades « ordre limite » envoyés aux comptes principaux arrivaient sans statut → jamais suivis (ni stop suiveur ni TP sur Alpine / Upcomers). Rattrapage des 72 dernières heures. */
  for (const h of hist) if (!h.statut && h.gestion === 'suivi' && h.limite && now - h.t < 72 * 36e5) { h.statut = 'ouvert'; h.etapes = h.etapes || 0; }
  /* 27/12 (Pierre) : trades dont la fermeture à 72 h n'a pas pu passer (marché fermé) et qu'il veut garder avec leur stop / TP : gestion reprise, sans limite de 72 h */
  let GR = []; try { GR = JSON.parse(fs.readFileSync(path.join(DIR, 'rules.json'), 'utf8')).gestion_reprise || []; } catch (e) { }
  for (const g of GR) for (const h of hist) if (h.cle === g.cle && h.t === g.t && !h.sans_72h) {
    h.sans_72h = true; if (h.issue === 'clôturé après 72 h') { h.statut = 'ouvert'; delete h.issue; delete h.r; delete h.clos_le; } }
  const toBE = [];
  const moves = [];
  for (const s of hist.filter(x => x.statut === 'ouvert')) { const before = s.etapes || 0; const r = track(s); if (s.gestion === 'suivi') { if ((s.etapes || 0) > before && s.statut === 'ouvert') moves.push(s); } else if (before < 1 && (s.etapes || 0) >= 1 && s.statut === 'ouvert') toBE.push(s); if (r) msgs.push(`${CFG[s.symbole].name} ${s.sens} du ${hm(s.t)} : ${r.msg}${s.statut === 'clos' ? ` (${s.r > 0 ? '+' : ''}${fmt(s.r, 2)} R)` : ''}`); }
  try { geoOuverts(msgs, moves); } catch (e) { console.error('[géopolitique]', e.message); }
  try { kzSecurite(msgs, moves); } catch (e) { console.error('[kill zone sécurité]', e.message); }
  try { canauxOuverts(msgs); } catch (e) { console.error('[canaux]', e.message); }
  try { canauxIdees(msgs); } catch (e) { console.error('[canaux] idées', e.message); }
  for (const sym of IN.setups === false ? [] : IN.actifs_scannes || []) {
    const A = IN.actifs[sym]; if (!A) { status.actifs[sym] = 'bougies indisponibles'; continue; }
    const N = newsFor(sym), r = detect(sym, A, IN.contexte, N);
    if (!r.setup) { status.actifs[sym] = r.reason; continue; }
    const s = r.setup, d = r.d, key = `${sym}|${s.dir}|${s.zone.lo.toFixed(d)}`;
    const ET = ENGINE.etoiles(s.f);
    if (ET.n < MIN_ETOILES) { status.actifs[sym] = `setup ${s.dir > 0 ? 'achat' : 'vente'} ${ET.n}/5 non envoyé (minimum ${MIN_ETOILES}/5)${ET.raisons.length ? ' : ' + ET.raisons.join(', ') : ''}`; continue; }
    /* le setup moteur (CHoCH M5) sert d'information : le message part à l'entrée dans la zone, le signal vient de la veille M1 */
    ENG[sym] = { s, ET, d }; status.actifs[sym] = `setup moteur ${s.dir > 0 ? 'achat' : 'vente'} ${ET.n}/5 (information, le signal vient de la veille)`;
  }
  if (IN.setups === false) for (const sym of IN.actifs_scannes || []) status.actifs[sym] = 'zones seulement (pas de signaux automatiques à cette heure)';
  try { briefing(msgs); } catch (e) { console.error('[briefing]', e.message); }
  try { kzReprises(msgs); } catch (e) { console.error('[kill zone reprise]', e.message); }
  try { zoneAlerts(msgs, status); } catch (e) { console.error('[zones]', e.message); }
  try { openings(msgs); } catch (e) { console.error('[opening]', e.message); }
  for (const k of Object.keys(ETAT)) if (now - (Object.values(ETAT[k]).find(v => typeof v === 'number') || ETAT[k]) > 7 * 864e5) delete ETAT[k];
  fs.writeFileSync(ETAT_F, JSON.stringify(ETAT));
  if (process.env.TELEGRAM_TOKEN && !process.env.TELEGRAM_CHAT_ID && !fs.existsSync(CHAT)) await tg(null);
  if (process.env.TELEGRAM_TEST === 'true') msgs.push('Test du scanner SDO : la liaison GitHub → Telegram fonctionne.');
  try { const EX = require('./executor.js'); if (EX.ready()) for (const s of moves) { const ok = await EX.deplacerStop(s.cle, s.stop_courant, s.etapes === 1 && !s.tp2_pris, !!s.tp1_pris, !!s.tp2_pris); if (ok) { const dd = IN.actifs[s.symbole] ? IN.actifs[s.symbole].decimales : 2, b = ok.be; msgs.push(`${CFG[s.symbole].name} ${s.sens} : stop déplacé à ${fmt(ok.niveau, dd)} sur le compte démo${b && b.spread != null ? ` (break-even + frais : spread ${fmt(b.spread, dd)}${b.prime ? `, prime du stop garanti ${fmt(b.prime, dd)}` : ''}${b.nuits ? `, ${b.nuits} nuit(s) de financement ${fmt(b.frais_nuit, dd)}` : ''})` : ''}.`); } } } catch (e) { msgs.push('Déplacement du stop impossible : ' + e.message); }
  /* frais (prime du stop garanti, spread par heure) : réappris toutes les heures sur le compte démo */
  try { const EX = require('./executor.js'); if (EX.ready() && (!ETAT.frais || now - ETAT.frais.t > 36e5)) { ETAT.frais = { t: now }; await require('./frais.js').apprendre(require('./capital_exec.js'), [...new Set(Object.values(EX.CONF.epics || {}).concat(['GOLD', 'EURUSD', 'DE40', 'BTCUSD', 'OIL_CRUDE', 'AUDUSD']))]); } } catch (e) { console.error('[frais]', e.message); }
  /* trades « suivi » clôturés par le suivi : fermeture de ce qui resterait ouvert sur le compte démo */
  try { const EX = require('./executor.js'); if (EX.ready()) for (const s of hist.filter(x => x.gestion === 'suivi' && x.statut === 'clos' && x.clos_le > now - 864e5)) { const n = await EX.fermerPosition(s.cle, s.t); if (n) msgs.push(`${CFG[s.symbole] ? CFG[s.symbole].name : s.symbole} ${s.sens} : ${n} position(s) fermée(s) sur le compte démo (${s.issue}, ${s.r > 0 ? '+' : ''}${String(s.r).replace('.', ',')}R au suivi).`); } } catch (e) { console.error('[démo] fermeture', e.message); }
  /* 19/12 : gestion des comptes de test par association d'actifs (un processus par compte : le compte Capital.com est fixé au chargement) */
  try { const CT_ = JSON.parse(fs.readFileSync('execution.json', 'utf8')).comptes_test || []; if (require('./capital_exec.js').ready()) for (const P of CT_) {
    const o = require('child_process').execFileSync('node', [path.join('comptes', 'test_controle.js')], { env: { ...process.env, EXEC_PROFIL: P.nom }, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'ignore'] }); if (o && o.trim()) msgs.push('🧪 ' + o.trim()); } } catch (e) { console.error('[comptes de test]', e.message.slice(0, 120)); }
  /* comptes cTrader des prop firms (PTB, Alpine) : même gestion que la démo + contrôles propres à chaque compte */
  try { const CTX = require('./ctrader_comptes.js'); if (CTX.pret()) {
    for (const s of moves) for (const l of await CTX.deplacer(s.cle, s.t, s.stop_courant, !!s.tp1_pris, !!s.tp2_pris)) msgs.push(`${CFG[s.symbole].name} ${s.sens} · ${l}`);
    /* 22/12 : resynchronisation toutes les 5 min des trades déjà sécurisés (stop au BE réel ou au stop suiveur) : un déplacement raté (refus, redémarrage) est rattrapé */
    for (const s of hist.filter(x => x.gestion === 'suivi' && x.statut !== 'clos' && (x.etapes || 0) >= 1 && !moves.includes(x))) { const k = 'sync|' + s.cle; if (ETAT[k] && now - ETAT[k] < 5 * 6e4) continue; ETAT[k] = now;
      for (const l of await CTX.deplacer(s.cle, s.t, s.stop_courant, !!s.tp1_pris, !!s.tp2_pris)) msgs.push(`${CFG[s.symbole].name} ${s.sens} · ${l}`); }
    for (const s of hist.filter(x => x.gestion === 'suivi' && x.statut === 'clos' && x.clos_le > now - 864e5)) for (const l of await CTX.fermer(s.cle, s.t)) msgs.push(`${CFG[s.symbole] ? CFG[s.symbole].name : s.symbole} ${s.sens} clôturé au suivi (${s.issue}) · ${l}`);
    const CURS = Object.fromEntries(Object.entries(CFG).map(([k, v]) => [k, v.curs]));
    try { await repriseObstacle(msgs, CTX); } catch (e) { console.error('[reprise obstacle]', e.message); }
    try { await surveillerManuelles(msgs); } catch (e) { console.error('[positions manuelles]', e.message); }
    fs.writeFileSync(ETAT_F, JSON.stringify(ETAT)); /* 21/12 : les alertes des positions manuelles sont mémorisées (avant, l'état était écrit AVANT cette surveillance → le même message repartait à chaque scan) */
    for (const l of await CTX.controles((IN.annonces || []).filter(e => e.imp === 'High').map(e => ({ t: e.t, cur: e.cur })), CURS, now)) msgs.push('🏦 ' + l);
  } } catch (e) { console.error('[cTrader comptes]', e.message); msgs.push('⚠️ Comptes cTrader : ' + e.message); }
  try { const EX = require('./executor.js'); if (EX.ready()) for (const s of toBE) { const n = await EX.breakEven(s.cle); if (n) msgs.push(`${CFG[s.symbole].name} ${s.sens} : TP1 atteint, stop déplacé au point d'entrée sur ${n} position(s) du compte ${EX.CONF.compte_reel ? 'réel' : 'démo'}.`); } } catch (e) { msgs.push('Break-even automatique impossible : ' + e.message); }
  for (const m of msgs) await tg(m);
  /* lance la veille M5 / M3 / M1 pour chaque setup potentiel (workflow veille.yml) */
  await lancerVeilles();
  const closed = hist.filter(h => h.statut === 'clos' && h.issue !== 'expiré');
  status.stats = { signaux: hist.length, clos: closed.length, gagnants: closed.filter(h => h.r > 0).length, r_total: +closed.reduce((a, h) => a + h.r, 0).toFixed(2) };
  fs.writeFileSync(HIST, JSON.stringify(hist.slice(-500), null, 1));
  fs.writeFileSync(STAT, JSON.stringify(status, null, 1));
  console.error(JSON.stringify(status.actifs), msgs.length ? `· ${msgs.length} message(s)` : '');
})();
