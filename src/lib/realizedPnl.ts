import { prisma } from "@/lib/prisma";

/**
 * Le P&L réalisé par jour, tel que le journal l'a enregistré.
 *
 * POURQUOI. Un compte prop firm demandait son profit à la main alors que le
 * journal connaît déjà chaque trade : donner la date de début devrait suffire.
 * C'est ce que cette fonction permet — le profit d'un compte est la somme des
 * trades depuis sa date de début.
 *
 * CE QU'IL FAUT SAVOIR AVANT DE S'Y FIER. Ce chiffre est celui du journal, pas
 * celui de la firme, et les deux peuvent diverger pour trois raisons : les
 * trades que le trader n'a pas saisis, les frais que la firme compte et que le
 * journal n'a pas toujours, et les comptes slaves, qui copient les mêmes trades
 * dans une taille qui n'est pas forcément la même. C'est pour ça que la saisie
 * à la main reste possible et qu'elle PRIME : le chiffre de la firme est le
 * seul qui décide si le compte est passé.
 *
 * Les jours sont des clés `YYYY-MM-DD` dans le fuseau du serveur, comme la
 * `date` du trade est enregistrée. Un jour sans trade n'est pas dans la carte.
 */
export async function pnlParJour(ownerId: string, depuis: Date): Promise<Record<string, number>> {
  const trades = await prisma.trade.findMany({
    where: { ownerId, date: { gte: depuis } },
    select: { date: true, pnl: true },
  });
  const out: Record<string, number> = {};
  for (const t of trades) {
    const k = t.date.toISOString().slice(0, 10);
    out[k] = (out[k] ?? 0) + t.pnl;
  }
  return out;
}
