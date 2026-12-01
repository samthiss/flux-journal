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
export const COULEURS = ["JAUNE", "MAGENTA", "BRUN"] as const;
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
 * La couleur d'un NIVEAU du plan.
 *
 * Elle appartient au niveau, pas à l'ordre. C'est la seule façon qui tienne :
 * le trait doit être tracé AVANT que l'ordre parte, et un ordre posé tout seul
 * part dans les vingt secondes. Une couleur attachée à l'ordre ne serait
 * connue qu'une fois l'ordre déjà chez le courtier — trop tard pour dessiner.
 *
 * Les niveaux d'une paire prennent les trois couleurs à tour de rôle, dans
 * l'ordre des prix. Deux niveaux voisins ont donc toujours des couleurs
 * différentes ; deux niveaux de même couleur sont séparés par deux autres, et
 * se retrouvent rarement tous les deux à l'écran. Si ça arrive, le bot voit
 * deux traits, refuse de choisir et pose à distance fixe — le niveau exact est
 * perdu, mais rien de faux n'est fait.
 *
 * Fonction pure, et elle doit le rester : ce module est importé par
 * l'affichage, qui tourne dans le navigateur.
 */
export function couleurDuNiveau(niveaux: number[], niveau: number, choisies?: Choisies): Couleur {
  const main = choisies?.[cle(niveau)];
  if (main && (COULEURS as readonly string[]).includes(main)) return main as Couleur;
  // Du HAUT vers le bas : la zone la plus haute est jaune, la suivante
  // magenta, puis brune, et ainsi de suite. C'est l'ordre dans lequel le
  // trader lit sa chart, et compter depuis le bas lui donnait l'inverse.
  const tries = [...niveaux].sort((a, b) => b - a);
  const i = tries.findIndex((l) => l === niveau);
  return COULEURS[(i < 0 ? 0 : i) % COULEURS.length];
}

/**
 * Les couleurs choisies à la main, par niveau, pour UNE paire.
 *
 * La clé est le niveau écrit en toutes lettres plutôt que le nombre : les prix
 * sont des flottants, et `0.1 + 0.2` n'est pas `0.3`. Passer par la même
 * fonction des deux côtés évite qu'un niveau ne se retrouve jamais.
 */
export type Choisies = Record<string, string>;
export const cle = (niveau: number) => niveau.toFixed(6);

/** La couleur suivante dans le tour, pour le clic qui fait tourner. */
export function couleurSuivante(actuelle: Couleur): Couleur {
  return COULEURS[(COULEURS.indexOf(actuelle) + 1) % COULEURS.length];
}
