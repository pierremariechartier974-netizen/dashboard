/* Bilan hebdomadaire des signaux des canaux (Olinvest, Kasper, Quantis) — demande de Pierre du 16/12.
   Entrées : /tmp/canaux.json (7 derniers jours, en clair seulement le temps du job), /tmp/ct.json (M1 Alpine, 30 jours).
   Pour chaque signal (sens + stop) sur un actif du bot : entrée au marché à la minute du message (ou au 1er contact avec la zone / le prix
   d'entrée annoncé dans les 24 h), stop du canal ; résultat si on vise 2R et si on vise leur 1er TP (72 h maxi), coûts Alpine déduits ;
   et la lecture du bot au même moment (zone SDO H1 dans le même sens, contraire ou aucune).
   Sortie : message Telegram privé à Pierre (jamais dans les journaux). */
const fs = require('fs'), SDO = require('../sdo.js');
const MSG = JSON.parse(fs.readFileSync('/tmp/canaux.json', 'utf8')), D = JSON.parse(fs.readFileSync('/tmp/ct.json', 'utf8')).symboles;
const PIP = { XAUUSD: 0.1, EURUSD: 0.0001, GER40: 1, BTCUSD: 1, USOIL: 0.01 }, now = Date.now();
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const DATA = {}; for (const [s, X] of Object.entries(D)) { const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })); DATA[s] = { m1, h1: agr(m1, 36e5), sp: X.spread || {} }; }
const R = [];
for (const m of MSG.filter(x => x.type === 'signal' && x.sens && DATA[x.actif] && x.t > now - (+process.env.JOURS_BILAN || 7) * 864e5)) {
  const { m1, h1, sp } = DATA[m.actif], dir = m.sens === 'ACHAT' ? 1 : -1, i0 = m1.findIndex(b => b.t >= m.t + 6e4); if (i0 < 0) continue;
  /* prix d'entrée : au marché, ou au contact du prix / de la zone annoncés (sauf contrat à terme : prix pas comparables) */
  let k = i0, e = m1[i0].o; const cible = !m.fut_ref && (m.entree || (m.zone ? (dir > 0 ? Math.max(...m.zone) : Math.min(...m.zone)) : null));
  if (cible && Math.abs(cible - e) / e > 0.0005) { const j = m1.findIndex((b, q) => q >= i0 && b.t < m.t + 864e5 && (dir > 0 ? b.l <= cible : b.h >= cible)); if (j < 0) { R.push({ m, statut: 'jamais déclenché' }); continue; } k = j; e = cible; }
  const dist = m.stop && !m.fut_ref ? Math.abs(e - m.stop) : m.stop && m.fut_ref && m.entree ? Math.abs(m.entree - m.stop) : m.stop_pips ? m.stop_pips * PIP[m.actif] : null;
  if (!(dist > 0)) continue; const sl = e - dir * dist, cout = ((sp[new Date(m1[k].t).getUTCHours()] || 0)) / dist;
  const tp1 = (m.tps || []).length ? (m.fut_ref && m.entree ? e + (m.tps[0] - m.entree) : m.tps[0]) : null;
  const jouer = cib => { for (let q = k + 1; q < Math.min(m1.length, k + 72 * 60); q++) { const b = m1[q]; if (dir > 0 ? b.l <= sl : b.h >= sl) return -1; if (dir > 0 ? b.h >= cib : b.l <= cib) return Math.abs(cib - e) / dist; }
    const q = Math.min(m1.length - 1, k + 72 * 60); return q > k ? dir * (m1[q].c - e) / dist : null; };
  const r2 = jouer(e + dir * 2 * dist), rT = tp1 && dir * (tp1 - e) > 0 ? jouer(tp1) : null, fini = m1[m1.length - 1].t - m1[k].t > 72 * 36e5;
  let lecture = 'aucune zone'; try { const H = h1.filter(b => b.t + 36e5 <= m1[k].t).slice(-800); if (H.length > 300) { const sd = SDO.analyze(H, e), a = sd.atr;
      const ici = sd.zones.filter(z => e >= z.lo - 0.3 * a && e <= z.hi + 0.3 * a); if (ici.some(z => (z.type === 'demand') === (dir > 0))) lecture = 'zone dans le même sens'; else if (ici.length) lecture = 'zone contraire'; } } catch (err) { }
  R.push({ m, statut: fini ? 'clos' : 'en cours', r2: r2 == null ? null : r2 - cout, rT: rT == null ? null : rT - cout, lecture });
}
const f = x => (x >= 0 ? '+' : '') + x.toFixed(2).replace('.', ',') + 'R', moy = L => L.length ? L.reduce((a, b) => a + b, 0) / L.length : null;
const L = ['📡 Bilan de la semaine des canaux (rejoués sur les prix Alpine, coûts compris ; jamais copiés)'];
for (const canal of [...new Set(R.map(x => x.m.canal))]) { const C = R.filter(x => x.m.canal === canal), T = C.filter(x => x.r2 != null);
  if (!C.length) continue;
  L.push(`\n${canal} : ${C.length} signal(s)${C.filter(x => x.statut === 'jamais déclenché').length ? ` (${C.filter(x => x.statut === 'jamais déclenché').length} jamais déclenché(s))` : ''}`);
  if (T.length) { L.push(`  visé 2R : ${f(T.reduce((a, x) => a + x.r2, 0))} au total (${f(moy(T.map(x => x.r2)))} par signal) · leur TP1 : ${T.some(x => x.rT != null) ? f(T.filter(x => x.rT != null).reduce((a, x) => a + x.rT, 0)) : '—'}`);
    for (const lec of ['zone dans le même sens', 'aucune zone', 'zone contraire']) { const S = T.filter(x => x.lecture === lec); if (S.length) L.push(`  · ${lec} pour le bot : ${S.length} signal(s), ${f(moy(S.map(x => x.r2)))} par signal`); } }
  for (const x of C.filter(x => x.lecture === 'aucune zone' && x.r2 > 0.5)) L.push(`  💡 vu par le canal, pas par le bot : ${x.m.actif} ${x.m.sens} le ${new Date(x.m.t).toLocaleString('fr-FR', { timeZone: 'Indian/Reunion', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} → ${f(x.r2)}`); }
if (L.length === 1) L.push('Aucun signal exploitable cette semaine sur les actifs du bot.');
const texte = L.join('\n'); fs.writeFileSync('/tmp/canaux_bilan.txt', texte);
(async () => { const tok = process.env.TELEGRAM_TOKEN, chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync('signals/telegram_chat.txt') ? fs.readFileSync('signals/telegram_chat.txt', 'utf8').trim() : '');
  if (tok && chat) { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: texte }) }); console.log('bilan envoyé :', R.length, 'signaux'); }
  else console.log('bilan calculé :', R.length, 'signaux (pas de Telegram)'); })();
