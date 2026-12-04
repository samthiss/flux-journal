/**
 * Combien de lots cet ordre prend.
 *
 * Le plan posait 2 lots partout, pour une raison de place : la firme autorise
 * **5 contrats ouverts en même temps**, et il faut pouvoir tenir deux
 * positions — 2 + 2 = 4, ça passe. Mais mesuré sur l'année, **77 % des trades
 * partent alors que rien d'autre n'est ouvert** : les cinq contrats sont là et
 * trois ne servent pas.
 *
 * LA RÈGLE, revue le 04.12.2026 : une TAILLE FIXE PAR PAIRE.
 *
 *   6N 4 · 6C 4 · ZS 3 · tout le reste 2
 *
 * Plus de condition à évaluer au moment de poser — on lit un nombre. Les
 * contrats encore libres restent la seule limite, et ils comptent AUSSI ceux
 * que les ordres en attente ont réservés (voir plus bas).
 *
 * POURQUOI CES TROIS PAIRES ET PAS LES AUTRES. Rejoué paire par paire sur
 * l'année (`scripts/essai-taille-carnet.ts`), monter 6N, 6C et ZS à leur
 * maximum rapporte **+763 $/mois — 3 882 → 4 645 — sans bouger d'un dollar ni
 * le drawdown (824 $) ni la pire journée (−638 $)** : leurs mauvais jours ne
 * tombent pas dans la mauvaise série du carnet, et aucun ne crée de journée
 * pire. Les deux suivantes coûtent, elles : 6B ajoute 218 $/mois mais porte le
 * drawdown à 962 et la pire journée à −797 ; 6E ajoute 429 et porte le
 * drawdown à **1 441**, la moitié du risque du pas complet à elle seule. 6E
 * attend des données à jour — celles-ci s'arrêtent au 12.11.2026.
 *
 * CE QUI REMPLACE LA RÈGLE DU 02.12.2026. Celle-là donnait la taille maximale
 * seulement si rien n'était ouvert NI en attente ailleurs : +249 $/mois, et
 * une condition à vérifier avant chaque ordre. La règle par paire rapporte
 * trois fois plus pour le même drawdown, et ne demande rien à personne.
 *
 * CE QUE LA MESURE NE DIT PAS, et c'est important : elle rejoue les trades
 * REMPLIS, pas les ordres en attente. En vrai, deux ordres peuvent attendre en
 * même temps — 6N à 4 lots et 6C à 4 lots font 8 contrats si les deux se
 * remplissent, au-dessus du plafond. D'où la réservation ci-dessous, qui
 * réduira parfois le second ordre. Les +763 $/mois sont donc un MAJORANT ; le
 * vrai chiffre est un peu plus bas, et il n'a pas été mesuré.
 *
 * La version « 3 lots partout dès qu'on est à plat » avait été écartée le
 * 02.12.2026 parce qu'elle portait le drawdown à 1 394 et la pire journée à
 * −957. Elle le reste : la règle par paire obtient plus sans ce coût.
 */
import type { PairPlan } from "@/lib/tradingPlan";

/** Les contrats ouverts en même temps que la firme autorise. */
export const MAX_CONTRATS = 5;

/** La perte maximale acceptée sur un trade, règle personnelle. */
export const RISQUE_MAX_TRADE = 500;

/** La taille par défaut, celle de toutes les paires qui n'ont pas été montées. */
export const LOTS_BASE = 2;

/**
 * La taille retenue pour chaque paire. Une absence vaut `LOTS_BASE`.
 *
 * Ces trois-là sont celles dont la montée ne coûte ni drawdown ni pire
 * journée, mesuré paire par paire. Ce n'est pas une formule : c'est une
 * décision par paire, et elle doit se relire comme telle.
 */
export const LOTS_PAR_PAIRE: Record<string, number> = { "6N": 4, "6C": 4, ZS: 3 };

/**
 * Les lots que la règle des 500 $ autorise sur cette paire, au plus 5.
 *
 * 6N et 6C tombent exactement sur 500 $ à 4 lots : la limite est « jamais
 * plus de 500 », donc 500 passe. Sert de garde-fou au tableau ci-dessus : une
 * taille qui violerait les 500 $ est ramenée à ce que le risque permet, même
 * si quelqu'un l'écrit dans `LOTS_PAR_PAIRE`.
 */
export function lotsMaxDuPlan(p: PairPlan): number {
  const parLot = p.sl * p.tickValue;
  if (!(parLot > 0)) return LOTS_BASE;
  return Math.max(1, Math.min(MAX_CONTRATS, Math.floor(RISQUE_MAX_TRADE / parLot)));
}

/** La taille voulue sur cette paire, jamais au-delà de ce que 500 $ permettent. */
export const lotsDuPlan = (p: PairPlan) => Math.min(LOTS_PAR_PAIRE[p.symbol] ?? LOTS_BASE, lotsMaxDuPlan(p));

/**
 * Les lots de l'ordre qu'on pose maintenant.
 *
 * `contratsPris` : ce que les positions ouvertes occupent, PLUS ce que les
 * ordres en attente ont réservé. Les deux comptent, parce qu'un ordre en
 * attente peut se remplir à tout instant : sans cette réservation, 6N à 4 lots
 * et 6C à 4 lots passeraient tous les deux et feraient 8 contrats chez la
 * firme. La taille part avec le bracket, donc elle se décide à la pose et ne
 * peut plus être corrigée après.
 *
 * Rend 0 quand il ne reste pas la place d'une position : l'appelant ne doit
 * alors rien poser — c'est ce que la firme ferait de toute façon.
 */
export function lotsPour(p: PairPlan, contratsPris: number): number {
  const libres = MAX_CONTRATS - contratsPris;
  if (libres <= 0) return 0;
  return Math.min(lotsDuPlan(p), libres);
}
