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
   * Sur une source différée, elle couvre le chemin que le prix a pu faire
   * depuis le relevé : mesuré sur un an, 4 ticks en médiane et 11 au 90e
   * centile en dix minutes sur 6E, moins ailleurs — d'où 20, qui couvre 98 à
   * 99 % des cas. En live il n'y a plus de chemin à couvrir : il reste la
   * distance à laquelle on veut que l'ordre soit déjà dans le carnet, et
   * 5 ticks suffisent à être devant la file d'attente.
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
  databento: { nom: "Databento live", live: true, margeTicks: 5, maxMinPourAgir: 1, perimeeMin: 5 },
};

/** Le profil par défaut : celui sur lequel tous les seuils ont été mesurés. */
export const PROFIL_DEFAUT = "yahoo";

/**
 * Le profil en service.
 *
 * Une valeur inconnue retombe sur Yahoo plutôt que de lever : un nom mal tapé
 * dans l'environnement ne doit pas empêcher la page de s'afficher, et le
 * profil prudent est celui qui pose les ordres le plus loin des lignes.
 */
export const SOURCE_COTATION: ProfilSource =
  PROFILS[process.env.NEXT_PUBLIC_QUOTE_SOURCE ?? PROFIL_DEFAUT] ?? PROFILS[PROFIL_DEFAUT];
