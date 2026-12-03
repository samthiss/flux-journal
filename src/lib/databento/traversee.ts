/**
 * Un trade a-t-il été pris sur une ligne DÉJÀ TRAVERSÉE dans la même séance ?
 *
 * La situation que le trader a découverte le 03.12.2026 devant 6C : le prix
 * descend sur une ligne, la traverse, va jusqu'à la distance du stop, et plus
 * tard la ligne se réarme de l'autre côté et le trade se prend en vente. Il
 * croyait que le backtest ne jouait pas ces lignes-là ; il les joue, et ce sont
 * 51 trades sur 366 pour +589 $/mois.
 *
 * « Traversée » et non « touchée » : il faut que le prix soit allé au-delà de
 * la distance du stop, du côté où ce stop se trouvait. Une touche qui rebondit
 * ne traverse rien.
 *
 * Le sens du trade dit d'où le prix arrivait : une vente est armée par le prix
 * venu d'en dessous, donc la traversée qui l'a précédée est descendante, et le
 * stop concerné est celui du long qu'on n'a pas pris — sous la ligne.
 *
 * Partagé par `scripts/essai-zone-morte.ts` et `scripts/essai-rearm.ts` :
 * deux définitions de la traversée, ce seraient deux comptes qu'on ne pourrait
 * plus comparer.
 */

export type Barres = { t: Float64Array; o: Float64Array; h: Float64Array; l: Float64Array; c: Float64Array };

/**
 * `de` et `a` sont les bornes de la séance du trade dans les bougies, `fill`
 * l'instant du remplissage en ms, `dir` le sens du trade.
 */
export function priseApresTraversee(
  b: Barres,
  de: number,
  a: number,
  fill: number,
  zone: number,
  dir: number,
  slTicks: number,
  tick: number
): boolean {
  for (let i = de; i < a && b.t[i] < fill; i++) {
    const auDela = dir === -1 ? b.l[i] <= zone - slTicks * tick : b.h[i] >= zone + slTicks * tick;
    if (!auDela) continue;
    /*
      Encore faut-il que la ligne ait été TOUCHÉE avant d'être dépassée : un
      prix qui passe loin au-dessus sans jamais venir dessus n'a rien
      traversé, il était simplement ailleurs.
    */
    for (let j = de; j <= i; j++) if (b.l[j] <= zone && zone <= b.h[j]) return true;
  }
  return false;
}
