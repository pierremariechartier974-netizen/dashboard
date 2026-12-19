/* Moteur SDO : supply / demand, order blocks et liquidité, à partir de bougies H1.
   SDO.analyze(h1, price) -> {atr, atrD, zones, liq}
   h1 : tableau de bougies {t (ms UTC), o, h, l, c}, dans l'ordre chronologique. */
var SDO = (function () {
  function atrSeries(B, n) {
    var out = [], tr, a = null;
    for (var i = 0; i < B.length; i++) {
      tr = i ? Math.max(B[i].h - B[i].l, Math.abs(B[i].h - B[i - 1].c), Math.abs(B[i].l - B[i - 1].c)) : B[i].h - B[i].l;
      a = a === null ? tr : (a * (n - 1) + tr) / n;
      out.push(a);
    }
    return out;
  }
  function resample(B, hours) {
    var out = [], cur = null, ms = hours * 36e5;
    for (var i = 0; i < B.length; i++) {
      var b = B[i], k = Math.floor(b.t / ms) * ms;
      if (!cur || cur.t !== k) { if (cur) out.push(cur); cur = { t: k, o: b.o, h: b.h, l: b.l, c: b.c }; }
      else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; }
    }
    if (cur) out.push(cur);
    return out;
  }
  function detect(B, tf, k) {
    var n = B.length, atr = atrSeries(B, 14), zones = [], sh = -1, sl = -1, shUsed = true, slUsed = true, i, j;
    var isSH = function (i) { for (var x = i - k; x <= i + k; x++) { if (x === i || x < 0 || x >= n) continue; if (x < i ? B[x].h >= B[i].h : B[x].h > B[i].h) return false; } return true; };
    var isSL = function (i) { for (var x = i - k; x <= i + k; x++) { if (x === i || x < 0 || x >= n) continue; if (x < i ? B[x].l <= B[i].l : B[x].l < B[i].l) return false; } return true; };
    for (i = 0; i < n; i++) {
      var p = i - k; /* un swing n'est confirmé que k bougies plus tard */
      if (p >= k) { if (isSH(p)) { sh = p; shUsed = false; } if (isSL(p)) { sl = p; slUsed = false; } }
      if (!shUsed && sh >= 0 && B[i].c > B[sh].h) { /* BOS haussier */
        shUsed = true;
        var m = sh, x;
        for (x = sh; x <= i; x++) if (B[x].l < B[m].l) m = x;
        var ob = -1;
        for (x = m; x >= Math.max(0, m - 6); x--) if (B[x].c < B[x].o) { ob = x; break; }
        if (ob < 0) ob = m;
        zones.push(mk(B, atr, ob, i, 'demand', tf));
      }
      if (!slUsed && sl >= 0 && B[i].c < B[sl].l) { /* BOS baissier */
        slUsed = true;
        var m2 = sl, y;
        for (y = sl; y <= i; y++) if (B[y].h > B[m2].h) m2 = y;
        var ob2 = -1;
        for (y = m2; y >= Math.max(0, m2 - 6); y--) if (B[y].c > B[y].o) { ob2 = y; break; }
        if (ob2 < 0) ob2 = m2;
        zones.push(mk(B, atr, ob2, i, 'supply', tf));
      }
    }
    /* mitigation et retests ; une zone cassée par une clôture devient une zone flip (supply cassée -> support, demand cassée -> résistance) */
    var flips = [], maxAge = tf === 'H4' ? 60 : 240; /* flips gardées environ 10 jours */
    var mitigate = function (z) {
      var inside = false; z.touches = 0; z.valid = true;
      for (var i = z.bos + 1; i < n; i++) {
        var b = B[i];
        if (z.type === 'demand') {
          if (b.c < z.lo) { z.valid = false; z.casse = i; break; }
          var t = b.l <= z.hi; if (t && !inside) z.touches++; inside = t;
        } else {
          if (b.c > z.hi) { z.valid = false; z.casse = i; break; }
          var t2 = b.h >= z.lo; if (t2 && !inside) z.touches++; inside = t2;
        }
      }
      z.fresh = z.touches === 0;
    };
    for (j = 0; j < zones.length; j++) {
      var z = zones[j]; mitigate(z);
      if (!z.valid && n - z.casse <= maxAge) flips.push({ type: z.type === 'demand' ? 'supply' : 'demand', tf: tf, lo: z.lo, hi: z.hi, t: B[z.casse].t, ob: z.ob, bos: z.casse, fvg: false, flip: true, origine: z.type });
    }
    flips.forEach(mitigate);
    zones = zones.concat(flips);
    return { zones: zones.filter(function (z) { return z.valid; }), atr: atr[n - 1] };
  }
  function mk(B, atr, ob, bos, type, tf) {
    var c = B[ob], a = atr[ob] || (c.h - c.l), lo = c.l, hi = c.h;
    if (hi - lo > 1.2 * a) { if (type === 'demand') hi = Math.max(c.o, c.c); else lo = Math.min(c.o, c.c); }
    var fvg = false;
    for (var x = ob + 1; x < bos && x + 1 < B.length; x++) {
      if (type === 'demand' && B[x + 1].l > B[x - 1].h) { fvg = true; break; }
      if (type === 'supply' && B[x + 1].h < B[x - 1].l) { fvg = true; break; }
    }
    return { type: type, tf: tf, lo: lo, hi: hi, t: c.t, ob: ob, bos: bos, fvg: fvg };
  }
  function liquidity(B, atr) {
    var liq = [], last = B[B.length - 1].t, day = 864e5, d0 = Math.floor(last / day) * day;
    var rng = function (a, b) { var h = -Infinity, l = Infinity; B.forEach(function (x) { if (x.t >= a && x.t < b) { h = Math.max(h, x.h); l = Math.min(l, x.l); } }); return isFinite(h) ? [h, l] : null; };
    /* veille : dernier jour UTC complet contenant des bougies */
    for (var d = d0 - day; d > d0 - 6 * day; d -= day) { var r = rng(d, d + day); if (r) { liq.push({ name: 'PDH', label: 'Plus haut de la veille', p: r[0], side: 'haut' }, { name: 'PDL', label: 'Plus bas de la veille', p: r[1], side: 'bas' }); break; } }
    var wd = (new Date(d0).getUTCDay() + 6) % 7, w0 = d0 - wd * day, pw = rng(w0 - 7 * day, w0);
    if (pw) liq.push({ name: 'PWH', label: 'Plus haut de la semaine passée', p: pw[0], side: 'haut' }, { name: 'PWL', label: 'Plus bas de la semaine passée', p: pw[1], side: 'bas' });
    var as = rng(d0, d0 + 8 * 36e5); /* session asiatique : 00:00-08:00 UTC (04h-12h à La Réunion) */
    if (!as) { for (var d2 = d0 - day; d2 > d0 - 5 * day; d2 -= day) { as = rng(d2, d2 + 8 * 36e5); if (as) break; } }
    if (as) liq.push({ name: 'AH', label: 'Haut du range asiatique', p: as[0], side: 'haut' }, { name: 'AL', label: 'Bas du range asiatique', p: as[1], side: 'bas' });
    /* equal highs / lows non pris sur les 10 derniers jours */
    var n = B.length, k = 3, from = Math.max(k, n - 240), hs = [], ls = [], i, j;
    for (i = from; i < n - k; i++) {
      var isH = true, isL = true;
      for (j = i - k; j <= i + k; j++) { if (j === i) continue; if (B[j].h > B[i].h) isH = false; if (B[j].l < B[i].l) isL = false; }
      if (isH) hs.push(i); if (isL) ls.push(i);
    }
    var tol = atr * 0.15, eq = function (arr, key, side) {
      for (var a = arr.length - 1; a > 0; a--) for (var b = a - 1; b >= 0; b--) {
        var pa = B[arr[a]][key], pb = B[arr[b]][key];
        if (Math.abs(pa - pb) <= tol && arr[a] - arr[b] >= 4) {
          var lvl = side === 'haut' ? Math.max(pa, pb) : Math.min(pa, pb), taken = false;
          for (var x = arr[a] + 1; x < n; x++) if (side === 'haut' ? B[x].h > lvl : B[x].l < lvl) { taken = true; break; }
          if (!taken) return { name: side === 'haut' ? 'EQH' : 'EQL', label: side === 'haut' ? 'Equal highs (liquidité BSL)' : 'Equal lows (liquidité SSL)', p: lvl, side: side };
        }
      }
      return null;
    };
    var eh = eq(hs, 'h', 'haut'), el = eq(ls, 'l', 'bas');
    if (eh) liq.push(eh); if (el) liq.push(el);
    return liq;
  }
  /* jambes d'impulsion récentes pour le Fibonacci : haussière (dernier creux -> plus haut atteint depuis) et baissière */
  function legs(B, tf, k, atr) {
    var n = B.length, out = [], i, x, lastL = -1, lastH = -1;
    for (i = n - 1 - k; i >= k && (lastL < 0 || lastH < 0); i--) {
      var isL = true, isH = true;
      for (x = i - k; x <= i + k; x++) { if (x === i) continue; if (B[x].l < B[i].l) isL = false; if (B[x].h > B[i].h) isH = false; }
      if (isL && lastL < 0) lastL = i; if (isH && lastH < 0) lastH = i;
    }
    if (lastL >= 0) { var hi = -Infinity, ih = lastL; for (i = lastL; i < n; i++) if (B[i].h > hi) { hi = B[i].h; ih = i; } if (hi - B[lastL].l >= 2 * atr && ih > lastL) out.push({ tf: tf, sens: 1, lo: B[lastL].l, hi: hi }); }
    if (lastH >= 0) { var lo = Infinity, il = lastH; for (i = lastH; i < n; i++) if (B[i].l < lo) { lo = B[i].l; il = i; } if (B[lastH].h - lo >= 2 * atr && il > lastH) out.push({ tf: tf, sens: -1, lo: lo, hi: B[lastH].h }); }
    return out;
  }
  function analyze(h1, price) {
    if (!h1 || h1.length < 120) return null;
    var H1 = detect(h1, 'H1', 3), H4b = resample(h1, 4), H4 = detect(H4b, 'H4', 2), D1 = resample(h1, 24), atrD = atrSeries(D1, 14).pop();
    var all = H4.zones.concat(H1.zones).map(function (z) { z.q = (z.tf === 'H4' ? 2 : 1) + (z.fresh ? 1 : 0) + (z.fvg ? 1 : 0); return z; });
    var fib = legs(H4b, 'H4', 2, H4.atr).concat(legs(h1, 'H1', 3, H1.atr));
    /* fusion des zones qui se chevauchent (même sens) : on garde la meilleure, élargie */
    all.sort(function (a, b) { return b.q - a.q || b.t - a.t; });
    var kept = [];
    all.forEach(function (z) {
      var o = kept.find(function (k) { return k.type === z.type && z.lo <= k.hi && z.hi >= k.lo; });
      if (o) { o.merged = (o.merged || 1) + 1; if (z.tf !== o.tf) o.multi = true; } else kept.push(Object.assign({}, z));
    });
    var range = 4 * atrD;
    var dem = kept.filter(function (z) { return z.type === 'demand' && z.lo < price && price - z.hi < range; }).sort(function (a, b) { return b.hi - a.hi; }).slice(0, 3);
    var sup = kept.filter(function (z) { return z.type === 'supply' && z.hi > price && z.lo - price < range; }).sort(function (a, b) { return a.lo - b.lo; }).slice(0, 3);
    return { atr: H1.atr, atrD: atrD, zones: sup.concat(dem), liq: liquidity(h1, H1.atr), fib: fib };
  }
  return { analyze: analyze, resample: resample, detect: detect };
})();
if (typeof module !== 'undefined') module.exports = SDO;
