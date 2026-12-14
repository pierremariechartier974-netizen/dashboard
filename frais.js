/* Frais de trading (Capital.com) : spread du moment, spread habituel par heure, prime du stop garanti.
   - la prime est APPRISE sur le compte démo : chaque « GSL fee » des transactions est rapprochée du stop exécuté au même instant
     (taille × prix) pour obtenir un pourcentage de la valeur de la position, par marché ;
   - le spread est relevé à chaque apprentissage, rangé par heure UTC, pour reconnaître les heures où il s'envole.
   Décision : frais en R = (spread + prime) / distance du stop.
     ≤ 0,35R : on prend, taille calculée frais compris (la perte au stop, frais inclus, reste égale au risque prévu) ;
     0,35–0,6R : seulement les 5 étoiles qui visent au moins 2R nets de frais, à 0,5 % de risque ;
     > 0,6R : le spread mange la position, pas de trade. */
const fs = require('fs'), path = require('path');
const F = path.join('signals', 'frais.json');
const lire = () => { try { return JSON.parse(fs.readFileSync(F, 'utf8')); } catch (e) { return { prime_pct: {}, spreads: {} }; } };
/* valeurs prudentes tant que rien n'a été mesuré (en % de la valeur de la position) */
const PRIME_DEFAUT = { BTCUSD: 0.25, GOLD: 0.03, OIL_CRUDE: 0.05, DE40: 0.03, EURUSD: 0.01, AUDUSD: 0.01 };
const med = a => { const v = [...a].sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };

async function apprendre(CAPX, epics) {
  const E = lire(), now = Date.now();
  E.prime_pct = E.prime_pct || {}; E.spreads = E.spreads || {}; E.mesures = E.mesures || {};
  try {
    /* l'historique Capital.com se lit par tranches d'un jour (7 derniers jours) */
    const tr = [], ac = [], iso = t => new Date(t).toISOString().slice(0, 19);
    for (let k = 7; k >= 1; k--) { const de = iso(now - k * 864e5), a = iso(now - (k - 1) * 864e5);
      try { tr.push(...((await CAPX.api('GET', `/api/v1/history/transactions?from=${de}&to=${a}`)).transactions || [])); } catch (e) { console.error('[frais] transactions', e.message); }
      try { ac.push(...((await CAPX.api('GET', `/api/v1/history/activity?from=${de}&to=${a}&detailed=true`)).activities || [])); } catch (e) { console.error('[frais] activité', e.message); } }
    const stops = ac.filter(a => a.source === 'SL' && a.type === 'POSITION' && a.details && a.details.size && a.details.level);
    const par = {};
    for (const t of tr.filter(x => x.transactionType === 'TRADE_COMMISSION_GSL')) {
      const tt = Date.parse((t.dateUtc || t.date) + 'Z'), epic = (stops.find(a => Math.abs(Date.parse(a.dateUTC + 'Z') - tt) < 3000) || {}).epic;
      if (!epic) continue;
      const lot = stops.filter(a => a.epic === epic && Math.abs(Date.parse(a.dateUTC + 'Z') - tt) < 3000);
      const valeur = lot.reduce((s, a) => s + a.details.size * a.details.level, 0) / Math.max(lot.length, 1); /* une transaction par position */
      if (valeur > 0) (par[epic] = par[epic] || []).push(Math.abs(+t.size) / valeur * 100);
    }
    for (const [epic, v] of Object.entries(par)) { E.prime_pct[epic] = +med(v).toFixed(4); E.mesures[epic] = v.length; }
  } catch (e) { console.error('[frais] historique', e.message); }
  for (const epic of epics) {
    try { const M = await CAPX.marche(epic), h = new Date(now).getUTCHours(); if (!(M.spread > 0)) continue;
      const S = E.spreads[epic] = E.spreads[epic] || {}; (S[h] = S[h] || []).push(+M.spread.toPrecision(4)); S[h] = S[h].slice(-20); } catch (e) { }
  }
  E.le = now; fs.writeFileSync(F, JSON.stringify(E, null, 1)); return E;
}

/* frais attendus pour un trade : spread du moment (ou habituel), prime du stop garanti en points de prix */
function cout(epic, prix, spreadNow) {
  const E = lire(), h = new Date().getUTCHours(), S = (E.spreads || {})[epic] || {};
  const tous = Object.values(S).flat(), typHeure = med(S[h] || []), typ = med(tous);
  const pct = (E.prime_pct || {})[epic] ?? PRIME_DEFAUT[epic] ?? 0.05;
  const spread = spreadNow != null ? spreadNow : typHeure ?? typ ?? 0;
  return { spread, prime: pct / 100 * prix, prime_pct: pct, prime_mesuree: (E.prime_pct || {})[epic] != null, typique: typ, typique_heure: typHeure, anormal: typ != null && spread > 2.5 * typ };
}

function decision({ R, spread, prime, etoiles, cibleRR, anormal }) {
  /* le spread n'entre en compte QUE s'il est anormal (heures creuses, > 2,5× l'habituel) ; sinon il ne sert qu'au break-even */
  const sp = anormal ? spread : 0, cR = (sp + prime) / R, net = (cibleRR || 2) - cR;
  if (cR <= 0.35) return { ok: true, facteur: 1, cR, taille: R / (R + prime) };
  if (cR <= 0.6 && etoiles >= 5 && net >= 2) return { ok: true, facteur: 0.5, cR, taille: R / (R + prime), note: '5 étoiles et au moins 2R nets de frais : pris à 0,5 %' };
  return { ok: false, cR, raison: cR > 0.6 ? 'le spread et la prime du stop garanti mangeraient la position' : etoiles < 5 ? 'frais élevés : réservé aux setups 5 étoiles' : `frais élevés : il resterait ${net.toFixed(1).replace('.', ',')}R au mieux, moins de 2R nets` };
}

module.exports = { apprendre, cout, decision, lire };
