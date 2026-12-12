/* Relais gratuit Cloudflare Worker : alerte TradingView (webhook) → GitHub (workflow « Alerte TradingView »).
   Variables du Worker (Settings → Variables and Secrets) :
     CLE      : un mot de passe de ton choix, à mettre aussi au bout de l'adresse du webhook (?cle=...)
     GH_TOKEN : jeton GitHub « fine-grained », dépôt dashboard uniquement, permission Contents : Read and write
     REPO     : pierremariechartier974-netizen/dashboard
   Adresse à coller dans TradingView (Webhook URL) : https://<ton-worker>.workers.dev/?cle=<CLE> */
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method !== 'POST' || url.searchParams.get('cle') !== env.CLE) return new Response('refusé', { status: 403 });
    const message = (await req.text()).slice(0, 2000);
    const r = await fetch(`https://api.github.com/repos/${env.REPO}/dispatches`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'relais-tradingview', 'content-type': 'application/json' },
      body: JSON.stringify({ event_type: 'alerte_tv', client_payload: { message, recu: Date.now() } }),
    });
    return new Response(r.ok ? 'ok' : `erreur GitHub ${r.status}`, { status: r.ok ? 200 : 502 });
  },
};
