# Dashboard biais macro : Or, EUR/USD, DAX + BTC + scanner

Le **scanner** (`scanner/index.html`, en ligne sur `…/scanner/`) affiche le verrou news (calendrier Forex Factory), le contexte calculé de l'actif, prépare la consigne d'analyse pour Claude et vérifie le plan proposé (R/R, obstacles, annonces, taille). Le contexte de tous les actifs est publié dans `data.json` par `context.js`, à chaque exécution du workflow (toutes les heures).

Le dashboard BTC (gamma, VPIN, biais, carte des niveaux) est dans `btc/index.html`. En ligne, il est servi à l'adresse `…/btc/`. Il se connecte lui-même à Deribit et Binance, sans passer par le script.

Un script Python récupère des données gratuites (FRED, BCE, CFTC, CBOE, Yahoo Finance, Stooq), calcule un biais par actif et le gamma de l'or via les options GLD, puis génère une page `site/index.html`.

## Scan automatique et alertes Telegram

`scan.yml` tourne toutes les 15 minutes. Pendant la session asiatique (04h–11h), la kill zone de Londres (11h–14h) et la session de New York (16h–01h, heure de La Réunion), et le week-end pour le BTC, `scan_fetch.py` récupère les bougies M5 et H1, puis `scan.js` cherche un setup : prix dans une zone SDO, CHoCH M5 récent, au moins deux confirmations de plus (sweep de liquidité, FVG, structure H4, biais macro, mur gamma, zone H4), dont obligatoirement un FVG M5, et pas de setup sur un sweep PDH/PDL (règles ajustées le 6 décembre 2026 d'après le backtest), R/R d'au moins 2 sans obstacle avant TP2, et pas d'annonce forte (30 min avant, 15 min après). Les signaux et leurs résultats sont enregistrés dans `signals/history.json` et envoyés sur Telegram.

Pendant toutes les sessions (04h–01h, y compris l'après-midi de Londres 14h–16h où il n'y a pas de signal automatique), le scan envoie une **alerte de zone** quand le prix arrive à moins de 0,3 ATR H1 d'une zone SDO (une fois par zone et par jour). Il envoie aussi un **briefing** avant la session asiatique (04h) et avant la kill zone de Londres (10h30-11h) et avant la session de New York (15h30-16h) : zones SDO, haut et bas asiatiques, PDH/PDL, murs gamma, biais et annonces. Après la session asiatique, le haut et le bas asiatiques servent de zones de réaction pour les setups de Londres et de New York. Le module **OPR** (`opening.js`) suit les ouvertures de Francfort (DAX), de Londres (or, EURUSD) et de New York (tous les actifs) : range des 15 premières minutes, puis alerte si le prix revient sur 50 % dans les 30 minutes (entrée au 50 %, stop au-delà de l'OPR). Le workflow passe toutes les 5 minutes autour des ouvertures.

Configuration de Telegram : crée un bot avec @BotFather, ajoute son token dans Settings → Secrets and variables → Actions → New repository secret, sous le nom `TELEGRAM_TOKEN`, puis envoie `/start` à ton bot. Le scanner trouve tout seul ta conversation au passage suivant.

## Backtest, règles apprises et modèle

Chaque samedi, `backtest.js` rejoue le scanner, ajoute les nouveaux setups (et les signaux réels clos) à l'archive `signals/samples.json`, puis cherche pas à pas les conditions qui améliorent le R moyen (structure SDO, sweeps, FVG, RSI M5/H1, EMA 20/50/200 H1, pente EMA50 H4, sessions). Les règles proposées ne remplacent celles en place (`signals/rules.json`, avec l'historique des versions) que si elles font mieux sur la période de test, jamais vue pendant la sélection.


`backtest.yml` (chaque samedi, ou à la main) rejoue le scanner sur 60 jours de M5 et 2 ans de H1 (`backtest_fetch.py` puis `backtest.js`). Il mesure le taux de TP2 et le R moyen par actif, par session et par confirmation, et entraîne une régression logistique validée en walk-forward (70 % entraînement, 30 % test). Le modèle (`signals/model.json`) n'est activé que s'il améliore le R moyen d'au moins 0,1 R sur la période de test, avec au moins 15 trades. Une fois activé, il filtre les signaux du scan et ajoute la probabilité estimée aux alertes Telegram.

## 1. Sur ton ordinateur

```bash
pip install -r requirements.txt
python macro_dashboard.py          # écrit site/index.html
python macro_dashboard.py --demo   # pour tester l'affichage sans internet
```

Ouvre ensuite `site/index.html` dans Chrome. Le terminal affiche les sources qui ont répondu (OK) ou échoué (ÉCHEC).

## 2. Sur ton téléphone, mis à jour automatiquement (GitHub, gratuit)

1. Crée un compte sur github.com, puis un dépôt **public** (bouton « New repository »), par exemple `macro-dashboard`.
2. Sur la page du dépôt : « Add file » → « Upload files ». Glisse **tout le contenu** de ce dossier, y compris le dossier `.github`. Si le dossier caché `.github` n'apparaît pas, crée le fichier à la main : « Add file » → « Create new file », nom `.github/workflows/update.yml`, puis colle son contenu.
3. Onglet **Settings** → **Pages** → « Source » : choisis **GitHub Actions**.
4. Onglet **Actions** → « Mise à jour du dashboard » → **Run workflow**.
5. Au bout de 2 à 3 minutes, ta page est en ligne à l'adresse `https://<ton-pseudo>.github.io/macro-dashboard/`. Ajoute-la à l'écran d'accueil de ton téléphone.

Ensuite, elle se met à jour toute seule 5 fois par jour en semaine. Tu peux changer les horaires dans `update.yml`, à la ligne `cron`, en heure UTC (La Réunion = UTC+4).

## 3. Alternative sans GitHub : Netlify Drop

Lance le script sur ton ordinateur, puis glisse le dossier `site` sur app.netlify.com/drop. Il faudra recommencer à chaque mise à jour.

## Ce qu'il faut savoir

- **Zones SDO** (`sdo.js`) : order blocks après BOS en H1 et H4 sur 60 jours de bougies H1, FVG, zones fraîches ou retestées, et liquidité (PDH/PDL, PWH/PWL, range asiatique 04h-12h heure de La Réunion, equal highs/lows). Le même moteur sert pour l'or, l'EUR/USD, le DAX et le BTC.

- **Gamma de l'or** : options sur l'ETF GLD (open interest de la veille), converties en prix de l'or. Les options COMEX, plus grosses, ne sont pas incluses. Saisis ton prix XAUUSD dans la page pour caler les niveaux sur ton broker.
- **Pas de gamma pour l'EUR/USD et le DAX** : les données gratuites seraient trompeuses.
- **Yahoo Finance bloque parfois les serveurs GitHub.** Le script bascule alors sur Stooq ou FRED. Les sources en échec sont listées en bas de la page.
- **Ta lecture et la case « événement »** sont enregistrées dans le navigateur de chaque appareil.
- Les seuils des signaux sont dans `macro_dashboard.py`, fonction `assemble`.

## Exécution automatique sur cTrader (compte démo d'abord)

`ctrader.js` (Open API, JSON sur WebSocket), `executor.js` (ordres et garde-fous) et `execution.json` (réglages). Quand la veille trouve une « entrée propre », le bot ouvre 3 positions (25 / 55 / 20 %) avec le même stop et les TP1/TP2/TP3, pour 1 % du solde du compte. Après le TP1, le scan déplace le stop au point d'entrée. Garde-fous : compte démo uniquement tant que `demo_seulement` est vrai, 3 trades par jour au maximum, arrêt après 2 stops consécutifs, perte du jour limitée à 2 %, pas d'ordre autour des annonces fortes. Secrets GitHub nécessaires : `CTRADER_CLIENT_ID`, `CTRADER_CLIENT_SECRET`, `CTRADER_ACCESS_TOKEN`. Le workflow « Test cTrader » vérifie la liaison (comptes, symboles, ordre test sur démo).
