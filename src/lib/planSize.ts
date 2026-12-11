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
 *
 * TOUT CE QUI PRÉCÈDE VAUT POUR UN COMPTE FINANCÉ. Un compte à passer est une
 * autre question — voir le mode challenge plus bas.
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
/*
 * Depuis le 11.12.2026 (méthode des zones sur tous les marchés) : les lots du
 * tableau des marchés du trader comme plafond, réduits pour que le SL de la
 * paire ne risque jamais plus de 500 $. À un lot, une seule sortie.
 */
export const LOTS_PAR_PAIRE: Record<string, number> = { "6E": 4, "6B": 4, "6J": 4, "6A": 5, "6C": 5, "6S": 2, "6N": 4, MES: 5, MNQ: 3, MYM: 5, M2K: 5, MGC: 3, MCL: 5, NG: 2, ZS: 2, ZW: 2, ZC: 2, ZM: 2, ZL: 3, ZN: 1, TN: 1, FDXM: 1, FESX: 2, FGBL: 2 };

/**
 * LE MODE CHALLENGE : la taille montée tant qu'un compte n'est pas passé.
 *
 * Un compte à passer n'est pas un compte à tenir. L'objectif est +3000 $ avant
 * −2000 $ de drawdown, et le drawdown ne coûte alors PAS d'argent : il ne coûte
 * que le compte. La seule question est donc le taux de casse, pas le profit.
 *
 * Rejoué le 10.12.2026 depuis chacune des 134 journées de départ de l'année
 * (`scripts/essai-taille-carnet.ts` pour la mécanique), avec la limite du jour
 * traitée comme PERDANTE du compte, le cas sévère :
 *
 *   taille du plan   100 % passés, 0 % cassés, 10 journées, pire creux  −787 $
 *   ×1,5 (ci-dessous) 99 % passés, 1 % cassé,   8 journées, pire creux −1376 $
 *   5 lots partout    96 % passés, 4 % cassés,  7 journées, pire creux −1595 $
 *
 * ×1,5 ACHÈTE DEUX JOURNÉES POUR UN DÉPART SUR 134. Au-delà, non : 5 lots
 * partout ne gagne qu'une journée de plus et quadruple les journées à −1000 $
 * (4 contre 1 sur l'année).
 *
 * LE RISQUE PAR TRADE PASSE À 1000 $, et c'est ce qui rend ×1,5 atteignable :
 * les 500 $ sont sa règle personnelle, la vraie limite de la firme est la perte
 * journalière de 1000 $. Sans ça, ZN et ZW resteraient à 2 lots (15 × 12,5 × 3
 * = 563 $) et la montée ne porterait que sur 6E et 6B.
 *
 * CE QUE ÇA COÛTE, et il faut le savoir : à 1000 $ par trade, un seul perdant
 * termine la journée, et le moindre glissement la dépasse. C'est tenable pour
 * passer un compte, pas pour en tenir un — d'où l'interrupteur, et pas un
 * changement de constante qu'on oublierait d'éteindre.
 */
export const RISQUE_CHALLENGE = 1000;

/** La taille de base en mode challenge : celle du plan, ×1,5. */
export const LOTS_BASE_CHALLENGE = 3;

/** La taille par paire en mode challenge. Une absence vaut `LOTS_BASE_CHALLENGE`. */
export const LOTS_CHALLENGE: Record<string, number> = { "6N": 5, "6C": 5, ZS: 5 };

/**
 * Les lots que la règle du risque autorise sur cette paire, au plus 5.
 *
 * 6N et 6C tombent exactement sur 500 $ à 4 lots : la limite est « jamais
 * plus de 500 », donc 500 passe. Sert de garde-fou aux tableaux ci-dessus : une
 * taille qui violerait le risque par trade est ramenée à ce qu'il permet, même
 * si quelqu'un l'écrit dans `LOTS_PAR_PAIRE`.
 *
 * `challenge` n'a pas de valeur par défaut, ici et dans tout ce fichier : la
 * taille se lit à quatre endroits — reminders, autoOrders, LIVE et PAIRES — et
 * un défaut laisserait l'un d'eux poser la taille du plan pendant que les
 * autres posent celle du challenge. Les quatre ou aucun.
 */
export function lotsMaxDuPlan(p: PairPlan, challenge: boolean): number {
  const parLot = p.sl * p.tickValue;
  if (!(parLot > 0)) return challenge ? LOTS_BASE_CHALLENGE : LOTS_BASE;
  return Math.max(1, Math.min(MAX_CONTRATS, Math.floor((challenge ? RISQUE_CHALLENGE : RISQUE_MAX_TRADE) / parLot)));
}

/** La taille voulue sur cette paire, jamais au-delà de ce que le risque permet. */
export const lotsDuPlan = (p: PairPlan, challenge: boolean) =>
  Math.min(
    challenge ? (LOTS_CHALLENGE[p.symbol] ?? LOTS_BASE_CHALLENGE) : (LOTS_PAR_PAIRE[p.symbol] ?? LOTS_BASE),
    lotsMaxDuPlan(p, challenge)
  );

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
export function lotsPour(p: PairPlan, contratsPris: number, challenge: boolean): number {
  const libres = MAX_CONTRATS - contratsPris;
  if (libres <= 0) return 0;
  return Math.min(lotsDuPlan(p, challenge), libres);
}
