/* Opening Range (OR) : à l'ouverture, le prix fait une impulsion ; s'il revient chercher au moins 50 % de ce
   premier mouvement dans les 30 minutes qui suivent, on joue la reprise dans le sens de l'impulsion.
   OR = les 15 premières minutes (3 bougies M5). Entrée au 50 %, stop au-delà de l'extrême opposé de l'OR. */
var OPENING = (function () {
  var OPENS = [
    { cle: 'francfort', nom: 'ouverture de Francfort', tz: 'Europe/Berlin', h: 9, m: 0, actifs: ['GER40'] },
    { cle: 'londres', nom: 'ouverture de Londres', tz: 'Europe/London', h: 8, m: 0, actifs: ['XAUUSD', 'EURUSD'] },
    { cle: 'newyork', nom: 'ouverture de New York', tz: 'America/New_York', h: 9, m: 30, actifs: ['XAUUSD', 'EURUSD', 'GER40', 'BTCUSD'] }
  ];
  /* instant UTC de l'ouverture du jour t (dans le fuseau de la place) */
  function openTs(o, t) {
    var d = new Intl.DateTimeFormat('en-CA', { timeZone: o.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
    var guess = Date.parse(d + 'T' + String(o.h).padStart(2, '0') + ':' + String(o.m).padStart(2, '0') + ':00Z');
    var p = new Intl.DateTimeFormat('en-GB', { timeZone: o.tz, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(guess);
    var hh = +p.find(function (x) { return x.type === 'hour'; }).value % 24, mm = +p.find(function (x) { return x.type === 'minute'; }).value;
    return guess - ((hh * 60 + mm) - (o.h * 60 + o.m)) * 6e4;
  }
  /* état de l'OR à partir des bougies M5 disponibles (B triées), pour une ouverture à l'instant ts */
  function state(B, ts, atrH1) {
    var o = -1;
    for (var i = 0; i < B.length; i++) if (B[i].t >= ts && B[i].t < ts + 5 * 6e4) { o = i; break; }
    if (o < 0 || o + 2 >= B.length || B[o + 2].t !== ts + 10 * 6e4) return { phase: o < 0 ? 'avant' : 'en cours' };
    var hi = Math.max(B[o].h, B[o + 1].h, B[o + 2].h), lo = Math.min(B[o].l, B[o + 1].l, B[o + 2].l), dir = B[o + 2].c >= B[o].o ? 1 : -1;
    var range = hi - lo, mid = (hi + lo) / 2, res = { phase: 'defini', hi: hi, lo: lo, mid: mid, dir: dir, range: range, ouverture: B[o].o, idx: o + 2 };
    if (range < 0.15 * atrH1) { res.phase = 'trop_etroit'; return res; }
    /* impulsion nette : la clôture de l'OR doit être dans le tiers extrême du range */
    if (dir > 0 ? B[o + 2].c < lo + range * 0.66 : B[o + 2].c > hi - range * 0.66) { res.phase = 'sans_impulsion'; return res; }
    for (i = o + 3; i < B.length && B[i].t < ts + 45 * 6e4; i++) {
      if (dir > 0 ? B[i].c < lo : B[i].c > hi) { res.phase = 'invalide'; res.idxFin = i; return res; }
      if (dir > 0 ? B[i].l <= mid : B[i].h >= mid) { res.phase = 'retour_50'; res.idxEntree = i; break; }
    }
    if (res.phase === 'defini' && B.length && B[B.length - 1].t >= ts + 45 * 6e4) res.phase = 'pas_de_retour';
    if (res.phase === 'retour_50') {
      var buf = 0.1 * atrH1, e = mid, sl = dir > 0 ? lo - buf : hi + buf, risk = Math.abs(e - sl);
      res.plan = { dir: dir, e: e, sl: sl, risk: risk, tp1: e + dir * risk, tp2: e + dir * 2 * risk, tp3: { p: Math.max(Math.abs(range), 3 * risk) * dir + e, n: 'extension de l\'OR' }, rr3: Math.max(range, 3 * risk) / risk };
    }
    return res;
  }
  return { OPENS: OPENS, openTs: openTs, state: state };
})();
if (typeof module !== 'undefined') module.exports = OPENING;
