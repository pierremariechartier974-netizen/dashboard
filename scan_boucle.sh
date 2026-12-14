#!/usr/bin/env bash
# Boucle de scan : un passage toutes les 5 minutes pendant ~5 h 30, puis le workflow se relance.
# Le dashboard (Pages) est aussi redéployé environ toutes les heures.
set -u
git config user.name "scanner-sdo"
git config user.email "scanner-sdo@users.noreply.github.com"
DEBUT=$(date +%s); DUREE=$((330 * 60)); DERNIER_DASH=0
while [ $(( $(date +%s) - DEBUT )) -lt $DUREE ]; do
  git rebase --abort 2>/dev/null; git pull -q --rebase -X theirs || { git fetch -q origin main && git reset -q --hard origin/main; }
  python canaux.py || true  # canaux Telegram (Olinvest, Kasper, Quantis) : lecture seule, contenu chiffré
  if python scan_fetch.py /tmp/scan_in.json; then
    node scan.js /tmp/scan_in.json || echo "scan.js en erreur"
  else
    echo "scan_fetch en erreur"
  fi
  git add signals
  if ! git diff --cached --quiet; then
    git commit -q -m "Scan : mise à jour des signaux"
    for i in 1 2 3; do git pull -q --rebase -X theirs && git push -q && break; git rebase --abort 2>/dev/null; sleep 5; done
  fi
  # redéploie le dashboard toutes les heures (les crons GitHub sont irréguliers)
  if [ $(( $(date +%s) - DERNIER_DASH )) -ge 3500 ]; then
    gh workflow run update.yml --ref main -R "$GITHUB_REPOSITORY" >/dev/null 2>&1 && DERNIER_DASH=$(date +%s)
  fi
  # veille géopolitique : relancée si plus vieille que 40 min (les crons GitHub sont irréguliers)
  GEO_T=$(python -c "import json;print(int(json.load(open('signals/geopol.json')).get('le',0)/1000))" 2>/dev/null || echo 0)
  if [ $(( $(date +%s) - GEO_T )) -ge 2400 ] && [ $(( $(date +%s) - ${DERNIER_GEO:-0} )) -ge 1500 ]; then
    gh workflow run geopol.yml --ref main -R "$GITHUB_REPOSITORY" >/dev/null 2>&1 && DERNIER_GEO=$(date +%s)
  fi
  # volatilité implicite (GVZ, OVX, DVOL) : rafraîchie toutes les heures, sert à la règle « IV haute → sortie complète à 3R »
  IV_T=$(python -c "import json;print(int(json.load(open('signals/iv.json')).get('_le',0)/1000))" 2>/dev/null || echo 0)
  if [ $(( $(date +%s) - IV_T )) -ge 3600 ]; then python verif/iv_fetch.py signals/iv.json 2>/dev/null && git add signals/iv.json && git commit -q -m "IV : mise à jour" && { git pull -q --rebase -X theirs && git push -q; } || true; fi
  # apprentissage du samedi : relancé si le cron GitHub ne l'a pas fait (samedi après 19 h 45 UTC ou dimanche, dernier backtest de plus de 6 jours)
  BT_T=$(python -c "import json,datetime;print(int(datetime.datetime.fromisoformat(json.load(open('signals/backtest.json'))['genere_le'].replace('Z','+00:00')).timestamp()))" 2>/dev/null || echo 0)
  J=$(date -u +%u); HM=$(date -u +%H%M)
  if { [ "$J" = 7 ] || { [ "$J" = 6 ] && [ "$HM" -ge 1945 ]; }; } && [ $(( $(date +%s) - BT_T )) -ge 518400 ] && [ -z "${BT_LANCE:-}" ]; then
    gh workflow run backtest.yml --ref main -R "$GITHUB_REPOSITORY" >/dev/null 2>&1 && BT_LANCE=1
  fi
  # attend le prochain multiple de 5 minutes (+20 s pour laisser les bougies se clôturer)
  MAINTENANT=$(date +%s); PROCHAIN=$(( (MAINTENANT / 300 + 1) * 300 + 20 ))
  sleep $(( PROCHAIN - MAINTENANT ))
done
