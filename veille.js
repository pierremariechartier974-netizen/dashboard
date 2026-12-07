#!/usr/bin/env node
/* Veille d'entrée après un signal : surveille le prix minute par minute (M1, M3, M5) pendant 60 minutes
   pour proposer l'entrée la plus propre : retour dans la zone idéale (FVG M5 ou zone), puis CHoCH M1.
   Usage : node veille.js '<signal JSON>'   (lancé par le workflow veille.yml) */
const fs = require('fs'), path = require('path');
const S = JSON.parse(process.argv[2] || process.env.SIGNAL || '{}');
const TK = { XAUUSD: ['GC=F', 2], EURUSD: ['EURUSD=X', 5], GER40: ['^GDAXI', 1], BTCUSD: ['BTC-USD', 0] }, NAME = { XAUUSD: 'Or', EURUSD: 'EUR/USD', GER40: 'DAX', BTCUSD: 'BTC' };
const [ticker, d] = TK[S.symbole] || [null, 2], dir = S.sens === 'ACHAT' ? 1 : -1, DUREE = 60 * 6e4, T0 = Date.now();
const fmt = v => v == null ? '—' : (+v).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function tg(text) {
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  console.error('[message]', text.split('\n')[0]); if (!tok || !chat) return;
  try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) }); } catch (e) { console.error(e.message); }
}
async function m1() {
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

(async () => {
  if (!ticker) return console.error('Signal invalide');
  const r0 = Math.abs(S.entree - S.stop), ideal = S.fvg || S.zone || (dir < 0 ? [S.entree, S.entree + 0.35 * r0] : [S.entree - 0.35 * r0, S.entree]), src = S.fvg ? 'FVG M5' : S.type === 'OR' ? 'autour du 50 % de l\'OPR' : 'zone du signal', risk0 = Math.abs(S.entree - S.stop), nm = NAME[S.symbole] || S.symbole;
  await tg([`Veille d'entrée lancée : ${nm} ${S.sens} (60 min)`, `Zone d'entrée idéale : ${fmt(ideal[0])} – ${fmt(ideal[1])} (${src}).`, `J'attends un retour dans cette zone puis un CHoCH en M1 pour une entrée plus propre que le prix du signal (${fmt(S.entree)}).`].join('\n'));
  let inZone = -1, said = false, last = 0;
  while (Date.now() - T0 < DUREE) {
    const all = await m1(); if (!all) { await sleep(60e3); continue; }
    const B = all.filter(b => b.t >= S.t - 5 * 6e4); if (!B.length) { await sleep(60e3); continue; }
    if (B[B.length - 1].t === last) { await sleep(45e3); continue; } last = B[B.length - 1].t;
    for (let i = 0; i < B.length; i++) {
      const b = B[i];
      if (dir < 0 ? b.c > S.stop : b.c < S.stop) { await tg(`${nm} ${S.sens} : clôture au-delà du stop (${fmt(S.stop)}) avant l'entrée propre. Setup invalidé, pas d'entrée.`); return; }
      if (inZone < 0 && (dir < 0 ? b.l <= S.tp1 : b.h >= S.tp1)) { await tg(`${nm} ${S.sens} : le prix a atteint le TP1 (${fmt(S.tp1)}) sans revenir dans la zone d'entrée. Ne cours pas après : setup manqué.`); return; }
      if (inZone < 0 && (dir < 0 ? b.h >= ideal[0] : b.l <= ideal[1])) inZone = i;
    }
    if (inZone >= 0 && !said) { said = true; await tg(`${nm} ${S.sens} : prix dans la zone d'entrée idéale (${fmt(ideal[0])} – ${fmt(ideal[1])}). Attends le CHoCH M1, je te préviens.`); }
    if (inZone >= 0) {
      const c1 = choch(B, inZone);
      if (c1) {
        const B3 = resample(B.slice(inZone), 3), c3 = choch(B3, 0), B5 = resample(B.slice(inZone), 5), c5 = choch(B5, 0);
        const rng = B.slice(-30).map(b => b.h - b.l).sort((a, b) => a - b)[15] || risk0 * 0.05, e = B[c1.i].c;
        let sl = c1.extreme - dir * Math.max(rng * 0.5, risk0 * 0.05); if (dir < 0 ? sl > S.stop : sl < S.stop) sl = S.stop;
        const risk = Math.abs(e - sl), rr = t => Math.abs(t - e) / risk, lots = S.lots ? S.lots * risk0 / risk : null;
        await tg([`ENTRÉE PROPRE ${nm} ${S.sens} : ≈ ${fmt(e)}`, '',
          `CHoCH M1 ${dir < 0 ? 'sous' : 'au-dessus de'} ${fmt(c1.lvl)} après ${dir < 0 ? 'le plus haut' : 'le plus bas'} ${fmt(c1.extreme)}.`,
          `Confirmation M3 : ${c3 ? 'oui' : 'pas encore'} · M5 : ${c5 ? 'oui' : 'pas encore'}.`,
          `Stop ${fmt(sl)} (écart ${fmt(risk)}, contre ${fmt(risk0)} au signal).`,
          `TP1 ${fmt(S.tp1)} (${rr(S.tp1).toFixed(1)} R) · TP2 ${fmt(S.tp2)} (${rr(S.tp2).toFixed(1)} R) · TP3 ${fmt(S.tp3)} (${rr(S.tp3).toFixed(1)} R)`,
          lots ? `Taille ≈ ${lots.toFixed(lots < 1 ? 3 : 2)} lot pour garder 1 % de risque avec ce stop.` : `Garde 1 % de risque : ajuste la taille au nouvel écart de stop.`, 'Prix Yahoo en léger différé : vérifie sur ta plateforme.'].join('\n'));
        try {
          const EX = require('./executor.js');
          if (EX.CONF.actif) { const r = await EX.execute(S, { e, sl, tp1: S.tp1, tp2: S.tp2, tp3: S.tp3 }); await tg(r.ok ? `Ordre passé automatiquement (compte ${EX.CONF.compte_reel ? 'RÉEL' : 'démo'} ${EX.CONF.compte_id}) : ${r.msg}` : `Pas d'ordre automatique : ${r.msg}.`); }
        } catch (err) { await tg(`Exécution automatique impossible : ${err.message}${/TOKEN|token/.test(err.message) ? '. Le jeton cTrader a sans doute expiré : refais l\'étape « Playground » et mets à jour le secret CTRADER_ACCESS_TOKEN.' : ''}`); }
        return;
      }
    }
    await sleep(60e3);
  }
  await tg(`${nm} ${S.sens} : fin de la veille (60 min) sans entrée propre. ${inZone >= 0 ? 'Le prix est venu dans la zone sans CHoCH M1.' : 'Le prix n\'est pas revenu dans la zone d\'entrée.'} Pas d'entrée conseillée.`);
})();
