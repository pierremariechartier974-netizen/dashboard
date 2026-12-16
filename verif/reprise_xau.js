/* 16/12 : reprise de l'enregistrement du SELL or de 20 h (La Réunion) sur la démo « Account » : l'ordre est passé mais
   le push de la veille a échoué (course avec le scan). Recrée signals/confirmes + signals/executions.json pour que le scan
   suive le trade (TP1 50 % à 1R, BE, suivi). Lecture des positions seulement : aucun ordre passé. */
process.env.CAPITAL_ACCOUNT_ID = '334380963688952094';
const fs = require('fs'), path = require('path'), CAP = require('../capital_exec.js');
(async () => {
  const P = (await CAP.positions()).filter(x => x.market && x.market.epic === 'GOLD' && x.position.direction === 'SELL' && Date.parse(x.position.createdDateUTC + 'Z') >= 1797436700000);
  console.log('positions trouvées :', P.map(x => [x.position.dealId, x.position.size, x.position.level, x.position.stopLevel, x.position.profitLevel]));
  if (!P.length) { console.log('aucune position : rien à reprendre'); return; }
  const S = JSON.parse(process.env.SIGNAL), t = 1797436800000, e = 3618.41, sl = 3692.17, R = sl - e;
  const rec = { ...S, t, entree: e, stop: sl, tp1: +(e - R).toFixed(2), tp2: +(e - 3 * R).toFixed(2), tp3: +(e - 3 * R).toFixed(2), statut: 'ouvert', etapes: 0, gestion: 'suivi', be_r: 1, tp1_r: 1, tp1_part: 0.5,
    cibles: [{ p: +(e - 3 * R).toFixed(2), n: 'cible 3R', rr: 3 }], obstacle_test: { p: 3603.6, n: 'demand H4' }, reprise: 'enregistrement recréé le 16/12 (push de la veille échoué)' };
  delete rec.annonces;
  fs.writeFileSync(path.join('signals', 'confirmes', 'XAUUSD_-1_3630.87_' + t + '.json'), JSON.stringify(rec, null, 1));
  const tri = [...P].sort((a, b) => (b.position.profitLevel || 0) - (a.position.profitLevel || 0)); /* vente : TP le plus haut = TP1 */
  const tp1 = P.length > 1 ? tri[0] : null, main = P.length > 1 ? tri[tri.length - 1] : P[0];
  const L = JSON.parse(fs.readFileSync('signals/executions.json', 'utf8'));
  if (!L.some(x => x.cle === S.cle && x.signal_t === t)) L.push({ cle: S.cle, signal_t: t, t: Date.parse(main.position.createdDateUTC + 'Z'), symbole: 'XAUUSD', sens: 'VENTE', broker: 'capital', compte: process.env.CAPITAL_ACCOUNT_ID, epic: 'GOLD',
    entree_prevue: e, prix: main.position.level, stop: sl, stop_signal: sl, tp: main.position.profitLevel || null, taille: main.position.size, dealId: main.position.dealId, garanti: !!main.position.guaranteedStop,
    dealIdTP1: tp1 ? tp1.position.dealId : null, tailleTP1: tp1 ? tp1.position.size : 0, dealIdTP2: null, tailleTP2: 0, devise: 'USD', notes: ['enregistrement recréé (push de la veille échoué)'] });
  fs.writeFileSync('signals/executions.json', JSON.stringify(L, null, 1));
  console.log('enregistrements recréés');
})().catch(e => { console.error(e.message); process.exit(1); });
