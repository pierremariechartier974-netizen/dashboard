/* Exécution sur Capital.com (API publique, compte DÉMO uniquement).
   Secrets : CAPITAL_API_KEY, CAPITAL_IDENTIFIER, CAPITAL_API_PASSWORD. */
const BASE = process.env.CAPITAL_BASE || 'https://demo-api-capital.backend-capital.com';
let S = null;
const ready = () => ['CAPITAL_API_KEY', 'CAPITAL_IDENTIFIER', 'CAPITAL_API_PASSWORD'].every(k => (process.env[k] || '').trim());
const estDemo = () => BASE.includes('demo-api');

async function login() {
  /* 23/12 : tous les modules partagent la même clé API ; Capital.com limite les ouvertures de session (429 si plusieurs en même temps) → nouvel essai avec attente croissante */
  let r;
  for (let i = 0; i < 6; i++) {
    r = await fetch(`${BASE}/api/v1/session`, { method: 'POST', headers: { 'X-CAP-API-KEY': process.env.CAPITAL_API_KEY.trim(), 'content-type': 'application/json' },
      body: JSON.stringify({ identifier: process.env.CAPITAL_IDENTIFIER.trim(), password: process.env.CAPITAL_API_PASSWORD.trim(), encryptedPassword: false }) });
    if (r.status !== 429) break;
    await new Promise(ok => setTimeout(ok, (1500 + Math.random() * 2500) * (i + 1)));
  }
  if (!r.ok) throw new Error(`connexion Capital.com refusée (${r.status})`);
  S = { cst: r.headers.get('cst'), xst: r.headers.get('x-security-token') };
  /* compte imposé : le bot principal reste sur « Account », le module intraday sur « Test Olinvest » (CAPITAL_ACCOUNT_ID) ; le compte « préféré » de Capital.com ne décide plus */
  const j = await r.json().catch(() => ({})), cible = compteCible();
  if (cible && String(j.currentAccountId) !== cible) {
    const s = await fetch(`${BASE}/api/v1/session`, { method: 'PUT', headers: { CST: S.cst, 'X-SECURITY-TOKEN': S.xst, 'content-type': 'application/json' }, body: JSON.stringify({ accountId: cible }) });
    if (!s.ok && s.status !== 400) throw new Error(`changement de compte Capital.com refusé (${s.status})`);
    if (s.headers.get('cst')) S.cst = s.headers.get('cst'); if (s.headers.get('x-security-token')) S.xst = s.headers.get('x-security-token');
  }
  S.compte = cible || String(j.currentAccountId || '');
}
function compteCible() {
  if (process.env.CAPITAL_ACCOUNT_ID) return String(process.env.CAPITAL_ACCOUNT_ID).trim();
  try { const c = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'execution.json'), 'utf8')); return c.capital_compte_id ? String(c.capital_compte_id) : null; } catch (e) { return null; }
}
async function api(method, p, body) {
  if (!S) await login();
  for (let i = 0; i < 2; i++) {
    const r = await fetch(BASE + p, { method, headers: { CST: S.cst, 'X-SECURITY-TOKEN': S.xst, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401 && i === 0) { await login(); continue; }
    if (r.status === 429 && i === 0) { await sleep(2000 + Math.random() * 3000); continue; } /* limite de requêtes : un nouvel essai */
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${p} : ${r.status} ${j.errorCode || ''}`);
    return j;
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function compte() {
  const j = await api('GET', '/api/v1/accounts'), cible = compteCible(), a = cible ? (j.accounts || []).find(x => String(x.accountId) === cible) : ((j.accounts || []).find(x => x.preferred) || (j.accounts || [])[0]);
  if (cible && !a) throw new Error(`compte Capital.com ${cible} introuvable`);
  if (!a) throw new Error('aucun compte Capital.com');
  return { id: a.accountId, devise: a.currency, solde: +(a.balance && (a.balance.balance ?? a.balance.available)), dispo: +(a.balance && (a.balance.available ?? a.balance.balance)) };
}

/* ouvre une position au marché avec stop et TP ; renvoie la confirmation */
async function ouvrir(epic, sens, taille, stop, tp) {
  const corps = g => ({ epic, direction: sens === 'ACHAT' ? 'BUY' : 'SELL', size: taille, stopLevel: stop, profitLevel: tp, guaranteedStop: g });
  let o;
  /* si le compte impose le stop garanti (réglage Capital.com), on le demande ; sinon stop normal */
  try { o = await api('POST', '/api/v1/positions', corps(false)); }
  catch (e) { if (!/guaranteed-stop-loss\.required/.test(e.message)) throw e; o = await api('POST', '/api/v1/positions', corps(true)); o.garanti = true; }
  for (let i = 0; i < 6; i++) {
    await sleep(700);
    try { const c = await api('GET', `/api/v1/confirms/${o.dealReference}`); if (c.dealStatus) { c.garanti = !!o.garanti; return c; } } catch (e) { }
  }
  return { dealReference: o.dealReference, dealStatus: 'INCONNU' };
}

/* taille pour risquer `risque` (devise du compte) avec un stop à `dist` points ; 1 unité = 1 unité de devise de cotation par point */
async function taille(epic, risque, dist, fx) {
  const m = await api('GET', `/api/v1/markets/${epic}`), dr = m.dealingRules || {};
  const min = +(dr.minDealSize && dr.minDealSize.value) || 0.01, step = +(dr.minSizeIncrement && dr.minSizeIncrement.value) || min;
  const brut = risque / fx / dist, t = Math.floor(brut / step + 1e-9) * step;
  return { taille: +t.toFixed(6), min, step, brut, devise: m.instrument && m.instrument.currency, bid: m.snapshot && m.snapshot.bid, offer: m.snapshot && m.snapshot.offer,
    marge_pct: +(m.instrument && (m.instrument.marginFactor ?? (m.instrument.marginFactorUnit === 'PERCENTAGE' ? m.instrument.marginFactor : null))) || null };
}

async function positions() { const j = await api('GET', '/api/v1/positions'); return j.positions || []; }
async function stopAuPrix(dealId, stop, tp, g) { return api('PUT', `/api/v1/positions/${dealId}`, g ? { stopLevel: stop, profitLevel: tp, guaranteedStop: true } : { stopLevel: stop, profitLevel: tp }); }

/* prix et coûts du moment : spread et prime du stop garanti (facturée par Capital.com quand le stop garanti est déclenché) */
async function marche(epic) {
  const m = await api('GET', `/api/v1/markets/${epic}`), s = m.snapshot || {}, I = m.instrument || {}, bid = +s.bid, offer = +s.offer;
  const P = I.limitedRiskPremium || I.guaranteedStopPremium || null, prime = P && (P.unit === 'POINTS' || !P.unit) ? +P.value || 0 : 0;
  const O = I.overnightFee || {}; /* frais de financement : % de la valeur de la position par nuit (négatif = coût) */
  return { bid, offer, spread: offer - bid, prime, prime_brute: P, nuit: { achat: +O.longRate || 0, vente: +O.shortRate || 0, t0: +O.swapChargeTimestamp || null, pas: (+O.swapChargeInterval || 1440) * 6e4 } };
}
async function fermer(dealId) { return api('DELETE', `/api/v1/positions/${dealId}`); }
/* 21/12 : décalage structurel Capital − autre courtier (Alpine) sur les 30 dernières clôtures M1 communes (prix bid) ; null si pas assez de points */
async function ecart(epic, barres) {
  try { const j = await api('GET', `/api/v1/prices/${epic}?resolution=MINUTE&max=30`), m = new Map((barres || []).map(b => [b.t, b.c]));
    const d = (j.prices || []).map(p => [Date.parse(p.snapshotTimeUTC + 'Z'), p.closePrice.bid]).filter(([t]) => m.has(t)).map(([t, c]) => c - m.get(t)).sort((x, y) => x - y);
    return d.length >= 5 ? d[d.length >> 1] : null; } catch (e) { return null; }
}
module.exports = { compteCible, ready, estDemo, login, compte, ouvrir, taille, positions, stopAuPrix, fermer, marche, api, ecart };
