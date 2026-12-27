/* 27/12 (Pierre, inspiré de l'outil de Quantis) : mesures de robustesse de chaque stratégie, ajoutées au bilan du samedi.
   - in-sample / out-of-sample (70 / 30 dans le temps) : espérance et profit factor des deux parts ;
   - R² de la courbe de capital (log, 1 % par trade) : régularité de la progression ;
   - stress : frais ×2 et ×5 (quand le coût par trade est connu), 10 % de trades manquants (200 tirages, PF médian) ;
   - Monte-Carlo « challenge » : probabilité d'atteindre +9 % avant −6 % (plancher statique, Upcomers Horizon) et nombre de trades médian.
   Entrée : les archives des derniers backtests (branches backtest-gestion, backtest-amd, backtest-sniper, vwap-bt) extraites dans /tmp/rb/<nom>.
   Sortie : signals/robustesse.json + message Telegram (si TELEGRAM_TOKEN). */
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const RB = process.env.RB || '/tmp/rb', lire = f => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
const fichiers = (dir, re) => { const out = []; const go = d => { if (!fs.existsSync(d)) return; for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) go(p); else if (re.test(p)) out.push(p); } }; go(dir); return out; };
let graine = 12345; const alea = () => (graine = (graine * 1103515245 + 12345) % 2147483648) / 2147483648;

/* ---- séries de trades (t, r, cout) par stratégie, décalage 0 ---- */
const S = {};
const ajoute = (nom, L) => { if (L.length) S[nom] = (S[nom] || []).concat(L); };
for (const f of fichiers(path.join(RB, 'gestion'), /r-[A-Z0-9]+-0\/.*\.gz$/)) { const a = f.match(/r-([A-Z0-9]+)-0/)[1];
  const T = lire(f).trades.filter(x => !x.obst && x.G['1R25_zr_alp']).map(x => ({ t: x.t, r: x.G['1R25_zr_alp'].r * (x.risque || 1), a }));
  ajoute('Stratégie principale', T); if (['XAUUSD', 'GER40'].includes(a)) ajoute('Upcomers OR DAX (principale)', T); if (['EURUSD', 'BTCUSD'].includes(a)) ajoute('Upcomers EUR BTC (principale)', T); }
const ORBS = { BTCUSD: ['ORB5_R2', 'ORB5_R2_Londres', 'ORB5_R2_Asie'], XAUUSD: ['ORB5_R2', 'ORB5_R2_Londres'], GER40: ['ORB5_R2', 'ORB5_R2_Londres'] };
for (const f of fichiers(path.join(RB, 'amd'), /r-[A-Z0-9]+-0\/.*\.gz$/)) { const a = f.match(/r-([A-Z0-9]+)-0/)[1]; if (!ORBS[a]) continue;
  ajoute("ORB 5 min", lire(f).trades.filter(x => ORBS[a].includes(x.mod)).map(x => ({ t: x.t, r: x.be, cout: x.cout, a }))); }
const TPS = { XAUUSD: ['tp2', 2], GER40: ['tp3', 3], BTCUSD: ['tp3', 3] };
for (const f of fichiers(path.join(RB, 'sniper'), /r-[A-Z0-9]+-0\/.*\.gz$/)) { const a = f.match(/r-([A-Z0-9]+)-0/)[1]; if (!TPS[a]) continue; const [k, tr] = TPS[a];
  ajoute('Sniper', lire(f).filter(x => x.croise && x.session && (x.opp == null || x.opp >= tr)).map(x => ({ t: x.t, r: x[k], cout: x.cout, a }))); }
for (const f of fichiers(path.join(RB, 'vwap'), /v-[A-Z0-9_]+\/.*\.gz$/)) { const a = f.match(/v-([A-Z0-9_]+)/)[1]; if (a.endsWith('_OKX')) continue; const vmin = a === 'USDJPY' ? 0.7 : 0.8;
  ajoute('VWAP (Test indicateur)', lire(f).filter(x => x.bande === 3 && x.niveaux.length && x.vpin >= vmin).map(x => ({ t: x.t, r: x.r.quantis, cout: x.cout, a }))); }

/* ---- mesures ---- */
const pf = L => { const g = L.filter(r => r > 0).reduce((a, b) => a + b, 0), p = -L.filter(r => r < 0).reduce((a, b) => a + b, 0); return p ? g / p : Infinity; };
const esp = L => L.reduce((a, b) => a + b, 0) / (L.length || 1);
function r2(L, risque = 0.01) { let eq = 1; const y = L.map(r => Math.log(eq *= 1 + risque * r)); const n = y.length, mx = (n - 1) / 2, my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0; y.forEach((v, i) => { sxy += (i - mx) * (v - my); sxx += (i - mx) ** 2; syy += (v - my) ** 2; }); return syy ? sxy * sxy / (sxx * syy) : 0; }
function challenge(L, risque = 1, objectif = 9, plancher = 6, tirages = 2000) { let ok = 0; const N = [];
  for (let k = 0; k < tirages; k++) { let eq = 0, n = 0; while (n < 2000) { eq += risque * L[Math.floor(alea() * L.length)]; n++; if (eq >= objectif) { ok++; N.push(n); break; } if (eq <= -plancher) break; } }
  N.sort((a, b) => a - b); return { proba: ok / tirages, trades_median: N.length ? N[N.length >> 1] : null }; }
const res = {};
for (const [nom, T0] of Object.entries(S)) { const T = T0.sort((a, b) => a.t - b.t), R = T.map(x => x.r); if (R.length < 30) continue;
  const c = Math.floor(R.length * 0.7), IS = R.slice(0, c), OOS = R.slice(c), aCout = T.every(x => x.cout != null);
  const manq = []; for (let k = 0; k < 200; k++) manq.push(pf(R.filter(() => alea() > 0.1))); manq.sort((a, b) => a - b);
  const jours = (T[T.length - 1].t - T[0].t) / 864e5, parJour = R.length / Math.max(1, jours);
  const ch = challenge(R);
  res[nom] = { trades: R.length, total_r: +R.reduce((a, b) => a + b, 0).toFixed(1), esperance: +esp(R).toFixed(3), pf: +pf(R).toFixed(2), gagnants: +(R.filter(r => r > 0).length / R.length).toFixed(3),
    is: { esperance: +esp(IS).toFixed(3), pf: +pf(IS).toFixed(2) }, oos: { esperance: +esp(OOS).toFixed(3), pf: +pf(OOS).toFixed(2) }, r2: +r2(R).toFixed(3),
    stress: { frais_x2: aCout ? +pf(T.map(x => x.r - x.cout)).toFixed(2) : null, frais_x5: aCout ? +pf(T.map(x => x.r - 4 * x.cout)).toFixed(2) : null, manquants_10: +manq[100].toFixed(2) },
    challenge_9_avant_6: { proba: +ch.proba.toFixed(3), trades_median: ch.trades_median, jours_median: ch.trades_median ? Math.round(ch.trades_median / parJour) : null } }; }

fs.writeFileSync(path.join('signals', 'robustesse.json'), JSON.stringify({ genere: new Date().toISOString(), note: 'décalage 0 des derniers backtests, 1 % par trade, frais compris', strategies: res }, null, 1));
const f2 = x => x == null ? '—' : String(x).replace('.', ',');
const L = ['🧪 Robustesse des stratégies (derniers backtests 2 ans, frais compris)'];
for (const [n, m] of Object.entries(res)) {
  const v = m.oos.esperance > 0 && m.oos.pf >= 1.1 && m.stress.manquants_10 >= 1.05 ? '✅' : m.oos.esperance > 0 ? '🟡' : '❌';
  L.push(`\n${v} ${n} : ${m.trades} trades, ${f2(m.total_r)}R, PF ${f2(m.pf)}, ${Math.round(m.gagnants * 100)} % gagnants`,
    `  hors échantillon (30 % récents) : ${f2(m.oos.esperance)}R/trade, PF ${f2(m.oos.pf)} (avant : ${f2(m.is.esperance)}R, PF ${f2(m.is.pf)}) · régularité R² ${f2(m.r2)}`,
    `  stress : ${m.stress.frais_x2 != null ? `frais ×2 PF ${f2(m.stress.frais_x2)}, ×5 PF ${f2(m.stress.frais_x5)} · ` : ''}10 % de trades en moins PF ${f2(m.stress.manquants_10)}`,
    `  challenge +9 % avant −6 % (1 %/trade) : ${Math.round(m.challenge_9_avant_6.proba * 100)} %${m.challenge_9_avant_6.trades_median ? `, en ${m.challenge_9_avant_6.trades_median} trades (≈ ${m.challenge_9_avant_6.jours_median} jours)` : ''}`); }
const texte = L.join('\n'); console.log(texte);
(async () => { const tok = process.env.TELEGRAM_TOKEN, chat = process.env.TELEGRAM_CHAT_ID || (fs.existsSync('signals/telegram_chat.txt') ? fs.readFileSync('signals/telegram_chat.txt', 'utf8').trim() : '');
  if (tok && chat && process.env.ENVOYER) await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: texte }) }); })();
