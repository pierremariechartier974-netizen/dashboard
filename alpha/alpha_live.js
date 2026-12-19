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
async function traiter(m) {
  const x = /^\s*([A-Z]{6})\s+(BUY|SELL)\s*([\d.]+)/m.exec(m.texte || ''); if (!x) return;
  const paire = x[1], leurDir = x[2] === 'BUY' ? 1 : -1, nous = -leurDir, sens = nous > 0 ? 'ACHAT' : 'VENTE', pip = pipDe(paire), d = dec(paire);
  if (Date.now() - m.t > 15 * 6e4) return; /* signal trop ancien (redémarrage) */
  let mk; try { mk = await CAP.marche(paire); } catch (e) { await tg(`⚠️ ${paire} introuvable sur Capital.com : signal ignoré.`); return; }
  const leurPrix = leurDir > 0 ? mk.offer : mk.bid; let ctx = null;
  try { ctx = await contexteSDO(paire, (mk.bid + mk.offer) / 2, leurDir); } catch (e) { CTS = null; }
  if (!ctx) { await tg(`ℹ️ Signal ${paire} reçu : contexte SDO indisponible (cTrader), pas de trade.`); return; }
  const z = ctx.contre[0];
  if (!z) { await tg(`ℹ️ Signal ${paire} ${x[2]} : leur entrée n'est pas dans une zone contraire${ctx.pour.length ? ` (elle est même dans une ${ctx.pour[0].type} ${ctx.pour[0].tf} de leur sens)` : ''} → pas de trade.`); return; }
  if (ETAT.ouverts.some(o => o.paire === paire)) { await tg(`ℹ️ ${paire} : déjà une position ouverte, signal ignoré.`); return; }
  const acc = await CAP.compte(); if (!CAP.estDemo() || String(acc.id) !== String(C.capital_compte_id)) { await tg(`⛔ Refus : compte actif ${acc.id}, attendu « Test alpha market ».`); return; }
  const jour = t => Math.floor((t + 4 * 36e5) / 864e5), perdu = -Math.min(0, ETAT.journal.filter(j => jour(j.clos) === jour(Date.now())).reduce((a, j) => a + (j.usd || 0), 0));
  const risque = acc.solde * (C.risque_pct || 1) / 100; if ((perdu + ETAT.ouverts.length * risque + risque) / acc.solde * 100 > (C.perte_max_jour_pct || 2.5)) { await tg(`⏸️ ${paire} : limite du jour, pas de trade.`); return; }
  const px = nous > 0 ? mk.offer : mk.bid; let slP = C.stop_pips || 30;
  for (let essai = 0; essai < 2; essai++) {
    const sl = px - nous * slP * pip, tp = px + nous * (C.tp_r || 2) * slP * pip;
    const T0 = await CAP.taille(paire, risque, 1, 1), fx = T0.devise && T0.devise !== 'USD' && acc.devise === 'USD' ? (await taux(T0.devise)) : 1;
    const T = await CAP.taille(paire, risque, slP * pip, fx); if (!(T.taille >= T.min)) { await tg(`⚠️ ${paire} : taille trop petite.`); return; }
    try { const r = await CAP.ouvrir(paire, sens, T.taille, +sl.toFixed(d), +tp.toFixed(d)); const id = r.affectedDeals && r.affectedDeals[0] ? r.affectedDeals[0].dealId : r.dealId;
      if (r.dealStatus !== 'ACCEPTED' || !id) { await tg(`⚠️ ${paire} : ordre refusé (${r.reason || r.dealStatus}).`); return; }
      const e = +r.level || px; ETAT.ouverts.push({ paire, dir: nous, sens, e, sl, tp, R: slP * pip, dealId: id, t: Date.now(), risque: +risque.toFixed(2) });
      await tg(`${nous > 0 ? '🔵 ACHAT' : '🔴 VENTE'} ${paire} à ${e.toFixed(d)} — INVERSE de leur ${x[2]} (leur entrée est dans une ${z.type} ${z.tf} ${z.lo.toFixed(d)}–${z.hi.toFixed(d)})\n⛔ Stop ${sl.toFixed(d)} (${slP} pips) · 🎯 TP ${tp.toFixed(d)} (${(C.tp_r || 2) * slP} pips, 2R) · risque ${risque.toFixed(0)} $ (1 %)`);
      sauver('entrée'); return;
    } catch (e) { const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/.exec(e.message); if (mm && essai === 0) { slP = Math.ceil(Math.abs(+mm[2] - px) / pip) + 1; continue; } await tg(`⚠️ ${paire} : ordre en échec (${e.message}).`); return; } }
}
async function taux(dev) { try { const p = await CAP.marche(dev + 'USD'); return (p.bid + p.offer) / 2; } catch (e) { try { const p = await CAP.marche('USD' + dev); return 2 / (p.bid + p.offer); } catch (e2) { return 1; } } }
const kzAvant30 = t => { const E = require('../engine.js'), a = E.killzones(t), b = E.killzones(t + 30 * 6e4); return b.londres && !a.londres ? 'Londres' : b.us && !a.us ? 'New York' : null; }; /* 16/12 : 30 min avant une kill zone */
async function gerer() {
  if (!ETAT.ouverts.length) return;
  const P = await CAP.positions(), vivants = new Set(P.map(p => p.position && p.position.dealId));
  const kzS = kzAvant30(Date.now());
  if (kzS) for (const o of ETAT.ouverts) { if (o.be || !vivants.has(o.dealId)) continue; const mk = await CAP.marche(o.paire), prix = o.dir > 0 ? mk.bid : mk.offer, cur = o.dir * (prix - o.e) / o.R;
    if (cur >= 0.3) { const be = +(o.e + o.dir * 1.1 * Math.abs(mk.offer - mk.bid)).toFixed(dec(o.paire)); try { await CAP.stopAuPrix(o.dealId, be, o.tp); o.be = be; await tg(`⏰ ${o.paire} ${o.sens} en gain, kill zone de ${kzS} dans moins de 30 min : stop au break-even.`); sauver('BE kill zone'); } catch (e) { } } }
  for (const o of [...ETAT.ouverts]) { if (vivants.has(o.dealId)) continue;
    const mk = await CAP.marche(o.paire), prix = o.dir > 0 ? mk.bid : mk.offer, d = dec(o.paire);
    const r = o.dir * (prix - o.tp) >= -0.3 * o.R ? 2 : o.dir * (prix - o.sl) <= 0.3 * o.R ? -1 : +(o.dir * (prix - o.e) / o.R).toFixed(2);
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
      await gerer();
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
