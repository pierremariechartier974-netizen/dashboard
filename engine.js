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
  var FEATVER = 10;
  var FEATS = ['achat', 'zone_h4', 'zone_fraiche', 'zone_fvg', 'zone_h1_h4', 'zone_qualite', 'sweep', 'sweep_asie', 'sweep_jour', 'sweep_semaine', 'sweep_eq',
    'fvg_m5', 'htf_aligne', 'htf_contre', 'biais_macro_aligne', 'gamma_confluence', 'kz_londres', 'kz_us', 'session_asie', 'stop_atr', 'vol_jour_pct', 'penetration', 'nb_confirmations',
    'rsi_m5_extreme', 'rsi_divergence', 'rsi_h1_pullback', 'ema50_h1_aligne', 'ema200_h1_aligne', 'ema20_50_aligne', 'ema50_h4_pente', 'ema_dans_zone', 'zone_asie', 'confluence_asie', 'zone_flip', 'zone_fib', 'zone_ote', 'inter_aligne', 'inter_contre', 'smt_dxy', 'liq_proche', 'fvg_m15', 'fvg_m30', 'fvg_htf_ote', 'vpin_eleve', 'flux_aligne', 'flux_contre', 'obst_majeur_2r', 'obst_mineur_2r', 'obst_m15_2r'];


  /* ---------- intermarché : DXY, taux 10 ans US, S&P 500, Nasdaq ----------
     Corrélations attendues (signe) ; le poids réel dépend de la corrélation mesurée sur les 3 derniers jours en M5. */
  var DRIVERS = {
    XAUUSD: [['DXY', -1], ['US10Y', -1], ['SPX', 0]],
    EURUSD: [['DXY', -1], ['US10Y', -1], ['SPX', 0]],
    GER40: [['SPX', 1], ['NDX', 1], ['DXY', 0]],
    BTCUSD: [['NDX', 1], ['SPX', 1], ['DXY', -1]],
    USOIL: [['DXY', -1], ['SPX', 1], ['US10Y', 0]],
    AUDUSD: [['DXY', -1], ['SPX', 1], ['US10Y', 0]]
  };
  var NOMS = { DXY: 'DXY', US10Y: 'Taux 10 ans US', SPX: 'S&P 500', NDX: 'Nasdaq 100', VIX: 'VIX' };
  /* kill zones à l'heure locale des places (heure d'hiver / d'été gérée) : Londres 8 h – 11 h (Europe/London), New York 9 h 30 – 12 h 30 (America/New_York).
     En hiver : 12 h – 15 h et 18 h 30 – 21 h 30 à La Réunion ; en été : 11 h – 14 h et 17 h 30 – 20 h 30. */
  var KZDEF = [{ cle: 'londres', nom: 'Londres', tz: 'Europe/London', h: 8, fin: 11 }, { cle: 'us', nom: 'New York', tz: 'America/New_York', h: 9.5, fin: 12.5 }]; /* New York : ouverture 9 h 30 (règle du 15/12) */
  function heureLocale(t, tz) { var p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(t)), g = function (k) { return +p.find(function (x) { return x.type === k; }).value; }; return (g('hour') % 24) * 60 + g('minute'); }
  function killzones(t) { var o = { londres: false, us: false, avant: null };
    KZDEF.forEach(function (k) { var m = heureLocale(t, k.tz); if (m >= k.h * 60 && m < k.fin * 60) o[k.cle] = true; if (m >= k.h * 60 - 15 && m < k.h * 60) o.avant = { nom: k.nom, dans: k.h * 60 - m }; });
    var wd = new Date(t).getUTCDay(); if (wd === 0 || wd === 6) { o.londres = o.us = false; o.avant = null; } return o; }
  function idxAt(B, t) { var lo = 0, hi = B.length - 1, r = -1; while (lo <= hi) { var m = (lo + hi) >> 1; if (B[m].t <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
  function rets(B, a, b) { var o = {}; for (var i = Math.max(1, a); i <= b; i++) o[B[i].t] = Math.log(B[i].c / B[i - 1].c); return o; }
  function corr(A, Bm) { var xs = [], ys = []; for (var k in A) if (k in Bm) { xs.push(A[k]); ys.push(Bm[k]); } var n = xs.length; if (n < 60) return null; var mx = 0, my = 0, i; for (i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; } mx /= n; my /= n; var sxy = 0, sxx = 0, syy = 0; for (i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) * (xs[i] - mx); syy += (ys[i] - my) * (ys[i] - my); } return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null; }
  /* move normalisé : variation sur n bougies M5 divisée par l'écart type des variations de même durée */
  function zmove(B, j, n) { if (j - n < 0) return null; var ch = Math.log(B[j].c / B[j - n].c), v = [], i; for (i = Math.max(n, j - 600); i <= j; i += n) v.push(Math.log(B[i].c / B[i - n].c)); if (v.length < 8) return null; var m = v.reduce(function (a, b) { return a + b; }, 0) / v.length, s = Math.sqrt(v.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / v.length); return s ? { z: ch / s, pct: ch * 100 } : null; }
  function intermarket(sym, m5, dir, exIdx, corrData, longM5) {
    var D = DRIVERS[sym], out = { score: 0, lignes: [], aligne: 0, contre: 0, smt: 0, poids: 0 };
    if (!D || !corrData) return out;
    var L = longM5 || m5, n = m5.length, t = m5[n - 1].t, own = rets(L, L.length - 864, L.length - 1), sum = 0, w = 0;
    D.forEach(function (d) {
      var B = corrData[d[0]]; if (!B || !B.length) return;
      var j = idxAt(B, t); if (j < 40 || t - B[j].t > 45 * 6e4) return; /* marché du corrélé fermé ou données en retard */
      var rho = corr(own, rets(B, j - 864, j)), mv = zmove(B, j, 12); if (!mv) return;
      var sign = d[1] || (rho != null && Math.abs(rho) >= 0.3 ? (rho > 0 ? 1 : -1) : 0);
      var weight = sign && rho != null ? Math.max(0, sign * rho) : 0;
      var c = sign * dir * mv.z; /* > 0 : le corrélé pousse dans le sens du trade */
      if (weight >= 0.15) { sum += weight * Math.max(-2, Math.min(2, c)); w += weight; }
      var pts = d[0] === 'US10Y' ? (Math.abs(mv.z) < 0.5 ? 'stable' : mv.z > 0 ? 'en hausse' : 'en baisse') : (mv.pct > 0 ? '+' : '') + mv.pct.toFixed(2).replace('.', ',') + ' %';
      out.lignes.push(NOMS[d[0]] + ' ' + pts + ' sur 1 h' + (rho != null ? ', corrélation ' + rho.toFixed(2).replace('.', ',') : '') + (weight >= 0.15 ? (c > 0.5 ? ' : favorable' : c < -0.5 ? ' : défavorable' : ' : neutre') : ' : lien faible en ce moment'));
      /* SMT : l'actif fait un nouvel extrême au sweep mais le DXY (corrélé inverse) ne confirme pas */
      if (d[0] === 'DXY' && sign < 0 && exIdx != null && exIdx >= 30) {
        var te = m5[exIdx].t, je = idxAt(B, te), jp = idxAt(B, m5[exIdx - 24].t), pv = exIdx - 24, i;
        for (i = exIdx - 24; i <= exIdx - 4; i++) if (dir > 0 ? m5[i].l < m5[pv].l : m5[i].h > m5[pv].h) pv = i;
        var jv = idxAt(B, m5[pv].t);
        if (je > 2 && jv > 2 && jp >= 0 && (dir > 0 ? m5[exIdx].l < m5[pv].l : m5[exIdx].h > m5[pv].h)) {
          var hiE = -Infinity, loE = Infinity, hiV = -Infinity, loV = Infinity;
          for (i = je - 2; i <= je; i++) { hiE = Math.max(hiE, B[i].h); loE = Math.min(loE, B[i].l); }
          for (i = jv - 2; i <= jv; i++) { hiV = Math.max(hiV, B[i].h); loV = Math.min(loV, B[i].l); }
          if (dir > 0 ? hiE < hiV : loE > loV) { out.smt = 1; out.lignes.push('SMT : nouvel extrême sur l\'actif, le DXY ne confirme pas'); }
        }
      }
    });
    if (w > 0) { out.score = sum / w; out.poids = w; out.aligne = out.score >= 0.5 ? 1 : 0; out.contre = out.score <= -0.5 ? 1 : 0; }
    return out;
  }

  function fibCheck(zone, dir, sd) {
    var fibHit = null, oteHit = false;
    (sd.fib || []).forEach(function (L) {
      if (L.sens !== dir) return; var R = L.hi - L.lo, lv = function (r) { return dir > 0 ? L.hi - r * R : L.lo + r * R; };
      var a = Math.min(lv(0.5), lv(0.886)), b = Math.max(lv(0.5), lv(0.886)), oa = Math.min(lv(0.618), lv(0.786)), ob = Math.max(lv(0.618), lv(0.786));
      if (zone.lo <= b && zone.hi >= a) { var o = zone.lo <= ob && zone.hi >= oa; if (!fibHit || (o && !oteHit) || L.tf === 'H4') { fibHit = L; oteHit = oteHit || o; } }
    });
    return { hit: fibHit, ote: oteHit };
  }
  /* note en étoiles (1 à 5), calibrée sur le backtest : 4-5 étoiles = +0,33 R et +0,72 R en moyenne, 1-3 étoiles ≈ 0 R
     1 de base (zone + réaction), +1 qualité de zone (H4, H1+H4, ou fraîche avec FVG), +1 Fibonacci, +1 structure H4 ou EMA200 H1 alignées,
     +1 moteur externe (intermarché, biais macro, sweep de liquidité hors PDH/PDL, mur gamma) ; -1 si la structure HTF ou l'intermarché est contre */
  function etoiles(f) {
    var n = 1, r = [];
    if (f.zone_h4 || f.zone_h1_h4 || (f.zone_fraiche && f.zone_fvg)) { n++; r.push('zone de qualité'); }
    if (f.zone_fib) { n++; r.push('Fibonacci'); }
    if (f.htf_aligne || f.ema200_h1_aligne) { n++; r.push('tendance alignée'); } /* EMA200 H1 : meilleure que l'EMA50 en backtest (déc. 2026) */
    if (f.inter_aligne || f.biais_macro_aligne || (f.sweep && !f.sweep_jour) || f.gamma_confluence) { n++; r.push(f.inter_aligne ? 'intermarché' : f.biais_macro_aligne ? 'biais macro' : f.sweep ? 'sweep de liquidité' : 'gamma'); }
    if (f.inter_contre || f.htf_contre) { n--; r.push(f.inter_contre ? 'intermarché contre (−1)' : 'structure HTF contre (−1)'); }
    n = Math.max(1, Math.min(5, n));
    return { n: n, txt: '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n), raisons: r };
  }

  function liqProche(sd, m5, dir, sl, aH1) {
    var best = null, win = m5.slice(-60);
    (sd.liq || []).forEach(function (q) {
      var d = dir > 0 ? sl - q.p : q.p - sl; if (d < -0.3 * aH1 || d > 0.5 * aH1) return; /* entre 0,3 ATR avant et 0,5 ATR après le stop */
      var pris = win.some(function (b) { return dir > 0 ? b.l < q.p : b.h > q.p; }); if (pris) return;
      if (!best || Math.abs(d) < Math.abs(dir > 0 ? sl - best.p : best.p - sl)) best = q;
    });
    return best;
  }

  /* FVG M15 / M30 non comblées (à partir des bougies M5), et leur position dans l'OTE d'une jambe dans le sens du trade */
  function bucket(B, mins) {
    var out = [], ms = mins * 6e4, cur = null;
    B.forEach(function (b) { var k = Math.floor(b.t / ms) * ms; if (!cur || cur.t !== k) { cur = { t: k, o: b.o, h: b.h, l: b.l, c: b.c }; out.push(cur); } else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; } });
    return out;
  }
  function fvgsHTF(B, mins, dir) {
    var X = bucket(B, mins), out = [], i, j;
    for (i = Math.max(2, X.length - 80); i < X.length - 1; i++) {
      var lo = dir > 0 ? X[i - 2].h : X[i].h, hi = dir > 0 ? X[i].l : X[i - 2].l;
      if (hi <= lo) continue;
      var plein = false; for (j = i + 1; j < X.length; j++) if (dir > 0 ? X[j].l <= lo : X[j].h >= hi) { plein = true; break; }
      if (!plein) out.push({ lo: lo, hi: hi, tf: 'M' + mins });
    }
    return out;
  }
  function fvgZoneHTF(B, zone, dir, sd, a) {
    var r = { m15: 0, m30: 0, ote: 0 };
    [15, 30].forEach(function (mn) {
      fvgsHTF(B, mn, dir).forEach(function (g) {
        if (g.lo > zone.hi + 0.1 * a || g.hi < zone.lo - 0.1 * a) return;
        r['m' + mn] = 1;
        if (fibCheck(g, dir, sd).ote) r.ote = 1;
      });
    });
    return r;
  }

  /* risque réduit de moitié (0,5 %) sur les trades plus fragiles en backtest : contre la structure H4, contre l'EMA200 H1,
     ou avec une liquidité non prise collée au stop (4-5 étoiles : −0,53 R contre-tendance, −0,05 R liquidité collée, contre +0,15 à +0,21 R sinon) */
  function facteurRisque(f, liqCollee) {
    var r = [];
    if (f.htf_contre) r.push('contre la structure H4');
    if (f.ema200_h1_aligne === 0) r.push('contre l\'EMA200 H1');
    if (liqCollee || f.liq_proche) r.push('liquidité non prise près du stop');
    if (f.flux_contre) r.push('flux d\'ordres (VPIN) contre le trade');
    return { facteur: r.length ? 0.5 : 1, raisons: r };
  }

  /* VPIN (BTC) à partir du volume réel des acheteurs agressifs : seaux de volume égal (1/50 du volume moyen journalier),
     VPIN = moyenne de |achats − ventes| / volume sur les 50 derniers seaux ; percentile sur 3 jours ; déséquilibre récent (1 h) */
  function vpin(flux, t) {
    if (!flux || flux.length < 300) return null;
    var lo = 0, hi = flux.length - 1, j = -1; while (lo <= hi) { var m = (lo + hi) >> 1; if (flux[m][0] <= t) { j = m; lo = m + 1; } else hi = m - 1; }
    if (j < 300) return null;
    var a = Math.max(0, j - 864), F = flux.slice(a, j + 1), tot = 0, i;
    for (i = 0; i < F.length; i++) tot += F[i][1];
    var jours = F.length / 288, V = tot / jours / 50; if (!(V > 0)) return null;
    var seaux = [], cv = 0, cb = 0;
    for (i = 0; i < F.length; i++) {
      var v = F[i][1], b = F[i][2];
      while (v > 0) { var part = Math.min(v, V - cv), k = part / F[i][1]; cv += part; cb += b * k; v -= part; if (cv >= V - 1e-9) { seaux.push(Math.abs(2 * cb - cv) / cv); cv = 0; cb = 0; } }
    }
    if (seaux.length < 60) return null;
    var serie = [], s = 0; for (i = 0; i < seaux.length; i++) { s += seaux[i]; if (i >= 50) s -= seaux[i - 50]; if (i >= 49) serie.push(s / 50); }
    var cur = serie[serie.length - 1], rang = serie.filter(function (x) { return x <= cur; }).length / serie.length;
    var nb = 0, nv = 0; for (i = Math.max(0, F.length - 12); i < F.length; i++) { nb += F[i][2]; nv += F[i][1]; }
    return { vpin: cur, pct: rang, desequilibre: nv ? (2 * nb - nv) / nv : 0 }; /* > 0 : acheteurs agressifs dominants */
  }

  /* obstacle majeur : zone H4, zone vue en H1 et H4, ou zone fraîche avec FVG ; sinon obstacle mineur (souvent traversé) */
  function obstacleMajeur(z) { return !!(z.tf === 'H4' || z.multi || (z.fresh && z.fvg)); }

  /* zones M15 : même détection que les zones H1, appliquée aux bougies M15 (SDO doit être chargé : navigateur ou Node) */
  function analyze15(b15, price) {
    var S = typeof SDO !== 'undefined' ? SDO : (typeof require !== 'undefined' ? require('./sdo.js') : null); if (!S) return [];
    return S.analyze(b15, price).zones.filter(function (z) { return z.tf === 'H1'; });
  }

  function findSetups(m5, sd, ctx) {
    var why = [], cands = [], n = m5.length, W = 24, aH1 = sd.atr, aD = sd.atrD, P = m5[n - 1].c, minRR = ctx.minRR || 2;
    var walls = ctx.walls || [], mb = ctx.mb || 0, hbias = ctx.bias4 || ctx.bias1 || 0;
    var hr = ctx.hourReunion, KZ = killzones(m5.length ? m5[m5.length - 1].t + 3e5 : Date.now());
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
      var FB = fibCheck(zone, dir, sd), fibHit = FB.hit, oteHit = FB.ote, FH = fvgZoneHTF(ctx.m5long || m5, zone, dir, sd, aH1), VP = ctx.flux ? vpin(ctx.flux, m5[m5.length - 1].t) : null;
      if (zone.flip && !fibHit) { why.push('zone flip ' + zone.tf + ' touchée mais hors retracement Fibonacci'); continue; }
      var conf = [zone.asie ? 'Réaction au ' + zone.nom + ' (' + (dir > 0 ? asie.AL : asie.AH) + ')' : (zone.flip ? 'Prix dans zone flip ' + zone.tf + ' (ancienne ' + zone.origine + ' cassée, devenue ' + (dir > 0 ? 'support' : 'résistance') + ')' : 'Prix dans ' + (dir > 0 ? 'demand ' : 'supply ') + zone.tf + (zone.fresh ? ' fraîche' : '')) + ' (' + zone.lo + ' – ' + zone.hi + ')', 'CHoCH M5 ' + (dir > 0 ? 'au-dessus de ' : 'sous ') + lvl], extra = [];
      var liq = null;
      for (i = 0; i < sd.liq.length; i++) { var q = sd.liq[i]; if (q.side === (dir > 0 ? 'bas' : 'haut') && (dir > 0 ? exP < q.p && P > q.p : exP > q.p && P < q.p)) { liq = q; break; } }
      if (liq) extra.push('Sweep de liquidité ' + liq.name);
      var IM = intermarket(ctx.sym, m5, dir, ex, ctx.corr, ctx.m5long);
      if (IM.aligne) extra.push('Intermarché aligné (DXY, taux, indices)');
      if (IM.smt) extra.push('Divergence SMT avec le DXY');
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
      IM.lignes.forEach(function (l) { ind.push(l); });
      /* plan */
      var e = P, buf = 0.1 * aH1, sl = dir > 0 ? exP - buf : exP + buf, risk = Math.abs(e - sl);
      if (risk < 0.15 * aH1) { risk = 0.15 * aH1; sl = e - dir * risk; }
      /* liquidité non prise juste au-delà du stop (bas/haut asiatique, PDH/PDL, PWH/PWL, equal lows/highs) : risque de mèche qui sort le stop */
      var pool = liqProche(sd, m5, dir, sl, aH1);
      if (risk > 1.5 * aH1) { why.push('stop trop large (entrée tardive)'); continue; }
      var obst = sd.zones.filter(function (z) { return z.type === (dir > 0 ? 'supply' : 'demand'); }).map(function (z) { return { p: dir > 0 ? z.lo : z.hi, n: (dir > 0 ? 'supply ' : 'demand ') + z.tf, majeur: obstacleMajeur(z) }; })
        .concat(walls.filter(function (w) { return w.name[0] === (dir > 0 ? 'R' : 'S'); }).map(function (w) { return { p: w.prix, n: 'mur gamma ' + w.name }; }))
        .filter(function (o) { return dir > 0 ? o.p > e : o.p < e; }).sort(function (a, b) { return dir * (a.p - b.p); });
      var tp1 = e + dir * risk, tp2 = e + dir * minRR * risk;
      /* cibles au-delà de 2R : zones opposées, murs gamma et liquidité opposée (PDH/PDL, PWH/PWL, haut/bas asiatique, equal highs/lows) */
      var cibles = obst.concat(sd.liq.filter(function (q) { return q.side === (dir > 0 ? 'haut' : 'bas'); }).map(function (q) { return { p: q.p, n: q.name }; }))
        .filter(function (o) { return dir > 0 ? o.p >= tp2 : o.p <= tp2; }).sort(function (a, b) { return dir * (a.p - b.p); })
        .filter(function (o, i, arr) { return i === 0 || Math.abs(o.p - arr[i - 1].p) > 0.25 * risk; }).slice(0, 6)
        .map(function (o) { return { p: o.p, n: o.n, rr: +(Math.abs(o.p - e) / risk).toFixed(1) }; });
      /* obstacle avant 2R : un obstacle MAJEUR (zone H4, vue en H1 et H4, ou fraîche avec FVG) bloque ; un obstacle mineur (zone H1 déjà retestée, sans FVG) est noté mais n'empêche pas le trade */
      var avant = obst.filter(function (o) { return o.p != null && o.majeur != null && (dir > 0 ? o.p < tp2 : o.p > tp2); });
      var obstMaj = avant.some(function (o) { return o.majeur; }), obstMin = !obstMaj && avant.length > 0;
      /* zones M15 opposées avant 2R (testées comme obstacles potentiels) : zones « H1 » de l'analyse SDO appliquée aux bougies M15 */
      var obst15 = 0;
      if (ctx.m5long && ctx.m5long.length > 300) { try {
        var b15 = bucket(ctx.m5long.slice(-1600), 15), z15 = analyze15(b15, e);
        obst15 = z15.some(function (z) { return z.type === (dir > 0 ? 'supply' : 'demand') && (dir > 0 ? z.lo > e && z.lo < tp2 : z.hi < e && z.hi > tp2); }) ? 1 : 0;
      } catch (err) { } }
      if (obstMaj && !ctx.garderObstacles) { why.push('obstacle majeur avant 2R'); continue; }
      var tg = sd.liq.filter(function (q) { return q.side === (dir > 0 ? 'haut' : 'bas') && (dir > 0 ? q.p > tp2 : q.p < tp2) && (!obst[0] || (dir > 0 ? q.p < obst[0].p : q.p > obst[0].p)); }).sort(function (a, b) { return dir * (a.p - b.p); });
      var tp3 = tg.length ? { p: tg[tg.length - 1].p, n: tg[tg.length - 1].name } : obst[0] ? { p: obst[0].p - dir * 0.05 * risk, n: 'avant ' + obst[0].n } : { p: e + dir * 3 * risk, n: '3R' };
      if (Math.abs(tp3.p - e) < minRR * risk * 1.2) tp3 = { p: e + dir * 3 * risk, n: '3R' };
      var lt = liq ? liq.name : '';
      var f = {
        achat: dir > 0 ? 1 : 0, zone_h4: zone.tf === 'H4' ? 1 : 0, zone_fraiche: zone.fresh ? 1 : 0, zone_fvg: zone.fvg ? 1 : 0, zone_h1_h4: zone.multi ? 1 : 0, zone_qualite: zone.q || 0,
        sweep: liq ? 1 : 0, sweep_asie: /^A[HL]$/.test(lt) ? 1 : 0, sweep_jour: /^PD[HL]$/.test(lt) ? 1 : 0, sweep_semaine: /^PW[HL]$/.test(lt) ? 1 : 0, sweep_eq: /^EQ[HL]$/.test(lt) ? 1 : 0,
        fvg_m5: fvg ? 1 : 0, htf_aligne: hbias === dir ? 1 : 0, htf_contre: hbias === -dir ? 1 : 0, biais_macro_aligne: mb * dir >= 0.35 ? 1 : 0, gamma_confluence: gw ? 1 : 0,
        kz_londres: KZ.londres ? 1 : 0, kz_us: KZ.us ? 1 : 0, stop_atr: risk / aH1, vol_jour_pct: aD / P * 100,
        penetration: dir > 0 ? (zone.hi - exP) / Math.max(1e-9, zone.hi - zone.lo) : (exP - zone.lo) / Math.max(1e-9, zone.hi - zone.lo), nb_confirmations: extra.length,
        session_asie: hr >= 4 && hr < 11 ? 1 : 0, rsi_m5_extreme: rExt ? 1 : 0, rsi_divergence: rDiv ? 1 : 0, rsi_h1_pullback: iH.pull ? 1 : 0, ema50_h1_aligne: iH.e50 ? 1 : 0,
        ema200_h1_aligne: iH.e200 ? 1 : 0, ema20_50_aligne: iH.x ? 1 : 0, ema50_h4_pente: iH.slope ? 1 : 0, ema_dans_zone: iH.inz ? 1 : 0,
        zone_asie: zone.asie ? 1 : 0, confluence_asie: !zone.asie && [asie.AH, asie.AL].some(function (p) { return p && p >= zone.lo - 0.25 * aH1 && p <= zone.hi + 0.25 * aH1; }) ? 1 : 0,
        zone_flip: zone.flip ? 1 : 0, zone_fib: fibHit ? 1 : 0, zone_ote: oteHit ? 1 : 0, fvg_m15: FH.m15, fvg_m30: FH.m30, fvg_htf_ote: FH.ote, vpin_eleve: VP && VP.pct >= 0.8 ? 1 : 0, flux_aligne: VP && VP.desequilibre * dir >= 0.08 ? 1 : 0, flux_contre: VP && VP.desequilibre * dir <= -0.08 ? 1 : 0,
        inter_aligne: IM.aligne, inter_contre: IM.contre, smt_dxy: IM.smt, liq_proche: pool ? 1 : 0, obst_majeur_2r: obstMaj ? 1 : 0, obst_mineur_2r: obstMin ? 1 : 0, obst_m15_2r: obst15
      };
      if (f.confluence_asie) extra.push('Zone alignée sur le haut ou le bas asiatique'), f.nb_confirmations = extra.length;
      var bad = passes(f, ctx.rules);
      cands.push({ cibles: cibles, pool: pool, aH1: aH1, dir: dir, zone: zone, fvgZone: fvgZ, e: e, sl: sl, tp1: tp1, tp2: tp2, tp3: tp3, risk: risk, conf: conf.concat(extra), ind: ind, score: 2 + extra.length, rr3: Math.abs(tp3.p - e) / risk,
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

  /* variantes de gestion quand une liquidité non prise est collée au stop :
     'stop_au_dela' = stop sous la liquidité (taille réduite, 1 % de risque) ; 'attendre_sweep' = pas d'entrée tant que la liquidité
     n'est pas balayée puis récupérée (entrée à la clôture de récupération, stop sous la mèche) ; trade manqué si TP1 touché avant */
  function variantesLiquidite(B, s, maxBars) {
    if (!s.pool) return null;
    var dir = s.dir, a = s.aH1, lvl = s.pool.p, out = {};
    var mk = function (e, sl, tp3p) { var risk = Math.abs(e - sl), t3 = (dir > 0 ? tp3p > e + 2 * risk : tp3p < e - 2 * risk) ? tp3p : e + dir * 3 * risk;
      return { dir: dir, e: e, sl: sl, risk: risk, tp1: e + dir * risk, tp2: e + dir * 2 * risk, tp3: { p: t3 }, rr3: Math.abs(t3 - e) / risk }; };
    [0.15, 0.3, 0.5].forEach(function (m) { var sA = mk(s.e, lvl - dir * m * a, s.tp3.p), oA = simulate(B, sA, maxBars); out['stop_au_dela_' + m] = oA ? { r: oA.r, gagnant: oA.gagnant } : null; });
    out.stop_au_dela = out['stop_au_dela_0.15'];
    var i, sw = -1, n = Math.min(B.length, 48), ext;
    for (i = 0; i < n; i++) {
      var b = B[i];
      if (sw < 0 && (dir > 0 ? b.h >= s.tp1 : b.l <= s.tp1)) { out.attendre_sweep = { r: 0, gagnant: 0, manque: 1 }; return out; }
      if (sw < 0 && (dir > 0 ? b.l < lvl : b.h > lvl)) { sw = i; ext = dir > 0 ? b.l : b.h; }
      if (sw >= 0) { ext = dir > 0 ? Math.min(ext, b.l) : Math.max(ext, b.h);
        if (i - sw > 6) break;
        if (dir > 0 ? b.c > lvl : b.c < lvl) { var sB = mk(b.c, ext - dir * 0.1 * a, s.tp3.p), oB = simulate(B.slice(i + 1), sB, maxBars); out.attendre_sweep = oB ? { r: oB.r, gagnant: oB.gagnant, manque: 0 } : null; return out; } }
    }
    out.attendre_sweep = { r: 0, gagnant: 0, manque: 1 };
    return out;
  }

  /* sorties possibles (break-even à 1R dans tous les cas), sur 3 jours de M5 :
     fixe2 = TP 2R ; c1/c2/c3 = TP sur la 1re/2e/3e cible au-delà de 2R ; mix = 50 % c1 + 50 % c2 ;
     suivi = pas de TP : stop à +1R après la 1re cible, puis sur la cible précédente à chaque cible franchie */
  function sorties(B, s, maxBars) {
    var dir = s.dir, e = s.e, R = s.risk, C = (s.cibles || []).map(function (c) { return c.p; }), n = Math.min(B.length, maxBars || 864);
    var un = function (tp) { var sl = s.sl, i; for (i = 0; i < n; i++) { var b = B[i];
        if (dir > 0 ? b.l <= sl : b.h >= sl) return (sl - e) * dir / R;
        if (dir > 0 ? b.h >= tp : b.l <= tp) return Math.abs(tp - e) / R;
        if (dir > 0 ? b.h >= e + R : b.l <= e - R) sl = e; }
      return n ? (B[n - 1].c - e) * dir / R : 0; };
    var out = { fixe2: un(e + dir * 2 * R), fixe3: un(e + dir * 3 * R) }; /* fixe3 : BE à 1R puis sortie complète à 3R (règle IV haute) */
    out.c1 = C[0] != null ? un(C[0]) : out.fixe2; out.c2 = C[1] != null ? un(C[1]) : out.c1; out.c3 = C[2] != null ? un(C[2]) : out.c2;
    out.mix = (out.c1 + out.c2) / 2;
    var suivi = function (be) { var sl = s.sl, k = 0, i, fin = null;
      for (i = 0; i < n && fin == null; i++) { var b = B[i];
        if (dir > 0 ? b.l <= sl : b.h >= sl) { fin = (sl - e) * dir / R; break; }
        if (dir > 0 ? b.h >= e + be * R : b.l <= e - be * R) { if ((sl - e) * dir < 0) sl = e; }
        while (k < C.length && (dir > 0 ? b.h >= C[k] : b.l <= C[k])) { var nv = k === 0 ? e + dir * R : C[k - 1]; if ((nv - sl) * dir > 0) sl = nv; k++; } }
      return fin != null ? fin : (n ? (B[n - 1].c - e) * dir / R : 0); };
    out.suivi_be1 = suivi(1); out.suivi_be15 = suivi(1.5); out.suivi_be2 = suivi(2);
    /* retournement brusque : CHoCH M5 contraire (clôture au-delà du dernier creux/sommet M5 formé après l'entrée) avant le break-even.
       'sortie' = on clôture au marché ; 'secu' = stop au break-even si le trade est en gain, sinon clôture */
    var retour = function (mode) { var sl = s.sl, k = 0, i, beFait = false, piv = null;
      for (i = 0; i < n; i++) { var b = B[i];
        if (dir > 0 ? b.l <= sl : b.h >= sl) return (sl - e) * dir / R;
        if (!beFait && (dir > 0 ? b.h >= e + 1.5 * R : b.l <= e - 1.5 * R)) { beFait = true; if ((sl - e) * dir < 0) sl = e; }
        while (k < C.length && (dir > 0 ? b.h >= C[k] : b.l <= C[k])) { var nv = k === 0 ? e + dir * R : C[k - 1]; if ((nv - sl) * dir > 0) sl = nv; k++; }
        if (i >= 4) { var c2 = B[i - 2]; if (dir > 0 ? (c2.l < B[i - 4].l && c2.l < B[i - 3].l && c2.l < B[i - 1].l && c2.l < b.l) : (c2.h > B[i - 4].h && c2.h > B[i - 3].h && c2.h > B[i - 1].h && c2.h > b.h)) piv = dir > 0 ? c2.l : c2.h; }
        if (!beFait && piv != null && (dir > 0 ? b.c < piv : b.c > piv)) {
          var pnl = (b.c - e) * dir / R;
          if (mode === 'sortie' || pnl <= 0) return pnl;
          if ((sl - e) * dir < 0) sl = e; beFait = true; } }
      return n ? (B[n - 1].c - e) * dir / R : 0; };
    out.retour_sortie = retour('sortie'); out.retour_secu = retour('secu');
    /* contre-tendance : 50 % fermés à 1R + break-even, le reste à la 1re cible (2R si aucune) */
    var contre = function () { var sl = s.sl, t1 = false, i, tg = C[0] != null ? C[0] : e + dir * 2 * R;
      for (i = 0; i < n; i++) { var b = B[i];
        if (dir > 0 ? b.l <= sl : b.h >= sl) return t1 ? 0.5 + 0.5 * (sl - e) * dir / R : (sl - e) * dir / R;
        if (!t1 && (dir > 0 ? b.h >= e + R : b.l <= e - R)) { t1 = true; sl = e; }
        if (t1 && (dir > 0 ? b.h >= tg : b.l <= tg)) return 0.5 + 0.5 * Math.abs(tg - e) / R; }
      var fin = n ? (B[n - 1].c - e) * dir / R : 0; return t1 ? 0.5 + 0.5 * fin : fin; };
    out.contre = contre();
    /* gestion Olinvest (stratégie principale depuis le 15/12) : 20 % à 1R + BE, 50 % à 5R (stop à +4R), le reste suit les cibles au-delà de 5R */
    var olv = function (tp2) { var sl = s.sl, reste = 1, acq = 0, et = 0, k = 0, i, Co = C.filter(function (p) { return (p - e) * dir > tp2 * R; });
      for (i = 0; i < n; i++) { var b = B[i], fav = dir > 0 ? (b.h - e) / R : (e - b.l) / R;
        if (dir > 0 ? b.l <= sl : b.h >= sl) return acq + reste * (sl - e) * dir / R;
        if (et === 0 && fav >= 1) { acq += 0.2; reste -= 0.2; sl = e; et = 1; }
        if (et === 1 && fav >= tp2) { acq += 0.5 * tp2; reste -= 0.5; et = 2; var nv0 = e + dir * (tp2 - 1) * R; if ((nv0 - sl) * dir > 0) sl = nv0; }
        if (et === 2) while (k < Co.length && (dir > 0 ? b.h >= Co[k] : b.l <= Co[k])) { var nv = k === 0 ? e + dir * tp2 * R : Co[k - 1]; if ((nv - sl) * dir > 0) sl = nv; k++; } }
      return n ? acq + reste * (B[n - 1].c - e) * dir / R : 0; };
    out.olv5 = olv(5);
    var sl = s.sl, k = 0, i, fin = null, mx = 0;
    for (i = 0; i < n && fin == null; i++) { var b = B[i];
      if (dir > 0 ? b.l <= sl : b.h >= sl) { fin = (sl - e) * dir / R; break; }
      if (dir > 0 ? b.h >= e + R : b.l <= e - R) { if ((sl - e) * dir < 0) sl = e; }
      while (k < C.length && (dir > 0 ? b.h >= C[k] : b.l <= C[k])) { sl = k === 0 ? e + dir * R : C[k - 1]; k++; }
      mx = Math.max(mx, (dir > 0 ? b.h - e : e - b.l) / R); }
    out.suivi = fin != null ? fin : (n ? (B[n - 1].c - e) * dir / R : 0);
    out.excursion_max = mx;
    for (var key in out) out[key] = +out[key].toFixed(2);
    return out;
  }

  function featureVector(f) { return FEATS.map(function (k) { return +f[k] || 0; }); }
  function predict(model, f) { if (!model || !model.poids) return null; var vars = model.variables || FEATS, z = model.biais; for (var i = 0; i < vars.length; i++) z += model.poids[i] * (((+f[vars[i]] || 0) - model.moyenne[i]) / (model.ecart[i] || 1)); return isFinite(z) ? 1 / (1 + Math.exp(-z)) : null; }

  return { htf: htf, passes: passes, DEFAULT_RULES: DEFAULT_RULES, FEATVER: FEATVER, rsiSeries: rsiSeries, lastBOS: lastBOS, findSetups: findSetups, simulate: simulate, FEATS: FEATS, featureVector: featureVector, predict: predict, intermarket: intermarket, etoiles: etoiles, facteurRisque: facteurRisque, fibCheck: fibCheck, fvgZoneHTF: fvgZoneHTF, bucket: bucket, analyze15: analyze15, vpin: vpin, sorties: sorties, liqProche: liqProche, obstacleMajeur: obstacleMajeur, variantesLiquidite: variantesLiquidite, DRIVERS: DRIVERS, NOMS: NOMS, idxAt: idxAt, zmove: zmove, killzones: killzones };
})();
if (typeof module !== 'undefined') module.exports = ENGINE;
