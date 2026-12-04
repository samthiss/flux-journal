#!/bin/bash
# Le bot entier, en un double-clic : un seul terminal, les deux moitiés.
#
# Il y a deux boucles, et il en faut deux : bot.py surveille signal.txt et
# clique dans VolFix, bot-pull.py interroge le journal et écrit ce fichier. Le
# serveur ne peut pas atteindre la machine, d'où le pull ; et le fichier vidé
# est la poignée de main entre les deux. Ce que ce lanceur enlève, c'est
# seulement d'avoir à ouvrir deux fenêtres et à reposer deux variables.
#
# bot.py vit à côté du bot, hors du repo (~/volfix-bot), parce que c'est lui
# qui porte la calibration de l'écran de CETTE machine.
#
# La fenêtre reste ouverte à la fin, y compris sur une erreur : sinon le
# message qui dit quoi faire disparaît avec elle.
#
# `caffeinate -di` tient la machine éveillée tant que le pont tourne. Le `-i`
# empêche la veille système, et le `-d` empêche l'ÉCRAN de s'éteindre — c'est
# celui qui compte vraiment : bot.py clique sur ce qu'il voit, un écran noir et
# il ne trouve plus ni la chart ni les traits de couleur.

BOT="$HOME/volfix-bot/bot.py"
cd "$(dirname "$0")/.." || exit 1

# Tant que le pont vit, la machine reste réveillée. `-w $$` suit CE shell, donc
# l'assertion tombe d'elle-même à la fermeture de la fenêtre, même si le script
# est tué : rien à nettoyer, et pas de Mac qui ne dort plus jamais.
if command -v caffeinate >/dev/null; then
  caffeinate -di -w $$ &
fi

# Le Python de python.org : c'est le seul qui a pyautogui, et celui dont les
# certificats ont été installés. `command -v` y mène déjà, mais on ne veut pas
# tomber sur le python3 d'Apple le jour où le PATH change.
PY=""
for p in /usr/local/bin/python3 "$(command -v python3)" "$(command -v python)"; do
  if [ -x "$p" ] && "$p" -c "import pyautogui" 2>/dev/null; then PY="$p"; break; fi
done
if [ -z "$PY" ]; then
  echo "Aucun Python avec pyautogui sur cette machine — le bot ne peut pas cliquer."
  echo "Essaie :  /usr/local/bin/python3 -m pip install pyautogui"
else
  # Une seule copie de bot.py à la fois. Deux bots qui lisent le même
  # signal.txt, ce sont deux ordres posés pour un seul signal.
  if pgrep -f "volfix-bot/bot.py" >/dev/null; then
    echo "bot.py tourne déjà ailleurs — je ne lance que le pont."
  elif [ ! -f "$BOT" ]; then
    echo "bot.py introuvable dans ~/volfix-bot — je ne lance que le pont."
  else
    # -u : sans ça les messages des deux boucles sortent par paquets, et on ne
    # voit plus dans quel ordre les choses se sont passées.
    "$PY" -u "$BOT" &
    CLIQUEUR=$!
    # Ctrl-C arrête les deux. Sans ce trap, le cliqueur survit à la fenêtre et
    # c'est lui qu'on retrouve en train de poser un ordre le lendemain.
    trap 'kill "$CLIQUEUR" 2>/dev/null' EXIT INT TERM
    sleep 1
  fi

  "$PY" -u scripts/bot-pull.py

  # Le cliqueur s'arrête AVANT l'invite de fin, pas en fermant la fenêtre :
  # sinon il resterait en vie tout le temps que l'invite est à l'écran, prêt à
  # cliquer un signal que plus personne ne surveille. Le trap reste comme
  # filet pour les sorties qui ne passent pas par ici.
  [ -n "$CLIQUEUR" ] && kill "$CLIQUEUR" 2>/dev/null
  wait 2>/dev/null
fi

echo
echo "— Tout est arrêté. Tu peux fermer cette fenêtre. —"
read -r -n 1 -p "Entrée pour fermer… " _
