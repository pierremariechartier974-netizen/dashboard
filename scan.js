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

/* ---------- structure ---------- */
function atr(B, n = 14) { let a = null; for (let i = 0; i < B.length; i++) { const tr = i ? Math.max(B[i].h - B[i].l, Math.abs(B[i].h - B[i - 1].c), Math.abs(B[i].l - B[i - 1].c)) : B[i].h - B[i].l; a = a === null ? tr : (a * (n - 1) + tr) / n; } return a; }
function lastBOS(B, k) { /* direction du dernier break of structure : 1 haussier, -1 baissier, 0 aucun */
  let sh = -1, sl = -1, dir = 0, shU = true, slU = true; const isH = i => { for (let x = i - k; x <= i + k; x++) if (x !== i && x >= 0 && x < B.length && B[x].h > B[i].h) return false; return true; }, isL = i => { for (let x = i - k; x <= i + k; x++) if (x !== i && x >= 0 && x < B.length && B[x].l < B[i].l) return false; return true; };
  for (let i = 0; i < B.length; i++) { const p = i - k; if (p >= k) { if (isH(p)) { sh = p; shU = false; } if (isL(p)) { sl = p; slU = false; } } if (!shU && B[i].c > B[sh].h) { shU = true; dir = 1; } if (!slU && B[i].c < B[sl].l) { slU = true; dir = -1; } }
  return dir;
}

/* ---------- détection d'un setup ---------- */
function detect(sym, A, ctx, news) {
  const m5 = toBars(A.m5), h1 = toBars(A.h1), d = A.decimales, C = CFG[sym], why = [];
  if (m5.length < 60 || h1.length < 200) return { reason: 'données insuffisantes' };
  if (now - m5[m5.length - 1].t > 40 * 60e3) return { reason: 'marché fermé ou données en retard' };
  const P = m5[m5.length - 1].c, sd = SDO.analyze(h1, P);
  if (!sd) return { reason: 'zones SDO indisponibles' };
  const aH1 = sd.atr, aD = sd.atrD, h4 = SDO.resample(h1, 4), bias4 = lastBOS(h4, 2), bias1 = lastBOS(h1, 3);
  const macro = ctx && ctx.actifs && ctx.actifs[sym] ? ctx.actifs[sym] : null, mb = macro && macro.biais ? macro.biais.score : 0, walls = macro && macro.gamma ? macro.gamma.murs : [];
  const n = m5.length, W = 24;
  const best = [];
  for (const dir of [1, -1]) {
    /* 1. extrême récent (sweep) */
    let ex = n - W; for (let i = n - W; i < n; i++) if (dir > 0 ? m5[i].l < m5[ex].l : m5[i].h > m5[ex].h) ex = i;
    const exP = dir > 0 ? m5[ex].l : m5[ex].h;
    /* 2. zone SDO touchée par cet extrême */
    const zone = sd.zones.find(z => z.type === (dir > 0 ? 'demand' : 'supply') && (dir > 0 ? exP <= z.hi + 0.1 * aH1 && exP >= z.lo - 0.5 * aH1 : exP >= z.lo - 0.1 * aH1 && exP <= z.hi + 0.5 * aH1));
    if (!zone) { why.push(dir > 0 ? 'aucune demand touchée' : 'aucune supply touchée'); continue; }
    /* 3. CHoCH M5 : clôture au-delà du dernier swing opposé formé avant l'extrême, dans les 30 dernières minutes */
    let sw = -1; for (let i = ex - 2; i >= Math.max(2, ex - 30); i--) { let ok = true; for (let x = i - 2; x <= i + 2; x++) if (x !== i && (dir > 0 ? m5[x].h > m5[i].h : m5[x].l < m5[i].l)) ok = false; if (ok) { sw = i; break; } }
    if (sw < 0) { why.push('pas de swing M5 de référence'); continue; }
    const lvl = dir > 0 ? m5[sw].h : m5[sw].l;
    let ch = -1; for (let i = ex + 1; i < n; i++) if (dir > 0 ? m5[i].c > lvl : m5[i].c < lvl) { ch = i; break; }
    if (ch < 0) { why.push(`${dir > 0 ? 'demand' : 'supply'} ${zone.tf} touchée, CHoCH M5 pas encore validé`); continue; }
    if (ch < n - 6) { why.push('CHoCH M5 trop ancien (plus de 30 min)'); continue; }
    if (dir > 0 ? P < lvl - 0.2 * aH1 : P > lvl + 0.2 * aH1) { why.push('CHoCH effacé'); continue; }
    /* 4. confirmations */
    const conf = [`Prix dans ${dir > 0 ? 'demand' : 'supply'} ${zone.tf}${zone.fresh ? ' fraîche' : ''} (${fmt(zone.lo, d)} – ${fmt(zone.hi, d)})`, `CHoCH M5 au-dessus de ${fmt(lvl, d)}`.replace('au-dessus de', dir > 0 ? 'au-dessus de' : 'sous')];
    const extra = [];
    const liq = sd.liq.find(q => q.side === (dir > 0 ? 'bas' : 'haut') && (dir > 0 ? exP < q.p && P > q.p : exP > q.p && P < q.p));
    if (liq) extra.push(`Sweep de liquidité ${liq.name} (${fmt(liq.p, d)})`);
    for (let j = ex + 1; j < ch && j + 1 < n; j++) if (dir > 0 ? m5[j + 1].l > m5[j - 1].h : m5[j + 1].h < m5[j - 1].l) { extra.push('FVG M5 dans l\'impulsion'); break; }
    if ((bias4 || bias1) === dir) extra.push(`Structure ${bias4 ? 'H4' : 'H1'} dans le sens du trade`);
    if (mb * dir >= 0.35) extra.push('Biais macro aligné');
    const gw = walls.find(w => (dir > 0 ? w.name[0] === 'S' : w.name[0] === 'R') && w.prix >= zone.lo - 0.15 * aD && w.prix <= zone.hi + 0.15 * aD);
    if (gw) extra.push(`Confluence gamma ${gw.name} (${fmt(gw.prix, d)})`);
    if (zone.tf === 'H4' || zone.multi) extra.push('Zone H4');
    if ((bias4 || bias1) === -dir && mb * dir <= -0.35) { why.push('contre la structure HTF et le biais macro'); continue; }
    if (extra.length < 2) { why.push(`setup ${dir > 0 ? 'achat' : 'vente'} avec seulement ${extra.length} confirmation(s) en plus`); continue; }
    /* 5. plan */
    const e = P, buf = 0.1 * aH1; let sl = dir > 0 ? exP - buf : exP + buf; let risk = Math.abs(e - sl);
    if (risk < 0.15 * aH1) { risk = 0.15 * aH1; sl = e - dir * risk; }
    if (risk > 1.5 * aH1) { why.push('stop trop large (entrée tardive)'); continue; }
    const obst = [...sd.zones.filter(z => z.type === (dir > 0 ? 'supply' : 'demand')).map(z => ({ p: dir > 0 ? z.lo : z.hi, n: `${dir > 0 ? 'supply' : 'demand'} ${z.tf}` })),
      ...walls.filter(w => w.name[0] === (dir > 0 ? 'R' : 'S')).map(w => ({ p: w.prix, n: `mur gamma ${w.name}` }))].filter(o => dir > 0 ? o.p > e : o.p < e).sort((a, b) => dir * (a.p - b.p));
    const tp1 = e + dir * risk, tp2 = e + dir * MIN_RR * risk;
    if (obst[0] && (dir > 0 ? obst[0].p < tp2 : obst[0].p > tp2)) { why.push(`obstacle (${obst[0].n} ${fmt(obst[0].p, d)}) avant TP2`); continue; }
    const tgts = sd.liq.filter(q => q.side === (dir > 0 ? 'haut' : 'bas') && (dir > 0 ? q.p > tp2 : q.p < tp2) && (!obst[0] || (dir > 0 ? q.p < obst[0].p : q.p > obst[0].p))).map(q => ({ p: q.p, n: q.name })).sort((a, b) => dir * (a.p - b.p));
    let tp3 = tgts.length ? tgts[tgts.length - 1] : obst[0] ? { p: obst[0].p - dir * 0.05 * risk, n: 'avant ' + obst[0].n } : { p: e + dir * 3 * risk, n: '3R' };
    if (Math.abs(tp3.p - e) < MIN_RR * risk * 1.2) tp3 = { p: e + dir * 3 * risk, n: '3R' };
    const usd = C.cap * RISK_PCT / 100, eurusd = ctx && ctx.actifs && ctx.actifs.EURUSD ? ctx.actifs.EURUSD.prix_reference : 1.08, lots = usd / (C.eur ? eurusd : 1) / (risk * C.cs);
    best.push({ dir, zone, e, sl, tp1, tp2, tp3, risk, lots, usd, conf: conf.concat(extra), score: 2 + extra.length, rr3: Math.abs(tp3.p - e) / risk });
  }
  if (!best.length) return { reason: why.length ? why.slice(0, 2).join(' ; ') : 'aucun setup', prix: P };
  const s = best.sort((a, b) => b.score - a.score)[0];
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
    try { const u = await (await fetch(`https://api.telegram.org/bot${tok}/getUpdates`)).json(); const m = (u.result || []).map(x => x.message || x.channel_post).filter(Boolean).pop(); if (m) { chat = String(m.chat.id); fs.writeFileSync(CHAT, chat); await send(tok, chat, 'Scanner SDO connecté. Tu recevras ici les setups des kill zones de Londres (11h-14h) et US (16h-19h), et le BTC le week-end.'); } } catch (e) { }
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
    const rec = { cle: key, t: now, symbole: sym, sens: s.dir > 0 ? 'ACHAT' : 'VENTE', entree: +s.e.toFixed(d), stop: +s.sl.toFixed(d), tp1: +s.tp1.toFixed(d), tp2: +s.tp2.toFixed(d), tp3: +s.tp3.p.toFixed(d), cible3: s.tp3.n, lots: +s.lots.toFixed(s.lots < 1 ? 3 : 2), confirmations: s.conf, score: s.score, fenetre: IN.fenetre, statut: 'ouvert', etapes: 0 };
    hist.push(rec); status.actifs[sym] = `SIGNAL ${rec.sens}`;
    const C = CFG[sym];
    msgs.push([`${C.name} : ${rec.sens} (${s.score} confirmations)`, '',
      `Entrée ≈ ${fmt(rec.entree, d)}`, `Stop ${fmt(rec.stop, d)} (écart ${fmt(s.risk, d)})`, `TP1 ${fmt(rec.tp1, d)} : 1R, 25 % puis break-even`, `TP2 ${fmt(rec.tp2, d)} : ${MIN_RR}R, 50 à 60 %`, `TP3 ${fmt(rec.tp3, d)} : ${fmt(s.rr3, 1)}R (${s.tp3.n}), reliquat`,
      `Taille ${fmt(rec.lots, rec.lots < 1 ? 3 : 2)} lot pour ${fmt(s.usd, 0)} $ de risque (${C.acct})`, '',
      ...s.conf.map(c => '• ' + c), '',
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
