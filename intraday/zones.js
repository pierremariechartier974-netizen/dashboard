/* Zones SDO intraday (M5, M15, M30, H1), calculées de façon causale : même logique que le backtest (verif « étude intraday Olinvest »).
   zonesTF(bars, minutes, k) -> [{ type, tf, lo, hi, ne, touch, casse, maxAge, flip }]
   ne = heure où la zone existe (clôture de la bougie de cassure de structure), touch = 1er contact, casse = clôture au-delà (→ zone « flip » opposée). */
function atrS(B, n) { const o = []; let a = null; for (let i = 0; i < B.length; i++) { const tr = i ? Math.max(B[i].h - B[i].l, Math.abs(B[i].h - B[i - 1].c), Math.abs(B[i].l - B[i - 1].c)) : B[i].h - B[i].l; a = a === null ? tr : (a * (n - 1) + tr) / n; o.push(a); } return o; }
function zonesTF(B, min, k) {
  const n = B.length, atr = atrS(B, 14), Z = [], dur = min * 6e4; let sh = -1, sl = -1, shU = true, slU = true;
  const isSH = i => { for (let x = i - k; x <= i + k; x++) { if (x === i || x < 0 || x >= n) continue; if (x < i ? B[x].h >= B[i].h : B[x].h > B[i].h) return false; } return true; };
  const isSL = i => { for (let x = i - k; x <= i + k; x++) { if (x === i || x < 0 || x >= n) continue; if (x < i ? B[x].l <= B[i].l : B[x].l < B[i].l) return false; } return true; };
  const mk = (ob, bos, type) => { const c = B[ob], a = atr[ob] || (c.h - c.l); let lo = c.l, hi = c.h; if (hi - lo > 1.2 * a) { if (type === 'demand') hi = Math.max(c.o, c.c); else lo = Math.min(c.o, c.c); } return { type, tf: 'M' + min, lo, hi, ne: B[bos].t + dur, bos }; };
  for (let i = 0; i < n; i++) { const p = i - k; if (p >= k) { if (isSH(p)) { sh = p; shU = false; } if (isSL(p)) { sl = p; slU = false; } }
    if (!shU && sh >= 0 && B[i].c > B[sh].h) { shU = true; let m = sh; for (let x = sh; x <= i; x++) if (B[x].l < B[m].l) m = x; let ob = -1; for (let x = m; x >= Math.max(0, m - 6); x--) if (B[x].c < B[x].o) { ob = x; break; } if (ob < 0) ob = m; Z.push(mk(ob, i, 'demand')); }
    if (!slU && sl >= 0 && B[i].c < B[sl].l) { slU = true; let m = sl; for (let y = sl; y <= i; y++) if (B[y].h > B[m].h) m = y; let ob = -1; for (let y = m; y >= Math.max(0, m - 6); y--) if (B[y].c > B[y].o) { ob = y; break; } if (ob < 0) ob = m; Z.push(mk(ob, i, 'supply')); } }
  const vie = z => { z.touch = Infinity; z.casse = Infinity; for (let i = z.bos + 1; i < n; i++) { const b = B[i];
    if (z.type === 'demand') { if (b.c < z.lo) { z.casse = B[i].t + dur; break; } if (b.l <= z.hi && z.touch === Infinity) z.touch = B[i].t; }
    else { if (b.c > z.hi) { z.casse = B[i].t + dur; break; } if (b.h >= z.lo && z.touch === Infinity) z.touch = B[i].t; } } };
  Z.forEach(vie); const F = [];
  for (const z of Z) if (z.casse < Infinity) { const bos = B.findIndex(b => b.t + dur >= z.casse); if (bos < 0) continue; const f = { type: z.type === 'demand' ? 'supply' : 'demand', tf: z.tf, lo: z.lo, hi: z.hi, ne: z.casse, flip: true, bos }; vie(f); F.push(f); }
  const age = min <= 5 ? 2 : min <= 15 ? 3 : min <= 30 ? 5 : 10;
  return Z.concat(F).map(z => ({ ...z, maxAge: z.ne + age * 864e5 }));
}
const actives = (Z, t, type) => Z.filter(z => z.type === type && z.ne <= t && t < z.casse && t < z.maxAge);
module.exports = { zonesTF, actives, atrS };
