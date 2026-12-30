#!/usr/bin/env node
/* Module « indicateur VWAP » (inspiré de la « 8ᵉ merveille » de Quantis) — demande de Pierre du 16/12.
   Compte démo Capital.com « Test indicateur » UNIQUEMENT (refus de tout autre compte).
   Règle validée en backtest (2 ans M1 Alpine, or / DAX / EUR-USD / BTC, 386 trades, +0,19R/trade, creux −12,7 % à 1 %) :
   - VWAP du jour (remis à zéro à 0 h UTC) et bandes à 1, 2, 3 écarts-types pondérés par le volume ;
   - à la clôture d'une bougie M5 : elle a touché la 3ᵉ bande puis clôturé à l'intérieur ;
   - un niveau de la veille (plus haut, plus bas, POC, VAH, VAL du profil de volume) à moins de 0,25 écart-type du point touché ;
   - flux toxique élevé : VPIN (classification des volumes M1) au moins au 80ᵉ centile des 10 derniers jours ;
   - entrée au marché, stop au-delà de la mèche + 0,2 écart-type ; une seule entrée par côté et par 30 min ; pas après 20 h UTC ;
   - gestion (configurable dans execution.json, indicateur_vwap.gestion) : 50 % au TP1 + break-even, 50 % au TP2 ; tout fermé à 21 h UTC (8 h maxi).
   28/12 (Pierre) : + POC du jour à ≥ 1R devant l'entrée ; or seulement si l'argent est lui aussi tendu du même côté ; USD/JPY et BTC seulement si le flux 50 min est encore dans le sens de l'excès (execution.json, indicateur_vwap.filtres).
   Risque 1 % ; limite du jour −2,5 %. Tourne en boucle (~5 h 40) puis le workflow se relance. */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const C = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')).indicateur_vwap;
process.env.CAPITAL_ACCOUNT_ID = C.capital_compte_id; /* avant tout appel : session sur « Test indicateur » */
const CAP = require('../capital_exec.js');
const ETAT_F = path.join('signals', 'vwap_etat.json'), JOURNAL_F = path.join('signals', 'vwap_trades.json');
const lire = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const ETAT = lire(ETAT_F, { ouverts: [], cool: {} }), JOURNAL = lire(JOURNAL_F, []);
const DUREE = +(process.env.DUREE_MIN || 340) * 6e4, DEBUT = Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms));
const EPIC = { XAUUSD: 'GOLD', GER40: 'DE40', EURUSD: 'EURUSD', BTCUSD: 'BTCUSD', USDJPY: 'USDJPY', NAS100: 'US100', XAGUSD: 'SILVER' }, DEC = { XAUUSD: 2, GER40: 1, EURUSD: 5, BTCUSD: 0, USDJPY: 3, NAS100: 1, XAGUSD: 3 };
const fmt = (x, s) => (+x).toFixed(DEC[s] ?? 2), heureR = t => new Date(t).toLocaleTimeString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit' });
const jourR = t => Math.floor((t + 4 * 36e5) / 864e5);
async function tg(text) {
  console.log('[tg]', text.replace(/\n/g, ' | '));
  /* 23/12 : les alertes (⚠️ ⛔) sont aussi gardées dans l'état du module, pour pouvoir les relire sans les journaux Actions */
  if (/^[⚠⛔]/.test(text) && typeof ETAT === 'object' && ETAT) { ETAT.alertes = [...(ETAT.alertes || []), { t: Date.now(), m: text.slice(0, 300) }].slice(-30); try { sauver('alerte'); } catch (e) { } }
  const tok = process.env.TELEGRAM_TOKEN, f = path.join('signals', 'telegram_chat.txt'), chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
  if (tok && chat && !process.env.VERIF) try { await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: '🧪 Indicateur VWAP (démo « Test indicateur »)\n' + text }) }); } catch (e) { }
}
function sauver(msg) {
  fs.writeFileSync(ETAT_F, JSON.stringify(ETAT, null, 1)); fs.writeFileSync(JOURNAL_F, JSON.stringify(JOURNAL, null, 1));
  if (!process.env.GITHUB_ACTIONS) return;
  try { execSync(`git add ${ETAT_F} ${JOURNAL_F} && (git diff --cached --quiet || git commit -q -m "Indicateur VWAP : ${msg || 'état'}") && for i in 1 2 3; do git pull -q --rebase -X theirs && git push -q && break; git rebase --abort 2>/dev/null; sleep 4; done`, { stdio: 'ignore', shell: '/bin/bash' }); } catch (e) { }
}
/* ---------- données M1 (bid) avec volume ---------- */
const iso = t => new Date(t).toISOString().slice(0, 19);
async function m1(epic, de, a) { const out = [];
  for (let t = de; t < a; t += 900 * 6e4) { const j = await CAP.api('GET', `/api/v1/prices/${epic}?resolution=MINUTE&max=1000&from=${iso(t)}&to=${iso(Math.min(a, t + 900 * 6e4))}`);
    for (const p of j.prices || []) out.push({ t: Date.parse(p.snapshotTimeUTC + 'Z'), o: p.openPrice.bid, h: p.highPrice.bid, l: p.lowPrice.bid, c: p.closePrice.bid, v: p.lastTradedVolume || 1 }); await sleep(120); }
  const vu = new Set(); return out.filter(b => !vu.has(b.t) && vu.add(b.t)).sort((x, y) => x.t - y.t); }
const Phi = x => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
function profil(B) { let hi = -Infinity, lo = Infinity; for (const b of B) { hi = Math.max(hi, b.h); lo = Math.min(lo, b.l); }
  const nb = 100, pas = (hi - lo) / nb || 1e-9, V = new Float64Array(nb); let tot = 0;
  for (const b of B) { const k = Math.min(nb - 1, Math.max(0, Math.floor(((b.h + b.l + b.c) / 3 - lo) / pas))); V[k] += b.v; tot += b.v; }
  let poc = 0; for (let k = 1; k < nb; k++) if (V[k] > V[poc]) poc = k; let a = poc, b = poc, acc = V[poc];
  while (acc < 0.7 * tot && (a > 0 || b < nb - 1)) { const va = a > 0 ? V[a - 1] : -1, vb = b < nb - 1 ? V[b + 1] : -1; if (va >= vb) { a--; acc += V[a]; } else { b++; acc += V[b]; } }
  return { 'plus haut de la veille': hi, 'plus bas de la veille': lo, 'POC de la veille': lo + (poc + 0.5) * pas, 'VAH de la veille': lo + (b + 1) * pas, 'VAL de la veille': lo + a * pas }; }
const DATA = {};
/* 16/12 (idée de Pierre) : bougies M1 lues sur cTrader (compte Alpine, LECTURE SEULE, aucun ordre) — mêmes prix et mêmes volumes que le backtest ;
   repli sur Capital.com si cTrader ne répond pas. Les niveaux sont ensuite décalés de l'écart de prix Alpine → Capital.com au moment de l'ordre. */
let CT = null, CTS = null, CTSYM = {}; const CT_NOMS = { XAUUSD: ['XAUUSD', 'GOLD'], GER40: ['DAXEUR', 'GER40', 'DE40'], EURUSD: ['EURUSD'], BTCUSD: ['BTCUSD'], USDJPY: ['USDJPY'], XAGUSD: ['XAGUSD', 'SILVER'] };
const CT_COMPTE = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'execution.json'), 'utf8')).comptes_ctrader[0].compte; } catch (e) { return null; } })();
async function m1ct(sym, de, a) {
  if (!process.env.CTRADER_CLIENT_ID || !CT_COMPTE) return null;
  if ((C.source_capital || []).includes(sym)) return null; /* 20/12 : Nasdaq absent d'Alpine → bougies Capital.com, comme son backtest */
  try { if (!CT) CT = require('../ctrader.js'); if (!CTS) { CTS = await CT.session(CT_COMPTE, false); CTSYM = {}; }
    if (!CTSYM[sym]) { const s = await CT.findSymbol(CTS, CT_COMPTE, CT_NOMS[sym] || [sym]); if (!s) return null; CTSYM[sym] = s; }
    const out = []; for (let t = de; t < a; t += 3 * 864e5) { out.push(...await CT.trendbars(CTS, CT_COMPTE, CTSYM[sym].symbolId, 1, t, Math.min(a, t + 3 * 864e5))); await sleep(260); }
    const vu = new Set(); return out.filter(b => !vu.has(b.t) && vu.add(b.t)).map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v || 1 })).sort((x, y) => x.t - y.t);
  } catch (e) { console.error('[vwap] cTrader', sym, e.message); try { CTS && CTS.close(); } catch (e2) { } CTS = null; return null; } }
async function charger(sym, now) { /* 10 jours de M1 au démarrage, puis ajout des dernières minutes */
  const D = DATA[sym] = DATA[sym] || { B: [] }, epic = EPIC[sym];
  const de = D.B.length ? D.B[D.B.length - 1].t - 5 * 6e4 : now - (sym === 'XAUUSD' ? 15 : 10) * 864e5; let n = await m1ct(sym, de, now);
  if (n && n.length) D.source = 'cTrader Alpine'; else { if (D.source === 'cTrader Alpine') { D.B = []; } n = await m1(epic, D.B.length ? de : now - (sym === 'XAUUSD' ? 15 : 10) * 864e5, now); D.source = 'Capital.com'; }
  const vu = new Map(D.B.map((b, i) => [b.t, i])); for (const b of n) { if (vu.has(b.t)) D.B[vu.get(b.t)] = b; else D.B.push(b); }
  D.B = D.B.filter(b => b.t > now - (sym === 'XAUUSD' ? 16 : 11) * 864e5).sort((x, y) => x.t - y.t); return D; }
function analyser(sym, now, tf = 5) { const TFMS = tf * 6e4; /* 30/12 : unité de temps des bougies de signal (M5 par défaut, M1 en plus pour certains actifs) */
  const B = DATA[sym].B; if (B.length < 3000) return null;
  /* VPIN (même calcul que le backtest) */
  let s = 0, s2 = 0, n = 0; for (let i = 1; i < B.length; i++) { const r = Math.log(B[i].c / B[i - 1].c); s += r; s2 += r * r; n++; } const sdr = Math.sqrt(s2 / n - (s / n) ** 2) || 1e-6;
  const vp = new Float64Array(B.length); { let a = 0, w = 0; for (let i = 0; i < B.length; i++) { const im = i ? Math.abs(2 * Phi(Math.log(B[i].c / B[i - 1].c) / sdr) - 1) : 0; B[i].im = im; a += im * B[i].v; w += B[i].v; if (i >= 50) { a -= B[i - 50].im * B[i - 50].v; w -= B[i - 50].v; } vp[i] = w ? a / w : 0; } }
  /* jour courant (UTC) et veille */
  const j0 = Math.floor(now / 864e5) * 864e5, iA = B.findIndex(b => b.t >= j0), auj = iA < 0 ? [] : B.slice(iA).filter(b => b.t <= now - 6e4); const avant = B.filter(b => b.t < j0); if (!avant.length || auj.length < 100) return null;
  const jv = Math.floor(avant[avant.length - 1].t / 864e5) * 864e5, veille = avant.filter(b => b.t >= jv); if (veille.length < 300 || (j0 - jv) / 864e5 > 4) return null;
  const NIV = profil(veille);
  /* 29/12 (Pierre, idée Quantis, backtest 2 ans : or +16R → +32R, positif les deux années ; pas sur les autres actifs) : sur l'or, aussi les POC/VAH/VAL
     des 2e et 3e jours précédents et le plus haut / plus bas de la semaine précédente (lundi 0 h UTC) */
  if ((C.niveaux_etendus || []).includes(sym)) { let fin = jv;
    for (const n of [2, 3]) { const pre = B.filter(b => b.t < fin); if (!pre.length) break; const jd = Math.floor(pre[pre.length - 1].t / 864e5) * 864e5, J = pre.filter(b => b.t >= jd); if (J.length < 300) break;
      const P = profil(J); NIV[`POC J-${n}`] = P['POC de la veille']; NIV[`VAH J-${n}`] = P['VAH de la veille']; NIV[`VAL J-${n}`] = P['VAL de la veille']; fin = jd; }
    const dj = Math.floor(now / 864e5), lun = (Math.floor((dj - 4) / 7) * 7 + 4) * 864e5, S = B.filter(b => b.t >= lun - 7 * 864e5 && b.t < lun);
    if (S.length > 1000) { NIV['plus haut de la semaine passée'] = Math.max(...S.map(b => b.h)); NIV['plus bas de la semaine passée'] = Math.min(...S.map(b => b.l)); } }
  let sv = 0, spv = 0, sp2 = 0; const B5 = [];
  for (let k = 0; k < auj.length; k++) { const b = auj[k], tp = (b.h + b.l + b.c) / 3; sv += b.v; spv += b.v * tp; sp2 += b.v * tp * tp; const vw = spv / sv, sg = Math.sqrt(Math.max(0, sp2 / sv - vw * vw)), k5 = Math.floor(b.t / TFMS) * TFMS, Z = B5[B5.length - 1];
    if (Z && Z.t === k5) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; Z.vw = vw; Z.sg = sg; Z.n++; Z.i = iA + k; } else B5.push({ t: k5, o: b.o, h: b.h, l: b.l, c: b.c, vw, sg, n: 1, i: iA + k }); }
  const c = B5[B5.length - 1], p = B5[B5.length - 2]; if (!c || !p || c.t + TFMS > now + 1000 || now - (c.t + TFMS) > 2.5 * 6e4) return null; /* dernière bougie close il y a moins de 2,5 min */
  const L = []; for (let j = Math.max(0, c.i - 14400); j < c.i; j += 60) L.push(vp[j]); const rang = L.length >= 50 ? L.filter(x => x < vp[c.i]).length / L.length : null;
  /* 28/12 (filtres validés par Pierre) : sens du flux sur 50 min (−1 vendeurs … +1 acheteurs) et POC du jour en cours, mêmes calculs que verif/vwap_bt.js */
  let a = 0, w = 0; for (let i = Math.max(1, c.i - 49); i <= c.i; i++) { a += (2 * Phi(Math.log(B[i].c / B[i - 1].c) / sdr) - 1) * B[i].v; w += B[i].v; } const dom = w ? a / w : 0;
  const pocJour = profil(B.slice(iA, c.i + 1))['POC de la veille'];
  return { c, p, NIV, rang, dom, pocJour, debutJour: auj[0].t };
}
/* 28/12 : écart de l'argent à son VWAP du jour (en écarts-types) à la minute t — bougies Alpine, lecture seule */
async function zArgent(t, now) { try { const D = await charger('XAGUSD', now), j0 = Math.floor(t / 864e5) * 864e5; let sv = 0, spv = 0, sp2 = 0, z = null, der = null;
    for (const b of D.B) { if (b.t < j0) continue; if (b.t > t) break; const tp = (b.h + b.l + b.c) / 3; sv += b.v; spv += b.v * tp; sp2 += b.v * tp * tp; const vw = spv / sv, sg = Math.sqrt(Math.max(0, sp2 / sv - vw * vw)); z = sg > 0 ? (b.c - vw) / sg : 0; der = b.t; }
    return der != null && t - der <= 10 * 6e4 ? z : null; } catch (e) { console.error('[vwap] argent', e.message); return null; } }
async function examiner(sym, now, tf = 5) {
  const A = analyser(sym, now, tf); if (!A) return; const { c, p, NIV, rang, dom, pocJour } = A, h = new Date(c.t).getUTCHours();
  if (!(c.sg > 0) || c.t - A.debutJour < 90 * 6e4 || h >= 20) return;
  for (const dir of [-1, 1]) {
    const cle = `${sym}|${dir}|${c.t}${tf !== 5 ? '|M' + tf : ''}`, coolK = `${sym}|${dir}`; if (ETAT.cool[coolK] && c.t < ETAT.cool[coolK]) continue; if (ETAT.vus && ETAT.vus[cle]) continue;
    const touche = dir < 0 ? c.h >= p.vw + 3 * p.sg : c.l <= p.vw - 3 * p.sg, revient = dir < 0 ? c.c < c.vw + 3 * c.sg : c.c > c.vw - 3 * c.sg;
    if (!(touche && revient)) continue;
    ETAT.vus = ETAT.vus || {}; ETAT.vus[cle] = now; ETAT.cool[coolK] = c.t + 30 * 6e4;
    const ext = dir < 0 ? c.h : c.l, niv = Object.entries(NIV).filter(([n, x]) => Math.abs(x - ext) <= 0.25 * c.sg || (dir < 0 ? x > c.c && x <= ext + 0.25 * c.sg : x < c.c && x >= ext - 0.25 * c.sg)).map(([n]) => n);
    const nm = `${sym} ${dir < 0 ? 'VENTE' : 'ACHAT'}`;
    if (!niv.length) { console.log(`[vwap] ${nm} 3e bande sans niveau de la veille : écarté`); continue; }
    const vmin = (C.vpin_min_par_actif || {})[sym] ?? 0.8; /* 19/12 : USD/JPY à 0,7 (backtest 2 ans : +16,9R sur 99 trades, positif les deux années) */
    if (!(rang >= vmin)) { console.log(`[vwap] ${nm} 3e bande + ${niv[0]} mais VPIN au ${Math.round((rang || 0) * 100)}e centile : écarté`); continue; }
    /* 28/12 (Pierre, backtest 2 ans, meilleur les deux années) — 1) POC du jour à au moins 1R devant l'entrée */
    const F = C.filtres || {}, R0 = Math.abs(c.c - (ext - dir * 0.2 * c.sg)), dPoc = dir * (pocJour - c.c) / R0;
    if (F.poc_jour_min_r != null && !(dPoc >= F.poc_jour_min_r)) { console.log(`[vwap] ${nm} : POC du jour à ${dPoc.toFixed(2)}R seulement (< ${F.poc_jour_min_r}R) : écarté`); continue; }
    /* 2) USD/JPY et BTC : flux encore dans le sens de l'excès (épuisement) */
    const FE = F.flux_exces || {}; if ((FE.actifs || []).includes(sym) && !(dir * dom < -(FE.seuil ?? 0.1))) { console.log(`[vwap] ${nm} : flux ${dom.toFixed(2)} pas assez dans le sens de l'excès : écarté`); continue; }
    /* 3) or : l'argent doit lui aussi être tendu du même côté de son VWAP (sinon divergence → écarté) */
    const FA = F.argent_or || {}; if (sym === 'XAUUSD' && FA.actif) { const zA = await zArgent(c.t + tf * 6e4 - 6e4, now);
      if (zA == null) console.log(`[vwap] ${nm} : données de l'argent indisponibles, filtre non appliqué`);
      else if (-dir * zA < (FA.min ?? 0.5)) { console.log(`[vwap] ${nm} : l'argent ne suit pas (écart ${zA.toFixed(2)} σ à son VWAP) : écarté`); continue; } }
    c.tf = tf; await entrer(sym, dir, c, ext, niv, rang, now);
  }
}
async function entrer(sym, dir, c, ext, niv, rang, now) {
  const acc = await CAP.compte(); if (!CAP.estDemo() || String(acc.id) !== String(C.capital_compte_id)) { await tg(`⛔ Refus : compte actif ${acc.id}, attendu « Test indicateur ». Aucun ordre.`); return; }
  const epic = EPIC[sym], mk = await CAP.marche(epic), px = dir > 0 ? mk.offer : mk.bid, sens = dir > 0 ? 'ACHAT' : 'VENTE';
  const off = px - c.c; /* écart de prix entre la source des bougies (cTrader Alpine) et Capital.com : tous les niveaux sont décalés d'autant */
  if (Math.abs(off) > 1.5 * c.sg) { await tg(`⚠️ ${sym} : prix Capital.com trop éloigné de la clôture du signal (${fmt(off, sym)}), trade écarté.`); return; }
  let sl = ext - dir * 0.2 * c.sg + off; const R0 = Math.abs(px - sl); if (!(R0 > 0) || dir * (px - sl) <= 0) return;
  const risque = acc.solde * (C.risque_pct || 1) / 100;
  const perdu = -Math.min(0, JOURNAL.filter(x => jourR(x.clos) === jourR(now)).reduce((a, x) => a + (x.usd || 0), 0)), ouvert = ETAT.ouverts.filter(o => !o.be).reduce((a, o) => a + o.risque, 0);
  if ((perdu + ouvert + risque) / acc.solde * 100 > (C.perte_max_jour_pct || 2.5)) { await tg(`⏸️ ${sym} ${sens} : signal valide mais limite du jour atteinte.`); return; }
  if (ETAT.ouverts.some(o => o.symbole === sym)) { console.log('[vwap] déjà une position sur', sym); return; }
  const G = (C.gestion_par_actif || {})[sym] || C.gestion || { tp1: 'bande', tp2: 'bande' }, /* 28/12 (Pierre) : EUR/USD = 50 % à 2R + break-even, reste au VWAP */ bande = k => c.vw - dir * k * c.sg + off;
  const cible = (x, R) => x === 'bande' ? null : x === 'vwap' ? c.vw + off : /^(\d)R$/.test(x) ? px + dir * +x[0] * R : null;
  let stop = sl, jambes = [], T, R, t1, t2;
  for (let essai = 0; essai < 3; essai++) {
    R = Math.abs(px - stop); const bons = [bande(2), bande(1), c.vw + off].filter(x => dir * (x - px) > 0); /* cibles du bon côté seulement */
    if (!bons.length) { console.log('[vwap] prix déjà au-delà du VWAP : écarté'); return; }
    t1 = cible(G.tp1, R) ?? bons[0]; t2 = cible(G.tp2, R) ?? (bons[1] ?? bons[0]); if (dir * (t2 - t1) < 0) t2 = t1;
    const T0 = await CAP.taille(epic, risque, 1, 1), fx = T0.devise === 'EUR' && acc.devise === 'USD' ? 1.08 : T0.devise === 'JPY' && acc.devise === 'USD' ? 1 / px : 1; /* JPY : 1 yen = 1/cours en dollars */ T = await CAP.taille(epic, risque, R, fx);
    if (!(T.taille >= T.min)) { await tg(`⚠️ ${sym} : taille trop petite (${T.taille}).`); return; }
    const pas = T.step || T.min, arr = x => +(Math.floor(x / pas + 1e-9) * pas).toFixed(6), a1 = arr(T.taille / 2), a2 = +(T.taille - a1).toFixed(6);
    const legs = a1 >= T.min && a2 >= T.min ? [[a1, t1, 'TP1'], [a2, t2, 'TP2']] : [[T.taille, t2, 'TP2']], d = DEC[sym] ?? 2; jambes = []; let reessai = false;
    for (const [taille, tp, nom] of legs) { try { const r = await CAP.ouvrir(epic, sens, taille, +stop.toFixed(d), +tp.toFixed(d)); const id = r.affectedDeals && r.affectedDeals[0] ? r.affectedDeals[0].dealId : r.dealId;
        if (r.dealStatus !== 'ACCEPTED' || !id) { await tg(`⚠️ ${sym} : ordre ${nom} refusé (${r.reason || r.dealStatus})`); continue; }
        jambes.push({ nom, taille, tp: +tp.toFixed(d), dealId: id, niveau: +r.level || px, garanti: !!r.garanti }); }
      catch (e) { const mm = /stoploss\.(minvalue|maxvalue): ([\d.]+)/.exec(e.message); if (mm && !jambes.length && essai < 2) { stop = +mm[2] - dir * 0.05 * c.sg; reessai = true; break; } await tg(`⚠️ ${sym} : ordre ${nom} en échec (${e.message})`); } }
    if (!reessai) break; }
  if (!jambes.length) return;
  const e = jambes[0].niveau, tr = { id: `${sym}|${c.t}|${dir}`, symbole: sym, epic, sens, dir, t: now, e, sl: stop, stop, R: Math.abs(e - stop), t1, t2, be: false, maxFav: 0, fin: Math.min(now + 8 * 36e5, Math.floor(now / 864e5) * 864e5 + 21 * 36e5), jambes, risque: +risque.toFixed(2), niveaux: niv, vpin: rang };
  ETAT.ouverts.push(tr);
  await tg(`${dir > 0 ? '🔵 ACHAT' : '🔴 VENTE'} ${sym} à ${fmt(e, sym)} (${heureR(now)}) — 3ᵉ bande du VWAP (M${c.tf || 5}) sur ${niv.join(' + ')} · flux toxique au ${Math.round(rang * 100)}ᵉ centile\n⛔ Stop ${fmt(stop, sym)} · risque ${risque.toFixed(0)} $ (1 %)\n🎯 TP1 ${fmt(t1, sym)} (${(Math.abs(t1 - e) / tr.R).toFixed(1)}R, 50 % puis break-even) · TP2 ${fmt(t2, sym)} (${(Math.abs(t2 - e) / tr.R).toFixed(1)}R) · VWAP ${fmt(c.vw + off, sym)}\nBougies : ${DATA[sym].source} · Fermeture au plus tard à ${heureR(tr.fin)}.`);
  sauver(`entrée ${sym} ${sens}`);
}
const kzAvant30 = t => { const E = require('../engine.js'), a = E.killzones(t), b = E.killzones(t + 30 * 6e4); return b.londres && !a.londres ? 'Londres' : b.us && !a.us ? 'New York' : null; }; /* 16/12 : 30 min avant une kill zone */
async function gerer(now) {
  if (!ETAT.ouverts.length) return;
  const P = await CAP.positions(), vivants = new Set(P.map(p => p.position && p.position.dealId));
  for (const tr of [...ETAT.ouverts]) {
    const mk = await CAP.marche(tr.epic), prix = tr.dir > 0 ? mk.bid : mk.offer, R = tr.R, d = DEC[tr.symbole] ?? 2;
    tr.maxFav = Math.max(tr.maxFav, tr.dir * (prix - tr.e) / R);
    for (const j of tr.jambes) if (!j.ferme && !vivants.has(j.dealId)) { j.ferme = now; j.sortie = tr.dir * (prix - j.tp) >= -0.15 * R ? j.tp : tr.stop; }
    const ouvertes = tr.jambes.filter(j => !j.ferme), tp1 = tr.jambes.find(j => j.nom === 'TP1');
    const kzS = kzAvant30(now), cur = tr.dir * (prix - tr.e) / R;
    if (kzS && cur >= 1 && tp1 && !tp1.ferme && !tr.kz_tp1) { tr.kz_tp1 = true; try { await CAP.fermer(tp1.dealId); tp1.ferme = now; tp1.sortie = tp1.tp = +prix.toFixed(d); await tg(`⏰ ${tr.symbole} ${tr.sens} à ${cur.toFixed(1)}R, kill zone de ${kzS} dans moins de 30 min : TP1 encaissé maintenant.`); } catch (e) { } }
    if (!tr.be && ouvertes.length && ((kzS && cur >= 0.3) || (tp1 && tp1.ferme && tp1.sortie === tp1.tp))) { /* TP1 réellement pris (ou kill zone dans moins de 30 min) → break-even */
      const be = +(tr.e + tr.dir * 1.1 * Math.abs(mk.offer - mk.bid)).toFixed(d);
      for (const j of ouvertes) { try { await CAP.stopAuPrix(j.dealId, be, j.tp, j.garanti); } catch (e) { console.error('[vwap] BE', e.message); } }
      tr.be = true; tr.stop = be; await tg(`✅ ${tr.symbole} ${tr.sens} ${fmt(tr.e, tr.symbole)} : TP1 pris, stop au break-even (${fmt(be, tr.symbole)}).`); sauver('BE'); }
    if (now >= tr.fin && ouvertes.length) { let ok = 0; for (const j of ouvertes) { try { await CAP.fermer(j.dealId); j.ferme = now; j.sortie = prix; ok++; } catch (e) { } } /* 22/12 : un seul message, nouvel essai silencieux si refus */
      if (!tr.fin_annonce) { tr.fin_annonce = now; await tg(ok === ouvertes.length ? `⏱️ ${tr.symbole} ${tr.sens} : fermeture de fin de journée à ${fmt(prix, tr.symbole)}.` : `⏱️ ${tr.symbole} ${tr.sens} : fin de journée, fermeture refusée par Capital.com pour l'instant ; nouvel essai automatique sans autre message.`); } }
    if (tr.jambes.every(j => j.ferme)) {
      const tot = tr.jambes.reduce((a, j) => a + j.taille, 0), r = tr.jambes.reduce((a, j) => a + j.taille / tot * tr.dir * (j.sortie - tr.e) / R, 0);
      JOURNAL.push({ ...tr, clos: now, r: +r.toFixed(2), usd: +(r * tr.risque).toFixed(2) }); ETAT.ouverts = ETAT.ouverts.filter(x => x !== tr);
      let solde = ''; try { solde = ` · solde du compte ${(await CAP.compte()).solde.toFixed(0)} $`; } catch (e) { }
      const T = JOURNAL.reduce((a, x) => a + x.r, 0);
      await tg(`🏁 ${tr.symbole} ${tr.sens} ${fmt(tr.e, tr.symbole)} clôturé : ${r >= 0 ? '+' : ''}${r.toFixed(2)}R (estimation)\nModule : ${JOURNAL.length} trade(s), total ${T >= 0 ? '+' : ''}${T.toFixed(1)}R${solde}`);
      sauver(`clôture ${tr.symbole} ${r.toFixed(2)}R`); }
  }
}
(async () => {
  if (!C || !C.actif) { console.log('module indicateur VWAP désactivé'); return; }
  if (!CAP.ready()) { console.log('secrets Capital.com manquants'); return; }
  const acc = await CAP.compte(); console.log(`[vwap] compte ${acc.id} · solde ${acc.solde} · démo ${CAP.estDemo()}`);
  if (String(acc.id) !== String(C.capital_compte_id) || !CAP.estDemo()) { await tg(`⛔ Démarrage refusé : compte actif ${acc.id}, attendu « Test indicateur » ${C.capital_compte_id}.`); return; }
  if (!ETAT.annonce_demarrage) { ETAT.annonce_demarrage = Date.now(); await tg(`Module démarré sur « Test indicateur » (solde ${acc.solde.toFixed(0)} $).\n${C.actifs.join(', ')} · 3ᵉ bande du VWAP + niveau de la veille + flux toxique ≥ 80ᵉ centile · risque ${C.risque_pct} % · 50 % au TP1 + break-even, 50 % au TP2.`); sauver('démarrage'); }
  let dernierM5 = 0, dernierM1 = 0;
  while (Date.now() - DEBUT < DUREE) {
    const now = Date.now();
    try {
      await gerer(now);
      const m5 = Math.floor(now / 3e5) * 3e5; /* une analyse par bougie M5 close, 20 s après la clôture */
      if (m5 !== dernierM5 && now - m5 >= 20e3) { dernierM5 = m5;
        for (const sym of C.actifs) { try { await charger(sym, now); await examiner(sym, now); } catch (e) { console.error('[vwap]', sym, e.message); } }
        for (const [k, v] of Object.entries(ETAT.vus || {})) if (now - v > 2 * 864e5) delete ETAT.vus[k]; }
      /* 30/12 (Pierre, backtest 2 ans M1 + M5, doublons < 30 min écartés : EUR/USD +33,5R → +40R, BTC +12R → +22,5R, positifs les deux années) : bougies M1 en plus */
      const m1t = Math.floor(now / 6e4) * 6e4; if (m1t !== dernierM1 && now - m1t >= 15e3 && m1t % 3e5 !== 0) { dernierM1 = m1t;
        for (const sym of (C.actifs_m1 || []).filter(x => C.actifs.includes(x))) { try { await charger(sym, now); await examiner(sym, now, 1); } catch (e) { console.error('[vwap] M1', sym, e.message); } } }
    } catch (e) { console.error('[vwap]', e.message); }
    await sleep(ETAT.ouverts.length ? 15000 : 10000);
  }
  sauver('fin de boucle');
})();
