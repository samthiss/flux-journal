/**
 * Les stratégies qu'un trade peut porter, telles que le journal les propose.
 *
 * **Trois, dans UN SEUL champ** — c'est ce que le trader a demandé le
 * 04.12.2026. Level Bounce est la stratégie des lignes tracées à la main, celle
 * que Databento mesure ; Backtest reverse et Trend run sont les deux
 * stratégies du profil de volume, celles que le Trading Plan de la checklist
 * tient.
 *
 * Elles étaient d'abord dans le champ `setup`, à part. Deux menus côte à côte
 * posaient la même question deux fois, et il n'y en veut qu'un.
 *
 * Les autres — Volume academy, Trend Retest, les deux VWAP — avaient été
 * proposées avant que rien n'ait été pris dessous, et faisaient un menu
 * auquel répondre plutôt qu'une question. Un trade qui en porte encore une la
 * garde : le formulaire montre une valeur enregistrée qu'il ne propose pas.
 */
export const STRATEGY_OPTIONS = ["Level Bounce", "Backtest reverse", "Trend run"] as const;

/** The yearly levels ("Level Bounce", once "Support / Resistance Yearly"): the strategy backtested on Databento, whose levels and prices the journal can fill in. */
export const YEARLY_LEVELS = "Level Bounce";

/**
 * The strategies a trade is written with a stop, TP1, TP2 and a result. Only
 * the yearly levels have a zone to pick: the others' level is the VWAP or the
 * trend's broken zone, which move, so their prices are typed.
 */
export const PLANNED_STRATEGIES: readonly string[] = [
  YEARLY_LEVELS,
  // Les deux du profil de volume : elles ont un stop et des cibles, donc les
  // champs de prix et de résultat leur servent. Leur niveau ne se choisit pas
  // dans une liste de zones — il vient du profil, qui bouge — donc leurs prix
  // se tapent, comme le dit le commentaire ci-dessus.
  "Backtest reverse",
  "Trend run",
  "Trend Retest",
  "VWAP (Monthly)",
  "VWAP (Yearly)",
];
