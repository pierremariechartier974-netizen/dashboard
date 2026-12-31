/* Contrôle de cohérence complet du bot (lancé à chaque modification du dépôt et à la demande).
   Il rejoue tout le circuit dans un dossier temporaire, sans réseau, avec des données et des API simulées :
   configuration → scan (zone, OPR) → veille M1 (BUY/SELL NOW) → exécution démo (Capital.com) → suivi (break-even, cibles),
   et vérifie que les règles sont les mêmes partout (annonces, perte du jour, gestion des trades).
   Usage : node verif/verifier.js   (code de sortie 1 et liste des problèmes en cas d'échec) */
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const RACINE = path.resolve(__dirname, '..'), TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const ok = [], ko = [];
const check = (nom, cond, detail = '') => (cond ? ok : ko).push(cond ? nom : `${nom}${detail ? ' : ' + detail : ''}`);
const lire = f => fs.readFileSync(path.join(RACINE, f), 'utf8');

/* ---------- 1. syntaxe de tous les fichiers ---------- */
for (const f of fs.readdirSync(RACINE).filter(f => f.endsWith('.js'))) {
  try { execFileSync(process.execPath, ['--check', path.join(RACINE, f)], { stdio: 'pipe' }); check(`syntaxe ${f}`, true); }
  catch (e) { check(`syntaxe ${f}`, false, String(e.stderr || e.message).split('\n').slice(0, 3).join(' ')); }
}
for (const f of ['scanner/index.html', 'btc/index.html', 'template.html']) {
  if (!fs.existsSync(path.join(RACINE, f))) continue;
  const scripts = (lire(f).match(/<script>([\s\S]*?)<\/script>/g) || []).map(s => s.replace(/<\/?script>/g, '').replace('/*__SDO__*/', '').replace('/*__DATA__*/', ''));
  let bon = true, msg = ''; scripts.forEach(s => { try { new Function(s); } catch (e) { bon = false; msg = e.message; } });
  check(`scripts de la page ${f}`, bon, msg);
}

/* ---------- 2. configuration ---------- */
const RULES = JSON.parse(lire('signals/rules.json')), EXEC = JSON.parse(lire('execution.json'));
for (const k of ['gestion_sortie', 'be_r', 'tp1_r', 'tp1_part', 'mode_qualite', 'gestion_liquidite', 'marge_liquidite_atr'])
  check(`rules.json contient ${k}`, RULES[k] !== undefined);
check('gestion de sortie = suivi', RULES.gestion_sortie === 'suivi', RULES.gestion_sortie);
check(RULES.gestion_olinvest ? 'gestion Olinvest : 20 % à 1R, 50 % à 5R, BE à 1R' : 'TP1 à 2R minimum', RULES.gestion_olinvest ? RULES.tp1_r === 1 && RULES.tp1_part === 0.2 && RULES.tp2_r === 5 && RULES.tp2_part === 0.5 && RULES.be_r === 1 : RULES.tp1_r >= 2, JSON.stringify({ tp1: RULES.tp1_r, p1: RULES.tp1_part, tp2: RULES.tp2_r, p2: RULES.tp2_part, be: RULES.be_r }));
check('exécution : compte démo seulement', EXEC.demo_seulement !== false && !EXEC.compte_reel);
check('exécution : risque 1 %', EXEC.risque_pct === 1, String(EXEC.risque_pct));
check('règle des 2 stops retirée', EXEC.stop_apres_sl_consecutifs === undefined);
const V = lire('veille.js'), SC = lire('scan.js'), EX = lire('executor.js'), CTX = lire('context.js'), PAGE = lire('scanner/index.html');
const lim = (V.match(/LIMITE_JOUR = ([\d.]+)/) || [])[1];
check('perte max du jour identique (veille / démo)', +lim === EXEC.perte_max_jour_pct, `veille ${lim} %, démo ${EXEC.perte_max_jour_pct} %`);

/* ---------- 3. annonces : même fenêtre partout (1 h avant, 15 min après, 30 min après la Fed) ---------- */
check('scan : 60 min avant une annonce', /NEWS_BEFORE = 60/.test(SC));
/* chaque actif du scan est déclaré partout (données Capital.com, veille, corrélations, démo, backtest, page) */
{ const syms = [...SC.match(/const CFG = \{[\s\S]*?\} \};/)[0].matchAll(/(\w+): \{ name:/g)].map(m => m[1]), SF = lire('scan_fetch.py'), BF = lire('backtest_fetch.py'), CP = lire('capital.py'), EN = lire('engine.js');
  for (const s of syms) for (const [nom, ok] of [['scan_fetch', SF.includes(`"${s}": (`)], ['backtest_fetch', BF.includes(`"${s}": (`)], ['capital.py', CP.includes(`"${s}": ([`)], ['veille', new RegExp(`${s}: \\['`).test(V)], ['corrélations', new RegExp(`${s}: \\[\\['`).test(EN)], ['démo', (EXEC.actifs_autorises || []).includes(s)], ['page scanner', PAGE.includes(`['${s}',`)]])
    check(`${s} déclaré dans ${nom}`, ok, 'absent'); }
check('apprentissage : alerte Telegram si une règle change', /regles_notif\.js \/tmp\/rules_avant\.json/.test(lire('.github/workflows/backtest.yml')) && /cp signals\/rules\.json \/tmp\/rules_avant\.json/.test(lire('.github/workflows/backtest.yml')));
check('suivi : rejoué depuis le stop initial (pas de faux break-even sur une mèche antérieure)', /let st = 0, sl = s\.stop_initial/.test(SC));
check('suivi clôturé → position démo fermée', /EX\.fermerPosition\(s\.cle, s\.t\)/.test(SC) && /CAPX\.fermer\(id\)/.test(EX) && /async function fermer\(dealId\)/.test(lire('capital_exec.js')));
check('démo : break-even = prix d\'exécution + spread + frais', /M\.spread \* 1\.1/.test(EX) && /deplacerStop\(s\.cle, s\.stop_courant, s\.etapes === 1/.test(SC));
check('trade en sens inverse : trade initial conservé (mode couverture), 0,5 %, TP1 1R 50 % + BE, 1re cible', /BE_R = 1; TP1_R = 1; TP1_PART = 0\.5; CIB = CIB\.slice\(0, 1\); RF\.facteur = Math\.min\(RF\.facteur, 0\.5\)/.test(V) && /hedgingMode: true/.test(EX) && !/if \(OP\)/.test(V));
check('contre-tendance H4 : signalée et gérée vite tant que l\'apprentissage ne la coupe pas', /FZ\.htf_contre && !CONTRE_ACTIF/.test(SC) && /V0\.htf_contre && !CONTRE_ACTIF/.test(V) && /V0\.htf_contre \? \{ tendance: true \}/.test(V) && /contre_tendance: CONTRE_ACTIF/.test(lire('backtest.js')));
check('géopolitique : veille 30 min, briefing, risque réduit, trades ouverts sécurisés', fs.existsSync(path.join(RACINE, 'geopol.py')) && /cron: "7,37/.test(lire('.github/workflows/geopol.yml')) && /data\["geopolitique"\]/.test(lire('scan_fetch.py')) && /geoOuverts\(msgs, moves\)/.test(SC) && /s\.geo_be_t && b\.t >= s\.geo_be_t/.test(SC) && /risque géopolitique \$\{GEO\.niveau\}/.test(V));
check('démo alignée sur le suivi : TP1 au prix du signal, TP1 encaissé au marché, BE jamais plus serré que le suivi', /plan\.e \+ dir \* sig\.tp1_r \* Math\.abs\(plan\.e - plan\.sl\)\)\.toFixed\(d\)/.test(EX) && /pTP1 && tp1Pris/.test(EX) && /lvlSuivi = niveauSuivi - dir \* M\.spread \/ 2/.test(EX) && /s\.etapes === 1 && !s\.tp2_pris, !!s\.tp1_pris, !!s\.tp2_pris\)/.test(SC) && /pTP2 && tp2Pris/.test(EX));
{ const FRA = require(path.join(RACINE, 'frais.js'));
  const d1 = FRA.decision({ R: 367, spread: 50, prime: 117, etoiles: 4, cibleRR: 3, anormal: true }), d2 = FRA.decision({ R: 367, spread: 50, prime: 117, etoiles: 5, cibleRR: 3, anormal: true }), d3 = FRA.decision({ R: 100, spread: 50, prime: 30, etoiles: 5, cibleRR: 6, anormal: true }), d4 = FRA.decision({ R: 400, spread: 5, prime: 1, etoiles: 4, cibleRR: 2 }), d5 = FRA.decision({ R: 100, spread: 40, prime: 1, etoiles: 4, cibleRR: 3 });
  check('frais : spread anormal 0,45R refusé en 4★, pris à 0,5 % en 5★, refusé au-delà de 0,6R ; spread normal jamais compté (seulement au break-even)', !d1.ok && d2.ok && d2.facteur === 0.5 && !d3.ok && d4.ok && d4.facteur === 1 && d5.ok && d5.facteur === 1 && d5.taille > 0.98, JSON.stringify([d1.ok, d2.facteur, d3.ok, d4.facteur, d5.ok]));
  check('spread : plus de stop élargi ni de TP1 réduit sur la démo, lot affiché sans spread', !/stop = stop - dir \* spr/.test(EX) && !/- dir \* spr\)/.test(EX) && !/risk \/ \(risk \+ FR\.spread\)/.test(V) && /M\.spread \* 1\.1/.test(EX));
  check('veille : tout le dossier signals est enregistré (sinon ordre perdu)', /git add -A signals/.test(lire('.github/workflows/veille.yml')) && /--autostash/.test(lire('.github/workflows/veille.yml')));
  check('frais : branchés sur la veille et la démo', /FRA\.decision\(/.test(V) && /CAPX\.taille\(sig\.epic, risque, R \+ prime, fx\)/.test(EX) && /frais\.js'\)\.apprendre/.test(SC)); }
{ const CC = lire('ctrader_comptes.js'), EJ = JSON.parse(lire('execution.json')), cpt = EJ.comptes_ctrader || [];
  check('comptes cTrader : Alpine seul (annonces, sens inverse en gestion contre-tendance), PTB retiré', !cpt.some(a => a.compte === 49663471) && cpt.some(a => a.compte === 49822512 && a.fermer_avant_annonce_min >= 6 && a.inverse_autorise === true && (a.symboles.GER40 || []).includes('DAXEUR')) && /inverse && !sig\.contre_trade/.test(CC));
  check('comptes cTrader : branchés sur la veille (ordres) et le scan (stops, fermetures, contrôles)', /CTX\.executer\(OBST_ALP \? \{ \.\.\.rec, risque_facteur[^}]*\} : rec/.test(V) && /CTX\.deplacer\(s\.cle, s\.t/.test(SC) && /CTX\.fermer\(s\.cle, s\.t\)/.test(SC) && /CTX\.controles\(/.test(SC) && /perteJour > limJour/.test(CC) && /plancher/.test(CC));
  check('comptes cTrader : module chargeable', (() => { try { require(path.join(RACINE, 'ctrader_comptes.js')); return true; } catch (e) { return false; } })()); }
check('canaux Telegram : lecture chiffrée (dépôt public), confluences dans les alertes, jamais exécutés', /Fernet/.test(lire('canaux.py')) && !/print\(.*texte/.test(lire('canaux.py')) && /python canaux\.py/.test(lire('scan_boucle.sh')) && /canauxZone\(sym/.test(SC) && /canauxOuverts\(msgs\)/.test(SC) && !/canaux/.test(lire('executor.js')) && !/canaux/.test(lire('ctrader_comptes.js')));
{ const W = lire('.github/workflows/alerte-tv.yml');
  check('alertes TradingView : verdict + veille si pertinente, texte jamais injecté dans le shell', /if \(TV\) return modeTV\(\)/.test(SC) && /TVR\.push/.test(SC) && /MESSAGE: \$\{\{ github\.event\.client_payload\.message/.test(W) && !/run:[^\n]*client_payload/.test(W) && fs.existsSync(path.join(RACINE, 'relais-tradingview', 'worker.js')) && fs.existsSync(path.join(RACINE, 'alerte_tv.js'))); }
check('positions manuelles cTrader : surveillées (SDO, risque, paliers, annonces, limite du jour, canaux) + stop de secours après 10 min', /async function surveillerManuelles/.test(SC) && /surveillerManuelles\(msgs\)/.test(SC) && /10 \* 6e4 && !S\.f\.sl_place/.test(SC) && /0\.01 \* p\.solde/.test(SC) && /positionsManuelles/.test(lire('ctrader_comptes.js')) && /startsWith\('SDO'\)\)/.test(lire('ctrader_comptes.js')));
check('apprentissage : bilan hebdo envoyé même sans changement, rattrapage si le cron du samedi ne passe pas', /aucune règle modifiée, la méthode actuelle/.test(lire('regles_notif.js')) && /gh workflow run backtest\.yml/.test(lire('scan_boucle.sh')));
check('2e entrée : zone réarmée une fois après un stop si elle n\'est pas cassée, et seulement si tout est aligné (zone mitigée)', /h\.issue === 'stop'/.test(SC) && /dejaRearme/.test(SC) && /mitigee && \(ETz\.n < 5/.test(SC) && /\bre\|\$\{sym\}/.test(SC));
check('stop Fibonacci par actif (or 0,764, autres 0,886) si 2R et pas d\'obstacle majeur', /f764: lv\(0\.764\)/.test(SC) && /S\.symbole === 'XAUUSD' \? 'f764' : 'f886'/.test(V) && /loin >= 2 \* nr && !bloque/.test(V));
check('scan : pas de journée Fed bloquée', !/nyDay\(e\.t\) === nyDay\(now\)/.test(SC));
check('veille : 60 min avant / 30 min après', /a - 60 \* 6e4 && Date\.now\(\) <= a \+ 30 \* 6e4/.test(V));
check('démo : 60 min avant / 30 min après', /a - 60 \* 6e4 && now <= a \+ 30 \* 6e4/.test(EX));
check('page scanner : 60 min avant', /pas_de_trade_avant_min:60/.test(PAGE));
check('page scanner : pas de journée Fed bloquée', /const fed=null/.test(PAGE));
check('dashboard (context.js) : 60 min avant', /pas_de_trade_avant_min: 60/.test(CTX));

/* ---------- 4. circuit complet simulé ---------- */
fs.mkdirSync(path.join(TMP, 'signals'), { recursive: true });
for (const f of fs.readdirSync(RACINE).filter(f => f.endsWith('.js') || f === 'execution.json')) fs.copyFileSync(path.join(RACINE, f), path.join(TMP, f));
fs.writeFileSync(path.join(TMP, 'signals/rules.json'), JSON.stringify({ ...RULES, mode_qualite: false }));
for (const f of ['history.json', 'executions.json']) fs.writeFileSync(path.join(TMP, 'signals', f), '[]');
fs.writeFileSync(path.join(TMP, 'signals/etat.json'), '{}');

/* données simulées : or, prix qui revient dans une demand puis repart (CHoCH) */
const SDO = require(path.join(TMP, 'sdo.js'));
let seed = 9; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(6.2832 * rnd());
const now = Date.now(), h1 = []; let p = 2650; const t0 = Math.floor(now / 36e5) * 36e5 - 1200 * 36e5;
for (let i = 0; i < 1200; i++) { const o = p, c = o * Math.exp(g() * 0.0025 + Math.sin(i / 90) * 0.0006); h1.push([t0 + i * 36e5, o, Math.max(o, c) * 1.001, Math.min(o, c) * 0.999, c]); p = c; }
const B = h1.map(a => ({ t: a[0], o: a[1], h: a[2], l: a[3], c: a[4] })), sd = SDO.analyze(B, B[B.length - 1].c), z = sd.zones.find(x => x.type === 'demand');
check('moteur : zones détectées', !!z);
if (z) {
  const m5 = [], n = 120, t5 = Math.floor(now / 3e5) * 3e5 - (n - 1) * 3e5; let q = z.hi + sd.atr * 2.5;
  for (let i = 0; i < n; i++) { const o = q, c = i < 100 ? o - sd.atr * 2.6 / 100 + Math.sin(i / 3) * sd.atr * 0.08 : i < 113 ? o - sd.atr * 0.06 : o + sd.atr * 0.14; m5.push([t5 + i * 3e5, o, Math.max(o, c) + sd.atr * 0.03, Math.min(o, c) - sd.atr * 0.03, c]); q = c; }
  m5[m5.length - 1][4] = (z.lo + z.hi) / 2; m5[m5.length - 1][3] = Math.min(m5[m5.length - 1][3], z.lo + 0.1);
  const IN = { maintenant: now, fenetre: 'kill zone de Londres', setups: true, actifs_scannes: ['XAUUSD'], sessions: [{ k: 'londres', nom: 'kill zone de Londres', debut: now - 6e5, fin: now + 3 * 36e5, setups: true }],
    actifs: { XAUUSD: { m5, h1, decimales: 2, decalage: 0, source: 'Capital.com', epic: 'GOLD' } }, annonces: [], correlations: {},
    contexte: { actifs: { XAUUSD: { biais: { score: 0.5 }, gamma: { murs: [] }, prix_reference: m5[m5.length - 1][4] }, EURUSD: { prix_reference: 1.08 } } } };
  fs.writeFileSync(path.join(TMP, 'in.json'), JSON.stringify(IN));
  /* scan : on intercepte l'envoi de la veille (dispatch GitHub) pour récupérer le signal transmis */
  const hook = `const _f=global.fetch;global.fetch=async(u,o)=>{if(String(u).includes('veille.yml')){require('fs').appendFileSync('veille_sigs.txt',JSON.parse(o.body).inputs.signal+'\\n');return{ok:true,status:204,json:async()=>({})}}return{ok:false,status:404,json:async()=>({})}};`;
  fs.writeFileSync(path.join(TMP, 'scan_hook.js'), hook + `process.argv[2]='in.json';require('./scan.js');`);
  let sortie = '';
  try { sortie = execFileSync(process.execPath, ['scan_hook.js'], { cwd: TMP, env: { ...process.env, TELEGRAM_TOKEN: '', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'verif/verif' }, stdio: 'pipe', timeout: 60000 }).toString(); }
  catch (e) { check('scan sans erreur', false, String(e.stderr || e.message).slice(0, 200)); }
  const sigsF = path.join(TMP, 'veille_sigs.txt'), SIGS = fs.existsSync(sigsF) ? fs.readFileSync(sigsF, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
  for (const S0 of SIGS) for (const k of ['epic', 'source', 'obstacles', 'liq', 'atr', 'fin_veille', 'lots', 'usd', 'annonces', ...(S0.type === 'ZONE' ? ['variables'] : [])])
    check(`signal ${S0.type || '?'} transmis à la veille : ${k}`, S0[k] != null, 'manquant');
  const S = SIGS.find(x => x.type === 'ZONE');
  check('scan : zone détectée et veille lancée', !!S, 'aucun signal de zone transmis à la veille');
  if (S) {
    fs.writeFileSync(path.join(TMP, 'veille_sig.json'), JSON.stringify(S));
    /* veille simulée : prix M1 Capital.com stables dans le temps (repli dans la zone puis mèche qui balaie la liquidité au-delà du stop, clôture au-dessus, cassure = CHoCH, puis FVG M5 ; valable en « stop au-delà » comme en « attendre le sweep ») */
    const lo = S.zone[0], hi = S.zone[1], mid = (lo + hi) / 2, a = S.atr || 5, dS = S.sens === 'ACHAT' ? 1 : -1;
    const vhook = `let fake=Date.now();Date.now=()=>fake;global.setTimeout=(f,ms)=>{fake+=ms;setImmediate(f)};
global.fetch=async(u,o)=>{const R=(s,j)=>({ok:s<300,status:s,headers:{get:()=>'t'},json:async()=>j});
 if(u.includes('/session'))return R(200,{});
 if(u.includes('/prices/')){const arr=[],T0m=Math.floor(${S.t}/6e4)*6e4-5*6e4,W=${(hi - lo)},D=${dS};const EX=${dS > 0 ? lo - Math.min(0.05 * (hi - lo), 0.5 * (lo - S.stop)) : hi + Math.min(0.05 * (hi - lo), 0.5 * (S.stop - hi))},H=${mid}+D*0.1*W;const P=j=>j<0?${mid}+D*0.2*W:j<=5?${mid}+D*(0.2*W-j*0.06*W):j<=8?${mid}-D*0.1*W+D*(j-5)*0.0667*W:j<=14?H+(EX-H)*(j-8)/6:EX+D*(j-14)*0.12*W;for(let i=200;i>=0;i--){const t=Math.floor((fake-i*6e4)/6e4)*6e4;const jj=Math.round((t-T0m)/6e4),p=P(jj),SW=jj===14;const HI=SW&&D<0?${Math.max(hi, S.stop) + 0.8 * a}:p+${a * 0.03},LO=SW&&D>0?${Math.min(lo, S.stop) - 0.8 * a}:p-${a * 0.03};arr.push({snapshotTimeUTC:new Date(t).toISOString().slice(0,19),openPrice:{bid:p-.05,ask:p+.05},highPrice:{bid:HI,ask:HI},lowPrice:{bid:LO,ask:LO},closePrice:{bid:p,ask:p+.05}})}return R(200,{prices:arr})}
 if(u.endsWith('/accounts'))return R(200,{accounts:[{accountId:'334380963688952094',preferred:false,currency:'USD',balance:{balance:5000,available:5000}},{accountId:'334673768789389598',preferred:true,currency:'USD',balance:{balance:50000,available:50000}}]});
 if(u.includes('/markets/'))return R(200,{dealingRules:{minDealSize:{value:0.01},minSizeIncrement:{value:0.01}},instrument:{currency:'USD',marginFactor:5},snapshot:{bid:${mid},offer:${mid + 0.1}}});
 if(u.endsWith('/positions')&&o&&o.method==='POST'){require('fs').appendFileSync('ordres.txt',o.body+'\\n');return R(200,{dealReference:'ref'})}
 if(u.includes('/confirms/'))return R(200,{dealStatus:'ACCEPTED',level:${mid},affectedDeals:[{dealId:'D'+Math.random()}]});
 return R(404,{})};
const _l=console.error;console.error=(...x)=>{if(x[0]==='[message]')require('fs').appendFileSync('messages.txt',x.slice(1).join(' ')+'\\n---\\n');_l(...x)};
process.argv[2]=require('fs').readFileSync('veille_sig.json','utf8');require('./veille.js');`;
    fs.writeFileSync(path.join(TMP, 'veille_hook.js'), vhook);
    /* la veille affiche seulement la 1re ligne d'un message : on remplace pour tout capter */
    fs.writeFileSync(path.join(TMP, 'veille.js'), fs.readFileSync(path.join(TMP, 'veille.js'), 'utf8').replace("console.error('[message]', text.split('\\n')[0])", "console.error('[message]', text)"));
    try { execFileSync(process.execPath, ['veille_hook.js'], { cwd: TMP, env: { ...process.env, TELEGRAM_TOKEN: '', CAPITAL_API_KEY: 'a', CAPITAL_IDENTIFIER: 'b', CAPITAL_API_PASSWORD: 'c', VERIF_SANS_KZ: '1', VERIF_ENTREE: 'choch_m1' }, stdio: 'pipe', timeout: 60000 }); }
    catch (e) { check('veille sans erreur', false, String(e.stderr || e.message).slice(0, 200)); }
    const MSG = fs.existsSync(path.join(TMP, 'messages.txt')) ? fs.readFileSync(path.join(TMP, 'messages.txt'), 'utf8') : '';
    const buy = MSG.split('---').find(m => /BUY NOW|SELL NOW/.test(m)) || '';
    check('veille : signal BUY/SELL NOW envoyé', !!buy, MSG.split('\n')[0] || 'aucun message');
    if (buy) {
      check('message : actif et lot en 1re ligne', /NOW · XAUUSD · [\d.]+ lot/.test(buy.split('\n')[0]), buy.split('\n')[0]);
      check('message : TP1 au bon niveau', RULES.gestion_olinvest ? /TP1 .*\(1R\) : fermer 20 %/.test(buy) && /TP2 .*\(5R\) : fermer 50 %/.test(buy) : /TP1 .*\(2R\)/.test(buy));
      check('message : break-even annoncé', RULES.gestion_olinvest ? /stop au break-even/.test(buy) : new RegExp(`à ${String(RULES.be_r).replace('.', ',')}R`).test(buy));
      check('message : cibles listées', /Cibles/.test(buy));
      check('message : pas d\'ancien plan (TP1 à 1R)', !/: 1R, 25 %/.test(buy));
      check('message : source Capital.com', /Prix Capital\.com/.test(buy));
    }
    const conf = fs.existsSync(path.join(TMP, 'signals/confirmes')) ? fs.readdirSync(path.join(TMP, 'signals/confirmes')) : [];
    check('signal confirmé enregistré pour le suivi', conf.length > 0);
    if (conf.length) {
      const r = JSON.parse(fs.readFileSync(path.join(TMP, 'signals/confirmes', conf[0]), 'utf8'));
      check('suivi : gestion « suivi »', r.gestion === 'suivi', r.gestion);
      check('suivi : cibles ≥ 2R', (r.cibles || []).length > 0 && r.cibles.every(c => c.rr >= 2));
      check('suivi : break-even et TP1 transmis', r.be_r === RULES.be_r && r.tp1_r === RULES.tp1_r && r.tp1_part === RULES.tp1_part);
    }
    const ORD = fs.existsSync(path.join(TMP, 'ordres.txt')) ? fs.readFileSync(path.join(TMP, 'ordres.txt'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    const auto = MSG.split('---').map(m => m.trim()).find(m => m.startsWith('🤖')) || '';
    check('démo : ordre automatique passé', /ordre passé/.test(auto), auto.split('\n')[0]);
    check(RULES.gestion_olinvest ? 'démo : trois positions (TP1 20 % + TP2 50 % + reste)' : 'démo : deux positions (TP1 + reste)', ORD.length >= (RULES.gestion_olinvest ? 3 : 2), `${ORD.length} ordre(s)`);
    if (RULES.gestion_olinvest && ORD.length >= 3) { const tot = ORD.reduce((a, o) => a + o.size, 0), tps = ORD.map(o => o.profitLevel).filter(x => x != null); check('démo : TP2 à 5R et répartition 20/50/30', tps.length === 3 && Math.abs(Math.min(...ORD.map(o => o.size)) / tot - 0.2) < 0.05, JSON.stringify(ORD.map(o => [o.size, o.profitLevel]))); }
    check('démo : même stop sur les deux positions', new Set(ORD.map(o => o.stopLevel)).size === 1);
    /* 2e veille simulée : entrée « rejet M15 + pullback » (règle du 15/12) — le prix touche la zone, une M15 clôture dehors, retour à l'ordre limite, puis départ */
    for (const f of ['messages.txt', 'ordres.txt']) try { fs.unlinkSync(path.join(TMP, f)); } catch (e) { }
    try { fs.rmSync(path.join(TMP, 'signals/confirmes'), { recursive: true, force: true }); } catch (e) { }
    for (const f of ['signals/executions.json', 'signals/executions_ct.json']) try { fs.unlinkSync(path.join(TMP, f)); } catch (e) { }
    const P2 = `const O=x=>D>0?${hi}+x*W:${lo}-x*W,I=y=>D>0?${hi}-y*W:${lo}+y*W;const P=j=>j<0?O(0.3):j<=10?I(0.5*j/10):j<=20?O(0.6*(j-10)/10):j<=40?O(0.6):j<=45?I(0.3*(j-40)/5):j<=47?I(0.3):O(0.15*(j-47));`;
    fs.writeFileSync(path.join(TMP, 'veille_hook2.js'), vhook.replace(/const P=j=>[^;]*;/, P2).replace(/SW=jj===14/, 'SW=false'));
    try { execFileSync(process.execPath, ['veille_hook2.js'], { cwd: TMP, env: { ...process.env, TELEGRAM_TOKEN: '', CAPITAL_API_KEY: 'a', CAPITAL_IDENTIFIER: 'b', CAPITAL_API_PASSWORD: 'c', VERIF_SANS_KZ: '1', VERIF_ENTREE: 'rejet_m15' }, stdio: 'pipe', timeout: 60000 }); }
    catch (e) { check('veille rejet M15 sans erreur', false, String(e.stderr || e.message).slice(0, 200)); }
    const MSG2 = fs.existsSync(path.join(TMP, 'messages.txt')) ? fs.readFileSync(path.join(TMP, 'messages.txt'), 'utf8') : '';
    const buy2 = MSG2.split('---').find(m => /BUY NOW|SELL NOW/.test(m)) || '';
    if ((RULES.entree || {}).mode === 'rejet_m15') check('entrée rejet M15 + pullback : signal envoyé au retour du prix sur l\'ordre limite', !!buy2 && !/parti sans pullback/.test(MSG2.split('---').find(m => /NOW/.test(m)) || ''), (MSG2.split('\n')[0] || 'aucun message').slice(0, 160));
    const ORD2 = fs.existsSync(path.join(TMP, 'ordres.txt')) ? fs.readFileSync(path.join(TMP, 'ordres.txt'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    if ((RULES.entree || {}).mode === 'rejet_m15') check('entrée rejet M15 + pullback : ordres passés avec le stop de zone', ORD2.length >= 2 && ORD2.every(o => Math.abs(o.stopLevel - S.stop) < Math.abs(S.stop) * 2e-4 + 0.02), JSON.stringify(ORD2.map(o => o.stopLevel)) + ' / stop ' + S.stop);
    /* 3e veille simulée : entrée « rejet M15 confirmé » (règle active du 15/12 après-midi) — rejet de la zone en M15, puis M15 suivante au-delà du plus haut du rejet */
    for (const f of ['messages.txt', 'ordres.txt', 'signals/executions.json', 'signals/executions_ct.json']) try { fs.unlinkSync(path.join(TMP, f)); } catch (e) { }
    try { fs.rmSync(path.join(TMP, 'signals/confirmes'), { recursive: true, force: true }); } catch (e) { }
    const P3 = `const O=x=>D>0?${hi}+x*W:${lo}-x*W,I=y=>D>0?${hi}-y*W:${lo}+y*W;const P=j=>j<0?O(0.3):j<=5?I(0.5*j/5):j<=22?I(0.5):j<=40?O(0.2+0.01*(j-23)):O(0.37+0.05*(j-40));`;
    /* sortie de zone puis mèches qui retouchent la zone (minutes 23 à 40) : quelle que soit la grille M15, une bougie touche la zone et clôture dehors */
    const WK = c => `(jj>=23&&jj<=40?(D>0?Math.min(${c},I(0.1)):Math.max(${c},I(0.1))):${c})`;
    fs.writeFileSync(path.join(TMP, 'veille_hook3.js'), vhook.replace(/const P=j=>[^;]*;/, P3).replace(/SW=jj===14/, 'SW=jj===10').replace('highPrice:{bid:HI,ask:HI}', `highPrice:{bid:${dS < 0 ? WK('HI') : 'HI'},ask:${dS < 0 ? WK('HI') : 'HI'}}`).replace('lowPrice:{bid:LO,ask:LO}', `lowPrice:{bid:${dS > 0 ? WK('LO') : 'LO'},ask:${dS > 0 ? WK('LO') : 'LO'}}`));
    try { execFileSync(process.execPath, ['veille_hook3.js'], { cwd: TMP, env: { ...process.env, TELEGRAM_TOKEN: '', CAPITAL_API_KEY: 'a', CAPITAL_IDENTIFIER: 'b', CAPITAL_API_PASSWORD: 'c', VERIF_SANS_KZ: '1', VERIF_ENTREE: 'rejet_m15_confirme', VERIF_STOP: 'zone' }, stdio: 'pipe', timeout: 60000 }); }
    catch (e) { check('veille rejet M15 confirmé sans erreur', false, String(e.stderr || e.message).slice(0, 200)); }
    const MSG3 = fs.existsSync(path.join(TMP, 'messages.txt')) ? fs.readFileSync(path.join(TMP, 'messages.txt'), 'utf8') : '';
    const buy3 = MSG3.split('---').find(m => /BUY NOW|SELL NOW/.test(m)) || '';
    check('règle active : entrée « rejet M15 confirmé », stop zone ; BTC en « M5 confirmé + stop resserré » (19/12)', (RULES.entree || {}).mode === 'rejet_m15_confirme' && (RULES.entree || {}).stop === 'zone' && JSON.stringify((RULES.entree || {}).par_actif) === '{"BTCUSD":{"mode":"rejet_m5_confirme","stop":"affine"}}' && JSON.stringify((RULES.entree || {}).sans_asie_utc) === '[0,7]' && /ENTREE\.par_actif\[S\.symbole\]/.test(V), JSON.stringify(RULES.entree));
    /* même scénario rejoué avec la règle active (M5 confirmé, stop resserré) : signal envoyé, stop plus serré que le stop de zone */
    try { fs.rmSync(path.join(TMP, 'messages.txt'), { force: true }); fs.rmSync(path.join(TMP, 'ordres.txt'), { force: true }); execFileSync(process.execPath, ['veille_hook3.js'], { cwd: TMP, env: { ...process.env, TELEGRAM_TOKEN: '', CAPITAL_API_KEY: 'a', CAPITAL_IDENTIFIER: 'b', CAPITAL_API_PASSWORD: 'c', VERIF_SANS_KZ: '1', VERIF_ENTREE: 'rejet_m5_confirme', VERIF_STOP: 'affine' }, stdio: 'pipe', timeout: 60000 }); } catch (e) { check('veille rejet M5 confirmé sans erreur', false, String(e.stderr || e.message).slice(0, 200)); }
    { const M5m = fs.existsSync(path.join(TMP, 'messages.txt')) ? fs.readFileSync(path.join(TMP, 'messages.txt'), 'utf8') : '', b5 = M5m.split('---').find(m => /BUY NOW|SELL NOW/.test(m)) || '';
      const O5 = fs.existsSync(path.join(TMP, 'ordres.txt')) ? fs.readFileSync(path.join(TMP, 'ordres.txt'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
      check('entrée rejet M5 confirmé : signal envoyé, marqué « Confirmé en M5 », stop resserré (pas plus loin que le stop de zone)', /Confirmé en M5/.test(b5) && O5.length >= 1 && O5.every(o => Math.abs(o.stopLevel - S.entree) <= Math.abs(S.stop - S.entree) + 1e-9), (M5m.split('\n')[0] || 'aucun message').slice(0, 160) + ' / ' + JSON.stringify(O5.map(o => o.stopLevel))); }
    check('entrée rejet M15 confirmé : signal envoyé, marqué « Confirmé en M15 »', /Confirmé en M15/.test(buy3), (MSG3.split('\n')[0] || 'aucun message').slice(0, 160));
    const ORD3 = fs.existsSync(path.join(TMP, 'ordres.txt')) ? fs.readFileSync(path.join(TMP, 'ordres.txt'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
    check('entrée rejet M15 confirmé : ordres passés avec le stop de zone', ORD3.length >= 2 && ORD3.every(o => Math.abs(o.stopLevel - S.stop) < Math.abs(S.stop) * 2e-4 + 0.02), JSON.stringify(ORD3.map(o => o.stopLevel)) + ' / stop ' + S.stop);
    check('test obstacle : TP1 (50 %) juste avant l\'obstacle (−0,1R) s\'il est à 1,2R ou plus, sinon 1R fixe, puis BE', /if \(OBST_TEST && SUIVI\) \{ const rO = rr\(OBST_TEST\.p\); OLV = null; TP1_R = rO >= 1\.2 \? \+\(rO - 0\.1\)\.toFixed\(2\) : 1; TP1_PART = 0\.5; BE_R = TP1_R; \}/.test(V), 'absent');
    check('test obstacle avant 2R : démo, et Alpine seulement pour les actifs de rules.obstacle_alpine (21/12, Pierre), jamais les comptes de test', RULES.obstacle_test_demo === true && /if \(!OBST_TEST \|\| OBST_ALP\) try \{ const CTX = require\('\.\/ctrader_comptes\.js'\)/.test(V) && /if \(!OBST_TEST\) for \(const P of/.test(V) && /obstacle_test: OBST_TEST/.test(V), 'garde-fou Alpine absent');
    check('session asiatique : or et EUR/USD autorisés, autres actifs bloqués, garde-fou du samedi', JSON.stringify((RULES.entree || {}).asie_autorisee) === '["XAUUSD","EURUSD"]' && /!\(ENTREE\.asie_autorisee \|\| \[\]\)\.includes\(S\.symbole\)/.test(V) && /asie_autorisee_depuis/.test(lire('regles_notif.js')), JSON.stringify((RULES.entree || {}).asie_autorisee));
    check('session asiatique : pas d\'entrée entre 4 h et 11 h (La Réunion)', /sans_asie_utc/.test(V) && /getUTCHours\(\)/.test(V) && /session asiatique/.test(V));
  }
}

/* ---------- 5. OPR : mêmes informations que les signaux de zone ---------- */
check('OPR : source, cibles et liquidité transmises à la veille', /Object\.assign\(rec, extrasVeille\(sym, P_\.dir\)\)/.test(SC));
check('zone : obstacles transmis à la veille', /obstacles: \[\.\.\.sd\.zones/.test(SC));

/* ---------- bilan ---------- */
if (!process.env.GARDER) fs.rmSync(TMP, { recursive: true, force: true });
/* règle IV haute (14/12) : sortie complète à 3R, break-even à 1R, hors contre-tendance ; IV rafraîchie par la boucle */
{ const BL = lire('scan_boucle.sh');
  check('IV haute : règle présente dans la veille (3R, BE 1R)', /ivHaute\(S\.symbole\)/.test(V) && /IVH && SUIVI && !CONTRE\) \{ BE_R = 1; TP1_PART = 0; CIB = \[\{ p: \+\(e \+ dir \* 3 \* risk\)/.test(V), 'bloc IV absent ou modifié');
  check('IV haute : seuil 1,15 × médiane 90 j', /iv > 1\.15 \* med/.test(V), 'seuil changé');
  check('IV rafraîchie par la boucle de scan', /iv_fetch\.py signals\/iv\.json/.test(BL), 'scan_boucle ne met plus l\'IV à jour');
  check('IV haute : TP courtier = dernière cible (3R)', /sig\.cibles\[sig\.cibles\.length - 1\]\.p/.test(EX), 'executor ne pose plus le TP sur la dernière cible');
  try { const IVJ = JSON.parse(fs.readFileSync('signals/iv.json', 'utf8')); check('IV : données récentes (< 2 jours)', Date.now() - (IVJ._le || 0) < 2 * 864e5, 'signals/iv.json trop ancien'); } catch (e) { check('IV : fichier signals/iv.json (créé au prochain passage de la boucle)', true, ''); } }
/* comptes Capital.com séparés (14/12) : le bot principal reste sur « Account », le module intraday sur « Test Olinvest » */
{ const EXC = JSON.parse(lire('execution.json')), CE = lire('capital_exec.js'), IL = fs.existsSync('intraday/olinvest_live.js') ? lire('intraday/olinvest_live.js') : '';
  check('Capital : compte du bot principal imposé (plus le compte « préféré »)', !!EXC.capital_compte_id && /compteCible\(\)/.test(CE) && /PUT/.test(CE), 'capital_exec ne bascule plus sur le compte imposé');
  check('Module intraday : compte Test Olinvest distinct du bot principal', EXC.intraday_olinvest && EXC.intraday_olinvest.capital_compte_id && EXC.intraday_olinvest.capital_compte_id !== EXC.capital_compte_id, 'mêmes comptes');
  check('Module intraday : impose son compte avant tout appel Capital', /process\.env\.CAPITAL_ACCOUNT_ID = C\.capital_compte_id;[\s\S]*require\('\.\.\/capital_exec\.js'\)/.test(IL), 'CAPITAL_ACCOUNT_ID non fixé avant le chargement');
  check('Module intraday : refuse tout ordre hors démo / hors Test Olinvest', /!CAP\.estDemo\(\) \|\| String\(acc\.id\) !== String\(C\.capital_compte_id\)/.test(IL), 'garde-fou absent');
  check('Module intraday : stop 5 $, 20 % à 1R, 50 % à 5R', EXC.intraday_olinvest && EXC.intraday_olinvest.stop_dollars === 5 && EXC.intraday_olinvest.gestion.p1 === 0.2 && EXC.intraday_olinvest.gestion.p2 === 0.5 && EXC.intraday_olinvest.gestion.r2 === 5, 'réglages changés');
  check('Module intraday : stop minimum Capital.com géré (stop élargi, taille recalculée, risque identique)', /stoploss\\\.\(minvalue\|maxvalue\)/.test(IL) && /D = D2; reessai = true/.test(IL) && /D \+ \(mk\.prime \|\| 0\)/.test(IL) && /const R = tr\.R \|\| DIST/.test(IL), 'absent');
  check('Module intraday : BE avec spread', /1\.1 \* mk\.spread/.test(IL), 'BE sans spread');
  check('Module intraday : ne touche jamais Alpine ni cTrader', !/ctrader/i.test(IL), 'le module intraday charge cTrader');
  { const AL = (EXC.comptes_ctrader || []).find(a => /Alpine/.test(a.nom)) || {}, CC = lire('ctrader_comptes.js');
    check('Alpine protégé : or, EUR/USD et BTC, gestion 1R25 (19/12), coussin 1/3 de la marge au-dessus du plancher', JSON.stringify(AL.actifs) === '["XAUUSD","EURUSD","BTCUSD"]' && AL.gestion === '1R25' && AL.tampon_pertes === 3 && AL.risque_pct === 1 && AL.perte_max_pct === 6, JSON.stringify({ actifs: AL.actifs, gestion: AL.gestion, tampon: AL.tampon_pertes }));
    check('Alpine olv3 : jambes 20 % à 1R et 50 % à 3R, hors contre-tendance et IV haute', /A\.gestion === 'olv3' && !sig\.contre_trade && !sig\.iv_haute\) sig = \{ \.\.\.sig, tp1_r: 1, tp1_part: 0\.2, tp2_r: 3, tp2_part: 0\.5/.test(CC), 'absent');
    check('Alpine olv3 : stop au BE quand le TP1 est pris, +2R quand le TP2 est pris (jamais en arrière)', /const e1 = parti\('tp1'\) \|\| \(!aTP1 && fav >= 1\), e2 = !g25 && \(parti\('tp2'\)/.test(CC) && /e2 \? rec\.entree \+ dir \* 2 \* R : e1 \? rec\.entree/.test(CC) && /dir \* \(niveau - p\.stopLoss\) > 0/.test(CC), 'absent');
    check('Alpine olv3 : gestion au prix quand les positions ne sont pas découpables (fermeture partielle si possible, BE à 1R, +2R à 3R)', /partiel\(g25 \? 0\.25 : 0\.2, 'olv_p1'\)/.test(CC) && /partiel\(0\.5, 'olv_p2'\)/.test(CC) && /CT\.trendbars\(c, A\.compte, rec\.symbolId, 1/.test(CC), 'absent');
    check('Alpine 1R25 : 25 % à 1R + break-even, pas de 50 % à 3R, le reste suit les cibles (hors contre-tendance et IV haute)', /A\.gestion === '1R25' && !sig\.contre_trade && !sig\.iv_haute\) sig = \{ \.\.\.sig, tp1_r: 1, tp1_part: 0\.25, tp2_r: undefined/.test(CC) && /\['olv3', '1R25'\]\.includes\(r\.gestion_compte\)/.test(CC) && /partiel\(g25 \? 0\.25 : 0\.2, 'olv_p1'\)/.test(CC) && /e2 = !g25 &&/.test(CC), 'absent');
    check('Alpine : coussin anti-plancher appliqué avant le contrôle du plancher', CC.indexOf('A.tampon_pertes') > 0 && CC.indexOf('A.tampon_pertes') < CC.indexOf('trop près de la perte maximale'), 'absent'); }
  { const LB = EXC.limite_bord || {}, LL = fs.existsSync('limite/limite_live.js') ? lire('limite/limite_live.js') : '', SCN = lire('scan.js');
    check('Module ordre limite : compte « Test ordre limit » distinct de tous les autres', LB.capital_compte_id === '334713845129228574' && ![EXC.capital_compte_id, (EXC.intraday_olinvest || {}).capital_compte_id].includes(LB.capital_compte_id), JSON.stringify(LB.capital_compte_id));
    check('Module ordre limite : impose son compte et refuse tout ordre hors démo / hors compte', /process\.env\.CAPITAL_ACCOUNT_ID = C\.capital_compte_id;[\s\S]*require\('\.\.\/capital_exec\.js'\)/.test(LL) && /!CAP\.estDemo\(\) \|\| String\(acc\.id\) !== String\(C\.capital_compte_id\)/.test(LL), 'garde-fou absent');
    check('Module ordre limite : ne touche ni Alpine ni cTrader, et le bot principal ne le charge pas', !/require\([^)]*ctrader/i.test(LL) && !/CT\.|marketOrder|ordre\(/.test(LL.replace(/CAP\.|ICT\./g, '')) && !['veille.js', 'executor.js', 'ctrader_comptes.js'].some(f => /limite_live/.test(lire(f))), 'mélange');
    check('Module ordre limite : stop derrière toute la zone, filtres Asie / kill zone / annonces, limite du jour', /sl = dir > 0 \? lo - 0\.1 \* w : hi \+ 0\.1 \* w/.test(LL) && /sans_asie_utc/.test(LL) && /killzones\(now\)\.avant/.test(LL) && /now >= a - 60 \* 6e4/.test(LL) && /perte_max_jour_pct/.test(LL), 'règle manquante');
    check('Scan : zones transmises au module ordre limite', /zones_limite\.json/.test(SCN), 'absent'); }
  check('DAX : signal toujours envoyé avec le plan manuel Alpine (TP 2R, risque par 0,01 lot)', /S\.symbole === 'GER40' \? \[`👤 DAX sur Alpine EN MANUEL/.test(lire('veille.js')), 'absent');
  { const IV = EXC.indicateur_vwap || {}, VL = fs.existsSync('vwap/vwap_live.js') ? lire('vwap/vwap_live.js') : '';
    check('Module indicateur VWAP : compte « Test indicateur » distinct, garde-fou démo + compte', IV.capital_compte_id === '334751129740325150' && ![EXC.capital_compte_id, (EXC.intraday_olinvest || {}).capital_compte_id, (EXC.limite_bord || {}).capital_compte_id].includes(IV.capital_compte_id) && /process\.env\.CAPITAL_ACCOUNT_ID = C\.capital_compte_id;[\s\S]*require\('\.\.\/capital_exec\.js'\)/.test(VL) && /!CAP\.estDemo\(\) \|\| String\(acc\.id\) !== String\(C\.capital_compte_id\)/.test(VL), 'garde-fou absent');
    check('Module indicateur VWAP : prix cTrader Alpine en lecture seule, aucun ordre cTrader', /CT\.trendbars/.test(VL) && !/marketOrder|amendSL|closePosition/.test(VL), 'ordre cTrader possible');
    check('Module indicateur VWAP : cibles toujours du bon côté de l\'entrée', /filter\(x => dir \* \(x - px\) > 0\)/.test(VL), 'absent');
    { const F = IV.filtres || {}; check('Module indicateur VWAP : filtres du 28/12 (POC du jour ≥ 1R, flux dans le sens de l\'excès sur USD/JPY et BTC, argent pour l\'or), avant toute entrée', F.poc_jour_min_r === 1 && JSON.stringify((F.flux_exces || {}).actifs) === '["USDJPY","BTCUSD"]' && (F.argent_or || {}).actif === true && /dPoc >= F\.poc_jour_min_r/.test(VL) && /dir \* dom < -\(FE\.seuil/.test(VL) && /-dir \* zA < \(FA\.min/.test(VL) && VL.indexOf('dPoc >= F.poc_jour_min_r') < VL.indexOf('await entrer(sym, dir, c, ext, niv, rang, now)'), 'filtre manquant'); } }
  { const AI = EXC.alpha_inverse || {}, AL = fs.existsSync('alpha/alpha_live.js') ? lire('alpha/alpha_live.js') : '';
    check('Module Alpha inversé : compte « Test alpha market » distinct, garde-fou démo + compte, aucun ordre cTrader', AI.capital_compte_id === '334752413935546654' && ![EXC.capital_compte_id, (EXC.intraday_olinvest || {}).capital_compte_id, (EXC.limite_bord || {}).capital_compte_id, (EXC.indicateur_vwap || {}).capital_compte_id].includes(AI.capital_compte_id) && /!CAP\.estDemo\(\) \|\| String\(acc\.id\) !== String\(C\.capital_compte_id\)/.test(AL) && !/marketOrder|amendSL|closePosition/.test(AL), 'garde-fou absent');
    check('Module Alpha inversé : contenu du canal jamais en clair (état chiffré, pas de texte dans les journaux)', /alpha_etat\.enc/.test(AL) && /if \(process\.env\.VERIF\) console\.log\('\[tg\]'/.test(AL) && !/console\.(log|error)\([^)]*texte/.test(AL), 'fuite possible'); }
  check('Veille des canaux : « idée de setup » avec la lecture du bot à chaque nouveau signal, jamais exécutée', /function canauxIdees\(msgs\)/.test(lire('scan.js')) && /canauxIdees\(msgs\)/.test(lire('scan.js')) && !/canauxIdees[\s\S]{0,3000}(executer|EXE\.|marketOrder)/.test(lire('scan.js').slice(lire('scan.js').indexOf('function canauxIdees'), lire('scan.js').indexOf('function canauxIdees') + 3000)), 'absent');
  check('Bilan du samedi des canaux : programmé, rien en clair dans les journaux', fs.existsSync('.github/workflows/bilan-canaux.yml') && /cron: "47 8 \* \* 6"/.test(lire('.github/workflows/bilan-canaux.yml')) && /python canaux\.py > \/dev\/null/.test(lire('.github/workflows/bilan-canaux.yml')) && !/console\.log\(texte/.test(lire('verif/canaux_bilan.js')), 'absent');
  check('Sortie sur retournement : après +1R, rejet M15 confirmé sur une zone opposée → fermeture (démo et Alpine)', /ev = `retournement : rejet M15 confirmé/.test(lire('scan.js')) && /mf >= 1 && OPP\.length/.test(lire('scan.js')), 'absent');
  check('Intraday Olinvest : BE = entrée + frais + 2 à 5 pips selon l\'heure', /const be = \+\(tr\.e \+ tr\.dir \* \(1\.1 \* mk\.spread \+ marge\)\)/.test(lire('intraday/olinvest_live.js')), 'absent');
  check('Intraday Olinvest : TP2 dynamique (avant obstacle entre 2R et 5R, sinon 4R) et stop +2R dès 3R', /o1 = obst\.find\(m => dR\(m\) >= 2 && dR\(m\) <= 5\)/.test(lire('intraday/olinvest_live.js')) && /tr\.lock2/.test(lire('intraday/olinvest_live.js')) && (EXC.intraday_olinvest.gestion || {}).tp2_defaut === 4, 'absent');
  check('Zone écartée ou sortie au BE juste avant une kill zone : reprise possible dès l\'ouverture (scan + veille + module limite)', /function kzReprises\(msgs\)/.test(lire('scan.js')) && /kzReprises\(msgs\)/.test(lire('scan.js')) && /zones_kz/.test(lire('veille.js')) && /!h\.kz_be_t/.test(lire('scan.js')) && /contact remis à l'ouverture/.test(lire('limite/limite_live.js')) && /ETAT\.reprises/.test(lire('limite/limite_live.js')), 'absent');
  check('Workflows : un push refusé ne fait plus échouer l\'enregistrement d\'un ordre (rebase --abort toléré)', !require('fs').readdirSync('.github/workflows').some(f => /rebase --abort 2>\/dev\/null;/.test(lire('.github/workflows/' + f))), 'rebase --abort sans || true');
  check('Zones forcées par Pierre (zones_forcees.json) : reprise sans délai et envoi sur Alpine malgré l\'obstacle, une seule fois', /FORCEES/.test(lire('scan.js')) && /!OBST_TEST && !FORCE/.test(lire('veille.js')) && /f\.utilisee = Date\.now\(\)/.test(lire('veille.js')), 'absent');
  check('Bilan du samedi : chaque signal Olinvest face au module Test Olinvest (pris ou cause du refus)', /function noter\(/.test(lire('intraday/olinvest_live.js')) && /Module Test Olinvest face aux/.test(lire('verif/canaux_bilan.js')), 'absent');
  check('Zone déjà en position : 2e entrée à 0,5 %, jamais de 3e ; plafond de 3 % de risque ouvert (veille, scan, exécuteur démo)', /déjà 2 trades ouverts sur cette zone/.test(lire('scan.js')) && /2e entrée sur une zone déjà en position/.test(lire('veille.js')) && /risque_ouvert_max_pct/.test(lire('veille.js')) && /déjà 2 positions ouvertes sur cette zone/.test(lire('executor.js')) && JSON.parse(lire('signals/rules.json')).risque_ouvert_max_pct === 3, 'absent');
  check('Alpha : hachage du canal gardé en texte (pas de perte de précision) et aucun trade sur un signal de plus de 30 min', /str\(e\.access_hash\)/.test(lire('alpha/lire.py')) && /R\.canal\.map\(String\)/.test(lire('alpha/alpha_live.js')) && /Date\.now\(\) - m\.t > 30 \* 6e4/.test(lire('alpha/alpha_live.js')), 'absent');
  check('Module ordre limite : pas de trade à volatilité implicite haute, pas de pétrole (bilan du 19/12)', /sans_iv_haute !== false/.test(lire('limite/limite_live.js')) && !JSON.parse(lire('execution.json')).limite_bord.actifs.includes('USOIL'), 'absent');
  check('Ordre limite aussi sur les comptes principaux (démo : or, BTC ; Alpine : or) à 0,25 %, 2R minimum, 2 par zone, plafond 3 %', (() => { const V = JSON.parse(lire('execution.json')).limite_bord.vers_principal || {}; return V.actif && V.risque_pct === 0.25 && JSON.stringify(V.alpine) === '["XAUUSD"]' && /avant 2R/.test(lire('limite/vers_principal.js')) && /plafond/.test(lire('limite/vers_principal.js')) && /vers_principal\.js/.test(lire('limite/limite_live.js')) && /CTRADER_ACCESS_TOKEN/.test(lire('.github/workflows/limite-bord.yml')); })(), 'absent');
  { const SN = EXC.sniper || {}, SL = fs.existsSync('sniper/sniper_live.js') ? lire('sniper/sniper_live.js') : '', WF = fs.existsSync('.github/workflows/sniper-scalping.yml') ? lire('.github/workflows/sniper-scalping.yml') : '';
    check('Module sniper (scalping) : démo dédiée uniquement, aucun ordre sans compte renseigné, or/DAX/BTC, risque 0,25 %, limite du jour, une position par actif, boucle relancée',
      SN.risque_pct === 0.25 && JSON.stringify(SN.actifs) === '["XAUUSD","GER40","BTCUSD"]' && /if \(!C\.capital_compte_id\)/.test(SL) && /String\(acc\.id\) !== String\(C\.capital_compte_id\)/.test(SL) && /CAP\.estDemo\(\)/.test(SL)
      && /perte_max_jour_pct/.test(SL) && /ETAT\.ouverts\.some\(o => o\.symbole === sym\)/.test(SL) && !/comptes_ctrader\[0\]\.compte;[\s\S]*CT\.(ouvrir|placer|order)/.test(SL) && /node sniper\/sniper_live\.js/.test(WF) && /gh workflow run sniper-scalping\.yml/.test(WF),
      JSON.stringify({ risque: SN.risque_pct, actifs: SN.actifs })); }
  { const SF = lire('scan_fetch.py'), VE = lire('veille.js'), AB = fs.existsSync('alpine_bougies.js') ? lire('alpine_bougies.js') : '';
    check('Zones et confirmations sur les bougies Alpine (validation) recalées sur Capital.com, repli Capital.com, lecture cTrader sans ordre, session fermée en fin de veille',
      /recaler\(d, ALP\.get\(sym\), dec\)/.test(SF) && /15 \* 60000/.test(SF) && /const al = await m1alpine\(cp\)/.test(VE) && /\.finally\(\(\) => \{ try \{ CTSV && CTSV\.close\(\)/.test(VE)
      && /CT\.trendbars/.test(AB) && !/marketOrder|amendSL|closePosition/.test(AB) && !/marketOrder|amendSL/.test(VE.slice(VE.indexOf('async function m1alpine'), VE.indexOf('async function m1()'))), 'absent'); }
  { const OR = EXC.orb || {}, OL = fs.existsSync('orb/orb_live.js') ? lire('orb/orb_live.js') : '', WO = fs.existsSync('.github/workflows/orb-5min.yml') ? lire('.github/workflows/orb-5min.yml') : '';
    check('Module ORB 5 min : démo « Test ORB » uniquement, séances par actif (BTC Asie+Londres+NY, or et DAX Londres+NY), risque 0,25 %, limite du jour, une position par actif, un essai par jour, boucle relancée',
      OR.capital_compte_id === '334921545452695838' && OR.risque_pct === 0.25 && JSON.stringify(OR.actifs) === '["BTCUSD","GER40","XAUUSD"]' && JSON.stringify(Object.fromEntries(Object.entries(OR.sessions_par_actif || {}).map(([k, v]) => [k, v.map(x => x.h)]))) === '{"BTCUSD":[1,9,15.5],"XAUUSD":[9,15.5],"GER40":[9,15.5]}' && /sessions_par_actif \|\| \{\}\)\[sym\]/.test(OL) && /String\(acc\.id\) !== String\(C\.capital_compte_id\)/.test(OL) && /CAP\.estDemo\(\)/.test(OL)
      && /perte_max_jour_pct/.test(OL) && /ETAT\.ouverts\.some\(o => o\.symbole === sym\)/.test(OL) && /S\.fait = true/.test(OL) && /node orb\/orb_live\.js/.test(WO) && /gh workflow run orb-5min\.yml/.test(WO), JSON.stringify({ actifs: OR.actifs, risque: OR.risque_pct })); }
  { const SC = lire('scan.js'), iM = SC.indexOf('await surveillerManuelles(msgs)'), iW = SC.indexOf('fs.writeFileSync(ETAT_F, JSON.stringify(ETAT))', iM);
    check('Positions manuelles Alpine : alertes mémorisées APRÈS la surveillance (pas de message répété), pas de « sécurise » si le stop est déjà au break-even',
      iM > 0 && iW > iM && iW - iM < 400 && /!\(cle !== 'r2' && p\.stop != null && dir \* \(p\.stop - p\.entree\) >= 0\)/.test(SC) && /S\.r0 = Math\.abs\(p\.entree - p\.stop\)/.test(SC), 'absent'); }
  { const VE = lire('veille.js'), SC = lire('scan.js'), RJ = JSON.parse(lire('signals/rules.json'));
    check('Obstacle avant 2R : Alpine à demi-risque pour or + BTC seulement ; reprise après contact de l\'obstacle sur l\'or (une fois, stop d\'origine, ≤ 24 h, pas de rattrapage)',
      JSON.stringify(RJ.obstacle_alpine && RJ.obstacle_alpine.actifs) === '["XAUUSD","BTCUSD"]' && RJ.obstacle_alpine.risque_facteur === 0.5 && JSON.stringify(RJ.reprise_obstacle && RJ.reprise_obstacle.actifs) === '["XAUUSD"]' && RJ.reprise_obstacle.risque_facteur === 0.5
      && /if \(!OBST_TEST \|\| OBST_ALP\)/.test(VE) && /risque_facteur: Math\.min\(rec\.risque_facteur \|\| 1, OA\.risque_facteur \|\| 0\.5\)/.test(VE) && /async function repriseObstacle/.test(SC) && /h\.reprise = 'déclenchée'/.test(SC) && /now - b\.t > 15 \* 6e4/.test(SC), 'absent'); }
  check('Comptes de test or+DAX et EUR/USD+BTC : profils, exécution (confirmé + limite), gestion olv3 par le scan, plancher fixe 6 % + tampon', (() => { const C = JSON.parse(lire('execution.json')).comptes_test || []; return C.length === 2 && C.every(P => P.compte && P.conf.perte_max_pct === 6 && P.conf.perte_max_jour_pct === 3 && P.conf.gestion === 'olv3') && /EXEC_PROFIL/.test(lire('executor.js')) && /test_executer\.js/.test(lire('veille.js')) && /test_executer\.js/.test(lire('limite/vers_principal.js')) && /test_controle\.js/.test(lire('scan.js')); })(), 'absent');
  check('Alpha : le signal désigne la paire, surveillance 8 h avec les règles du compte principal dans les deux sens (q≥2, rejet M15, pas d\'Asie, pas d\'annonce, pas d\'obstacle avant 2R)', /async function surveiller\(\)/.test(lire('alpha/alpha_live.js')) && /await surveiller\(\)/.test(lire('alpha/alpha_live.js')) && JSON.parse(lire('execution.json')).alpha_inverse.surveillance_h === 8 && JSON.parse(lire('execution.json')).alpha_inverse.mode === 'principal' && /C\.mode === 'principal'/.test(lire('alpha/alpha_live.js')) && /UT = PRINC \? 9e5/.test(lire('alpha/alpha_live.js')) && /annonceProche/.test(lire('alpha/alpha_live.js')) && /avant 2R : pas de trade/.test(lire('alpha/alpha_live.js')), 'absent');
  check('Validation 2 ans du M5 confirmé + stop resserré prête (backtest conditions réelles)', /confirme5a/.test(lire('verif/backtest_reel.js')) && /confirme,confirme5a/.test(lire('.github/workflows/backtest-m5.yml')), 'absent');
  check('30 min avant une kill zone : BE des trades en gain (≥ 0,3R) et TP1 encaissé dès 1R, sur tous les comptes du bot', /function kzSecurite\(msgs, moves\)/.test(lire('scan.js')) && /kzSecurite\(msgs, moves\)/.test(lire('scan.js')) && ['limite/limite_live.js', 'vwap/vwap_live.js', 'intraday/olinvest_live.js', 'alpha/alpha_live.js'].every(f => /kzAvant30/.test(lire(f))), 'absent');
  check('Positions manuelles : un seul message à +1R (+ alertes de sécurité)', EXC.manuelles_alertes === 'minimal' && /MIN \? \[\[1, 'r1'/.test(lire('scan.js')) && /if \(!MIN && ann/.test(lire('scan.js')), 'absent');
  check('Bot principal : n\'utilise pas le module intraday', !['veille.js', 'scan.js', 'executor.js', 'ctrader_comptes.js'].some(f => /intraday/.test(lire(f))), 'mélange des deux stratégies');
  { const CTL = EXC.comptes_ctrader || [], UPC = CTL.slice(1);
    check('comptes cTrader : Alpine en premier (source des bougies), puis seulement les 2 challenges Upcomers', String(CTL[0].compte) === '49822512' && UPC.length === 2 && UPC.every(a => [50002093, 50002094].includes(+a.compte)), 'comptes cTrader modifiés');
    check('Upcomers : stratégie classique, perte max STATIQUE 6 % sur 50 000 $, 3 %/jour, 1 %, gestion 1R25, tampon', UPC.every(a => a.perte_max_type === 'statique' && a.depart === 50000 && a.perte_max_pct === 6 && a.perte_max_jour_pct === 3 && a.risque_pct === 1 && a.gestion === '1R25' && a.tampon_pertes >= 3), 'réglages Upcomers');
    check('Upcomers : EUR BTC = EUR/USD + BTC, OR DAX = or + DAX (GECEUR), ordres limites sur leurs actifs ; Alpine : ordres limites sur l\'or seulement', JSON.stringify(UPC.find(a => +a.compte === 50002093).actifs) === '["EURUSD","BTCUSD"]' && JSON.stringify(UPC.find(a => +a.compte === 50002094).actifs) === '["XAUUSD","GER40"]' && UPC.every(a => JSON.stringify(a.limite) === JSON.stringify(a.actifs) && (a.symboles.GER40 || []).includes('GECEUR')) && JSON.stringify(CTL[0].limite) === '["XAUUSD"]' && /sig\.limite && !\(A\.limite/.test(lire('ctrader_comptes.js')), 'actifs / ordres limites');
    check('cTrader : la liste des comptes est relue sur origin/main avant chaque exécution / gestion (processus lancés avant un changement)', /function rafraichirComptes/.test(lire('ctrader_comptes.js')) && (lire('ctrader_comptes.js').match(/rafraichirComptes\(\);/g) || []).length >= 4, 'comptes figés au lancement');
    check('Upcomers EUR BTC : stop BTC plafonné à 500 $, refusé si le stop naturel dépasse 900 $ ; aucun plafond ailleurs', JSON.stringify((UPC.find(a => +a.compte === 50002093).stop_plafond || {}).BTCUSD) === '{"max":500,"naturel_max":900}' && CTL.filter(a => a.stop_plafond).length === 1 && /dist > SP\.naturel_max/.test(lire('ctrader_comptes.js')), 'plafond de stop BTC');
    check('pas d\'entrée en Asie pour le DAX et le BTC (spreads Upcomers 9 et 23)', !(RULES.entree.asie_autorisee || []).some(x => ['GER40', 'BTCUSD'].includes(x)), 'Asie'); } }
check('pétrole : 50 % à 1R + BE puis suivi des cibles (règle du 15/12)', RULES.gestion_par_actif && RULES.gestion_par_actif.USOIL && RULES.gestion_par_actif.USOIL.tp1_r === 1 && RULES.gestion_par_actif.USOIL.be_r === 1 && /gestion_par_actif \|\| \{\}\)\[S\.symbole\]/.test(V), JSON.stringify(RULES.gestion_par_actif));
check('stratégie principale : ancienne gestion rétablie (BE 1,5R, 25 % à 2R)', !RULES.gestion_olinvest && RULES.be_r === 1.5 && RULES.tp1_r === 2 && RULES.tp1_part === 0.25, JSON.stringify({ be: RULES.be_r, tp1: RULES.tp1_r, p: RULES.tp1_part }));
{ const E2 = require(path.join(RACINE, 'engine.js')), K = t => E2.killzones(Date.parse(t));
  check('kill zones à l\'heure locale (hiver : Londres 12 h, New York 18 h 30 à La Réunion ; été : 11 h et 17 h 30)', K('2026-12-15T08:30:00Z').londres && !K('2026-12-15T07:30:00Z').londres && K('2026-12-15T14:35:00Z').us && !K('2026-12-15T14:25:00Z').us && !K('2026-12-15T13:00:00Z').us && K('2026-07-15T07:30:00Z').londres && K('2026-07-15T13:35:00Z').us, '');
  check('pas d\'entrée dans les 15 min avant une kill zone (hiver : 11 h 45 – 12 h et 18 h 15 – 18 h 30)', K('2026-12-15T07:50:00Z').avant && K('2026-12-15T07:50:00Z').avant.nom === 'Londres' && !K('2026-12-15T06:50:00Z').avant && K('2026-12-15T14:20:00Z').avant && K('2026-12-15T14:20:00Z').avant.nom === 'New York' && !K('2026-12-15T11:50:00Z').avant && /killzones\(Date\.now\(\)\)\.avant/.test(V) && /killzones\(now\)\.avant/.test(lire('intraday/olinvest_live.js')), ''); }
check('veille sur toute la session (enchaîne la session suivante si la session finit dans moins de 2 h ; plus de plafond à 2 h)', /SESS\.fin - now < 2 \* 36e5 && SESS_SUIV \? SESS_SUIV\.fin : SESS\.fin/.test(SC) && /rec\.fin_veille = FIN_VEILLE;/.test(SC) && /Math\.min\(340 \* 6e4/.test(V) && /timeout-minutes: 350/.test(lire('.github/workflows/veille.yml')), 'durée de veille');
{ const WF = path.join(RACINE, '.github', 'workflows'), L = fs.readdirSync(WF).map(f => [f, fs.readFileSync(path.join(WF, f), 'utf8')]);
  const use = (t, n) => new RegExp('secrets\\.' + n + '\\b').test(t);
  check('Telegram : une session par usage (scan / Alpha / archive)', L.filter(([f, t]) => /TG_SESSION:/.test(t) && !use(t, 'TG_SESSION_ALPHA') && !use(t, 'TG_SESSION_ARCHIVE')).every(([f]) => f === 'scan-boucle.yml') && /TG_SESSION_ALPHA/.test(L.find(([f]) => f === 'alpha-inverse.yml')[1]), 'une session partagée en parallèle est coupée par Telegram (AuthKeyDuplicated)');
  check('Telegram : jamais deux usages simultanés de la session archive (groupe telegram-archive)', L.filter(([f, t]) => use(t, 'TG_SESSION_ARCHIVE')).every(([f, t]) => /group: telegram-archive/.test(t)), 'workflow archive sans le groupe commun');
  check('Telegram : alerte si la session est invalidée', /canaux_alerte_session/.test(lire('canaux.py')), 'alerte absente'); }
{ const EXC = JSON.parse(lire("execution.json")), A = lire("alpha/alpha_live.js"), PB = (EXC.alpha_inverse || {}).pullback || {};
  check('Alpha : pull-back / inverse désactivés (mode principal), code conservé', !PB.actif && PB.frac_tp1 === 0.5 && /async function attentes\(\)/.test(A) && /w\.annul/.test(A) && /tps\[1\]/.test(A), 'pull-back absent');
  check('Alpha : pull-back au Fibonacci 0,618 de l\'impulsion, stop 10–20 pips', PB.fib === 0.618 && PB.stop_min_pips === 10 && PB.stop_max_pips === 20 && /async function niveauFib/.test(A) && /stop_max_pips/.test(A), 'Fibonacci / stop serré absents');
  check('Alpha : rattrapage seulement si le pull-back n\'a pas déjà eu lieu, et jamais sans zone contraire', /a déjà eu lieu pendant la coupure/.test(A) && /!z && opt\.rattrapage/.test(A), 'rattrapage non borné');
  check('Alpha : démo « Test alpha market » uniquement', /CAP\.estDemo\(\)/.test(A) && String((EXC.alpha_inverse || {}).capital_compte_id) === '334752413935546654', 'compte'); }
{ const SN = lire('sniper/sniper_live.js'), OR = lire('orb/orb_live.js');
  check('Sniper / ORB : glissement jugé après correction du décalage Capital − Alpine (plus de faux « prix trop éloigné »)', [SN, OR].every(t => /CAP\.ecart\(epic/.test(t) && /Math\.abs\(glisse\) > 0\.8 \* s\.R/.test(t)) && /async function ecart\(epic, barres\)/.test(lire('capital_exec.js')), 'décalage de courtier non corrigé');
  check('Sniper / ORB : stop minimum Capital → stop élargi au minimum, même risque, abandon si > 2× le stop prévu', [SN, OR].every(t => /stoploss\\.\(minvalue\|maxvalue\)/.test(t) && /R2 > 2 \* R/.test(t)), 'stop minimum non géré'); }
check('Test Olinvest / VWAP : un seul message de fermeture en fin de durée, nouvel essai silencieux si Capital refuse', /tr\.fin_annonce/.test(lire('intraday/olinvest_live.js')) && /tr\.fin_annonce/.test(lire('vwap/vwap_live.js')) && !/catch \(e\) \{ \} \} await tg\(`⏱️/.test(lire('intraday/olinvest_live.js')), 'messages répétés');
check('Reprise après obstacle : origine gardée, reprise à 0,5 %, écartée si contre-tendance / risque réduit / géopolitique / annonce', !/exclure_comptes: deja/.test(lire('scan.js')) && RULES.reprise_obstacle.risque_facteur === 0.5 && /contre-tendance/.test(lire('scan.js')) && /annonce \$\{/.test(lire('scan.js')) && /risque géopolitique/.test(lire('scan.js')), 'reprise');
check('Reprise après obstacle : suivie comme un trade à part (stop dynamique, BE, TP1, retournement, 72 h) sur les comptes cTrader', /function suivreReprise/.test(lire('scan.js')) && /suivreReprise\(h, sig\.t\)/.test(lire('scan.js')) && /gestion: 'suivi', statut: 'ouvert'/.test(lire('scan.js')), 'positions de reprise non gérées');
check('cTrader : BE calé sur le prix d\'exécution réel de chaque position (+ marge frais), resynchronisé toutes les 5 min, refus signalé', /estBE && p\.price/.test(lire('ctrader_comptes.js')) && /sync\|/.test(lire('scan.js')) && /stop \$\{lvl\} refusé pour l'instant/.test(lire('ctrader_comptes.js')), 'BE sur l\'entrée du signal');
check('Alpha (mode principal) : stop et TP de NOTRE stratégie — TP1 25 % à 2R, suite vers la prochaine zone opposée (4R si aucune), BE à 1,5R ; leurs TP/SL ignorés', /TP1 25 % à 2R, le reste vers la prochaine zone opposée/.test(lire('alpha/alpha_live.js')) && /o\.be15/.test(lire('alpha/alpha_live.js')) && /, cible\);/.test(lire('alpha/alpha_live.js')), 'gestion');
check('Capital.com : nouvel essai avec attente si la connexion est limitée (429), en JS et en Python', /r\.status !== 429/.test(lire('capital_exec.js')) && /status_code != 429/.test(lire('capital.py')), '429 non géré');
check('Ordres limites envoyés aux comptes principaux : suivis par le scan (statut ouvert → stop suiveur, TP, retournement)', /statut: 'ouvert', etapes: 0, source: 'ordre limite/.test(lire('limite/vers_principal.js')) && /if \(!r\.statut\) r\.statut = 'ouvert'/.test(lire('scan.js')), 'ordres limites non suivis');
check('Ordres limites DAX à 0,5 % sur Upcomers OR DAX uniquement (prise partielle possible), 0,25 % ailleurs', JSON.stringify(JSON.parse(lire('execution.json')).comptes_ctrader.find(a => a.compte === 50002094).limite_risque_pct) === '{"GER40":0.5}' && JSON.parse(lire('execution.json')).comptes_ctrader.filter(a => a.limite_risque_pct).length === 1 && /sig\.limite && A\.limite_risque_pct/.test(lire('ctrader_comptes.js')), 'risque des ordres limites');
check('Ordre limite refusé pour obstacle avant 2R sur l\'or : confié à la reprise après obstacle (même filtres, risque de l\'ordre limite)', /reprise_limite: true/.test(lire('limite/vers_principal.js')) && /!h\.reprise_limite/.test(lire('scan.js')) && /statut: 'non pris \(obstacle avant 2R\)'/.test(lire('limite/vers_principal.js')), 'reprise des ordres limites');
check('Briefing de New York 30 min avant la kill zone US (Wall Street)', /kzUS\(s\) - 30 \* 6e4/.test(lire('scan.js')), 'briefing NY');
check('ORB aussi sur « Test sniper » (profil sniper, état et journal séparés), « Test ORB » inchangé', JSON.parse(lire('execution.json')).orb.profils.sniper.capital_compte_id === JSON.parse(lire('execution.json')).sniper.capital_compte_id && /orb\$\{SUF\}_etat\.json/.test(lire('orb/orb_live.js')) && /ORB_PROFIL: sniper/.test(lire('.github/workflows/orb-sniper.yml')) && !/ORB_PROFIL/.test(lire('.github/workflows/orb-5min.yml')), 'profil ORB sniper');
check('Pas de nouveau trade sur les comptes réels les 24 et 31 décembre (démos inchangées)', JSON.stringify(JSON.parse(lire('execution.json')).jours_sans_trade_reel) === '["12-24","12-31"]' && /jours_sans_trade_reel/.test(lire('ctrader_comptes.js')) && /jours_sans_trade_exceptions/.test(lire('ctrader_comptes.js')), 'jours sans trade');
check('Gestion reprise sans 72 h pour les trades listés (EUR/USD du 24/12 sur Alpine / EUR BTC)', /!s\.sans_72h && now - s\.t > 72/.test(lire('scan.js')) && (JSON.parse(lire('signals/rules.json')).gestion_reprise || []).length === 2, 'gestion reprise');
{ const EJ = JSON.parse(lire('execution.json')), V = lire('veille.js'), SM = EJ.smt_argent || {};
  check('SMT argent sur l\'or (28/12) : étoile en plus et 1,5 % seulement si le risque n\'est pas déjà réduit ; plafond 1,5 % sur les comptes avec l\'or, 1 % ailleurs',
    SM.actif === true && SM.risque_facteur === 1.5 && /if \(SMT && RF\.facteur >= 1\) RF\.facteur = CS\.risque_facteur/.test(V) && V.indexOf('smtArgent(dir)') < V.indexOf('const LJ = limiteJour(RF.facteur)') && /smt_argent: SMT/.test(V)
    && EJ.comptes_ctrader.every(c => c.max_risque_trade_pct === (c.actifs.includes('XAUUSD') ? 1.5 : 1) && c.risque_pct === 1), 'incohérent'); }
check('Indicateur VWAP : EUR/USD en gestion 50 % à 2R + BE, reste au VWAP (28/12), autres actifs inchangés', (() => { const V = JSON.parse(lire('execution.json')).indicateur_vwap; return JSON.stringify(V.gestion_par_actif) === '{"EURUSD":{"tp1":"2R","tp2":"vwap"}}' && JSON.stringify(V.gestion) === '{"tp1":"bande","tp2":"bande"}' && /\(C\.gestion_par_actif \|\| \{\}\)\[sym\]/.test(lire('vwap/vwap_live.js')); })(), 'incohérent');
check('Indicateur VWAP : niveaux des jours 2-3 et de la semaine passée sur l\'or seulement (29/12), historique 15 jours pour l\'or', (() => { const V = JSON.parse(lire('execution.json')).indicateur_vwap, L = lire('vwap/vwap_live.js'); return JSON.stringify(V.niveaux_etendus) === '["XAUUSD"]' && /\(C\.niveaux_etendus \|\| \[\]\)\.includes\(sym\)/.test(L) && /sym === 'XAUUSD' \? 15 : 10/.test(L); })(), 'incohérent');
check('Stop EUR/USD (29/12) : ordres limite entre 10 et 20 pips, principale au moins 10 pips, appliqué avant le calcul du lot et de l\'obstacle 2R', (() => { const B = (JSON.parse(lire('execution.json')).stop_bornes_pips || {}).EURUSD || {}, V = lire('veille.js'), L = lire('limite/limite_live.js');
  return JSON.stringify(B.limite) === '[10,20]' && JSON.stringify(B.principal) === '[10,null]' && V.indexOf('stop_bornes_pips') > 0 && V.indexOf('stop_bornes_pips') < V.indexOf('const tp1 = e + dir * risk') && L.indexOf('stop_bornes_pips') < L.indexOf('let stop = sl, T, jambes'); })(), 'incohérent');
check('Indicateur VWAP : M1 en plus du M5 pour EUR/USD et BTC seulement (30/12), même délai de 30 min entre deux signaux du même sens', (() => { const V = JSON.parse(lire('execution.json')).indicateur_vwap, L = lire('vwap/vwap_live.js'); return JSON.stringify(V.actifs_m1) === '["EURUSD","BTCUSD"]' && /examiner\(sym, now, 1\)/.test(L) && /k5 = Math\.floor\(b\.t \/ TFMS\) \* TFMS/.test(L) && /ETAT\.cool\[coolK\] = c\.t \+ 30 \* 6e4/.test(L); })(), 'incohérent');
check('Overdrive (30/12) : démo « Test indicateur » uniquement, journal séparé, sans EUR/USD, risque 0,25 %, limite du jour propre, refus de tout autre compte ou compte réel', (() => { const E = JSON.parse(lire('execution.json')), O = E.overdrive || {}, L = lire('overdrive/overdrive_live.js');
  return O.capital_compte_id === E.indicateur_vwap.capital_compte_id && !O.actifs.includes('EURUSD') && O.risque_pct === 0.25 && O.perte_max_jour_pct === 1.5 && /overdrive_trades\.json/.test(L) && /!CAP\.estDemo\(\) \|\| String\(acc\.id\) !== String\(C\.capital_compte_id\)/.test(L) && !/ctrader_comptes|executer\(/.test(L); })(), 'incohérent');
check('Blocage daté des comptes réels (31/12 20 h → réouverture), sauf BTC, relu avant chaque ordre', (() => { const B = (JSON.parse(lire('execution.json')).blocages_reels || [])[0] || {}, L = lire('ctrader_comptes.js'); return B.de === '2026-12-31T16:00:00Z' && JSON.stringify(B.sauf) === '["BTCUSD"]' && /CONF\.blocages_reels = N\.blocages_reels/.test(L) && /CONF\.blocages_reels \|\| \[\]\)\.find/.test(L); })(), 'incohérent');
console.log(`Contrôle complet : ${ok.length} points OK, ${ko.length} problème(s)`);
if (ko.length) { console.log('PROBLÈMES :\n- ' + ko.join('\n- ')); process.exitCode = 1; }
else console.log('Tout est cohérent.');
