#!/usr/bin/env node
/* Veille de confirmation après un SETUP POTENTIEL : surveille le prix minute par minute (M1, M3, M5) jusqu'à la fin de la session
   pour proposer l'entrée la plus propre : retour dans la zone idéale (FVG M5 ou zone), puis CHoCH M1.
   Usage : node veille.js '<signal JSON>'   (lancé par le workflow veille.yml) */
const fs = require('fs'), path = require('path');
const S = JSON.parse(process.argv[2] || process.env.SIGNAL || '{}');
const TK = { XAUUSD: ['GC=F', 2], EURUSD: ['EURUSD=X', 5], GER40: ['^GDAXI', 1], BTCUSD: ['BTC-USD', 0], USOIL: ['CL=F', 2], AUDUSD: ['AUDUSD=X', 5] }, NAME = { XAUUSD: 'Or', EURUSD: 'EUR/USD', GER40: 'DAX', BTCUSD: 'BTC', USOIL: 'Pétrole WTI', AUDUSD: 'AUD/USD' };
const [ticker, d] = TK[S.symbole] || [null, 2], dir = S.sens === 'ACHAT' ? 1 : -1, T0 = Date.now();
/* la veille dure toute la session (au moins 60 min, au plus 5 h 40 : limite d'un job GitHub) */
const DUREE = Math.min(340 * 6e4, Math.max(60 * 6e4, (S.fin_veille || 0) - T0));
const fmt = v => v == null ? '—' : (+v).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* bilan du jour (heure de La Réunion) à partir des signaux suivis par le scanner, en % du compte (1 R = 1 %) */
const LIMITE_JOUR = 2.5;
/* trade encore ouvert en sens inverse sur le même actif (suivi du bot) : on ne le contredit pas */
function opposeOuvert(sym, sens) {
  try { return JSON.parse(fs.readFileSync(path.join('signals', 'history.json'), 'utf8')).find(h => h.statut === 'ouvert' && h.symbole === sym && h.sens !== sens) || null; } catch (e) { return null; }
}

function limiteJour(risqueNouveau = 1) {
  /* la veille peut tourner plusieurs heures : on récupère d'abord l'état à jour du dépôt (trades ouverts ou clôturés par les autres veilles) */
  try { require('child_process').execSync('git pull -q --rebase -X theirs', { stdio: 'ignore', timeout: 30000 }); } catch (e) { console.error('[veille] état non rafraîchi'); }
  const jour = t => new Date(t).toLocaleDateString('fr-FR', { timeZone: 'Indian/Reunion' }), auj = jour(Date.now());
  let H = []; try { H = JSON.parse(fs.readFileSync(path.join('signals', 'history.json'), 'utf8')); } catch (e) { }
  try { for (const f of fs.readdirSync(path.join('signals', 'confirmes'))) { const r = JSON.parse(fs.readFileSync(path.join('signals', 'confirmes', f), 'utf8')); if (!H.some(x => x.cle === r.cle && x.t === r.t)) H.push(r); } } catch (e) { }
  /* compteur remis à zéro à minuit (heure de La Réunion) : un trade compte pour le jour où il a été ouvert */
  const perte = H.filter(x => x.statut === 'clos' && jour(x.t) === auj).reduce((a, x) => a + (+x.r || 0) * (x.risque_facteur || 1), 0);
  const ouvert = H.filter(x => x.statut === 'ouvert' && !x.etapes && jour(x.t) === auj).reduce((a, x) => a + (x.risque_facteur || 1), 0);
  /* limite de perte nette du jour (les gains compensent les pertes) : 2,5 % ; plus de nouveau trade si le pire cas la dépasserait */
  return { perte, ouvert, H, bloque: perte - ouvert - risqueNouveau < -LIMITE_JOUR - 1e-9 };
}

/* plan complet pour un trade écarté par le bot (pour le tester à la main) : entrée, stop, TP1 2R, cibles, taille Alpine 5 000 $ à 1 % */
function planManuel(e, sl, dir) {
  const R = Math.abs(e - sl); if (!(R > 0)) return '';
  const noms = { AH: 'haut asiatique', AL: 'bas asiatique', PDH: 'plus haut d\'hier', PDL: 'plus bas d\'hier', PWH: 'plus haut sem. dernière', PWL: 'plus bas sem. dernière', EQH: 'equal highs', EQL: 'equal lows' };
  const C = (S.obstacles || []).filter(o => dir > 0 ? o.p > e + 2 * R : o.p < e - 2 * R).sort((a, b) => dir * (a.p - b.p)).slice(0, 3);
  const lots = S.lots && S.usd ? S.lots * (Math.abs(S.entree - S.stop) / R) * (5000 / 100) / S.usd : null;
  return '\n\n' + [`Plan manuel · ${S.symbole}${lots ? ' · ' + lots.toFixed(lots < 1 ? 3 : 2) + ' lot' : ''} :`, `Entrée ≈ ${fmt(e)} · Stop ${fmt(sl)} (${fmt(R)})`, `TP1 ${fmt(e + dir * 2 * R)} (2R)`,
    ...C.map((c, i) => `TP${i + 2} ${fmt(c.p)} · ${noms[c.n] || c.n} · ${(Math.abs(c.p - e) / R).toFixed(1).replace('.', ',')}R`),
    lots ? `Taille Alpine 5 000 $ (1 %) : ${lots.toFixed(lots < 1 ? 3 : 2)} lot` : ''].filter(Boolean).join('\n');
}

async function tg(text) {
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  console.error('[message]', text.split('\n')[0]); if (/^🏦/.test(text)) console.error('[comptes]', text.replace(/\n/g, ' | ')); /* 24/12 : détail des comptes cTrader gardé dans le journal */ if (!tok || !chat) { console.error('[telegram] pas de token ou de chat'); return false; }
  /* envoi vérifié : jusqu'à 4 essais, le résultat est écrit dans le journal du workflow */
  for (let i = 1; i <= 4; i++) {
    try { const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) }); const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { console.error('[telegram] envoyé (message', j.result && j.result.message_id, ')'); return true; } console.error('[telegram] échec', r.status, j.description || ''); }
    catch (e) { console.error('[telegram] erreur', e.message); }
    await new Promise(r => setTimeout(r, 3000 * i));
  }
  return false;
}
/* M1 : OANDA en priorité (temps réel, bougies clôturées seulement), Yahoo en secours */
const OA_INST = { XAUUSD: 'XAU_USD', EURUSD: 'EUR_USD', GER40: 'DE30_EUR' }[S.symbole], OA_TOK = (process.env.OANDA_TOKEN || '').trim();
let OA_HOST = null, SOURCE = null;
async function m1oanda() {
  if (!OA_TOK || !OA_INST) return null;
  for (const host of OA_HOST ? [OA_HOST] : ['https://api-fxpractice.oanda.com', 'https://api-fxtrade.oanda.com']) {
    try {
      const r = await fetch(`${host}/v3/instruments/${OA_INST}/candles?granularity=M1&count=500&price=M`, { headers: { authorization: 'Bearer ' + OA_TOK, 'accept-datetime-format': 'UNIX' } });
      if (r.status === 401) continue; if (!r.ok) return null; OA_HOST = host;
      const j = await r.json();
      return (j.candles || []).filter(c => c.complete).map(c => ({ t: Math.round(+c.time * 1000), o: +c.mid.o, h: +c.mid.h, l: +c.mid.l, c: +c.mid.c }));
    } catch (e) { return null; }
  }
  return null;
}
/* Swissquote (or, EUR/USD) : prix en direct toutes les 5 s, bougies M1 construites ici ; l'historique avant le démarrage vient de Yahoo */
const SQ_INST = { XAUUSD: 'XAU/USD', EURUSD: 'EUR/USD' }[S.symbole], LIVE = []; let yCache = null, yT = 0, sqErr = 0, HIST = null;
async function sqPoll() {
  if (!SQ_INST || sqErr > 20) return false;
  try {
    const r = await fetch(`https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${SQ_INST}`, { headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!r.ok) { sqErr++; return false; }
    const j = await r.json(), best = j.reduce((a, b) => (b.ts || 0) > (a.ts || 0) ? b : a), q = best.spreadProfilePrices[0], p = (+q.bid + +q.ask) / 2;
    if (!isFinite(p)) return false;
    const k = Math.floor(Date.now() / 6e4) * 6e4, l = LIVE[LIVE.length - 1];
    if (l && l.t === k) { l.h = Math.max(l.h, p); l.l = Math.min(l.l, p); l.c = p; } else LIVE.push({ t: k, o: p, h: p, l: p, c: p });
    sqErr = 0; return true;
  } catch (e) { sqErr++; return false; }
}
/* Capital.com (si les secrets existent et que le scan l'a utilisé) : bougies M1 clôturées, lues toutes les 5 s */
const CAPB = process.env.CAPITAL_BASE || 'https://demo-api-capital.backend-capital.com', CAP_OK = ['CAPITAL_API_KEY', 'CAPITAL_IDENTIFIER', 'CAPITAL_API_PASSWORD'].every(k => (process.env[k] || '').trim());
let CAPS = null, capErr = 0;
async function capLogin() {
  const r = await fetch(`${CAPB}/api/v1/session`, { method: 'POST', headers: { 'X-CAP-API-KEY': process.env.CAPITAL_API_KEY.trim(), 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: process.env.CAPITAL_IDENTIFIER.trim(), password: process.env.CAPITAL_API_PASSWORD.trim(), encryptedPassword: false }) });
  if (!r.ok) throw new Error('connexion Capital.com ' + r.status);
  CAPS = { cst: r.headers.get('cst'), xst: r.headers.get('x-security-token') };
}
async function m1capital() {
  if (!CAP_OK || !S.epic || capErr > 10) return null;
  try {
    if (!CAPS) await capLogin();
    let r = await fetch(`${CAPB}/api/v1/prices/${S.epic}?resolution=MINUTE&max=400`, { headers: { CST: CAPS.cst, 'X-SECURITY-TOKEN': CAPS.xst } });
    if (r.status === 401) { await capLogin(); r = await fetch(`${CAPB}/api/v1/prices/${S.epic}?resolution=MINUTE&max=400`, { headers: { CST: CAPS.cst, 'X-SECURITY-TOKEN': CAPS.xst } }); }
    if (!r.ok) { capErr++; return null; }
    const j = await r.json(), k = Math.floor(Date.now() / 6e4) * 6e4, mid = x => x.ask != null ? (+x.bid + +x.ask) / 2 : +x.bid;
    capErr = 0;
    return (j.prices || []).map(b => ({ t: Date.parse(b.snapshotTimeUTC.slice(0, 19) + 'Z'), o: mid(b.openPrice), h: mid(b.highPrice), l: mid(b.lowPrice), c: mid(b.closePrice) })).filter(b => b.t < k); /* bougies clôturées */
  } catch (e) { capErr++; console.error('[capital]', e.message); return null; }
}
/* 20/12 (Pierre) : bougies M1 Alpine (cTrader, lecture seule), celles de la validation, recalées sur le prix Capital.com par l'écart médian
   des 30 dernières clôtures communes ; repli sur Capital.com si Alpine manque, est en retard de plus de 3 min ou sans recouvrement */
const CT_NOMS = { XAUUSD: ['XAUUSD', 'GOLD'], GER40: ['DAXEUR', 'GER40', 'DE40'], EURUSD: ['EURUSD'], BTCUSD: ['BTCUSD'] }[S.symbole];
let CTV = null, CTSV = null, CTSYMV = null, ALC = [], alpErr = 0;
async function m1alpine(cp) {
  if (!CT_NOMS || !process.env.CTRADER_CLIENT_ID || alpErr > 10) return null;
  try {
    const compte = JSON.parse(fs.readFileSync(path.join(__dirname, 'execution.json'), 'utf8')).comptes_ctrader[0].compte;
    if (!CTV) CTV = require('./ctrader.js');
    if (!CTSV) { CTSV = await CTV.session(compte, false); CTSYMV = await CTV.findSymbol(CTSV, compte, CT_NOMS); }
    if (!CTSYMV) { alpErr = 99; return null; }
    const now = Date.now(), de = ALC.length ? ALC[ALC.length - 1].t - 3 * 6e4 : now - 420 * 6e4, M = new Map(ALC.map(b => [b.t, b]));
    for (const b of await CTV.trendbars(CTSV, compte, CTSYMV.symbolId, 1, de, now)) M.set(b.t, { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c });
    const k = Math.floor(now / 6e4) * 6e4; ALC = [...M.values()].filter(b => b.t < k && b.t > now - 600 * 6e4).sort((x, y) => x.t - y.t); alpErr = 0;
    if (!ALC.length || k - 6e4 - ALC[ALC.length - 1].t > 3 * 6e4) return null;
    const C = new Map(cp.map(b => [b.t, b.c])), dd = ALC.filter(b => C.has(b.t)).slice(-30).map(b => C.get(b.t) - b.c).sort((x, y) => x - y);
    if (dd.length < 5) return null;
    const e = dd[dd.length >> 1], last = ALC[ALC.length - 1].t;
    return ALC.map(b => ({ t: b.t, o: b.o + e, h: b.h + e, l: b.l + e, c: b.c + e })).concat(cp.filter(b => b.t > last));
  } catch (e) { alpErr++; console.error('[alpine]', e.message); try { CTSV && CTSV.close(); } catch (e2) { } CTSV = null; return null; }
}
/* 28/12 (Pierre) : divergence or / argent (SMT) sur les 3 dernières heures — l'or dépasse son extrême des 3 h précédentes côté du trade, l'argent non.
   Backtest 2 ans (or, gestion actuelle) : trades avec SMT +28R PF 4,3 contre +8R sans. Bougies M1 Alpine (lecture seule). Retourne true / false / null (données manquantes). */
async function smtArgent(dir) { if (!process.env.CTRADER_CLIENT_ID) return null; try {
    if (!CTV) CTV = require('./ctrader.js'); const compte = JSON.parse(fs.readFileSync(path.join(__dirname, 'execution.json'), 'utf8')).comptes_ctrader[0].compte;
    if (!CTSV) CTSV = await CTV.session(compte, false);
    const now = Date.now(), k = Math.floor(now / 6e4) * 6e4, lire = async noms => { const sy = await CTV.findSymbol(CTSV, compte, noms); if (!sy) return null; return (await CTV.trendbars(CTSV, compte, sy.symbolId, 1, now - 400 * 6e4, now)).filter(b => b.t < k).sort((a, b) => a.t - b.t).slice(-360); };
    const AU = await lire(['XAUUSD', 'GOLD']), AG = await lire(['XAGUSD', 'SILVER']); if (!AU || !AG || AU.length < 300 || AG.length < 300 || k - AG[AG.length - 1].t > 10 * 6e4) return null;
    const dep = B => { const r = B.slice(-180), a = B.slice(-360, -180); return dir > 0 ? Math.min(...r.map(b => b.l)) < Math.min(...a.map(b => b.l)) : Math.max(...r.map(b => b.h)) > Math.max(...a.map(b => b.h)); };
    return dep(AU) && !dep(AG); } catch (e) { console.error('[smt argent]', e.message); try { CTSV && CTSV.close(); } catch (e2) { } CTSV = null; return null; } }
async function m1() {
  const cp = await m1capital();
  if (cp && cp.length) {
    const al = await m1alpine(cp);
    if (al) { if (SOURCE !== 'Alpine') { SOURCE = 'Alpine'; console.error('[veille] source Alpine (recalée sur Capital.com)'); } return al; }
    if (SOURCE !== 'Capital.com') { SOURCE = 'Capital.com'; console.error('[veille] source Capital.com', S.epic); } return cp; }
  if (S.source === 'Capital.com' && ['XAUUSD', 'GER40', 'USOIL'].includes(S.symbole)) { await sleep(5e3); return null; } /* pas de mélange avec des prix d'une autre source */
  if (SQ_INST && !(OA_TOK && OA_INST)) {
    const ok = await sqPoll();
    if (ok || LIVE.length) {
      if (SOURCE !== 'Swissquote') { SOURCE = 'Swissquote'; console.error('[veille] source Swissquote en direct', SQ_INST); }
      const k = Math.floor(Date.now() / 6e4) * 6e4, done = LIVE.filter(b => b.t < k); /* seulement les bougies M1 clôturées */
      /* historique Yahoo figé dès la première bougie en direct clôturée (les index de la veille restent stables) */
      if (!HIST && (!yCache || Date.now() - yT > 60e3)) { const y = await m1yahoo(); if (y) { yCache = y; yT = Date.now(); } }
      if (!HIST && done.length) {
        const t0 = done[0].t, hb = (yCache || []).filter(b => b.t < t0).map(b => ({ ...b }));
        HIST = hb;
      }
      return (HIST || []).concat(done);
    }
  }
  return m1autres();
}
async function m1autres() {
  const oa = await m1oanda(); if (oa && oa.length) { if (SOURCE !== 'OANDA') { SOURCE = 'OANDA'; console.error('[veille] source OANDA', OA_INST); } return oa; }
  if (S.source === 'OANDA' && S.symbole === 'XAUUSD') return null; /* le future Yahoo n'est pas au même prix que le comptant OANDA */
  if (SOURCE !== 'Yahoo') { SOURCE = 'Yahoo'; console.error('[veille] source Yahoo (secours)'); }
  return m1yahoo();
}
async function m1yahoo() {
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1m&range=1d`, { headers: { 'user-agent': 'Mozilla/5.0' } });
      if (!r.ok) continue; const j = await r.json(), R = j.chart.result[0], q = R.indicators.quote[0], off = S.decalage || 0;
      return R.timestamp.map((t, i) => ({ t: t * 1000, o: q.open[i] + off, h: q.high[i] + off, l: q.low[i] + off, c: q.close[i] + off })).filter(b => b.c != null && isFinite(b.c));
    } catch (e) { }
  }
  return null;
}
const resample = (B, n) => { const out = []; for (const b of B) { const k = Math.floor(b.t / (n * 6e4)); const l = out[out.length - 1]; if (l && l.k === k) { l.h = Math.max(l.h, b.h); l.l = Math.min(l.l, b.l); l.c = b.c; } else out.push({ k, t: k * n * 6e4, o: b.o, h: b.h, l: b.l, c: b.c }); } return out; };
/* CHoCH dans le sens du trade après l'extrême atteint depuis l'entrée en zone */
function choch(B, from, k = 2) {
  if (B.length - from < 4) return null;
  let ex = from; for (let i = from; i < B.length; i++) if (dir < 0 ? B[i].h > B[ex].h : B[i].l < B[ex].l) ex = i;
  let sw = -1; for (let i = ex - 1; i >= Math.max(0, from - 30); i--) { let ok = true; for (let x = i - k; x <= i + k; x++) if (x !== i && x >= 0 && x < B.length && (dir < 0 ? B[x].l < B[i].l : B[x].h > B[i].h)) ok = false; if (ok) { sw = i; break; } }
  if (sw < 0) return null;
  const lvl = dir < 0 ? B[sw].l : B[sw].h;
  for (let i = ex + 1; i < B.length; i++) if (dir < 0 ? B[i].c < lvl : B[i].c > lvl) return { i, ex, lvl, extreme: dir < 0 ? B[ex].h : B[ex].l };
  return null;
}

/* rejet M15 (règle du 15/12, étude 12 mois) : bougie M15 close qui a touché la zone et clôture de nouveau hors de la zone, dans le sens du trade */
function rejetM15(B, from, deja) {
  const Z = S.zone || ideal0(); if (!Z) return null;
  const last = B[B.length - 1].t, M = resample(B.slice(Math.max(0, from - 15)), 15).filter(c => c.t + 15 * 6e4 <= last + 6e4);
  let ext = null; for (let i = from; i < B.length; i++) ext = ext == null ? (dir < 0 ? B[i].h : B[i].l) : (dir < 0 ? Math.max(ext, B[i].h) : Math.min(ext, B[i].l));
  for (const c of M) { if (deja && c.t <= deja) continue; if (c.t + 15 * 6e4 <= B[from].t) continue;
    const touche = dir < 0 ? c.h >= Z[0] : c.l <= Z[1], rejette = dir < 0 ? c.c < Z[0] && c.c < c.o : c.c > Z[1] && c.c > c.o;
    if (touche && rejette) { const iC = B.findIndex(b => b.t >= c.t + 14 * 6e4); if (iC < 0) continue;
      let ex = null; for (let i = from; i <= iC; i++) ex = ex == null ? (dir < 0 ? B[i].h : B[i].l) : (dir < 0 ? Math.max(ex, B[i].h) : Math.min(ex, B[i].l));
      return { t15: c.t, iC, close: c.c, ext: ex }; } }
  return null;
}
/* rejet M15 CONFIRMÉ (règle du 15/12 après-midi, étude 12 mois × 3 échantillons : +0,19R/trade hors Asie, positif sur les 3) :
   1re bougie M15 qui touche la zone et clôture de nouveau hors de la zone dans le sens du trade, puis une bougie M15 suivante
   qui clôture au-delà de l'extrême de cette bougie de rejet (au-dessus de son plus haut pour un achat). Entrée au marché, stop zone. */
function confirmeM15(B, from, n = 15) { /* 19/12 : unité paramétrable (M5 depuis le 19/12, décision de Pierre) */
  const Z = S.zone || ideal0(); if (!Z) return null;
  const last = B[B.length - 1].t, M = resample(B.slice(Math.max(0, from - n)), n).filter(c => c.t + n * 6e4 <= last + 6e4);
  let rj = null;
  for (const c of M) { if (c.t + n * 6e4 <= B[from].t) continue;
    if (rj && c.t > rj.t && (dir > 0 ? c.c > rj.h : c.c < rj.l)) { const iC = B.findIndex(b => b.t >= c.t + (n - 1) * 6e4); if (iC < 0) return null;
      let ex = null; for (let i = from; i <= iC; i++) ex = ex == null ? (dir < 0 ? B[i].h : B[i].l) : (dir < 0 ? Math.max(ex, B[i].h) : Math.min(ex, B[i].l));
      return { t15: c.t, iC, close: c.c, ext: ex, rejet: rj.t }; }
    const touche = dir < 0 ? c.h >= Z[0] : c.l <= Z[1], rejette = dir < 0 ? c.c < Z[0] && c.c < c.o : c.c > Z[1] && c.c > c.o;
    if (!rj && touche && rejette) rj = c; }
  return null;
}
function ideal0() { return null; }

(async () => {
  if (S.test) { const ok = await tg('Test de la veille : les messages BUY NOW / SELL NOW arrivent bien ici ✅'); console.error('[test] résultat', ok); if (!ok) process.exitCode = 1; return; }
  if (!ticker) return console.error('Signal invalide');
  const r0 = Math.abs(S.entree - S.stop), ideal = S.zone && S.fvg ? [Math.min(S.zone[0], S.fvg[0]), Math.max(S.zone[1], S.fvg[1])] : S.zone || S.fvg || (dir < 0 ? [S.entree, S.entree + 0.35 * r0] : [S.entree - 0.35 * r0, S.entree]), src = S.zone ? 'zone complète' : S.fvg ? 'FVG M5' : S.type === 'OR' ? 'autour du 50 % de l\'OPR' : 'zone du signal', risk0 = Math.abs(S.entree - S.stop), nm = NAME[S.symbole] || S.symbole;
  console.error('[veille]', nm, S.sens, 'zone', ideal, src);
  let inZone = -1, said = false, last = 0, k = 0, parti = false, POOLWAIT = null, attFvg = false, PB = null, PBfait = 0, CONFfait = 0;
  /* mode d'entrée (signals/rules.json → entree) : « rejet_m15 » = rejet M15 + ordre limite (pullback) ; « choch_m1 » = ancien mode CHoCH M1 (+ FVG M5 en mode qualité) */
  let ENTREE = { mode: 'rejet_m15', pullback: 0.5, stop: 'zone', validite_min: 60 }; try { ENTREE = { ...ENTREE, ...(JSON.parse(fs.readFileSync(path.join('signals', 'rules.json'), 'utf8')).entree || {}) }; } catch (e) { }
  if (ENTREE.par_actif && ENTREE.par_actif[S.symbole]) ENTREE = { ...ENTREE, ...ENTREE.par_actif[S.symbole] }; /* 19/12 : exception par actif (BTC en M5) */
  if (process.env.VERIF_ENTREE) ENTREE.mode = process.env.VERIF_ENTREE; if (process.env.VERIF_STOP) ENTREE.stop = process.env.VERIF_STOP; /* contrôle automatique uniquement */
  const TFC = ENTREE.mode === 'rejet_m5_confirme' ? 5 : 15; /* unité de la confirmation */
  /* IV : signals/iv.json (verif/iv_fetch.py, rafraîchi par la boucle) ; régime haut si dernière IV > 1,15 × médiane des 90 jours précédents */
  const ivHaute = sym => { try { const L = JSON.parse(fs.readFileSync(path.join('signals', 'iv.json'), 'utf8'))[sym]; if (!L || L.length < 30) return null;
    const [t, iv] = L[L.length - 1]; if (Date.now() - t > 4 * 864e5) return null; const H = L.filter(x => x[0] < t && x[0] > t - 90 * 864e5).map(x => x[1]).sort((a, b) => a - b); if (H.length < 20) return null;
    const med = H[H.length >> 1]; return iv > 1.15 * med ? { iv, med } : null; } catch (e) { return null; } };
  let GESTION = 'stop_au_dela', MARGE = 0.3, QUALITE = true, CONTRE_ACTIF = true, FIBSTOP = 0; try { const RJ = JSON.parse(fs.readFileSync(path.join('signals', 'rules.json'), 'utf8')); GESTION = RJ.gestion_liquidite || GESTION; MARGE = RJ.marge_liquidite_atr || MARGE; QUALITE = RJ.mode_qualite !== false; CONTRE_ACTIF = RJ.contre_tendance !== false; } catch (e) { }
  const NOMLIQ = { AH: 'haut asiatique', AL: 'bas asiatique', PDH: 'plus haut d\'hier', PDL: 'plus bas d\'hier', PWH: 'plus haut de la semaine dernière', PWL: 'plus bas de la semaine dernière', EQH: 'equal highs', EQL: 'equal lows' };
  while (Date.now() - T0 < DUREE) {
    const all = await m1(); if (!all) { await sleep(60e3); continue; }
    const B = all.filter(b => b.t >= S.t - 5 * 6e4); if (!B.length) { await sleep(60e3); continue; }
    if (B[B.length - 1].t === last) { await sleep(SOURCE === 'OANDA' ? 8e3 : SOURCE === 'Swissquote' || SOURCE === 'Capital.com' ? 5e3 : 45e3); continue; } last = B[B.length - 1].t;
    for (; k < B.length; k++) {
      const b = B[k];
      if (dir < 0 ? b.c > S.stop : b.c < S.stop) { await tg(`Pas de signal · ${nm} ${S.sens} : clôture au-delà de l'invalidation (${fmt(S.stop)}) avant confirmation. Pas de trade.\nSi une bougie H1 clôture au-delà de la zone, elle passe en zone flip (ancienne ${dir < 0 ? 'supply, support' : 'demand, résistance'}) : je la garde en mémoire et je te la ressignale si le prix revient la tester.`); return; }
      if (inZone < 0 && (dir < 0 ? b.l <= S.tp1 : b.h >= S.tp1)) { parti = true; continue; }
      if (inZone < 0 && (dir < 0 ? b.h >= ideal[0] : b.l <= ideal[1])) inZone = k;
    }
    if (inZone >= 0 && !said) { said = true; console.error('[veille] prix dans la zone d\'entrée'); }
    if (inZone >= 0) {
      /* gestion de la liquidité collée au stop (choisie par le backtest) : en mode « attendre le sweep », pas de signal tant que la liquidité n'est pas prise */
      const sweepOk = !POOLWAIT || B.slice(inZone).some(b => dir > 0 ? b.l < POOLWAIT.p : b.h > POOLWAIT.p);
      let c1 = null;
      if ((ENTREE.mode === 'rejet_m15_confirme' || ENTREE.mode === 'rejet_m5_confirme') && S.zone) {
        /* liquidité collée au stop en mode « attendre le sweep » : on attend le balayage puis une NOUVELLE confirmation M15 après celui-ci */
        const debC = POOLWAIT ? Math.max(inZone, B.findIndex(b => dir > 0 ? b.l < POOLWAIT.p : b.h > POOLWAIT.p)) : inZone;
        if (sweepOk && (!CONFfait || CONFfait <= debC)) { const r = confirmeM15(B, debC, TFC); if (r) { CONFfait = debC + 1;
            const age = (B[B.length - 1].t - B[r.iC].t) / 6e4, ecart = Math.abs(B[B.length - 1].c - r.close), R1 = Math.abs(r.close - S.stop);
            console.error(`[veille] rejet M${TFC} (${new Date(r.rejet).toISOString().slice(11, 16)} UTC) confirmé par la M${TFC} de ${new Date(r.t15).toISOString().slice(11, 16)} UTC (il y a ${age} min)`);
            if (age <= 3 || ecart <= 0.3 * R1) c1 = { i: B.length - 1, extreme: r.ext, conf: true };
            else await tg(`👀 ${nm} ${S.sens} : rejet M${TFC} confirmé à ${new Date(r.t15 + TFC * 6e4).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' })} mais le prix est déjà loin de la clôture de confirmation (${fmt(r.close)}). Le bot ne court pas après le prix.` + planManuel(B[B.length - 1].c, S.stop, dir)); } }
      } else if (ENTREE.mode === 'rejet_m15' && S.zone) {
        if (!PB && sweepOk) { const r = rejetM15(B, inZone, PBfait); if (r) { const lim = r.ext + (r.close - r.ext) * ENTREE.pullback;
            PB = { ...r, lim, expire: r.t15 + 15 * 6e4 + ENTREE.validite_min * 6e4, alerte: false };
            console.error(`[veille] rejet M15 (${new Date(r.t15).toISOString().slice(11, 16)} UTC) : ordre limite à ${fmt(lim)}, valable ${ENTREE.validite_min} min`); } }
        if (PB) {
          let fill = -1; for (let i = PB.iC + 1; i < B.length; i++) if (dir < 0 ? B[i].h >= PB.lim : B[i].l <= PB.lim) { fill = i; break; }
          const slRef = ENTREE.stop === 'zone' ? S.stop : PB.ext - dir * Math.abs(PB.ext - PB.lim) * 0.3, R1 = Math.abs(PB.lim - slRef);
          if (fill >= 0) c1 = { i: fill, extreme: PB.ext, lim: PB.lim, pb: true };
          else if (!PB.alerte && B.slice(PB.iC + 1).some(b => dir < 0 ? b.l <= PB.lim - R1 : b.h >= PB.lim + R1)) { PB.alerte = true;
            await tg(`👀 ${nm} ${S.sens} : rejet M15 validé mais le prix est parti sans pullback (déjà 1R au-delà de l'ordre limite ${fmt(PB.lim)}).\nLe bot ne court pas après le prix. Si tu veux le prendre à la main, juge-le toi-même :` + planManuel(B[B.length - 1].c, S.stop, dir)); }
          if (fill < 0 && B[B.length - 1].t >= PB.expire) { console.error('[veille] ordre limite expiré sans être rempli'); PBfait = PB.t15; PB = null; }
        }
      } else c1 = sweepOk ? choch(B, inZone) : null;
      if (c1) {
        const B3 = resample(B.slice(inZone), 3), c3 = choch(B3, 0), B5 = resample(B.slice(inZone), 5), c5 = choch(B5, 0);
        const rng = B.slice(-30).map(b => b.h - b.l).sort((a, b) => a - b)[15] || risk0 * 0.05;
        let e = c1.pb ? c1.lim : B[c1.i].c;
        let sl = (c1.pb || c1.conf) && ENTREE.stop === 'zone' ? S.stop : c1.extreme - dir * Math.max(rng * 0.5, risk0 * 0.05); if (dir < 0 ? sl > S.stop : sl < S.stop) sl = S.stop;
        /* liquidité non prise juste au-delà du stop (bas/haut asiatique, PDH/PDL, equal lows/highs…) */
        let noteLiq = '';
        if (S.liq && S.atr && !POOLWAIT) {
          const recent = B.slice(-120), pool = S.liq.filter(q => { const dd = dir > 0 ? sl - q.p : q.p - sl; return dd >= -0.3 * S.atr && dd <= 0.5 * S.atr && !recent.some(b => dir > 0 ? b.l < q.p : b.h > q.p); })
            .sort((a, b) => Math.abs(a.p - sl) - Math.abs(b.p - sl))[0];
          if (pool && GESTION === 'attendre_sweep') { POOLWAIT = pool; console.error('[veille] liquidité collée au stop, attente du sweep', pool); continue; }
          if (pool && GESTION === 'stop_au_dela') { sl = pool.p - dir * MARGE * S.atr; noteLiq = `Stop placé au-delà de la liquidité ${NOMLIQ[pool.name] || pool.name} (${fmt(pool.p)}) pour éviter la mèche qui chasse les stops`; }
        }
        /* stop juste AVANT le 0,786 de Fibonacci (moins de 0,3 ATR H1 au-delà) : la mèche va souvent chercher ce niveau.
           Le stop passe de l'autre côté du 0,786 (0,1 ATR de marge) ; la taille s'adapte pour garder le même risque */
        /* stop au-delà du niveau de Fibonacci qui tient le mieux selon l'actif (étude H1 sur 2 ans) :
           or → 0,764 (les retracements s'y arrêtent plus souvent qu'au 0,786) ; autres actifs → 0,886 (le 0,764/0,786 est traversé
           2 fois sur 3 dans un retracement profond, le 0,886 tient 2 fois sur 3). Appliqué si le stop est moins profond que ce niveau,
           et seulement si la cible la plus lointaine reste à 2R au moins et qu'aucun obstacle majeur ne bloque avant 2R avec ce stop.
           La taille baisse d'autant : le risque en dollars reste le même. */
        if (S.fib && S.atr) {
          const cle = S.symbole === 'XAUUSD' ? 'f764' : 'f886', f = S.fib[cle] || (cle === 'f764' ? S.fib.f786 : null), nomF = cle === 'f764' ? '0,764' : '0,886';
          if (f && (dir > 0 ? sl > f - 0.1 * S.atr : sl < f + 0.1 * S.atr) && (dir > 0 ? f < e : f > e)) {
            const nsl = f - dir * 0.1 * S.atr, nr = Math.abs(e - nsl), OBj = (S.obstacles || []).filter(o => dir > 0 ? o.p > e : o.p < e);
            const loin = Math.max(0, ...OBj.map(o => Math.abs(o.p - e)), S.tp3 ? Math.abs(S.tp3 - e) : 0, S.tp2 ? Math.abs(S.tp2 - e) : 0);
            const bloque = OBj.find(o => o.zone && o.majeur !== false && Math.abs(o.p - e) < 2 * nr);
            if (loin >= 2 * nr && !bloque) { const avant = Math.abs(e - sl); sl = nsl; FIBSTOP = cle;
              noteLiq = (noteLiq ? noteLiq + ' · ' : '') + `Stop placé au-delà du ${nomF} de Fibonacci ${S.fib.tf} (${fmt(f)}) : stop ${(nr / avant).toFixed(1).replace('.', ',')}× plus large, taille réduite d'autant (même risque)`; }
            else console.error('[veille] stop Fibonacci non appliqué :', loin < 2 * nr ? 'cible < 2R' : 'obstacle avant 2R');
          } }
        if (POOLWAIT) noteLiq = `Entrée après le sweep de la liquidité ${NOMLIQ[POOLWAIT.name] || POOLWAIT.name} (${fmt(POOLWAIT.p)})`;
        /* risque réduit (0,5 %) si contre-tendance ou liquidité collée au stop */
        const V0 = S.variables || {}, RF = { facteur: 1, raisons: [] };
        if (V0.htf_contre) RF.raisons.push('contre la structure H4');
        if (V0.ema200_h1_aligne === 0) RF.raisons.push('contre l\'EMA200 H1');
        if (V0.flux_contre) RF.raisons.push('flux d\'ordres (VPIN) contre le trade');
        if (noteLiq && !POOLWAIT) RF.raisons.push('liquidité non prise près du stop');
        /* risque géopolitique (veille GDELT / Google News, moins de 2 h) : risque réduit ; extrême et contre la pression probable : pas de trade */
        let GEO = null; try { const G = JSON.parse(fs.readFileSync(path.join('signals', 'geopol.json'), 'utf8')); if (Date.now() - G.le < 2 * 36e5) GEO = (G.actifs || {})[S.symbole] || null; } catch (e) { }
        const geoRisque = GEO && ['élevé', 'extrême'].includes(GEO.niveau), geoContre = geoRisque && GEO.sens_probable && GEO.sens_probable * dir < 0;
        if (geoRisque) RF.raisons.push(`risque géopolitique ${GEO.niveau}${geoContre ? ' et contre la pression probable' : ''}`);
        if (RF.raisons.length) RF.facteur = 0.5;
        if (GEO && GEO.niveau === 'extrême' && geoContre) { await tg(`Pas de signal · ${nm} ${S.sens} : confirmé en M1, mais risque géopolitique EXTRÊME qui pousse dans l'autre sens (${GEO.escalade >= GEO.apaisement ? 'escalade' : 'apaisement'}${(GEO.titres || [])[0] ? ` : « ${GEO.titres[0].titre.replace(/ - [^-]+$/, '').slice(0, 100)} »` : ''}). Trade écarté.` + planManuel(e, sl, dir)); return; }
        /* mode qualité (backtest : 4-5 étoiles sans facteur de risque + FVG M5 = +0,43 R/trade contre +0,15 R pour tous les 4-5 étoiles) :
           pas de signal s'il reste un facteur de risque ; on attend une FVG M5 dans le sens du trade avant d'envoyer */
        if (QUALITE) {
          /* avec la gestion « suivi », seuls les trades contre la structure H4 restent perdants (−0,67 R) : on les écarte ;
             contre l'EMA200, liquidité collée ou flux contraire restent positifs (+0,2 à +0,4 R) : pris à 0,5 % de risque */
          if (V0.htf_contre && !CONTRE_ACTIF) { await tg(`Pas de signal · ${nm} ${S.sens} : confirmé en M1 mais contre la structure H4 (contre-tendance coupée par l'apprentissage : négative sur 30 trades). Trade écarté.` + planManuel(e, sl, dir)); return; }
          const fvg5 = c1.pb || c1.conf || B5.some((b, i) => i >= 2 && (dir > 0 ? B5[i - 2].h < b.l : B5[i - 2].l > b.h)); /* rejet M15 + pullback : pas d'exigence de FVG M5 (étude 12 mois) */
          if (!fvg5) { if (!attFvg) { attFvg = true; console.error('[veille] CHoCH M1 sans FVG M5 : attente'); } continue; }
        }
        /* 29/12 (Pierre, backtest 2 ans EUR/USD : +30R → +63R, positif les deux années) : stop minimum en pips (risque en $ inchangé, lot réduit) ;
           l'obstacle avant 2R est ensuite vérifié avec ce nouveau stop */
        { const B = ((JSON.parse(fs.readFileSync('execution.json', 'utf8')).stop_bornes_pips || {})[S.symbole] || {}).principal;
          if (B) { const pip = S.symbole.endsWith('JPY') ? 0.01 : 0.0001, d0 = Math.abs(e - sl) / pip, d1 = Math.min(B[1] ?? Infinity, Math.max(B[0] ?? 0, d0));
            if (Math.abs(d1 - d0) > 0.05) { console.error(`[veille] stop ${d0.toFixed(1)} pips ramené à ${d1.toFixed(1)} pips (règle du 29/12)`); noteLiq = (noteLiq ? noteLiq + ' · ' : '') + `stop ${d0 < d1 ? 'élargi' : 'réduit'} à ${d1.toFixed(0)} pips (au lieu de ${d0.toFixed(1)}), même risque en $`; sl = e - dir * d1 * pip; } } }
        e = +e.toFixed(d); sl = +sl.toFixed(d);
        const COMPTES = [{ nom: 'Alpine 5 000 $', cap: 5000 }];
        let AUTO = false; try { const C = JSON.parse(fs.readFileSync('execution.json', 'utf8')); AUTO = !!C.actif && (C.actifs_autorises || []).includes(S.symbole); } catch (err) { }
        const risk = Math.abs(e - sl), rr = t => Math.abs(t - e) / risk, lots = S.lots ? S.lots * risk0 / risk : null;
        const tp1 = e + dir * risk, tp2 = rr(S.tp2) >= 2 && (dir > 0 ? S.tp2 > e : S.tp2 < e) ? S.tp2 : e + dir * 2 * risk, tp3 = (dir > 0 ? S.tp3 > tp2 : S.tp3 < tp2) ? S.tp3 : null;
        /* cibles au-delà de 2R (zones opposées, liquidité, murs gamma) ; en mode qualité, pas de trade si une zone opposée bloque avant 2R */
        const OB = (S.obstacles || []).filter(o => dir > 0 ? o.p > e : o.p < e).sort((a, b) => dir * (a.p - b.p));
        /* seuls les obstacles MAJEURS bloquent (zone H4, H1+H4, ou fraîche avec FVG) : en backtest −0,35 R ; les mineurs cèdent souvent (+0,42 R) */
        const bloque2R = OB.find(o => o.zone && o.majeur !== false && rr(o.p) < 2), mineur2R = OB.find(o => o.zone && o.majeur === false && rr(o.p) < 2);
        /* test du 15/12 (demande de Pierre) : avec un obstacle majeur avant 2R, le trade est pris sur la démo « Account » SEULEMENT, pour mesurer l'impact ;
           jamais sur Alpine ni les autres comptes cTrader */
        /* zones forcées par Pierre (signals/zones_forcees.json) : trade envoyé aussi sur Alpine malgré un obstacle avant 2R, une seule fois */
        let FORCE = null; try { FORCE = JSON.parse(fs.readFileSync(path.join('signals', 'zones_forcees.json'), 'utf8')).find(f => !f.utilisee && Date.now() < f.jusqu && f.symbole === S.symbole && f.sens === S.sens && S.zone && S.zone[0] <= f.zone[1] && S.zone[1] >= f.zone[0]) || null; } catch (err) { }
        let OBST_TEST = null; if (!FORCE) try { OBST_TEST = QUALITE && bloque2R && JSON.parse(fs.readFileSync(path.join('signals', 'rules.json'), 'utf8')).obstacle_test_demo === true ? bloque2R : null; } catch (err) { }
        /* 21/12 (Pierre) : trade avec obstacle avant 2R → aussi sur Alpine pour les actifs autorisés, à demi-risque (gestion Alpine 1R25 appliquée par ctrader_comptes) */
        let OA = null; try { OA = JSON.parse(fs.readFileSync(path.join('signals', 'rules.json'), 'utf8')).obstacle_alpine || null; } catch (err) { }
        const OBST_ALP = !!(OBST_TEST && OA && (OA.actifs || []).includes(S.symbole));
        if (QUALITE && bloque2R && !OBST_TEST && !FORCE) { await tg(`Pas de signal · ${nm} ${S.sens} : confirmé en M1 mais ${bloque2R.n} à ${fmt(bloque2R.p)} bloque avant 2R (${rr(bloque2R.p).toFixed(1).replace('.', ',')}R). Trade écarté.` + planManuel(e, sl, dir)); return; }
        let CIB = OB.filter(o => rr(o.p) >= 2).filter((o, i, a) => i === 0 || Math.abs(o.p - a[i - 1].p) > 0.25 * risk).slice(0, 6).map(o => ({ p: +o.p.toFixed(d), n: NOMLIQ[o.n] || o.n, rr: +rr(o.p).toFixed(1) }));
        let SORTIE = 'suivi', BE_R = 1.5, TP1_R = 2, TP1_PART = 0.25, OLV = null; try { const RJ2 = JSON.parse(fs.readFileSync(path.join('signals', 'rules.json'), 'utf8')); SORTIE = RJ2.gestion_sortie || SORTIE; BE_R = RJ2.be_r || BE_R; TP1_R = RJ2.tp1_r || TP1_R; TP1_PART = RJ2.tp1_part ?? TP1_PART; OLV = RJ2.gestion_olinvest ? { tp2_r: RJ2.tp2_r || 5, tp2_part: RJ2.tp2_part ?? 0.5 } : null;
          const GA = (RJ2.gestion_par_actif || {})[S.symbole]; if (GA) { BE_R = GA.be_r ?? BE_R; TP1_R = GA.tp1_r ?? TP1_R; TP1_PART = GA.tp1_part ?? TP1_PART; OLV = null; } /* gestion propre à l'actif (pétrole : 50 % à 1R + BE) */ } catch (err) { }
        /* pas d'obstacle identifié au-delà de 2R : cibles d'extension à 3R et 5R pour garder la même gestion */
        if (!CIB.length) [3, 5].forEach(k => CIB.push({ p: +(e + dir * k * risk).toFixed(d), n: `extension ${k}R`, rr: k }));
        const CIB0 = CIB.slice();
        const SUIVI = SORTIE === 'suivi';
        /* gestion Olinvest (15/12) : le reste ne suit que les cibles au-delà du TP2 (5R) ; sans cible au-delà, extensions 7R et 10R */
        if (OLV && SUIVI) { const C5 = CIB.filter(c => c.rr > OLV.tp2_r); CIB = C5.length ? C5 : [7, 10].map(k => ({ p: +(e + dir * k * risk).toFixed(d), n: `extension ${k}R`, rr: k })); }
        /* trade en sens inverse d'un trade encore ouvert sur le même actif : c'est un retracement contre la tendance en cours.
           On ne touche pas au trade initial ; celui-ci est sécurisé vite : risque 0,5 %, TP1 à 1R (50 %) + break-even, le reste vise la 1re cible seulement */
        const CONTRE = opposeOuvert(S.symbole, S.sens) || (V0.htf_contre ? { tendance: true } : null);
        /* 16/12 (Pierre) : trade de test avec un obstacle avant 2R → TP1 un peu avant l'obstacle (obstacle − 0,1R) s'il est à 1,2R ou plus,
           sinon TP1 fixe à 1R ; 50 % encaissés au TP1 puis break-even */
        if (OBST_TEST && SUIVI) { const rO = rr(OBST_TEST.p); OLV = null; TP1_R = rO >= 1.2 ? +(rO - 0.1).toFixed(2) : 1; TP1_PART = 0.5; BE_R = TP1_R; }
        if (CONTRE && SUIVI) { OLV = null; CIB = CIB0.slice(0, 1); BE_R = 1; TP1_R = 1; TP1_PART = 0.5; CIB = CIB.slice(0, 1); RF.facteur = Math.min(RF.facteur, 0.5); if (CONTRE.sens) RF.raisons.push(`en sens inverse de la ${CONTRE.sens.toLowerCase()} en cours`); }
        /* volatilité implicite haute (IV du jour > 1,15 × médiane 90 j, or / BTC / pétrole) : sortie complète à 3R, break-even à 1R (règle validée par Pierre le 14/12, backtest IV) */
        let IV_OK = true; try { IV_OK = JSON.parse(fs.readFileSync(path.join('signals', 'rules.json'), 'utf8')).iv_haute_3r !== false; } catch (err) { }
        const IVH = IV_OK ? ivHaute(S.symbole) : null;
        if (IVH && SUIVI && !CONTRE) { BE_R = 1; TP1_PART = 0; CIB = [{ p: +(e + dir * 3 * risk).toFixed(d), n: 'sortie complète (IV haute)', rr: 3 }]; }
        const pr = v => +v.toFixed(d);
        /* frais : spread du moment + prime du stop garanti (apprise sur la démo), en R. Taille calculée frais compris ;
           frais lourds : seulement les 5 étoiles qui visent 2R nets, à 0,5 % ; spread démesuré : pas de trade */
        let FR = null, DEC = null;
        try { const FRA = require('./frais.js'); let spNow = null;
          if (CAP_OK && S.epic) { try { spNow = (await require('./capital_exec.js').marche(S.epic)).spread; } catch (err) { } }
          FR = FRA.cout(S.epic, e, spNow); DEC = FRA.decision({ R: risk, spread: FR.spread, anormal: FR.anormal, prime: FR.prime, etoiles: S.etoiles || 0, cibleRR: CIB.length ? CIB[CIB.length - 1].rr : 2 });
        } catch (err) { console.error('[frais]', err.message); }
        const txtFrais = () => `${FR.anormal ? `spread anormal ${fmt(FR.spread)} (habituellement ${fmt(FR.typique)}) + ` : ''}prime du stop garanti ≈ ${fmt(FR.prime)} = ${DEC.cR.toFixed(2).replace('.', ',')}R`;
        if (DEC && !DEC.ok) { await tg(`Pas de signal · ${nm} ${S.sens} : confirmé en M1, mais frais trop lourds : ${txtFrais()} pour un stop de ${fmt(risk)}. ${DEC.raison[0].toUpperCase() + DEC.raison.slice(1)}. Trade écarté.` + planManuel(e, sl, dir)); return; }
        if (DEC && DEC.facteur < 1) { RF.facteur = Math.min(RF.facteur, DEC.facteur); RF.raisons.push('frais élevés'); }
        /* limite de perte du jour (base Alpine 5 000 $ : 3 %) : pertes clôturées du jour + risque des trades encore ouverts + ce trade */
        /* annonce forte dans l'heure qui vient (ou il y a moins de 30 min) : pas de signal */
        const ann = (S.annonces || []).find(a => Date.now() >= a - 60 * 6e4 && Date.now() <= a + 30 * 6e4);
        if (ann) { await tg(`Pas de signal · ${nm} ${S.sens} : confirmé en M1, mais annonce forte à ${new Date(ann).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' })} (moins d'1 h). Trade écarté.` + planManuel(e, sl, dir)); return; }
        /* règle du 15/12 : pas d'entrée dans les 15 min qui précèdent une kill zone (Londres 11 h, New York 16 h, heure de La Réunion) */
        { const kz = process.env.VERIF_SANS_KZ ? null : require('./engine.js').killzones(Date.now()).avant; /* heure d'hiver / d'été gérée (Londres 8 h locale = 12 h La Réunion en hiver) */
          if (kz) { /* 16/12 (Pierre) : la zone n'est pas perdue, le scan la réarme dès l'ouverture de la kill zone */
            try { const D = path.join('signals', 'zones_kz'); fs.mkdirSync(D, { recursive: true }); fs.writeFileSync(path.join(D, String(S.cle).replace(/[^A-Za-z0-9._-]+/g, '_') + '_' + Date.now() + '.json'), JSON.stringify({ symbole: S.symbole, sens: S.sens, zone: S.zone || null, t: Date.now(), kz: kz.nom, motif: 'refus' })); } catch (err) { }
            await tg(`Pas de signal · ${nm} ${S.sens} : confirmé en M1, mais la kill zone de ${kz.nom} ouvre dans ${kz.dans} min. Trade écarté pour l'instant : la zone sera reprise dès l'ouverture de la kill zone si le prix y revient et confirme.` + planManuel(e, sl, dir)); return; } }
        /* règle du 15/12 : pas d'entrée pendant la session asiatique (0 h - 7 h UTC = 4 h - 11 h La Réunion) : −0,11R/trade sur 12 mois */
        { const SA = ENTREE.sans_asie_utc, h = new Date().getUTCHours();
          if (!process.env.VERIF_SANS_KZ && Array.isArray(SA) && h >= SA[0] && h < SA[1] && !(ENTREE.asie_autorisee || []).includes(S.symbole)) { /* or et EUR/USD autorisés en Asie depuis le 15/12 (backtest 2 ans conditions réelles) */ await tg(`Pas de signal · ${nm} ${S.sens} : confirmé, mais en session asiatique (pas d'entrée entre ${(SA[0] + 4) % 24} h et ${(SA[1] + 4) % 24} h, heure de La Réunion). Trade écarté.` + planManuel(e, sl, dir)); return; } }
        /* 17/12 (Pierre) : 2e entrée sur une zone déjà en position autorisée à demi-risque, jamais de 3e ; plafond de 3 % de risque ouvert sur l'ensemble des trades du bot */
        { const H0 = limiteJour(0).H, zO = H0.filter(x => x.statut === 'ouvert' && x.symbole === S.symbole && x.sens === S.sens && Array.isArray(x.zone) && Array.isArray(S.zone) && x.zone[0] <= S.zone[1] && x.zone[1] >= S.zone[0]);
          if (zO.length >= 2) { await tg(`Pas de signal · ${nm} ${S.sens} : déjà 2 trades ouverts sur cette zone, pas de 3e entrée.`); return; }
          if (zO.length === 1) { RF.facteur = Math.min(RF.facteur, 0.5); RF.raisons.push('2e entrée sur une zone déjà en position'); }
          const RO = H0.filter(x => x.statut === 'ouvert' && !(x.etapes >= 1)).reduce((a, x) => a + (x.risque_facteur || 1), 0), MAXO = (() => { try { return JSON.parse(fs.readFileSync(path.join('signals', 'rules.json'), 'utf8')).risque_ouvert_max_pct || 3; } catch (err) { return 3; } })();
          if (RO + RF.facteur > MAXO + 1e-9) { await tg(`⛔ ${nm} ${S.sens} confirmé, mais PAS DE SIGNAL : ${String(+RO.toFixed(2)).replace('.', ',')} % de risque déjà ouvert sur des trades pas encore au break-even (plafond ${MAXO} %).` + planManuel(e, sl, dir)); return; } }
        /* 28/12 (Pierre) : SMT argent sur l'or → étoile en plus et risque relevé (1,5 % au lieu de 1 %), seulement si le risque n'est pas déjà réduit */
        let SMT = null; { const CS = (JSON.parse(fs.readFileSync('execution.json', 'utf8')).smt_argent) || {};
          if (S.symbole === 'XAUUSD' && CS.actif) { SMT = await smtArgent(dir); console.log('[veille] SMT argent :', SMT);
            if (SMT && RF.facteur >= 1) RF.facteur = CS.risque_facteur || 1.5; } }
        const LJ = limiteJour(RF.facteur);
        if (LJ.bloque) { await tg(`⛔ ${nm} ${S.sens} confirmé en M1, mais PAS DE SIGNAL : limite de perte du jour.\nBilan du jour ${LJ.perte.toFixed(1).replace('.', ',')} %, risque encore ouvert ${String(LJ.ouvert).replace('.', ',')} % : ce trade pourrait faire dépasser −2,5 %. Plus de trade aujourd'hui, compteur remis à zéro à minuit.`); return; }
        const lotBase = lots && S.usd ? lots * (5000 / 100) / S.usd * RF.facteur : null; /* spread non déduit (pris en compte seulement au break-even) (pas de prime de stop garanti) */
        if (FORCE) { await tg(`📌 ${nm} ${S.sens} : zone demandée par toi, trade envoyé sur Alpine aussi${bloque2R ? ` malgré ${bloque2R.n} à ${fmt(bloque2R.p)} (${rr(bloque2R.p).toFixed(1).replace('.', ',')}R)` : ''}.`);
          try { const FF = path.join('signals', 'zones_forcees.json'), LF = JSON.parse(fs.readFileSync(FF, 'utf8')); for (const f of LF) if (f.symbole === FORCE.symbole && f.depuis === FORCE.depuis) f.utilisee = Date.now(); fs.writeFileSync(FF, JSON.stringify(LF, null, 1)); } catch (err) { } }
        if (OBST_TEST) await tg(`🧪 OBSTACLE AVANT 2R${OBST_ALP ? ' (démo « Account » + Alpine à demi-risque)' : ' (démo « Account » uniquement)'} · ${nm} ${S.sens} : ${OBST_TEST.n} à ${fmt(OBST_TEST.p)} se trouve avant 2R (${rr(OBST_TEST.p).toFixed(1).replace('.', ',')}R). ${OBST_ALP ? 'Le trade est aussi pris sur Alpine à 0,5 % (gestion Alpine : 25 % à 1R + break-even) ; reprise possible sur Alpine si le prix touche l\'obstacle puis revient sur l\'entrée.' : 'Le trade est pris sur la démo pour mesurer l\'impact, PAS sur Alpine.'} TP1 (50 %) à ${String(TP1_R).replace('.', ',')}R = ${fmt(e + dir * TP1_R * risk)}${rr(OBST_TEST.p) >= 1.2 ? ', juste avant l\'obstacle' : ' (fixe, obstacle trop proche)'}, puis break-even. Ne le prends pas à la main sur ton compte financé.`);
        await tg([`${dir > 0 ? '🟢🟢 BUY NOW' : '🔴🔴 SELL NOW'} · ${S.symbole} · ${lotBase ? lotBase.toFixed(lotBase < 1 ? 3 : 2) + ' lot' : ''}${CONTRE ? ' · ⚠️ CONTRE-TENDANCE' : ''}`,
          `${nm} : ${dir > 0 ? 'ACHÈTE' : 'VENDS'} MAINTENANT à ≈ ${fmt(e)} · stop ${fmt(sl)}${lotBase ? ` (taille pour Alpine 5 000 $, ${String(RF.facteur).replace('.', ',')} % de risque)` : ''}`, c1.conf ? `Confirmé en M${TFC} (rejet de la zone puis clôture au-delà)${ENTREE.stop === 'affine' ? ' · stop resserré au-delà du plus haut / bas atteint dans la zone' : ''}` : 'Confirmé en M1', '',
          `Entrée ≈ ${fmt(e)}`, `Stop ${fmt(sl)} (écart ${fmt(risk)})`,
          /* 16/12 (Pierre) : DAX retiré des ordres du bot sur Alpine (lot 0,1 à 0,2 trop gros) ; il le prend à la main, petite taille, TP à 2R */
          ...(S.symbole === 'GER40' ? [`👤 DAX sur Alpine EN MANUEL (le bot ne passe pas l'ordre) : TP à 2R = ${fmt(e + dir * 2 * risk)} · stop ${fmt(sl)} · risque ≈ ${(risk * 0.1 * (S.eurusd || 1.08)).toFixed(0)} $ par 0,01 lot (${(risk * 0.1 * (S.eurusd || 1.08) / 50).toFixed(2).replace('.', ',')} % du compte par 0,01 lot)`] : []),
...(SUIVI && CONTRE ? [CONTRE.sens ? `⚠️ Trade CONTRE la ${CONTRE.sens.toLowerCase()} en cours sur cet actif (stop ${fmt(CONTRE.stop_courant ?? CONTRE.stop)}) : on ne la ferme pas, on sécurise vite celui-ci` : `⚠️ CONTRE-TENDANCE (structure H4 contraire) : trade plus risqué, on sécurise vite`, `• TP1 ${fmt(e + dir * risk)} (1R) : fermer 50 % et stop au break-even`, `• reste : TP à ${fmt(CIB[0].p)} (${CIB[0].n}, ${String(CIB[0].rr).replace('.', ',')}R)`] : []),
...(SUIVI && !CONTRE && IVH ? [`🌪️ Volatilité implicite haute (IV ${IVH.iv.toFixed(0)} % contre ${IVH.med.toFixed(0)} % habituellement, mouvement attendu ±${(IVH.iv / 19).toFixed(1)} % sur la journée) : gestion courte`, `• à 1R (${fmt(e + dir * risk)}) : stop au break-even`, `• TP ${fmt(e + dir * 3 * risk)} (3R) : tout fermer`] : []),
...(SUIVI && !CONTRE && !IVH && OLV ? [`Gestion Olinvest :`, `• TP1 ${fmt(e + dir * TP1_R * risk)} (${String(TP1_R).replace('.', ',')}R) : fermer ${Math.round(TP1_PART * 100)} % et stop au break-even`, `• TP2 ${fmt(e + dir * OLV.tp2_r * risk)} (${OLV.tp2_r}R) : fermer ${Math.round(OLV.tp2_part * 100)} %, stop remonté à ${OLV.tp2_r - 1}R`, `• reste (${Math.round((1 - TP1_PART - OLV.tp2_part) * 100)} %) : on laisse courir, stop sur chaque cible franchie (72 h maxi)`, 'Cibles du reste :', ...CIB.map((c, ix) => `  ${ix + 1}. ${fmt(c.p)} · ${c.n} · ${String(c.rr).replace('.', ',')}R`)] : []),
...(SUIVI && !CONTRE && !IVH && !OLV ? [`Gestion : TP1 puis on laisse courir le reste de cible en cible`, ...(TP1_PART ? [`• TP1 ${fmt(e + dir * TP1_R * risk)} (${String(TP1_R).replace('.', ',')}R) : fermer ${Math.round(TP1_PART * 100)} %`] : []), `• à ${String(BE_R).replace('.', ',')}R (${fmt(e + dir * BE_R * risk)}) : stop au break-even`, ...(mineur2R ? [`• obstacle mineur à ${fmt(mineur2R.p)} (${mineur2R.n}, ${rr(mineur2R.p).toFixed(1).replace('.', ',')}R) : ${/M15/.test(mineur2R.n) ? 'zone M15, souvent traversée' : 'zone déjà testée, devrait céder'}`] : []), `• reste : à la 1re cible, stop à +1R, puis sur chaque cible franchie`,
            'Cibles :', ...CIB.map((c, ix) => `  ${ix + 1}. ${fmt(c.p)} · ${c.n} · ${String(c.rr).replace('.', ',')}R`)] : SUIVI ? [] : [`TP1 ${fmt(tp1)} : 1R, 25 % puis break-even`, `TP2 ${fmt(tp2)} : ${rr(tp2).toFixed(1).replace('.', ',')}R, 50 à 60 %`, tp3 ? `TP3 ${fmt(tp3)} : ${rr(tp3).toFixed(1).replace('.', ',')}R${S.cible3 ? ' (' + S.cible3 + ')' : ''}, reliquat` : 'TP3 : laisse courir le reliquat sur la prochaine liquidité']),
          ...(lots && S.usd ? [RF.facteur < 1 ? `Taille pour ${String(RF.facteur).replace(".", ",")} % de risque (réduite : ${RF.raisons.join(', ')}) :` : 'Taille pour 1 % de risque :', ...COMPTES.filter(c => !c.seul || c.seul === S.symbole).map(c => { const l = lots * (c.cap / 100) / S.usd * RF.facteur; return `• ${c.nom} : ${l.toFixed(l < 1 ? 3 : 2)} lot`; }),
            ...(AUTO ? [`• Démo Capital.com : taille calculée sur son solde réel et passée par le bot (voir message 🤖)`] : [])] : lots ? [`Taille ≈ ${lots.toFixed(lots < 1 ? 3 : 2)} lot pour 1 % de risque${S.compte ? ' (' + S.compte + ')' : ''}`] : ['Taille : 1 % de risque sur cet écart de stop']), '',
          `Confirmation : CHoCH M1 ${dir < 0 ? 'sous' : 'au-dessus de'} ${fmt(c1.lvl)} après ${dir < 0 ? 'le plus haut' : 'le plus bas'} ${fmt(c1.extreme)} · M3 ${c3 ? 'oui' : 'pas encore'} · M5 ${c5 ? 'oui' : 'pas encore'}.`,
          ...(SMT ? [`⭐ Étoile en plus : divergence SMT avec l'argent (l'or a pris la liquidité des 3 h précédentes, pas l'argent)${RF.facteur > 1 ? ` · risque relevé à ${String(RF.facteur).replace('.', ',')} %` : ' · risque non relevé (déjà réduit)'}`] : []),
          ...(noteLiq ? ['⚠️ ' + noteLiq] : []),
          ...(LJ.perte < 0 || LJ.ouvert ? [`Jour : ${LJ.perte.toFixed(1).replace('.', ',')} % clôturé, ${LJ.ouvert} % encore en risque (limite −2,5 %)`] : []),
          ...(FR && DEC && (DEC.cR >= 0.1 || FR.anormal) ? [`💸 Frais : ${txtFrais()} → taille ajustée${DEC.note ? ' · ' + DEC.note : ''}`] : []),
          ...(S.confirmations || []).map(c => '• ' + c),
          SOURCE === 'OANDA' || SOURCE === 'Swissquote' || SOURCE === 'Capital.com' ? `Prix ${SOURCE} en temps réel : vérifie l\'écart avec ta plateforme avant d\'entrer.` : 'Prix Yahoo en différé : vérifie sur ta plateforme avant d\'entrer.'].join('\n'));
        /* enregistre le signal confirmé : le scanner le suit (TP, break-even, stop) et l'apprentissage l'utilise */
        const rec = { ...S, gestion: SUIVI ? 'suivi' : 'partiels', be_r: BE_R, tp1_r: SUIVI && TP1_PART ? TP1_R : undefined, tp1_part: SUIVI && TP1_PART ? TP1_PART : undefined, tp2_r: SUIVI && OLV && !CONTRE && !IVH ? OLV.tp2_r : undefined, tp2_part: SUIVI && OLV && !CONTRE && !IVH ? OLV.tp2_part : undefined, cibles: SUIVI ? CIB : undefined, risque_facteur: RF.facteur, stop_fib: FIBSTOP || undefined, frais: FR && DEC ? { spread: FR.spread, prime: +FR.prime.toPrecision(4), r: +DEC.cR.toFixed(3) } : undefined, contre_trade: CONTRE ? (CONTRE.sens || 'tendance H4') : undefined, obstacle_test: OBST_TEST ? { n: OBST_TEST.n, p: OBST_TEST.p, rr: +rr(OBST_TEST.p).toFixed(2) } : undefined, iv_haute: IVH && SUIVI && !CONTRE ? { iv: IVH.iv, mediane: IVH.med } : undefined, t: B[c1.i].t + 6e4, t_potentiel: S.t, entree: pr(e), stop: pr(sl), tp1: pr(tp1), tp2: SUIVI ? CIB[0].p : pr(tp2), tp3: SUIVI ? CIB[CIB.length - 1].p : pr(tp3 || tp2), lots: lots ? +lots.toFixed(lots < 1 ? 3 : 2) : S.lots, confirme: { m1: true, m3: !!c3, m5: !!c5 }, statut: 'ouvert', etapes: 0, smt_argent: SMT || undefined, etoiles: SMT ? (S.etoiles || 0) + 1 : S.etoiles };
        delete rec.annonces;
        try { fs.mkdirSync(path.join('signals', 'confirmes'), { recursive: true }); fs.writeFileSync(path.join('signals', 'confirmes', String(S.cle).replace(/[^A-Za-z0-9._-]+/g, '_') + '_' + rec.t + '.json'), JSON.stringify(rec, null, 1)); } catch (err) { console.error(err.message); }
        try {
          const EX = require('./executor.js');
          if (EX.CONF.actif) { const r = await EX.execute(rec, { e, sl, tp1, tp2, tp3: tp3 || tp2 }); await tg(r.ok ? `🤖 ${S.symbole} · ${r.rec ? r.rec.taille : ''} · ordre passé automatiquement sur le compte démo ${EX.CONF.broker === 'capital' ? 'Capital.com' : 'cTrader ' + EX.CONF.compte_id} : ${r.msg}` : `🤖 Pas d'ordre automatique : ${r.msg}.`); }
        } catch (err) { await tg(`Exécution automatique impossible : ${err.message}${/TOKEN|token/.test(err.message) ? '. Le jeton cTrader a sans doute expiré : refais l\'étape « Playground » et mets à jour le secret CTRADER_ACCESS_TOKEN.' : ''}`); }
        /* 19/12 : comptes de test par association d'actifs (Capital.com démo), un processus par compte */
        if (!OBST_TEST) for (const P of (JSON.parse(fs.readFileSync('execution.json', 'utf8')).comptes_test || []).filter(P => (P.conf.actifs_autorises || []).includes(S.symbole))) {
          const out = await new Promise(res => require('child_process').execFile('node', [path.join('comptes', 'test_executer.js')], { env: { ...process.env, EXEC_PROFIL: P.nom, SIG: JSON.stringify(rec), PLAN: JSON.stringify({ e, sl, tp1, tp2, tp3: tp3 || tp2 }) }, timeout: 120000 }, (err, o) => res(o || (err ? `⚠️ ${P.libelle} : ${err.message.slice(0, 100)}` : ''))));
          if (out) await tg(`🧪 ${S.symbole} ${S.sens} · ${out}`); }
        /* comptes cTrader des prop firms : chacun avec ses propres garde-fous */
        if (!OBST_TEST || OBST_ALP) try { const CTX = require('./ctrader_comptes.js'); if (CTX.pret()) { const L = await CTX.executer(OBST_ALP ? { ...rec, risque_facteur: Math.min(rec.risque_facteur || 1, OA.risque_facteur || 0.5) } : rec, { e, sl, tp1, tp2, tp3: tp3 || tp2 }); if (L.length) await tg(`🏦 ${S.symbole} ${S.sens} · comptes cTrader :\n` + L.join('\n')); } } catch (err) { await tg(`🏦 Comptes cTrader : ${err.message}`); }
        return;
      }
    }
    await sleep(60e3);
  }
  await tg(`Pas de signal · ${nm} ${S.sens} : pas de confirmation avant la fin de la veille (${Math.round(DUREE / 6e4)} min). ${inZone >= 0 ? 'Le prix est venu dans la zone sans CHoCH M1.' : 'Le prix n\'est pas revenu dans la zone d\'entrée.'} Pas de trade. Je ne te renverrai pas cette zone, sauf si elle est cassée puis retestée en zone flip.`);
})().finally(() => { try { CTSV && CTSV.close(); } catch (e) { } }); /* ferme la lecture Alpine, sinon le processus ne s'arrête pas */
