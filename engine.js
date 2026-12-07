/* Moteur de setups SDO partagé par le scan en direct (scan.js) et le backtest (backtest.js).
   findSetups(m5, sd, ctx) -> { cands, why }
     m5  : bougies M5 {t,o,h,l,c} jusqu'à l'instant étudié (la dernière est la bougie qui vient de clôturer)
     sd  : résultat de SDO.analyze sur les bougies H1 connues à cet instant
     ctx : { bias4, bias1, mb (biais macro), walls (murs gamma), minRR }
   simulate(future, plan) -> issue du trade avec le découpage 25 % à 1R / 55 % à 2R / 20 % à TP3. */
var ENGINE = (function () {
  function lastBOS(B, k) {
    var sh = -1, sl = -1, dir = 0, shU = true, slU = true, n = B.length, i, x;
    for (i = 0; i < n; i++) {
      var p = i - k;
      if (p >= k) {
        var isH = true, isL = true;
        for (x = p - k; x <= p + k; x++) { if (x === p) continue; if (B[x].h > B[p].h) isH = false; if (B[x].l < B[p].l) isL = false; }
        if (isH) { sh = p; shU = false; } if (isL) { sl = p; slU = false; }
      }
      if (!shU && B[i].c > B[sh].h) { shU = true; dir = 1; }
      if (!slU && B[i].c < B[sl].l) { slU = true; dir = -1; }
    }
    return dir;
  }
  function rsiSeries(c, n) { var out = [], g = 0, l = 0, i; for (i = 0; i < c.length; i++) { if (i === 0) { out.push(50); continue; } var d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0); if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; } out.push(i < n ? 50 : l === 0 ? 100 : 100 - 100 / (1 + g / l)); } return out; }
  function emaLast(c, n) { var k = 2 / (n + 1), e = c[0]; for (var i = 1; i < c.length; i++) e = c[i] * k + e * (1 - k); return e; }
  /* indicateurs des grandes unités de temps, calculés une fois par bougie H1 */
  function htf(h1, h4) { var c1 = h1.map(function (b) { return b.c; }), c4 = h4.map(function (b) { return b.c; }), r = rsiSeries(c1.slice(-200), 14);
    var e4now = emaLast(c4, 50), e4prev = emaLast(c4.slice(0, -3), 50);
    return { rsi: r[r.length - 1], ema20: emaLast(c1, 20), ema50: emaLast(c1, 50), ema200: emaLast(c1, 200), pente_h4: e4now - e4prev }; }
  var DEFAULT_RULES = [{ v: 'fvg_m5', val: 1 }, { v: 'sweep_jour', val: 0 }];
  function passes(f, rules) { for (var i = 0; i < (rules || DEFAULT_RULES).length; i++) { var r = (rules || DEFAULT_RULES)[i]; if ((+f[r.v] || 0) !== r.val) return r; } return null; }
  var FEATVER = 4;
  var FEATS = ['achat', 'zone_h4', 'zone_fraiche', 'zone_fvg', 'zone_h1_h4', 'zone_qualite', 'sweep', 'sweep_asie', 'sweep_jour', 'sweep_semaine', 'sweep_eq',
    'fvg_m5', 'htf_aligne', 'htf_contre', 'biais_macro_aligne', 'gamma_confluence', 'kz_londres', 'kz_us', 'session_asie', 'stop_atr', 'vol_jour_pct', 'penetration', 'nb_confirmations',
    'rsi_m5_extreme', 'rsi_divergence', 'rsi_h1_pullback', 'ema50_h1_aligne', 'ema200_h1_aligne', 'ema20_50_aligne', 'ema50_h4_pente', 'ema_dans_zone', 'zone_asie', 'confluence_asie', 'zone_flip', 'zone_fib', 'zone_ote'];

  function findSetups(m5, sd, ctx) {
    var why = [], cands = [], n = m5.length, W = 24, aH1 = sd.atr, aD = sd.atrD, P = m5[n - 1].c, minRR = ctx.minRR || 2;
    var walls = ctx.walls || [], mb = ctx.mb || 0, hbias = ctx.bias4 || ctx.bias1 || 0;
    var hr = ctx.hourReunion;
    /* après la session asiatique (Londres, New York), le haut et le bas asiatiques deviennent des zones de réaction */
    var asie = {}, zones = sd.zones.slice();
    sd.liq.forEach(function (q) { if (q.name === 'AH' || q.name === 'AL') asie[q.name] = q.p; });
    if (hr >= 11 || hr < 1) {
      if (asie.AH) zones.push({ type: 'supply', tf: 'Asie', lo: asie.AH - 0.15 * aH1, hi: asie.AH + 0.1 * aH1, fresh: true, fvg: false, q: 2, asie: true, nom: 'haut asiatique' });
      if (asie.AL) zones.push({ type: 'demand', tf: 'Asie', lo: asie.AL - 0.1 * aH1, hi: asie.AL + 0.15 * aH1, fresh: true, fvg: false, q: 2, asie: true, nom: 'bas asiatique' });
    }
    for (var dir = 1; dir >= -1; dir -= 2) {
      var ex = n - W, i, x;
      for (i = n - W; i < n; i++) if (dir > 0 ? m5[i].l < m5[ex].l : m5[i].h > m5[ex].h) ex = i;
      var exP = dir > 0 ? m5[ex].l : m5[ex].h;
      var zone = null;
      for (i = 0; i < zones.length; i++) { var z = zones[i]; if (z.type === (dir > 0 ? 'demand' : 'supply') && (dir > 0 ? exP <= z.hi + 0.1 * aH1 && exP >= z.lo - 0.5 * aH1 : exP >= z.lo - 0.1 * aH1 && exP <= z.hi + 0.5 * aH1)) { zone = z; break; } }
      if (!zone) { why.push(dir > 0 ? 'aucune demand touchée' : 'aucune supply touchée'); continue; }
      var sw = -1;
      for (i = ex - 2; i >= Math.max(2, ex - 30); i--) { var ok = true; for (x = i - 2; x <= i + 2; x++) if (x !== i && (dir > 0 ? m5[x].h > m5[i].h : m5[x].l < m5[i].l)) ok = false; if (ok) { sw = i; break; } }
      if (sw < 0) { why.push('pas de swing M5 de référence'); continue; }
      var lvl = dir > 0 ? m5[sw].h : m5[sw].l, ch = -1;
      for (i = ex + 1; i < n; i++) if (dir > 0 ? m5[i].c > lvl : m5[i].c < lvl) { ch = i; break; }
      if (ch < 0) { why.push((dir > 0 ? 'demand ' : 'supply ') + zone.tf + ' touchée, CHoCH M5 pas encore validé'); continue; }
      if (ch < n - 6) { why.push('CHoCH M5 trop ancien (plus de 30 min)'); continue; }
      if (dir > 0 ? P < lvl - 0.2 * aH1 : P > lvl + 0.2 * aH1) { why.push('CHoCH effacé'); continue; }
      /* Fibonacci : la zone doit se trouver dans le retracement 50–88,6 % (OTE 61,8–78,6 %) d'une jambe H1 ou H4 dans le sens du trade */
      var fibHit = null, oteHit = false;
      (sd.fib || []).forEach(function (L) {
        if (L.sens !== dir) return; var R = L.hi - L.lo, lv = function (r) { return dir > 0 ? L.hi - r * R : L.lo + r * R; };
        var a = Math.min(lv(0.5), lv(0.886)), b = Math.max(lv(0.5), lv(0.886)), oa = Math.min(lv(0.618), lv(0.786)), ob = Math.max(lv(0.618), lv(0.786));
        if (zone.lo <= b && zone.hi >= a) { var o = zone.lo <= ob && zone.hi >= oa; if (!fibHit || (o && !oteHit) || L.tf === 'H4') { fibHit = L; oteHit = oteHit || o; } }
      });
      if (zone.flip && !fibHit) { why.push('zone flip ' + zone.tf + ' touchée mais hors retracement Fibonacci'); continue; }
      var conf = [zone.asie ? 'Réaction au ' + zone.nom + ' (' + (dir > 0 ? asie.AL : asie.AH) + ')' : (zone.flip ? 'Prix dans zone flip ' + zone.tf + ' (ancienne ' + zone.origine + ' cassée, devenue ' + (dir > 0 ? 'support' : 'résistance') + ')' : 'Prix dans ' + (dir > 0 ? 'demand ' : 'supply ') + zone.tf + (zone.fresh ? ' fraîche' : '')) + ' (' + zone.lo + ' – ' + zone.hi + ')', 'CHoCH M5 ' + (dir > 0 ? 'au-dessus de ' : 'sous ') + lvl], extra = [];
      var liq = null;
      for (i = 0; i < sd.liq.length; i++) { var q = sd.liq[i]; if (q.side === (dir > 0 ? 'bas' : 'haut') && (dir > 0 ? exP < q.p && P > q.p : exP > q.p && P < q.p)) { liq = q; break; } }
      if (liq) extra.push('Sweep de liquidité ' + liq.name);
      if (fibHit) extra.push((oteHit ? 'Zone dans l\'OTE Fibonacci (61,8–78,6 %)' : 'Zone dans le retracement Fibonacci 50–88,6 %') + ' de la jambe ' + fibHit.tf + ' ' + (dir > 0 ? 'haussière' : 'baissière'));
      var fvg = false, fvgZ = null;
      for (var j = ex + 1; j < ch && j + 1 < n; j++) if (dir > 0 ? m5[j + 1].l > m5[j - 1].h : m5[j + 1].h < m5[j - 1].l) { fvg = true; fvgZ = dir > 0 ? { lo: m5[j - 1].h, hi: m5[j + 1].l } : { lo: m5[j + 1].h, hi: m5[j - 1].l }; break; }
      if (fvg) extra.push('FVG M5 dans l\'impulsion');
      if (hbias === dir) extra.push('Structure ' + (ctx.bias4 ? 'H4' : 'H1') + ' dans le sens du trade');
      if (mb * dir >= 0.35) extra.push('Biais macro aligné');
      var gw = null;
      for (i = 0; i < walls.length; i++) { var w = walls[i]; if ((dir > 0 ? w.name[0] === 'S' : w.name[0] === 'R') && w.prix >= zone.lo - 0.15 * aD && w.prix <= zone.hi + 0.15 * aD) { gw = w; break; } }
      if (gw) extra.push('Confluence gamma ' + gw.name);
      if (zone.tf === 'H4' || zone.multi) extra.push('Zone H4');
      var against = hbias === -dir && mb * dir <= -0.35;
      /* indicateurs : RSI M5 (extrême, divergence) et moyennes mobiles H1/H4 */
      var rs = rsiSeries(m5.map(function (b) { return b.c; }), 14), rExt = false, rDiv = false, I = ctx.ind;
      for (i = n - W; i < n; i++) if (dir > 0 ? rs[i] < 30 : rs[i] > 70) rExt = true;
      var pv = -1; for (i = Math.max(15, ex - 36); i <= ex - 6; i++) if (pv < 0 || (dir > 0 ? m5[i].l < m5[pv].l : m5[i].h > m5[pv].h)) pv = i;
      if (pv >= 15) rDiv = dir > 0 ? (m5[ex].l < m5[pv].l && rs[ex] > rs[pv] + 2) : (m5[ex].h > m5[pv].h && rs[ex] < rs[pv] - 2);
      var ind = [];
      if (rExt) ind.push('RSI M5 ' + (dir > 0 ? 'en survente (< 30)' : 'en surachat (> 70)') + ' au sweep');
      if (rDiv) ind.push('Divergence RSI M5 ' + (dir > 0 ? 'haussière' : 'baissière'));
      var zm = (zone.lo + zone.hi) / 2, iH = I ? { pull: dir > 0 ? I.rsi < 45 : I.rsi > 55, e50: dir > 0 ? P > I.ema50 : P < I.ema50, e200: dir > 0 ? P > I.ema200 : P < I.ema200, x: dir > 0 ? I.ema20 > I.ema50 : I.ema20 < I.ema50, slope: I.pente_h4 * dir > 0, inz: Math.abs(I.ema50 - zm) <= 0.5 * aH1 + (zone.hi - zone.lo) / 2 } : {};
      if (I) { ind.push('RSI H1 ' + Math.round(I.rsi) + (iH.pull ? ' (repli favorable)' : '')); if (iH.e50) ind.push('Prix ' + (dir > 0 ? 'au-dessus de' : 'sous') + ' l\'EMA50 H1'); if (iH.e200) ind.push('Prix ' + (dir > 0 ? 'au-dessus de' : 'sous') + ' l\'EMA200 H1'); if (iH.slope) ind.push('EMA50 H4 orientée dans le sens du trade'); if (iH.inz) ind.push('EMA50 H1 dans la zone'); }
      /* plan */
      var e = P, buf = 0.1 * aH1, sl = dir > 0 ? exP - buf : exP + buf, risk = Math.abs(e - sl);
      if (risk < 0.15 * aH1) { risk = 0.15 * aH1; sl = e - dir * risk; }
      if (risk > 1.5 * aH1) { why.push('stop trop large (entrée tardive)'); continue; }
      var obst = sd.zones.filter(function (z) { return z.type === (dir > 0 ? 'supply' : 'demand'); }).map(function (z) { return { p: dir > 0 ? z.lo : z.hi, n: (dir > 0 ? 'supply ' : 'demand ') + z.tf }; })
        .concat(walls.filter(function (w) { return w.name[0] === (dir > 0 ? 'R' : 'S'); }).map(function (w) { return { p: w.prix, n: 'mur gamma ' + w.name }; }))
        .filter(function (o) { return dir > 0 ? o.p > e : o.p < e; }).sort(function (a, b) { return dir * (a.p - b.p); });
      var tp1 = e + dir * risk, tp2 = e + dir * minRR * risk;
      if (obst[0] && (dir > 0 ? obst[0].p < tp2 : obst[0].p > tp2)) { why.push('obstacle (' + obst[0].n + ') avant TP2'); continue; }
      var tg = sd.liq.filter(function (q) { return q.side === (dir > 0 ? 'haut' : 'bas') && (dir > 0 ? q.p > tp2 : q.p < tp2) && (!obst[0] || (dir > 0 ? q.p < obst[0].p : q.p > obst[0].p)); }).sort(function (a, b) { return dir * (a.p - b.p); });
      var tp3 = tg.length ? { p: tg[tg.length - 1].p, n: tg[tg.length - 1].name } : obst[0] ? { p: obst[0].p - dir * 0.05 * risk, n: 'avant ' + obst[0].n } : { p: e + dir * 3 * risk, n: '3R' };
      if (Math.abs(tp3.p - e) < minRR * risk * 1.2) tp3 = { p: e + dir * 3 * risk, n: '3R' };
      var lt = liq ? liq.name : '';
      var f = {
        achat: dir > 0 ? 1 : 0, zone_h4: zone.tf === 'H4' ? 1 : 0, zone_fraiche: zone.fresh ? 1 : 0, zone_fvg: zone.fvg ? 1 : 0, zone_h1_h4: zone.multi ? 1 : 0, zone_qualite: zone.q || 0,
        sweep: liq ? 1 : 0, sweep_asie: /^A[HL]$/.test(lt) ? 1 : 0, sweep_jour: /^PD[HL]$/.test(lt) ? 1 : 0, sweep_semaine: /^PW[HL]$/.test(lt) ? 1 : 0, sweep_eq: /^EQ[HL]$/.test(lt) ? 1 : 0,
        fvg_m5: fvg ? 1 : 0, htf_aligne: hbias === dir ? 1 : 0, htf_contre: hbias === -dir ? 1 : 0, biais_macro_aligne: mb * dir >= 0.35 ? 1 : 0, gamma_confluence: gw ? 1 : 0,
        kz_londres: hr >= 11 && hr < 14 ? 1 : 0, kz_us: hr >= 16 && hr < 19 ? 1 : 0, stop_atr: risk / aH1, vol_jour_pct: aD / P * 100,
        penetration: dir > 0 ? (zone.hi - exP) / Math.max(1e-9, zone.hi - zone.lo) : (exP - zone.lo) / Math.max(1e-9, zone.hi - zone.lo), nb_confirmations: extra.length,
        session_asie: hr >= 4 && hr < 11 ? 1 : 0, rsi_m5_extreme: rExt ? 1 : 0, rsi_divergence: rDiv ? 1 : 0, rsi_h1_pullback: iH.pull ? 1 : 0, ema50_h1_aligne: iH.e50 ? 1 : 0,
        ema200_h1_aligne: iH.e200 ? 1 : 0, ema20_50_aligne: iH.x ? 1 : 0, ema50_h4_pente: iH.slope ? 1 : 0, ema_dans_zone: iH.inz ? 1 : 0,
        zone_asie: zone.asie ? 1 : 0, confluence_asie: !zone.asie && [asie.AH, asie.AL].some(function (p) { return p && p >= zone.lo - 0.25 * aH1 && p <= zone.hi + 0.25 * aH1; }) ? 1 : 0,
        zone_flip: zone.flip ? 1 : 0, zone_fib: fibHit ? 1 : 0, zone_ote: oteHit ? 1 : 0
      };
      if (f.confluence_asie) extra.push('Zone alignée sur le haut ou le bas asiatique'), f.nb_confirmations = extra.length;
      var bad = passes(f, ctx.rules);
      cands.push({ dir: dir, zone: zone, fvgZone: fvgZ, e: e, sl: sl, tp1: tp1, tp2: tp2, tp3: tp3, risk: risk, conf: conf.concat(extra), ind: ind, score: 2 + extra.length, rr3: Math.abs(tp3.p - e) / risk,
        base: extra.length >= 2 && !against, strict: extra.length >= 2 && !against && !bad, echec: bad, against: against, f: f });
    }
    return { cands: cands, why: why, price: P };
  }

  function simulate(B, s, maxBars) {
    var dir = s.dir, st = 0, sl = s.sl, ev = null, i, b;
    for (i = 0; i < Math.min(B.length, maxBars || 288); i++) {
      b = B[i];
      if (dir > 0 ? b.l <= sl : b.h >= sl) { ev = st === 0 ? 'stop' : 'break-even'; break; }
      if (st < 1 && (dir > 0 ? b.h >= s.tp1 : b.l <= s.tp1)) { st = 1; sl = s.e; }
      if (st < 2 && (dir > 0 ? b.h >= s.tp2 : b.l <= s.tp2)) st = 2;
      if (st < 3 && (dir > 0 ? b.h >= s.tp3.p : b.l <= s.tp3.p)) { st = 3; ev = 'TP3'; break; }
    }
    var R = { 0: -1, 1: 0.25, 2: 1.35, 3: 1.35 + 0.2 * s.rr3 };
    if (!ev) { var last = B[Math.min(B.length, maxBars || 288) - 1]; if (!last) return null; var open = dir * (last.c - s.e) / s.risk; R = { 0: open, 1: 0.25 + 0.75 * Math.max(0, open), 2: 1.35 + 0.2 * Math.max(0, open), 3: 0 }; ev = 'expiré'; }
    return { etapes: st, issue: ev, r: ev === 'stop' ? -1 : R[st], gagnant: st >= 2 ? 1 : 0, barres: i };
  }

  function featureVector(f) { return FEATS.map(function (k) { return +f[k] || 0; }); }
  function predict(model, f) { if (!model || !model.poids) return null; var vars = model.variables || FEATS, z = model.biais; for (var i = 0; i < vars.length; i++) z += model.poids[i] * (((+f[vars[i]] || 0) - model.moyenne[i]) / (model.ecart[i] || 1)); return isFinite(z) ? 1 / (1 + Math.exp(-z)) : null; }

  return { htf: htf, passes: passes, DEFAULT_RULES: DEFAULT_RULES, FEATVER: FEATVER, rsiSeries: rsiSeries, lastBOS: lastBOS, findSetups: findSetups, simulate: simulate, FEATS: FEATS, featureVector: featureVector, predict: predict };
})();
if (typeof module !== 'undefined') module.exports = ENGINE;
