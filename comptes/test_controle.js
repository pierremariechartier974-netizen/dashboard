/* 19/12 : gestion des positions d'un compte de test (lancé par le scan à chaque passage, un processus par compte).
   Gestion olv3 : TP1 (20 % à 1R) servi → break-even sur le reste ; TP2 (50 % à 3R) servi → stop à +2R ;
   ensuite le stop suit le stop du suivi du scan (cibles, sécurité kill zone) s'il est plus favorable ; trade clos par le suivi
   (retournement, stop suiveur, 72 h) → on ferme ce qui reste. */
const fs = require('fs'), path = require('path'), EX = require('../executor.js');
const lire = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
(async () => {
  if (!EX.ready()) return;
  const L = lire(EX.LOG, []).filter(r => !r.ferme); if (!L.length) return;
  const H = lire(path.join('signals', 'history.json'), []), out = [], pos = await EX.CAPX.positions(), vivant = id => id && pos.some(p => p.position && p.position.dealId === id);
  for (const rec of L) {
    const h = H.find(x => x.cle === rec.cle && x.t === rec.signal_t), dir = rec.sens === 'ACHAT' ? 1 : -1, R = Math.abs(rec.entree_prevue - rec.stop_signal), nom = `${rec.symbole} ${rec.sens}`;
    if (!vivant(rec.dealId) && !vivant(rec.dealIdTP1) && !vivant(rec.dealIdTP2)) { const all = lire(EX.LOG, []), x = all.find(y => y.dealId === rec.dealId); if (x) { x.ferme = true; fs.writeFileSync(EX.LOG, JSON.stringify(all, null, 1)); } continue; }
    if (h && h.statut === 'clos') { const n = await EX.fermerPosition(rec.cle, rec.signal_t); if (n) out.push(`${nom} : trade clos par le suivi (${h.issue || 'fin'}), ${n} position(s) fermée(s)`); continue; }
    let niveau = null, be = false, quoi = '';
    if (rec.dealIdTP2 && !vivant(rec.dealIdTP2) && !rec.lock2) { niveau = rec.entree_prevue + dir * 2 * R; quoi = 'TP2 à 3R servi, stop à +2R'; }
    else if (rec.dealIdTP1 && !vivant(rec.dealIdTP1) && !rec.be) { niveau = rec.entree_prevue; be = true; quoi = 'TP1 à 1R servi, stop au break-even'; }
    if (h && h.stop_courant != null && (niveau == null || dir * (h.stop_courant - niveau) > 0) && dir * (h.stop_courant - (rec.stop_actuel ?? rec.stop)) > 0) { niveau = h.stop_courant; be = be || Math.abs(h.stop_courant - h.entree) < 1e-9; quoi = quoi || 'stop aligné sur le suivi'; }
    if (niveau == null) continue;
    try { const r = await EX.deplacerStop(rec.cle, niveau, be, false, false); if (r) { out.push(`${nom} : ${quoi} (${r.niveau})`); if (/TP2/.test(quoi)) { const all = lire(EX.LOG, []), x = all.find(y => y.dealId === rec.dealId); if (x) { x.lock2 = Date.now(); fs.writeFileSync(EX.LOG, JSON.stringify(all, null, 1)); } } } }
    catch (e) { out.push(`${nom} : stop non déplacé (${e.message.slice(0, 80)})`); }
  }
  if (out.length) process.stdout.write(`${EX.PROFIL.libelle} :\n` + out.map(x => '• ' + x).join('\n'));
})().catch(e => process.stdout.write(`⚠️ ${process.env.EXEC_PROFIL} : ${e.message.slice(0, 120)}`));
