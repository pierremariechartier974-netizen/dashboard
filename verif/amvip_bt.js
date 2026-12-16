/* Étude des signaux du canal « ALPHA MARKETS VIP » (demande de Pierre du 16/12) — résultats chiffrés uniquement (contenu payant).
   Entrée : /tmp/sig.json (messages du canal, jamais affiché) + /tmp/ct.json (M1 Alpine d'une paire).
   Pour chaque signal de la paire : entrée au marché à la minute qui suit la publication ; on note, pour des paliers de 5 à 200 pips
   dans les deux sens, la minute où le prix les touche la première fois (5 jours maxi) — de quoi rejouer hors ligne n'importe quelle
   gestion (la leur, l'inverse, 2R, etc.) — et le contexte SDO au moment du signal (zone H1/H4, structure H4/H1, EMA200 H1, ATR).
   Sortie : /tmp/amvip.json */
const fs = require('fs'), SDO = require('../sdo.js'), ENGINE = require('../engine.js');
const MSG = JSON.parse(fs.readFileSync('/tmp/sig.json', 'utf8')), D = JSON.parse(fs.readFileSync(process.argv[2] || '/tmp/ct.json', 'utf8'));
const agr = (B, ms) => { const o = []; for (const b of B) { const k = Math.floor(b.t / ms) * ms, Z = o[o.length - 1]; if (Z && Z.t === k) { Z.h = Math.max(Z.h, b.h); Z.l = Math.min(Z.l, b.l); Z.c = b.c; } else o.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c }); } return o; };
const sigs = [];
for (const m of MSG) { const x = /^\s*([A-Z]{6})\s+(BUY|SELL)\s*([\d.]+)/m.exec(m.texte || ''); if (!x) continue;
  const tps = [...(m.texte.matchAll(/TP\s*:?\s*([\d.]+)/g))].map(y => +y[1]), sl = /SL\s*:?\s*([\d.]+)/.exec(m.texte);
  sigs.push({ id: m.id, t: m.t, paire: x[1], sens: x[2], e: +x[3], tps, sl: sl ? +sl[1] : null }); }
const OUT = [], PAL = []; for (let p = 5; p <= 200; p += 5) PAL.push(p);
for (const [sym, X] of Object.entries(D.symboles)) {
  const m1 = X.m1.map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })); if (!m1.length) continue;
  const h1all = agr(m1, 36e5), pip = /JPY/.test(sym) ? 0.01 : 0.0001, spH = X.spread || {};
  const i1 = t => { let lo = 0, hi = m1.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (m1[m].t < t) lo = m + 1; else hi = m; } return lo; };
  const iH = t => { let lo = 0, hi = h1all.length; while (lo < hi) { const m = (lo + hi) >> 1; if (h1all[m].t + 36e5 <= t) lo = m + 1; else hi = m; } return lo; };
  for (const s of sigs.filter(s => s.paire === sym && s.t > m1[0].t + (+process.env.WARM_J || 40) * 864e5 && s.t < m1[m1.length - 1].t - 864e5)) {
    const k = i1(s.t + 6e4); if (!m1[k] || m1[k].t - s.t > 30 * 6e4) continue;
    const e = m1[k].o, dir = s.sens === 'BUY' ? 1 : -1, fin = Math.min(m1.length, k + 5 * 1440);
    const haut = {}, bas = {}; /* minutes depuis l'entrée où le prix touche e ± p pips (haut = au-dessus) */
    for (let j = k; j < fin; j++) { const b = m1[j], mn = Math.round((b.t - m1[k].t) / 6e4);
      for (const p of PAL) { if (haut[p] == null && b.h >= e + p * pip) haut[p] = mn; if (bas[p] == null && b.l <= e - p * pip) bas[p] = mn; } }
    const at = h => { const j = i1(m1[k].t + h * 36e5); return m1[Math.min(j, fin - 1)] ? +((m1[Math.min(j, fin - 1)].c - e) / pip).toFixed(1) : null; };
    /* contexte SDO */
    let ctx = {}; try { const hI = iH(s.t), h1 = h1all.slice(Math.max(0, hI - 1000), hI), h4 = SDO.resample(h1, 4), sd = SDO.analyze(h1, e), a = sd.atr;
      const dans = sd.zones.filter(z => e >= z.lo - 0.2 * a && e <= z.hi + 0.2 * a);
      const c1 = h1.map(b => b.c), ema = n => { const kk = 2 / (n + 1); let v = c1[0]; for (const c of c1) v = c * kk + v * (1 - kk); return v; };
      const pro = z => (z.type === 'demand') === (dir > 0);
      const proche = (type) => { const L = sd.zones.filter(z => z.type === type).map(z => type === 'supply' ? z.lo - e : e - z.hi).filter(d => d > -0.2 * a).sort((x, y) => x - y); return L.length ? +(L[0] / pip).toFixed(1) : null; };
      ctx = { atr_pips: +(a / pip).toFixed(1), bos4: ENGINE.lastBOS(h4, 2), bos1: ENGINE.lastBOS(h1, 3), ema200: e > ema(200) ? 1 : -1,
        zone_pour: dans.filter(pro).map(z => z.tf + (z.fvg ? '+fvg' : '')), zone_contre: dans.filter(z => !pro(z)).map(z => z.tf),
        dist_supply: proche('supply'), dist_demand: proche('demand') };
    } catch (err) { ctx = { err: err.message }; }
    OUT.push({ id: s.id, paire: sym, t: s.t, sens: s.sens, e_annonce: s.e, e, pip, sl_pips: s.sl ? +(Math.abs(s.e - s.sl) / pip).toFixed(1) : null, tp_pips: s.tps.map(tp => +(Math.abs(tp - s.e) / pip).toFixed(1)),
      spread_pips: +(((spH[new Date(s.t).getUTCHours()] || 0)) / pip).toFixed(2), haut, bas, apres: { h4: at(4), h24: at(24), h72: at(72) }, ctx });
  }
  console.error(`${sym} : ${OUT.filter(o => o.paire === sym).length} signaux rejoués`);
}
fs.writeFileSync('/tmp/amvip.json', JSON.stringify(OUT));
