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
const CFG = { XAUUSD: { name: 'Or', cap: 100000, acct: 'PTB 100 000 $', cs: 100, curs: ['USD'] }, EURUSD: { name: 'EUR/USD', cap: 10000, acct: 'FTMO 10 000 $', cs: 100000, curs: ['EUR', 'USD'] },
  GER40: { name: 'DAX', cap: 10000, acct: 'FTMO 10 000 $', cs: 1, curs: ['EUR', 'USD'], eur: true }, BTCUSD: { name: 'BTC', cap: 10000, acct: 'FTMO 10 000 $', cs: 1, curs: ['USD'] } };
const RISK_PCT = 1, MIN_RR = 2, NEWS_BEFORE = 30, NEWS_AFTER = 15, EXPIRE_H = 24;
const fmt = (v, d) => v == null ? '—' : (+v).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const hm = t => new Date(t).toLocaleString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' });
const toBars = a => (a || []).map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] }));

/* ---------- détection d'un setup (moteur partagé avec le backtest) ---------- */
const ENGINE = require('./engine.js');
const RULES = fs.existsSync(path.join(DIR, 'rules.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'rules.json'), 'utf8')).conditions : ENGINE.DEFAULT_RULES;
const MODEL = fs.existsSync(path.join(DIR, 'model.json')) ? JSON.parse(fs.readFileSync(path.join(DIR, 'model.json'), 'utf8')) : null;
function detect(sym, A, ctx, news) {
  const m5 = toBars(A.m5), h1 = toBars(A.h1), d = A.decimales, C = CFG[sym];
  if (m5.length < 60 || h1.length < 200) return { reason: 'données insuffisantes' };
  if (now - m5[m5.length - 1].t > 40 * 60e3) return { reason: 'marché fermé ou données en retard' };
  const P = m5[m5.length - 1].c, sd = SDO.analyze(h1, P);
  if (!sd) return { reason: 'zones SDO indisponibles' };
  const macro = ctx && ctx.actifs && ctx.actifs[sym] ? ctx.actifs[sym] : null;
  const hr = +new Date(now).toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Indian/Reunion' });
  const h4 = SDO.resample(h1, 4);
  const r = ENGINE.findSetups(m5, sd, { bias4: ENGINE.lastBOS(h4, 2), bias1: ENGINE.lastBOS(h1, 3), mb: macro && macro.biais ? macro.biais.score : 0, walls: macro && macro.gamma ? macro.gamma.murs : [], minRR: MIN_RR, hourReunion: hr, ind: ENGINE.htf(h1, h4), rules: RULES });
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
  const fed = ev.find(e => /Federal Funds Rate|FOMC Statement/i.test(e.title) && nyDay(e.t) === nyDay(now));
  const lock = fed || ev.find(e => e.imp === 'High' && now >= e.t - NEWS_BEFORE * 6e4 && now <= e.t + NEWS_AFTER * 6e4);
  const next = ev.find(e => e.imp === 'High' && e.t > now);
  return { lock, next };
}

/* ---------- suivi des signaux ouverts ---------- */
function track(s) {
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

/* ---------- Telegram ---------- */
async function tg(text) {
  const tok = process.env.TELEGRAM_TOKEN; if (!tok) { console.error('[telegram] pas de token :', text.split('\n')[0]); return; }
  let chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(CHAT) ? fs.readFileSync(CHAT, 'utf8').trim() : '');
  if (!chat) {
    try { const u = await (await fetch(`https://api.telegram.org/bot${tok}/getUpdates`)).json(); const m = (u.result || []).map(x => x.message || x.channel_post).filter(Boolean).pop(); if (m) { chat = String(m.chat.id); fs.writeFileSync(CHAT, chat); await send(tok, chat, 'Scanner SDO connecté. Tu recevras ici les setups de la session asiatique (04h-11h), de la kill zone de Londres (11h-14h) et de la session de New York (16h-01h), et le BTC le week-end.'); } } catch (e) { }
    if (!chat) { try { const me = await (await fetch(`https://api.telegram.org/bot${tok}/getMe`)).json(); const up = await (await fetch(`https://api.telegram.org/bot${tok}/getUpdates`)).json(); console.error('[telegram] diagnostic : getMe', me.ok ? '@' + me.result.username : 'ERREUR ' + me.description, '· getUpdates', up.ok ? (up.result || []).length + ' message(s)' : 'ERREUR ' + up.description); } catch (e) { console.error('[telegram] diagnostic impossible', e.message); } console.error('[telegram] aucun chat trouvé : envoie /start à ton bot'); return; }
  }
  if (text) await send(tok, chat, text);
}
async function send(tok, chat, text) { try { const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) }); if (!r.ok) console.error('[telegram]', r.status, await r.text()); } catch (e) { console.error('[telegram]', e.message); } }

/* ---------- principal ---------- */
(async () => {
  const status = { le: now, fenetre: IN.fenetre, actifs: {} }, msgs = [];
  for (const s of hist.filter(x => x.statut === 'ouvert')) { const r = track(s); if (r) msgs.push(`${CFG[s.symbole].name} ${s.sens} du ${hm(s.t)} : ${r.msg}${s.statut === 'clos' ? ` (${s.r > 0 ? '+' : ''}${fmt(s.r, 2)} R)` : ''}`); }
  for (const sym of IN.actifs_scannes || []) {
    const A = IN.actifs[sym]; if (!A) { status.actifs[sym] = 'bougies indisponibles'; continue; }
    const N = newsFor(sym), r = detect(sym, A, IN.contexte, N);
    if (!r.setup) { status.actifs[sym] = r.reason; continue; }
    const s = r.setup, d = r.d, key = `${sym}|${s.dir}|${s.zone.lo.toFixed(d)}`;
    if (hist.some(h => h.cle === key && now - h.t < 4 * 36e5)) { status.actifs[sym] = 'setup déjà signalé'; continue; }
    const rec = { cle: key, t: now, symbole: sym, sens: s.dir > 0 ? 'ACHAT' : 'VENTE', entree: +s.e.toFixed(d), stop: +s.sl.toFixed(d), tp1: +s.tp1.toFixed(d), tp2: +s.tp2.toFixed(d), tp3: +s.tp3.p.toFixed(d), cible3: s.tp3.n, lots: +s.lots.toFixed(s.lots < 1 ? 3 : 2), confirmations: s.conf, indicateurs: s.ind || [], v: ENGINE.FEATVER, score: s.score, proba: s.p != null ? +s.p.toFixed(3) : null, variables: s.f, fenetre: IN.fenetre, statut: 'ouvert', etapes: 0 };
    hist.push(rec); status.actifs[sym] = `SIGNAL ${rec.sens}`;
    const C = CFG[sym];
    msgs.push([`${C.name} : ${rec.sens} (${s.score} confirmations)`, '',
      `Entrée ≈ ${fmt(rec.entree, d)}`, `Stop ${fmt(rec.stop, d)} (écart ${fmt(s.risk, d)})`, `TP1 ${fmt(rec.tp1, d)} : 1R, 25 % puis break-even`, `TP2 ${fmt(rec.tp2, d)} : ${MIN_RR}R, 50 à 60 %`, `TP3 ${fmt(rec.tp3, d)} : ${fmt(s.rr3, 1)}R (${s.tp3.n}), reliquat`,
      `Taille ${fmt(rec.lots, rec.lots < 1 ? 3 : 2)} lot pour ${fmt(s.usd, 0)} $ de risque (${C.acct})`, '',
      ...s.conf.map(c => '• ' + c), ...(s.ind || []).map(c => '◦ ' + c), ...(s.p != null ? [`• Probabilité de TP2 estimée par le modèle : ${Math.round(s.p * 100)} % (moyenne historique ${Math.round(MODEL.base * 100)} %)${MODEL.actif ? '' : ', modèle en observation'}`] : []), '',
      N.next ? `Prochaine annonce forte ${N.next.cur} : ${N.next.title}, ${hm(N.next.t)}` : 'Pas d\'annonce forte prévue',
      `Prix Yahoo en léger différé : vérifie ta plateforme et ta confirmation M5 avant d'entrer.`,
      'Scanner : https://pierremariechartier974-netizen.github.io/dashboard/scanner/'].join('\n'));
  }
  if (process.env.TELEGRAM_TOKEN && !process.env.TELEGRAM_CHAT_ID && !fs.existsSync(CHAT)) await tg(null);
  if (process.env.TELEGRAM_TEST === 'true') msgs.push('Test du scanner SDO : la liaison GitHub → Telegram fonctionne.');
  for (const m of msgs) await tg(m);
  const closed = hist.filter(h => h.statut === 'clos' && h.issue !== 'expiré');
  status.stats = { signaux: hist.length, clos: closed.length, gagnants: closed.filter(h => h.r > 0).length, r_total: +closed.reduce((a, h) => a + h.r, 0).toFixed(2) };
  fs.writeFileSync(HIST, JSON.stringify(hist.slice(-500), null, 1));
  fs.writeFileSync(STAT, JSON.stringify(status, null, 1));
  console.error(JSON.stringify(status.actifs), msgs.length ? `· ${msgs.length} message(s)` : '');
})();
