import { exigeProprietaire, monJournal } from "@/lib/session";
import { loadPairPlans } from "@/lib/planData";
import { ageMin, cotations, ligneLaPlusProche, rafraichirSiVieux, COTATION_PERIMEE_MIN } from "@/lib/quotes";

/**
 * Où est le marché, pour la page du plan, sans la recharger.
 *
 * Le résumé disait la distance aux zones telle qu'elle était au moment du
 * rendu, et ne bougeait plus : « 6C à 124 ticks » restait écrit alors que le
 * prix était revenu à 70. Une page qui affiche un chiffre périmé sans le dire
 * est pire qu'une page qui n'affiche rien.
 *
 * Derrière la session du propriétaire, comme le reste du journal : ce sont
 * ses paires et ses zones, pas une donnée publique.
 *
 * Le relevé est surtout l'affaire du passage des rappels, qui ne travaille que
 * pendant les heures d'ordres. Hors de ces heures, la page affichait « prix
 * figé » partout faute d'avoir redemandé quoi que ce soit : d'où un relevé
 * ici quand le dernier a plus de cinq minutes. Au-delà, on ne fait que lire,
 * donc interroger souvent ne coûte rien à la source gratuite.
 */
export async function GET() {
  await exigeProprietaire();
  const plans = await loadPairPlans(await monJournal());
  await rafraichirSiVieux(plans.map((p) => p.symbol));
  const now = Date.now();
  const out: Record<string, { price: number; age: number; niveau: number; ticks: number; perimee: boolean }> = {};
  for (const c of await cotations()) {
    const p = plans.find((x) => x.symbol === c.symbol);
    if (!p) continue;
    const proche = ligneLaPlusProche(c.price, p.levels, p.tick);
    if (!proche) continue;
    out[c.symbol] = { price: c.price, age: ageMin(c, now), niveau: proche.niveau, ticks: proche.ticks, perimee: ageMin(c, now) > COTATION_PERIMEE_MIN };
  }
  return Response.json({ at: now, quotes: out }, { headers: { "Cache-Control": "no-store" } });
}
