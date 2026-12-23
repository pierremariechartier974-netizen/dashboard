/* 19/12 (Pierre) : l'entrée « ordre limite au bord de la zone » est aussi passée sur la démo « Account » (or et BTC) et sur Alpine (or),
   à 0,25 % de risque (x 0,5 si contre-tendance), en plus de l'entrée confirmée. Lancé par limite/limite_live.js juste après une entrée
   sur « Test ordre limit », dans un processus à part (le compte Capital.com est fixé au chargement du module).
   Garde-fous : 2 trades ouverts au plus par zone ; plafond de 3 % de risque ouvert (trades pas encore au BE) ; limites du jour des
   exécuteurs (démo et Alpine : perte du jour, tampon au-dessus du plancher). Le scan suit ensuite le trade comme les autres (BE, TP1, suivi). */
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const EXE = JSON.parse(fs.readFileSync('execution.json', 'utf8')), LB = EXE.limite_bord || {}, VP = LB.vers_principal || {};
process.env.CAPITAL_ACCOUNT_ID = EXE.capital_compte_id; /* « Account » */
const lireJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
async function tg(text) {
  if (process.env.VERIF) return console.log('[tg]', text.replace(/\n/g, ' | '));
  if (!process.env.TELEGRAM_TOKEN) return;
  try { await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text }) }); } catch (e) { }
}
function historique() {
  const H = lireJ(path.join('signals', 'history.json'), []);
  try { for (const f of fs.readdirSync(path.join('signals', 'confirmes'))) { const r = lireJ(path.join('signals', 'confirmes', f), null); if (r && !H.some(x => x.cle === r.cle && x.t === r.t)) H.push(r); } } catch (e) { }
  return H;
}
function verifier(S, H) { /* renvoie une raison de refus, ou null */
  if (!VP.actif) return 'désactivé';
  /* règle des 2R minimum (comme l'entrée confirmée) : pas d'ordre si une zone opposée majeure se trouve avant 2R */
  const dir = S.sens === 'ACHAT' ? 1 : -1, R = Math.abs(S.entree - S.stop), ob = (S.obstacles || []).find(o => o.zone && o.majeur !== false && (o.p - S.entree) * dir > 0 && Math.abs(o.p - S.entree) < 2 * R);
  if (ob) { S._obstacle = ob; return `${ob.n || 'zone opposée'} à ${ob.p} avant 2R`; }
  const zO = H.filter(x => x.statut !== 'clos' && x.symbole === S.symbole && x.sens === S.sens && Array.isArray(x.zone) && x.zone[0] <= S.zone[1] && x.zone[1] >= S.zone[0]);
  if (zO.length >= 2) return 'déjà 2 trades ouverts sur cette zone';
  const RO = H.filter(x => x.statut !== 'clos' && !(x.etapes >= 1)).reduce((a, x) => a + (x.risque_facteur || 1), 0), MAXO = lireJ(path.join('signals', 'rules.json'), {}).risque_ouvert_max_pct || 3;
  if (RO + S.risque_facteur > MAXO + 1e-9) return `${String(+RO.toFixed(2)).replace('.', ',')} % de risque déjà ouvert (plafond ${MAXO} %)`;
  return null;
}
function construire(S) {
  const RJ = lireJ(path.join('signals', 'rules.json'), {}), dir = S.sens === 'ACHAT' ? 1 : -1, R = Math.abs(S.entree - S.stop), d = S.dec ?? 2;
  const ob = (S.obstacles || []).map(o => o.p).filter(p => (p - S.entree) * dir >= 2 * R).sort((a, b) => dir * (a - b));
  const cibles = (ob.length ? ob.slice(0, 6) : [3, 5].map(k => S.entree + dir * k * R)).map(p => ({ p: +(+p).toFixed(d), n: 'cible', rr: +(Math.abs(p - S.entree) / R).toFixed(2) }));
  const tp1 = +(S.entree + dir * (RJ.tp1_r || 2) * R).toFixed(d), tp2 = cibles[cibles.length - 1].p;
  const rec = { cle: S.cle, t: S.t, type: 'ZONE', statut: 'ouvert', etapes: 0, source: 'ordre limite (bord de zone)', limite: true, symbole: S.symbole, sens: S.sens, entree: S.entree, stop: S.stop, zone: S.zone, epic: S.epic, eurusd: S.eurusd,
    etoiles: S.etoiles, variables: S.variables, obstacles: S.obstacles, tp1, tp2, tp3: tp2, gestion: 'suivi', be_r: RJ.be_r || 1.5, tp1_r: RJ.tp1_r || 2, tp1_part: RJ.tp1_part ?? 0.25, cibles, risque_facteur: S.risque_facteur };
  return { rec, plan: { e: S.entree, sl: S.stop, tp1, tp2, tp3: tp2 } };
}
function publier(msg) {
  if (!process.env.GITHUB_ACTIONS) return;
  try { execSync(`git add signals/confirmes signals/executions.json signals/executions_ct.json signals/comptes_etat.json signals/executions_*.json 2>/dev/null; (git diff --cached --quiet || git commit -q -m "Ordre limite → comptes principaux : ${msg}") && for i in 1 2 3 4; do git pull -q --rebase --autostash -X theirs && git push -q && break; git rebase --abort 2>/dev/null || true; sleep 4; done`, { stdio: 'ignore', shell: '/bin/bash', timeout: 90000 }); } catch (e) { }
}
(async () => {
  const S = JSON.parse(process.env.SIG_LIMITE || '{}'); if (!S.symbole) return;
  const nm = `${S.symbole} ${S.sens}`, H = historique(), why = verifier(S, H);
  if (why) {
    /* 23/12 (Pierre) : refus pour obstacle avant 2R sur un actif de la reprise (or) → le trade est confié à la reprise après obstacle du scan
       (si l'obstacle est touché puis que le prix revient à l'entrée en 24 h sans toucher le stop : entrée sur les comptes cTrader, mêmes filtres) */
    const RO = lireJ(path.join('signals', 'rules.json'), {}).reprise_obstacle || {};
    let rep = false;
    if (S._obstacle && (RO.actifs || []).includes(S.symbole)) try { const { rec } = construire(S);
      Object.assign(rec, { statut: 'non pris (obstacle avant 2R)', obstacle_test: { p: S._obstacle.p, n: S._obstacle.n }, reprise_limite: true });
      fs.mkdirSync(path.join('signals', 'confirmes'), { recursive: true }); fs.writeFileSync(path.join('signals', 'confirmes', String(rec.cle).replace(/[^A-Za-z0-9._-]+/g, '_') + '_' + rec.t + '.json'), JSON.stringify(rec, null, 1)); rep = true; publier(`${S.symbole} ${S.sens} (reprise)`); } catch (e) { }
    await tg(`🎯 Ordre limite ${nm} : pas d'ordre sur les comptes principaux (${why}).${rep ? `\n🔁 Reprise surveillée : si l'obstacle est touché puis que le prix revient à ${S.entree} dans les 24 h sans toucher le stop, entrée sur Alpine et Upcomers (${String(S.risque_facteur).replace('.', ',')} %).` : ''}`); return; }
  const { rec, plan } = construire(S), lignes = [];
  if ((VP.demo || []).includes(S.symbole)) try { const EX = require('../executor.js'); if (EX.CONF.actif) { const r = await EX.execute(rec, plan); lignes.push(`${r.ok ? '✅' : '⏸️'} démo « Account » : ${r.msg}`); } } catch (e) { lignes.push(`⚠️ démo « Account » : ${e.message}`); }
  if ((VP.alpine || []).includes(S.symbole) || (EXE.comptes_ctrader || []).some(a => a.actif !== false && (a.limite || []).includes(S.symbole))) try { const CTX = require('../ctrader_comptes.js'); if (CTX.pret()) lignes.push(...await CTX.executer(rec, plan)); } catch (e) { lignes.push(`⚠️ comptes cTrader : ${e.message}`); }
  for (const P of (EXE.comptes_test || []).filter(P => (P.limite || []).includes(S.symbole))) {
    const o = await new Promise(res => require('child_process').execFile('node', [path.join(__dirname, '..', 'comptes', 'test_executer.js')], { env: { ...process.env, EXEC_PROFIL: P.nom, SIG: JSON.stringify(rec), PLAN: JSON.stringify(plan) }, timeout: 120000 }, (err, out) => res(out || (err ? `⚠️ ${P.libelle} : ${err.message.slice(0, 100)}` : ''))));
    if (o) lignes.push(o); }
  /* le trade n'est suivi par le scan que si au moins un compte l'a réellement pris */
  if (lignes.some(l => l.startsWith('✅'))) try { fs.mkdirSync(path.join('signals', 'confirmes'), { recursive: true }); fs.writeFileSync(path.join('signals', 'confirmes', String(rec.cle).replace(/[^A-Za-z0-9._-]+/g, '_') + '_' + rec.t + '.json'), JSON.stringify(rec, null, 1)); } catch (e) { }
  await tg(`🎯 Ordre limite ${nm} à ${S.entree} · stop ${S.stop} · ${String(S.risque_facteur).replace('.', ',')} % de risque\n` + (lignes.length ? lignes.join('\n') : 'aucun compte principal concerné'));
  publier(`${S.symbole} ${S.sens}`);
})().catch(e => console.error('[vers_principal]', e.message));
