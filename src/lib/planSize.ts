/**
 * Combien de lots cet ordre prend.
 *
 * Le plan posait 2 lots partout, pour une raison de place : la firme autorise
 * **5 contrats ouverts en même temps**, et il faut pouvoir tenir deux
 * positions — 2 + 2 = 4, ça passe. Mais mesuré sur l'année, **77 % des trades
 * partent alors que rien d'autre n'est ouvert** : les cinq contrats sont là et
 * trois ne servent pas.
 *
 * La règle retenue le 02.12.2026, et c'est la version prudente :
 *
 *   Au moment où l'ordre est **posé** — pas rempli — si aucune position n'est
 *   ouverte ET aucun autre ordre n'attend ailleurs, l'ordre prend la taille
 *   maximale que la règle des 500 $ par trade autorise. Sinon 2 lots.
 *
 * Pourquoi « à la pose » et pourquoi « rien en attente ailleurs » : la taille
 * part avec le bracket, donc elle se décide quand l'ordre est posé. Un ordre
 * posé gros alors qu'un autre attend pourrait se faire rejoindre — 4 + 2 = 6,
 * au-dessus du plafond. Exiger qu'aucun autre n'attende rend le dépassement
 * impossible sans rien demander au bot.
 *
 * Ce que ça rapporte, rejoué sur l'année : **+249 $/mois**, et **pas un
 * dollar** de drawdown, de pire journée ni de jour sous la limite
 * personnelle en plus — 824 $ de DD et −638 $ de pire journée avant comme
 * après. C'est de la place qui ne servait pas.
 *
 * La version qui rapporte dix fois plus — plafonner la grosse taille à 3 lots
 * et la prendre dès qu'on est à plat, sans regarder les attentes : +1 169
 * $/mois — fait monter le drawdown à 1 394 et la pire journée à −957, avec
 * cinq journées sous la limite personnelle de 500 $ au lieu d'une.
 * **Écartée par le trader le 02.12.2026 : on reste sur la version prudente.**
 * Ne pas la reproposer sans qu'il en reparle. Son drawdown est de toute façon
 * surestimé, la simulation n'appliquant pas la règle des 500 $ par jour qui
 * aurait fermé ces journées-là ; la mesure honnête n'a pas été faite, puisque
 * la décision est prise. Mesures dans `scripts/essai-taille.ts`.
 */
import type { PairPlan } from "@/lib/tradingPlan";

/** Les contrats ouverts en même temps que la firme autorise. */
export const MAX_CONTRATS = 5;

/** La perte maximale acceptée sur un trade, règle personnelle. */
export const RISQUE_MAX_TRADE = 500;

/** La taille de toujours, celle qui laisse la place à une seconde position. */
export const LOTS_BASE = 2;

/**
 * Les lots que la règle des 500 $ autorise sur cette paire, au plus 5.
 *
 * 6N et 6C tombent exactement sur 500 $ à 4 lots : la limite est « jamais
 * plus de 500 », donc 500 passe.
 */
export function lotsMaxDuPlan(p: PairPlan): number {
  const parLot = p.sl * p.tickValue;
  if (!(parLot > 0)) return LOTS_BASE;
  return Math.max(1, Math.min(MAX_CONTRATS, Math.floor(RISQUE_MAX_TRADE / parLot)));
}

/**
 * Les lots de l'ordre qu'on pose maintenant.
 *
 * `contratsOuverts` : ce que les positions en cours occupent déjà.
 * `ordresAilleurs` : des ordres d'autres paires attendent-ils d'être remplis ?
 *
 * Rend 0 quand il ne reste pas la place d'une position : l'appelant ne doit
 * alors rien poser — c'est ce que la firme ferait de toute façon.
 */
export function lotsPour(p: PairPlan, contratsOuverts: number, ordresAilleurs: boolean): number {
  const libres = MAX_CONTRATS - contratsOuverts;
  if (libres <= 0) return 0;
  if (contratsOuverts > 0 || ordresAilleurs) return Math.min(LOTS_BASE, libres);
  return Math.min(lotsMaxDuPlan(p), libres);
}
