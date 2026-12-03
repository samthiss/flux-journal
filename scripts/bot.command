#!/bin/bash
# Le pont vers le bot, en double-clic.
#
# Un fichier .command s'ouvre dans Terminal quand on le double-clique : c'est
# la seule façon, sur ce Mac, de lancer le pont sans avoir à retrouver une
# commande. L'adresse et la clé sont dans ~/volfix-bot/config.json, donc il
# n'y a plus rien à reposer quand on ferme le terminal.
#
# Garde la fenêtre ouverte à la fin, même en cas d'erreur : sinon le message
# qui dit quoi faire disparaît avec elle.

cd "$(dirname "$0")/.." || exit 1

# Le Python de python3.org si on l'a — c'est celui qui fait tourner pyautogui
# et celui dont les certificats ont été installés.
PY=$(command -v python3 || command -v python)
if [ -z "$PY" ]; then
  echo "Python 3 introuvable sur cette machine."
else
  "$PY" scripts/bot-pull.py
fi

echo
echo "— Le pont est arrêté. Tu peux fermer cette fenêtre. —"
read -r -n 1 -p "Entrée pour fermer… " _
