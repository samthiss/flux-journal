/**
 * L'état d'une zone : de quel côté elle est armée, ou pas du tout.
 *
 * **Une seule implémentation de la règle**, parce qu'il y en avait deux et
 * qu'elles ne disaient pas la même chose. Le backtest (`findTouches`) garde un
 * côté armé ; l'application gardait une distance maximale sans mémoire du
 * côté. Mesuré sur l'année : **452 séances par an** où l'application aurait
 * posé un ordre que le backtest refuse (`scripts/essai-rearmement.ts`). Comme
 * tous les chiffres du plan viennent du backtest, ces ordres-là étaient des
 * trades hors des chiffres mesurés.
 *
 * La règle, celle du moteur :
 *
 *  - une bougie **entièrement** à `rearm` ticks au-dessus de la ligne arme un
 *    ACHAT (le prix est au-dessus, il redescendra dessus) ; entièrement en
 *    dessous, une VENTE ;
 *  - **chaque touche consomme l'armement.** Il faut repartir à `rearm` ticks
 *    pour réarmer.
 *
 * Deux conséquences que l'ancienne version ratait. Une ligne **traversée** ne
 * se rejoue pas dans le même sens : passer 30 ticks sous la ligne n'y réarme
 * pas un achat, ça y arme une vente. Et c'est le **bord le plus proche** de la
 * bougie qui compte, pas le plus éloigné : une bougie à cheval sur la ligne
 * n'éloigne de rien, alors qu'elle pouvait compter 30 ticks avec un maximum
 * pris sur son extrême.
 */

/** Armée pour un achat, pour une vente, ou pas armée. */
export type Arme = 1 | -1 | 0;

/** Ce qu'on retient d'une zone entre deux passages. */
export type EtatZone = {
  arme: Arme;
  /**
   * Le meilleur éloignement obtenu depuis la dernière touche, en ticks, du
   * côté le plus avancé — le bord le plus proche de la bougie, comme la règle.
   * Ne sert qu'à montrer la progression vers le réarmement ; c'est `arme` qui
   * décide.
   */
  progres: number;
  /** Quand la zone a été travaillée pour la dernière fois. */
  dernierePoussee: number | null;
  /**
   * De quel côté le prix ARRIVAIT à la dernière touche : 1 il venait d'en
   * haut (la zone était armée pour un achat), −1 d'en bas, 0 pas de touche.
   *
   * Sert à distinguer deux situations que le même libellé mélangeait : une
   * zone **touchée** dont le prix est reparti du côté d'où il venait, et une
   * zone **traversée**, dont le prix est passé de l'autre côté. La première
   * se réarmera dans le sens du trade qu'on a manqué, la seconde dans le sens
   * inverse — et c'est ce qui a trompé le trader sur 6C le 03.12.2026.
   */
  coteTouche: Arme;
};

export const ETAT_NEUF: EtatZone = { arme: 0, progres: 0, dernierePoussee: null, coteTouche: 0 };

/** Une bougie, de quoi juger un côté. */
export type Bougie = { t: number; h: number; l: number; c?: number };

/**
 * Fait avancer l'état d'une zone d'une bougie.
 *
 * `touche` dit si cette bougie a travaillé la zone — c'est à l'appelant de le
 * décider, parce que la définition dépend de la fenêtre d'ordres : hors
 * fenêtre, le passage du prix sur la ligne suffit ; dans la fenêtre, il faut
 * que le prix de l'ordre ait été traversé.
 */
export function avancer(etat: EtatZone, c: Bougie, niveau: number, tick: number, rearmTicks: number, touche: boolean): EtatZone {
  const eps = tick * 1e-3;
  const rearm = rearmTicks * tick;
  // Le côté, seulement si la bougie est ENTIÈREMENT au-delà.
  const cote: Arme = c.l >= niveau + rearm - eps ? 1 : c.h <= niveau - rearm + eps ? -1 : 0;
  if (cote) return { arme: cote, progres: rearmTicks, dernierePoussee: etat.dernierePoussee, coteTouche: etat.coteTouche };
  // Pas encore assez loin : on retient la progression, bord le plus proche.
  const avance = Math.max(c.l - niveau, niveau - c.h) / tick;
  const progres = etat.arme ? rearmTicks : Math.max(etat.progres, avance, 0);
  if (touche) {
    /*
      Le côté d'où le prix arrivait. L'armement le dit quand il existe : armée
      pour un achat, le prix était au-dessus. À la PREMIÈRE touche de la
      journée il n'y a pas d'armement — la zone n'est suivie qu'à partir de
      là — et on le déduit alors de la bougie elle-même : une bougie qui
      clôture sous la ligne arrivait d'au-dessus.
    */
    const dedans = etat.arme || (c.c !== undefined ? (c.c < niveau ? 1 : -1) : 0);
    return { arme: 0, progres: 0, dernierePoussee: c.t, coteTouche: dedans as Arme };
  }
  return { arme: etat.arme, progres, dernierePoussee: etat.dernierePoussee, coteTouche: etat.coteTouche };
}

/** La zone est-elle jouable ? */
export const jouable = (e: { arme: Arme }) => e.arme !== 0;

/** Le sens que l'armement impose, ou null si la zone n'est pas jouable. */
export const sensDe = (e: { arme: Arme }): "Long" | "Short" | null => (e.arme === 1 ? "Long" : e.arme === -1 ? "Short" : null);
