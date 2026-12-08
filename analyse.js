/* Analyse à la demande d'un actif : node analyse.js /tmp/scan_in.json GER40 (affiche un rapport texte, n'envoie rien) */
const fs = require('fs'), SDO = require('./sdo.js'), ENGINE = require('./engine.js');
const IN = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), sym = process.argv[3] || 'GER40', A = IN.actifs[sym];
const toBars = a => (a || []).map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4] })), d = A.decimales;
const m5 = toBars(A.m5), h1 = toBars(A.h1), h4 = SDO.resample(h1, 4), P = m5[m5.length - 1].c, sd = SDO.analyze(h1, P), I = ENGINE.htf(h1, h4);
const hr = t => new Date(t).toLocaleString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
const f = v => v == null ? '-' : (+v).toFixed(d);
console.log(`=== ${sym} · source ${A.source} · prix ${f(P)} à ${hr(m5[m5.length - 1].t)} (heure Réunion) ===`);
console.log(`ATR H1 ${f(sd.atr)} · ATR jour ${f(sd.atrD)} · RSI H1 ${I.rsi.toFixed(1)} · EMA20 ${f(I.ema20)} · EMA50 ${f(I.ema50)} · EMA200 ${f(I.ema200)} · pente EMA50 H4 ${I.pente_h4 > 0 ? 'haussière' : 'baissière'}`);
console.log(`Structure : dernier BOS H4 ${ENGINE.lastBOS(h4, 2) > 0 ? 'haussier' : ENGINE.lastBOS(h4, 2) < 0 ? 'baissier' : 'neutre'} · H1 ${ENGINE.lastBOS(h1, 3) > 0 ? 'haussier' : ENGINE.lastBOS(h1, 3) < 0 ? 'baissier' : 'neutre'}`);
const hi = x => Math.max(...x.map(b => b.h)), lo = x => Math.min(...x.map(b => b.l));
const today = m5.filter(b => b.t > Date.now() - 864e5 && new Date(b.t).getUTCDate() === new Date(m5[m5.length - 1].t).getUTCDate());
if (today.length) console.log(`Jour (UTC) : plus haut ${f(hi(today))} · plus bas ${f(lo(today))} · ouverture ${f(today[0].o)}`);
console.log('Liquidité :', sd.liq.map(q => `${q.name} ${f(q.p)}`).join(' · '));
console.log('Fibonacci :', (sd.fib || []).map(L => `jambe ${L.tf} ${L.sens > 0 ? 'haussière' : 'baissière'} ${f(L.lo)}→${f(L.hi)} (50 % ${f(L.sens > 0 ? L.hi - 0.5 * (L.hi - L.lo) : L.lo + 0.5 * (L.hi - L.lo))}, 61,8 % ${f(L.sens > 0 ? L.hi - 0.618 * (L.hi - L.lo) : L.lo + 0.618 * (L.hi - L.lo))}, 78,6 % ${f(L.sens > 0 ? L.hi - 0.786 * (L.hi - L.lo) : L.lo + 0.786 * (L.hi - L.lo))})`).join(' | '));
console.log('Zones :');
for (const z of sd.zones) { const dir = z.type === 'supply' ? -1 : 1, FB = ENGINE.fibCheck(z, dir, sd);
  console.log(`  ${z.type.padEnd(6)} ${z.tf} ${z.flip ? 'FLIP ' : ''}${f(z.lo)} – ${f(z.hi)} · ${z.fresh ? 'fraîche' : 'retestée ' + z.touches + '×'}${z.fvg ? ' · FVG' : ''}${z.multi ? ' · H1+H4' : ''}${FB.hit ? ' · Fibo ' + (FB.ote ? 'OTE' : '50–88,6') : ''} · distance ${((dir > 0 ? P - z.hi : z.lo - P) / sd.atr).toFixed(1)} ATR`); }
const IMb = ENGINE.intermarket(sym, m5, 1, null, Object.fromEntries(Object.entries(IN.correlations || {}).map(([k, v]) => [k, toBars(v)])));
console.log('Intermarché (lecture pour un achat) :'); IMb.lignes.forEach(l => console.log('  ' + l)); console.log(`  score ${IMb.score.toFixed(2)}`);
const last = m5.slice(-36); console.log(`3 dernières heures M5 : ${f(last[0].o)} → ${f(P)} · haut ${f(hi(last))} · bas ${f(lo(last))}`);
console.log('Annonces fortes à venir :', (IN.annonces || []).filter(e => e.imp === 'High' && e.t > Date.now() - 36e5 && e.t < Date.now() + 12 * 36e5).map(e => `${hr(e.t)} ${e.cur} ${e.title}`).join(' · ') || 'aucune');
