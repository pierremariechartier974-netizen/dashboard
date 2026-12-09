#!/usr/bin/env node
/* Construit <site>/data.json : le contexte compact (niveaux SDO, gamma, liquidité, biais, annonces)
   lu par le scanner et par Claude. Usage : node context.js site */
const fs = require('fs'), path = require('path');
const SDO = require('./sdo.js');
const out = process.argv[2] || 'site';
const raw = JSON.parse(fs.readFileSync(path.join(out, 'raw.json'), 'utf8'));
const YR = 365 * 24 * 3600e3, now = Date.now();
const MO = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
const r = (x, d) => x == null || !isFinite(x) ? null : +x.toFixed(d);

/* ---------- gamma ---------- */
function gam(S, K, T, v) { const s = v * Math.sqrt(T), d1 = (Math.log(S / K) + 0.5 * v * v * T) / s; return Math.exp(-d1 * d1 / 2) / 2.5066282746310002 / (S * s); }
function gammaMap(opts, spot, mult) {
  /* opts : {K, t:'C'|'P', T, oi, iv, F?} ; renvoie régime, flip et murs (dans l'espace du sous-jacent des options) */
  const Sx = (o, x) => o.F ? o.F * x / spot : x, gex = (o, x) => { const S = Sx(o, x); return (o.t === 'C' ? 1 : -1) * gam(S, o.K, o.T, o.iv) * o.oi * mult * S * S * 0.01; };
  const by = new Map(); let total = 0;
  for (const o of opts) { const g = gex(o, spot); total += g; const e = by.get(o.K) || { K: o.K, c: 0, p: 0 }; o.t === 'C' ? e.c += g : e.p += g; by.set(o.K, e); }
  const strikes = [...by.values()].sort((a, b) => a.K - b.K), pts = [];
  for (let i = 0; i < 121; i++) { const x = spot * (0.8 + 0.4 * i / 120); let y = 0; for (const o of opts) y += gex(o, x); pts.push({ x, y }); }
  let flip = null; for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i]; if ((a.y < 0) !== (b.y < 0)) { const x = a.x + (b.x - a.x) * (-a.y) / (b.y - a.y); if (flip === null || Math.abs(x - spot) < Math.abs(flip - spot)) flip = x; } }
  const gAt = x => { let p = pts[0]; for (const q of pts) { if (q.x >= x) break; p = q; } return p.y; };
  const tol = spot * 0.012, pick = (arr, val) => { const ch = []; for (const e of [...arr].sort((a, b) => val(b) - val(a)).slice(0, 12)) { const w = val(e), n = ch.find(c => Math.abs(c.K - e.K) <= tol); if (n) { n.K = (n.K * n.w + e.K * w) / (n.w + w); n.w += w; } else if (ch.length < 3) ch.push({ K: e.K, w }); } return ch; };
  const R = pick(strikes.filter(e => e.K > spot && e.c > 0), e => e.c).sort((a, b) => a.K - b.K), S = pick(strikes.filter(e => e.K < spot && e.p < 0), e => -e.p).sort((a, b) => b.K - a.K);
  const gm = Math.max(1e-9, ...[...R, ...S].map(c => c.w));
  const walls = [...R.map((c, i) => ({ name: 'R' + (i + 1), kind: 'call wall (résistance)', K: c.K, force: r(c.w / gm, 2), gamma_au_niveau: gAt(c.K) >= 0 ? 'positif (rejet probable)' : 'négatif (cassure possible)' })),
  ...S.map((c, i) => ({ name: 'S' + (i + 1), kind: 'put wall (support)', K: c.K, force: r(c.w / gm, 2), gamma_au_niveau: gAt(c.K) >= 0 ? 'positif (rebond probable)' : 'négatif (cassure possible)' }))];
  return { regime: total >= 0 ? 'positif (marché amorti, range)' : 'négatif (mouvements amplifiés)', flip, walls };
}
function atmIV(opts, spot) { const ex = [...new Set(opts.map(o => o.e))].filter(e => e - now > 864e5).sort((a, b) => a - b); if (!ex.length) return null; let b = null; for (const o of opts) if (o.e === ex[0] && (!b || Math.abs(o.K - spot) < Math.abs(b.K - spot))) b = o; return b ? b.iv : null; }

/* ---------- biais ---------- */
const label = x => x >= 1 ? 'haussier' : x >= 0.35 ? 'légèrement haussier' : x > -0.35 ? 'neutre' : x > -1 ? 'légèrement baissier' : 'baissier';
function trendFromH1(h1) { const d = SDO.resample(h1, 24), c = d.map(b => b.c), p = c[c.length - 1], ma = n => c.slice(-n).reduce((a, b) => a + b, 0) / Math.min(n, c.length); const m20 = ma(20), m50 = ma(50); return { s: (p > m20 ? 1 : -1) + (p > m50 ? 1 : -1), v: `prix ${p > m20 ? 'au-dessus' : 'sous'} de la MM20 journalière, ${p > m50 ? 'au-dessus' : 'sous'} de la MM50` }; }

/* ---------- construction par actif ---------- */
function block(key, A, opt) {
  const bars = (A.h1 || []).map(a => ({ t: a[0], o: a[1], h: a[2], l: a[3], c: a[4] }));
  const price = A.price, d = opt.digits, sd = bars.length > 120 ? SDO.analyze(bars, price) : null;
  const o = {
    nom: opt.name, symbole_ftmo: opt.symbol, prix_reference: r(price, d), source_prix: A.price_src || opt.priceSrc, decimales: d,
    taille_contrat: opt.contract, devises_annonces: opt.curs,
    atr_journalier: sd ? r(sd.atrD, d) : null, atr_h1: sd ? r(sd.atr, d) : null,
    biais: A.signals ? (() => { const s = A.signals.reduce((a, b) => a + b.s, 0) / Math.max(1, A.signals.length); return { score: r(s, 2), lecture: label(s), signaux: A.signals.map(x => `${x.n} : ${x.v} → ${x.s > 0 ? '+' : ''}${x.s} (${x.r})`) }; })() : null,
    sdo: sd ? {
      methode: 'order block après BOS, H1 et H4, 60 jours ; zone invalidée si clôture au travers ; qualité = H4 (+2) / H1 (+1) + fraîche (+1) + FVG (+1)',
      zones: sd.zones.map(z => ({ type: z.type, tf: z.tf, bas: r(z.lo, d), haut: r(z.hi, d), fraiche: z.fresh, retests: z.touches, fvg: z.fvg, h1_et_h4: !!z.multi, qualite: z.q, formee_le: new Date(z.t).toISOString().slice(0, 16) + 'Z' })),
      liquidite: sd.liq.map(q => ({ nom: q.name, prix: r(q.p, d), description: q.label }))
    } : null,
    gamma: null,
  };
  if (opt.gamma) o.gamma = opt.gamma;
  if (!o.biais && bars.length > 200) { const t = trendFromH1(bars); o.biais = { score: r(t.s / 2, 2), lecture: label(t.s / 2), signaux: ['Tendance : ' + t.v] }; }
  return o;
}

const assets = {}, A = raw.assets || {};
if (A.xau) {
  let g = null;
  if (raw.gld && raw.gld.opts && raw.gld.ratio) {
    const G = raw.gld, opts = G.opts.map(([e, K, t, oi, iv]) => ({ e, K, t, oi, iv, T: Math.max((e - now) / YR, 1 / 8760) })).filter(o => o.e > now);
    const m = gammaMap(opts, G.spot, 100), X = k => r(k * G.ratio, 2);
    g = { source: 'options GLD (CBOE), converties en XAUUSD, ratio ' + r(G.ratio, 4), regime: m.regime, flip: m.flip ? X(m.flip) : null, murs: m.walls.map(w => ({ ...w, prix: X(w.K), K: undefined })), vol_implicite_atm: r(atmIV(opts, G.spot), 3) };
  }
  assets.XAUUSD = block('xau', A.xau, { name: 'Or', symbol: 'XAUUSD', digits: 2, contract: '1 lot = 100 onces', curs: ['USD'], gamma: g });
}
if (A.eur) assets.EURUSD = block('eur', A.eur, { name: 'EUR/USD', symbol: 'EURUSD', digits: 5, contract: '1 lot = 100 000 EUR (10 $ par pip)', curs: ['EUR', 'USD'] });
if (A.dax) assets.GER40 = block('dax', A.dax, { name: 'DAX 40', symbol: 'GER40.cash', digits: 1, contract: '1 lot = 1 € par point', curs: ['EUR', 'USD'] });
if (raw.btc && raw.btc.h1) {
  const B = raw.btc; let g = null;
  if (B.opts && B.opts.length) {
    const opts = []; for (const [n, oi, iv, F] of B.opts) { const m = /^BTC-(\d{1,2})([A-Z]{3})(\d{2})-(\d+)-([CP])$/.exec(n); if (!m || !(m[2] in MO) || !(iv > 0)) continue; const e = Date.UTC(2000 + +m[3], MO[m[2]], +m[1], 8); if (e <= now) continue; opts.push({ e, K: +m[4], t: m[5], oi, iv: iv / 100, F: F > 0 ? F : null, T: Math.max((e - now) / YR, 1 / 8760) }); }
    const mm = gammaMap(opts, B.spot, 1);
    g = { source: 'options BTC Deribit', regime: mm.regime, flip: mm.flip ? r(mm.flip, 0) : null, murs: mm.walls.map(w => ({ ...w, prix: Math.round(w.K), K: undefined })), vol_implicite_atm: r(atmIV(opts, B.spot), 3) };
  }
  assets.BTCUSD = block('btc', { price: B.spot, h1: B.h1, price_src: 'indice Deribit / Yahoo' }, { name: 'Bitcoin', symbol: 'BTCUSD', digits: 0, contract: '1 lot = 1 BTC (à vérifier chez ton broker)', curs: ['USD'], gamma: g });
}

const fmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Reunion' });
const cal = (raw.calendar || []).filter(e => e.t > now - 6 * 36e5 && e.t < now + 8 * 864e5).map(e => ({ heure_utc: new Date(e.t).toISOString(), heure_reunion: fmt.format(e.t), devise: e.cur, impact: e.imp === 'High' ? 'fort' : 'moyen', annonce: e.title, prevision: e.fc || null, precedent: e.prev || null }));

const data = {
  genere_le: raw.generated, fuseau_utilisateur: 'Indian/Reunion (UTC+4)',
  regles_news: { avertissement_avant_min: 90, pas_de_trade_avant_min: 60, pas_de_trade_apres_min: 15, pas_de_trade_apres_fed_min: 30, regle: 'pas de trade d\'1 h avant à 15 min après une annonce forte (30 min après la Fed) ; le reste de la journée est ouvert, même un jour de Fed' },
  contexte_macro: raw.macro || [],
  annonces: cal, actifs: assets,
};
fs.writeFileSync(path.join(out, 'data.json'), JSON.stringify(data));
console.error(`data.json : ${Object.keys(assets).join(', ')} · ${cal.length} annonces · ${(JSON.stringify(data).length / 1024).toFixed(0)} Ko`);
