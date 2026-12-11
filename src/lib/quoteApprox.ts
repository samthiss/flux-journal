/**
 * Les marchés Eurex que Yahoo ne cote pas : leur prix est APPROXIMATIF,
 * l'indice au comptant plus un écart (11.12.2026).
 *
 * Le contrat vaut l'indice plus son portage, qui fond jusqu'à l'échéance et
 * saute au roll (mars, juin, septembre, décembre, le 3e vendredi). L'écart
 * ci-dessous a été lu le 09.12.2026 sur le contrat de décembre : à remettre
 * à jour après chaque roll, en comparant le prix de VolFix à l'indice. Et
 * l'indice ne cote que de 9h à 17h30 Berlin : le soir, le prix est figé.
 *
 * Le prix sert donc à voir où en est le marché, jamais à poser un ordre :
 * `autoOrders` saute ces marchés, et l'écran affiche « ≈ » devant. Le vrai
 * prix, c'est VolFix. FGBL n'a pas d'équivalent chez Yahoo : pas de prix.
 *
 * Sans import serveur : le composant du plan, côté navigateur, le lit aussi.
 */
export const APPROX: Record<string, { yahoo: string; ecart: number; indice: string }> = {
  FESX: { yahoo: "^STOXX50E", ecart: 15, indice: "Euro Stoxx 50" },
  FDXM: { yahoo: "^GDAXI", ecart: 35, indice: "DAX" },
};

export const estApprox = (symbol: string) => symbol in APPROX;
