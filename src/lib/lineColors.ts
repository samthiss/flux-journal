/**
 * La couleur du trait que le trader dessine pour un ordre.
 *
 * Le bot ne traduit pas un prix en hauteur d'écran : il cherche une ligne
 * tracée à la main sur la chart de VolFix et pose l'ordre dessus. La ligne
 * EST le niveau, au pixel près, sans calibration.
 *
 * Il faut donc que le journal et le trader soient d'accord sur QUELLE ligne.
 * Une seule par paire suffit la plupart du temps ; quand deux niveaux d'une
 * même paire sont posés le même jour, il faut les distinguer, sinon le bot
 * voit deux traits et refuse de choisir — il retombe alors sur sa pose à
 * distance fixe, et le niveau exact est perdu.
 *
 * D'où une couleur par ordre vivant d'une paire. Elle est écrite sur la ligne
 * à sa création et n'en bouge plus : le trader a déjà tracé son trait, elle ne
 * peut pas changer sous lui.
 */
/**
 * Les trois couleurs, dans l'ordre d'attribution.
 *
 * Ce sont celles de la palette de VolFix, mesurées sur une capture non
 * compressée : chacune ressort nettement, aucune ne se confond avec l'orange
 * de l'interface. Les noms sont ceux que `bot.py` reconnaît dans le signal —
 * les changer ici sans les changer là-bas ferait refuser le signal.
 */
export const COULEURS = ["MAGENTA", "JAUNE", "BRUN"] as const;
export type Couleur = (typeof COULEURS)[number];

/** Ce qu'on en montre : le mot, et de quoi le peindre à l'écran. */
export const TEINTES: Record<Couleur, string> = {
  MAGENTA: "#F226F2",
  JAUNE: "#8C8C26",
  BRUN: "#85521F",
};

/** Le nom lisible, pour une phrase. */
export const NOMS: Record<Couleur, string> = {
  MAGENTA: "magenta",
  JAUNE: "jaune",
  BRUN: "brun",
};

/**
 * La couleur à donner au prochain ordre, celles déjà prises étant connues.
 *
 * Prend la liste plutôt que d'interroger la base : ce module est importé par
 * l'affichage, qui tourne dans le navigateur, et y tirer Prisma casserait le
 * bundle. À l'appelant de n'y mettre que les ordres ENCORE VIVANTS de la même
 * paire et du même jour — une ligne annulée a été effacée de la chart, sa
 * couleur est libre. Deux paires peuvent partager une couleur sans risque : le
 * bot sélectionne le marché avant de lire la chart, il n'en voit qu'une.
 *
 * Null quand les trois sont prises : il y a alors plus de niveaux simultanés
 * que de couleurs, et c'est au trader de le savoir plutôt qu'au journal de
 * réattribuer une couleur déjà tracée.
 */
export function couleurLibre(prises: (string | null)[]): Couleur | null {
  const occupees = new Set(prises.filter(Boolean));
  return COULEURS.find((c) => !occupees.has(c)) ?? null;
}

/** Les statuts dont le trait est encore dessiné sur la chart. */
export const VIVANTS = ["pending", "proposed"];
