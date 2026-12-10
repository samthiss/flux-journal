/**
 * D'où vient le prix, et ce que son retard autorise.
 *
 * Le journal a vécu jusqu'ici sur une seule source — l'endpoint de graphiques
 * de Yahoo, différé d'une dizaine de minutes — et tous ses seuils ont été
 * taillés pour ce retard. La marge de 20 ticks avant de poser un ordre, le
 * quart d'heure au-delà duquel on ne pose plus, la demi-heure au-delà de
 * laquelle on ne notifie plus : ces trois nombres ne disent rien sur la
 * stratégie, ils disent seulement « la cotation a dix minutes de retard ».
 *
 * Avec un flux temps réel, les trois changent ensemble, et c'est pour ça
 * qu'ils sont ici et pas éparpillés : brancher le flux en oubliant la marge
 * poserait les ordres 20 ticks trop tôt sur un prix exact, ce qui est pire
 * qu'avant.
 *
 * LE CHOIX SE FAIT PAR `NEXT_PUBLIC_QUOTE_SOURCE`, et il est public à dessein :
 * la page affiche l'âge du prix et la marge, donc le navigateur doit connaître
 * le profil. La CLÉ Databento, elle, reste côté serveur — elle n'apparaît
 * jamais dans ce fichier.
 */

/** Ce qu'un profil de source promet, et ce que le plan en déduit. */
export type ProfilSource = {
  /** Le nom montré à côté du prix. */
  nom: string;
  /** Vrai quand le prix est celui du marché, pas une photo vieille de dix minutes. */
  live: boolean;
  /**
   * La distance à une ligne à laquelle l'ordre est posé, en ticks.
   *
   * CE QU'ELLE COUVRE, retard ou pas : le journal ne regarde le prix QU'UNE
   * FOIS PAR MINUTE. Elle doit donc couvrir ce que le prix franchit entre deux
   * regards — le retard de la source s'ajoute à cette minute, il ne la
   * remplace pas. Trop petite, l'ordre est posé après que la ligne a été
   * touchée, c'est-à-dire jamais, puisque la zone est alors consommée.
   *
   * Mesuré le 10.12.2026 avec `scripts/essai-marge.ts`, 6E étant la paire la
   * plus rapide et donc celle qui décide : en UNE minute, 5 ticks ne couvrent
   * que 92,4 % des minutes de 6E, 8 ticks 98,4 %, 10 ticks 99,2 % — et ≥ 99,7 %
   * sur les six autres. D'où 10 en live : c'est le palier qui retrouve la
   * couverture de 98 à 99 % sur laquelle les 20 ticks de Yahoo avaient été
   * choisis.
   *
   * L'asymétrie penche du même côté : trop grande, la marge ne coûte que des
   * contrats réservés pour rien et quelques ordres retirés puis reposés ; trop
   * petite, elle coûte un trade qui n'existe pas. Et rater n'arrive pas au
   * hasard — ça arrive quand le prix vient vite sur la ligne.
   */
  margeTicks: number;
  /** L'âge maximal, en minutes, d'une cotation sur laquelle on POSE un ordre. */
  maxMinPourAgir: number;
  /** L'âge au-delà duquel la cotation ne déclenche plus rien du tout. */
  perimeeMin: number;
};

export const PROFILS: Record<string, ProfilSource> = {
  /** Yahoo, gratuit et différé d'une dizaine de minutes. La source historique. */
  yahoo: { nom: "Yahoo différé", live: false, margeTicks: 20, maxMinPourAgir: 15, perimeeMin: 30 },
  /**
   * Databento en direct, par le flux `GLBX.MDP3`.
   *
   * Les trois seuils sont serrés parce qu'un flux live qui s'arrête doit se
   * voir tout de suite : une minute sans message et on ne pose plus. La
   * période de grâce reste à cinq minutes pour ne pas crier sur un creux de
   * liquidité en pleine nuit.
   */
  databento: { nom: "Databento live", live: true, margeTicks: 10, maxMinPourAgir: 1, perimeeMin: 5 },
};

/**
 * Le profil du journal : Databento en direct depuis le 10.12.2026.
 *
 * Dans le CODE et non dans une variable d'environnement, comme tous les autres
 * réglages du plan : ce qui décide à quelle distance d'une ligne un ordre réel
 * est posé doit être dans git, relisible et daté. `NEXT_PUBLIC_QUOTE_SOURCE`
 * reste la porte de sortie — `yahoo` y revient sans toucher au code.
 *
 * CE QUI ARRIVE SI LA CLÉ MANQUE, parce que ça doit être su : le flux ne
 * démarre pas, et le relevé Yahoo est refusé — donc plus aucun prix. C'est
 * VOULU. Laisser Yahoo reprendre la main donnerait des prix vieux de dix
 * minutes lus avec une marge de 10 ticks, c'est-à-dire des ordres posés sur un
 * prix qui n'existe plus. Sans prix frais, le journal ne pose rien et la page
 * l'affiche : il s'arrête au lieu de se tromper.
 */
export const PROFIL_DEFAUT = "databento";

/**
 * Le profil en service.
 *
 * Une valeur inconnue retombe sur le profil du journal plutôt que de lever : un
 * nom mal tapé dans l'environnement ne doit pas empêcher la page de s'afficher.
 */
export const SOURCE_COTATION: ProfilSource =
  PROFILS[process.env.NEXT_PUBLIC_QUOTE_SOURCE ?? PROFIL_DEFAUT] ?? PROFILS[PROFIL_DEFAUT];
