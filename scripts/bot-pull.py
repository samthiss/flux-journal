#!/usr/bin/env python3
"""
Le pont entre le journal et le bot d'exécution.

Le bot tourne sur la machine du trader, derrière sa box : le serveur ne peut
pas l'appeler, donc c'est lui qui interroge le journal. Il demande les ordres
à poser et ceux à retirer, les exécute, puis accuse réception — et c'est cet
accusé qui marque la ligne dans Ordres du jour et déclenche la notification
sur le téléphone.

À faire :

  1. poser les deux variables d'environnement :

       export JOURNAL_URL=https://…up.railway.app
       export BOT_API_KEY=…            # la même que sur Railway

  2. lancer :  python3 scripts/bot-pull.py

Rien d'autre à configurer. Les deux listes sont vides la plupart du temps,
donc interroger toutes les vingt secondes ne coûte rien.

Ce que le bot VolFix reçoit : une ligne dans ~/volfix-bot/signal.txt,
« 6B LONG 1.3863 MAGENTA » pour poser ou « ANNULER 6B LONG » pour retirer.

La COULEUR est la consigne qui compte : le bot cherche le trait de cette
couleur sur la chart et pose l'ordre dessus, au pixel près. Le trait est
tracé d'avance, puisque la couleur appartient au niveau et non à l'ordre.
Sans trait de cette couleur, ou s'il y en a deux, le bot pose à distance fixe
du prix courant et le trader ajuste. Le prix dans le signal n'est qu'un
rappel : il n'est plus traduit en hauteur d'écran.

Le SL et les TP viennent du template de la paire, pas du journal.

Le journal n'est prévenu qu'une fois le fichier vidé par bot.py, ce qu'il fait
après avoir cliqué : c'est la seule preuve qu'il a lu le signal. Ça ne prouve
pas que l'ordre existe chez le courtier — pour ça il faut regarder VolFix.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request

# Le fichier que le bot VolFix surveille. Une ligne : « 6B LONG 1.3863 ».
FICHIER_SIGNAL = os.path.expanduser("~/volfix-bot/signal.txt")
# Où le bot dépose la raison d'un refus : image introuvable, prix hors de
# l'échelle calibrée, marché non calibré. Lu juste après la consommation.
FICHIER_ERREUR = os.path.expanduser("~/volfix-bot/erreur.txt")

JOURNAL = os.environ.get("JOURNAL_URL", "").rstrip("/")
CLE = os.environ.get("BOT_API_KEY", "")
PERIODE = 20  # secondes entre deux interrogations
DELAI = 10  # secondes avant d'abandonner un appel
# Le temps laissé au bot : son execute_trade fait huit à dix secondes de clics,
# et il ne vide le fichier qu'après.
ATTENTE_AVANT = 60.0  # pour qu'il finisse le signal précédent
ATTENTE_APRES = 45.0  # pour qu'il lise le nôtre

if not JOURNAL or not CLE:
    sys.exit("Il manque JOURNAL_URL ou BOT_API_KEY.")

ENTETES = {"X-Bot-Key": CLE, "Content-Type": "application/json"}


class JournalInjoignable(Exception):
    """Réseau coupé, serveur en redéploiement, clé refusée."""


def appel(chemin: str, corps: dict | None = None) -> dict:
    """Un appel au journal, avec la bibliothèque standard seule.

    Pas de `requests` : ce script tourne sur le Python qui fait marcher
    pyautogui, et lui demander d'installer un paquet de plus est une panne en
    puissance. `urllib` suffit pour deux appels.
    """
    donnees = json.dumps(corps).encode() if corps is not None else None
    req = urllib.request.Request(f"{JOURNAL}{chemin}", data=donnees, headers=ENTETES, method="POST" if corps is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=DELAI) as r:
            return json.loads(r.read() or "{}")
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = json.loads(e.read() or "{}").get("error", "")
        except Exception:  # noqa: BLE001 — un corps illisible ne doit pas masquer le code
            pass
        raise JournalInjoignable(f"HTTP {e.code}{f' : {detail}' if detail else ''}") from e
    except urllib.error.URLError as e:
        # Un Python installé depuis python.org n'a pas de certificats tant
        # qu'on n'a pas lancé « Install Certificates.command » : sans eux
        # aucune adresse en https ne répond, et le message brut n'aide pas.
        if "CERTIFICATE_VERIFY_FAILED" in str(e):
            raise JournalInjoignable(
                "certificats absents de ce Python — lance une fois : "
                '"/Applications/Python 3.14/Install Certificates.command"'
            ) from e
        raise JournalInjoignable(str(e)) from e
    except (TimeoutError, OSError) as e:
        raise JournalInjoignable(str(e)) from e


def erreur_du_bot() -> str | None:
    """La raison d'un refus, et le fichier remis à zéro.

    Le bot vide toujours le fichier signal, même quand il refuse — sans quoi
    la file resterait bloquée. C'est donc ici qu'on apprend que la
    consommation n'a pas abouti.
    """
    try:
        with open(FICHIER_ERREUR) as f:
            m = f.read().strip()
    except FileNotFoundError:
        return None
    if m:
        open(FICHIER_ERREUR, "w").close()
    return m or None


def fichier_vide() -> bool:
    """Le bot a-t-il fini de traiter le signal précédent ?

    bot.py vide le fichier une fois `execute_trade` terminé, soit huit à dix
    secondes de clics après l'avoir lu. Un fichier vide est donc la seule
    preuve disponible qu'il a bien consommé le signal — on s'en sert comme
    poignée de main dans les deux sens.
    """
    try:
        with open(FICHIER_SIGNAL) as f:
            return not f.read().strip()
    except FileNotFoundError:
        return True


def attendre_vide(limite: float) -> bool:
    """Attend que le bot ait consommé, au plus `limite` secondes."""
    fin = time.time() + limite
    while time.time() < fin:
        if fichier_vide():
            return True
        time.sleep(0.5)
    return fichier_vide()


def send_signal_to_bot(market: str, side: str, prix: float | None = None, couleur: str | None = None,
                       lots: float | None = None) -> None:
    """Dépose le signal que le bot VolFix surveille.

    Une ligne : « 6B LONG 1.3863 MAGENTA 3LOTS ».

    La COULEUR est la consigne qui compte : le bot cherche le trait de cette
    couleur sur la chart et pose l'ordre dessus, au pixel près. Deux niveaux
    d'une même paire le même jour reçoivent donc deux couleurs, sans quoi le
    bot verrait deux traits et refuserait de choisir.

    Le prix, lui, n'est plus qu'un rappel affiché : depuis le 29.11.2026 le
    bot ne traduit plus un prix en hauteur d'écran. Sans trait de la bonne
    couleur, il pose à distance fixe du prix courant et le trader ajuste.

    Le SL et les TP restent ceux de son template VolFix : le signal ne les
    porte pas.

    LA TAILLE, elle, est écrite depuis le 02.12.2026 : « 3LOTS ». Le journal
    la décide à la pose — plus que 2 lots quand rien n'est ouvert ni en
    attente ailleurs (voir src/lib/planSize.ts). **Tant que le bot VolFix ne
    lit pas ce champ, il posera la taille de son template**, et le journal
    enregistrerait un résultat pour une taille qui n'a pas été tradée : c'est
    pourquoi la taille est corrigeable au remplissage dans la page.
    """
    os.makedirs(os.path.dirname(FICHIER_SIGNAL), exist_ok=True)
    ligne = (f"{market.upper()} {side.upper()}"
             + (f" {prix!r}" if prix is not None else "")
             + (f" {couleur.upper()}" if couleur else "")
             + (f" {lots:g}LOTS" if lots else ""))
    with open(FICHIER_SIGNAL, "w") as f:
        f.write(ligne)
    print(f"Signal envoyé: {ligne}")


def passer_ordre(o: dict) -> None:
    """Un ordre du journal devient un signal pour VolFix.

    Deux attentes encadrent l'écriture, parce que le fichier ne tient qu'un
    signal à la fois :

      - avant, que le précédent soit consommé — sinon on l'écraserait, et le
        bot effacerait le nôtre en finissant le sien ;
      - après, que le bot ait vidé le fichier — c'est ce qui prouve qu'il a
        lu, et seulement alors le journal est prévenu.

    Sans cette seconde attente, le journal afficherait « posé » pour un signal
    que le bot n'a peut-être jamais vu : fichier oublié, bot arrêté, VolFix
    fermé.
    """
    if not attendre_vide(ATTENTE_AVANT):
        raise RuntimeError(f"Le signal précédent n'est pas consommé après {ATTENTE_AVANT:.0f} s — bot arrêté ou bloqué ?")
    send_signal_to_bot(o["symbol"], "LONG" if o["side"] == "long" else "SHORT", o.get("entry"), o.get("couleur"),
                       o.get("lots"))
    if not attendre_vide(ATTENTE_APRES):
        raise RuntimeError(f"Le bot n'a pas lu le signal en {ATTENTE_APRES:.0f} s — vérifie qu'il tourne et que VolFix est ouvert")
    refus = erreur_du_bot()
    if refus:
        raise RuntimeError(refus)


def retirer_ordre(o: dict) -> None:
    """Le retrait d'un ordre que le bot avait posé.

    Même protocole que la pose, autre première ligne : « ANNULER 6E LONG ».
    bot.py la reconnaît et annule les ordres en attente du marché — le journal
    n'en laisse qu'un par paire, donc ça revient au même.

    S'il n'a aucun moyen d'annuler configuré, il lève et ne vide pas le
    fichier : l'attente ci-dessous expire, l'échec remonte au journal, et la
    ligne passe au rouge avec « retire-le à la main ». C'est voulu — accuser un
    retrait qui n'a pas eu lieu laisserait l'ordre dormir chez le courtier.
    """
    if not attendre_vide(ATTENTE_AVANT):
        raise RuntimeError(f"Le signal précédent n'est pas consommé après {ATTENTE_AVANT:.0f} s — bot arrêté ou bloqué ?")
    os.makedirs(os.path.dirname(FICHIER_SIGNAL), exist_ok=True)
    with open(FICHIER_SIGNAL, "w") as f:
        f.write(f"ANNULER {o['symbol'].upper()} {'LONG' if o['side'] == 'long' else 'SHORT'}")
    print(f"Annulation envoyée: {o['symbol']} {o['side']} · {o['raison']}")
    if not attendre_vide(ATTENTE_APRES):
        raise RuntimeError(f"Le bot n'a pas annulé en {ATTENTE_APRES:.0f} s — retire l'ordre à la main dans VolFix")


def sortir_position(o: dict) -> None:
    """La sortie d'une position ouverte, au marché.

    Rien à voir avec un retrait : on retire un ordre qui n'a pas été rempli,
    on sort d'une position qui l'est. Le signal porte donc un verbe à lui,
    pour que le bot ne puisse pas confondre les deux.
    """
    if not attendre_vide(ATTENTE_AVANT):
        raise RuntimeError(f"Le signal précédent n'est pas consommé après {ATTENTE_AVANT:.0f} s — bot arrêté ou bloqué ?")
    os.makedirs(os.path.dirname(FICHIER_SIGNAL), exist_ok=True)
    with open(FICHIER_SIGNAL, "w") as f:
        f.write(f"SORTIR {o['symbol'].upper()}")
    print(f"Sortie envoyée: {o['symbol']} · {o['raison']}")
    if not attendre_vide(ATTENTE_APRES):
        raise RuntimeError(f"Le bot n'a pas soldé en {ATTENTE_APRES:.0f} s — sors de la position à la main dans VolFix")
    refus = erreur_du_bot()
    if refus:
        raise RuntimeError(refus)


def accuser(ordre_id: str, fait: str, erreur: str | None = None) -> None:
    """Dit au journal ce qui s'est passé. Un échec est écrit sur la ligne."""
    corps: dict = {"fait": fait}
    if erreur:
        corps["erreur"] = erreur[:300]
    appel(f"/api/bot/orders/{ordre_id}", corps)


# Les ordres qu'on vient de se faire refuser, et quand : inutile de les
# représenter toutes les vingt secondes, un écran qui n'est pas dans le bon
# état le reste un moment.
#
# Deux minutes, et non dix : le repos protège d'un ordre qui raterait en
# boucle, mais dix minutes rendaient toute mise au point impossible — on
# corrige la cause en trente secondes puis on attend un quart d'heure. Au
# besoin, redémarrer le pont efface les repos en cours.
REFUSES: dict[str, float] = {}
REPOS_APRES_REFUS = 120.0


def un_tour() -> None:
    travail = appel("/api/bot/orders")

    for o in travail["aPoser"]:
        if time.time() - REFUSES.get(o["id"], 0) < REPOS_APRES_REFUS:
            continue
        try:
            passer_ordre(o)
        except Exception as e:  # noqa: BLE001 — tout échec doit remonter au journal
            REFUSES[o["id"]] = time.time()
            accuser(o["id"], "pose", str(e))
        else:
            REFUSES.pop(o["id"], None)
            accuser(o["id"], "pose")

    for o in travail["aRetirer"]:
        if time.time() - REFUSES.get(o["id"], 0) < REPOS_APRES_REFUS:
            continue
        try:
            retirer_ordre(o)
        except Exception as e:  # noqa: BLE001
            REFUSES[o["id"]] = time.time()
            accuser(o["id"], "retrait", str(e))
        else:
            REFUSES.pop(o["id"], None)
            accuser(o["id"], "retrait")

    # Les sorties en dernier : une position ouverte vaut toujours mieux d'être
    # soldée tard que pas du tout, mais une pose ou un retrait manqué coûte sa
    # fenêtre, qui ne revient pas.
    for o in travail.get("aSortir", []):
        if time.time() - REFUSES.get(o["id"], 0) < REPOS_APRES_REFUS:
            continue
        try:
            sortir_position(o)
        except Exception as e:  # noqa: BLE001
            REFUSES[o["id"]] = time.time()
            accuser(o["id"], "sortie", str(e))
        else:
            REFUSES.pop(o["id"], None)
            accuser(o["id"], "sortie")


def main() -> None:
    print(f"Bot relié à {JOURNAL}, interrogation toutes les {PERIODE} s. Ctrl-C pour arrêter.")
    while True:
        try:
            un_tour()
        except JournalInjoignable as e:
            # Réseau coupé, serveur en redéploiement : on réessaiera au tour
            # suivant. Rien n'est perdu — le journal garde le travail à faire
            # jusqu'à ce qu'un accusé arrive.
            print(f"[{time.strftime('%H:%M:%S')}] journal injoignable : {e}")
        time.sleep(PERIODE)


if __name__ == "__main__":
    main()
