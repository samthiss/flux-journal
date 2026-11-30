/**
 * Le fil de la journée : ce que le journal a fait, et quand.
 *
 * La page savait montrer un état — les ordres tels qu'ils sont à l'instant —
 * mais pas ce qui s'était passé. Un ordre préparé à 9h12 puis refusé à 9h14 ne
 * laissait aucune trace, et une fenêtre fermée par une news non plus. Le soir,
 * impossible de relire sa séance.
 *
 * Chaque ligne est écrite par celui qui agit, pas reconstituée après coup :
 * la pose automatique, les rappels, les actions de la page, les accusés du
 * bot. Une écriture qui échoue n'interrompt jamais ce qu'elle raconte — mieux
 * vaut un fil incomplet qu'un ordre non posé.
 */
import { prisma } from "@/lib/prisma";
import { debutDeSeance } from "@/lib/sessionOpen";

export type GenreEvenement =
  /** Le prix est arrivé à portée d'une ligne. */
  | "approche"
  /** Un ordre a été préparé et attend un CONFIRMER. */
  | "propose"
  /** Le trader a confirmé. */
  | "confirme"
  /** L'ordre a été posé sans confirmation (pose automatique). */
  | "pose"
  | "remplissage"
  | "clos"
  /** Le journal a annulé un ordre : une autre paire a été remplie, ou le trader l'a retiré. */
  | "annule"
  /** Un ordre reste à retirer à la main chez le courtier. */
  | "retrait"
  /** Le bot a confirmé, ou rapporté un échec. */
  | "bot"
  | "echec"
  /** Ce qui touche la journée entière. */
  | "plan";

export type Evenement = { id: string; at: Date; day: string; symbol: string; kind: GenreEvenement; message: string; warn: string | null };

/**
 * Écrit une ligne du fil.
 *
 * Avale ses erreurs : ce fil est un confort de lecture, et une base qui
 * refuse une écriture ne doit pas faire échouer la pose d'un ordre réel.
 */
export async function noterEvenement(e: { day: string; symbol: string; kind: GenreEvenement; message: string; warn?: string | null }): Promise<void> {
  try {
    await prisma.planEvent.create({
      data: { day: e.day, symbol: e.symbol, kind: e.kind, message: e.message.slice(0, 400), warn: e.warn?.slice(0, 300) ?? null },
    });
  } catch (err) {
    console.error("fil du jour :", err);
  }
}

/** Le fil d'une séance, le plus récent d'abord. */
export async function evenementsDuJour(day: string): Promise<Evenement[]> {
  /**
   * Le jour de séance ne suffit pas à borner le fil.
   *
   * Un dimanche après-midi est déjà rattaché à la séance du lundi — c'est
   * juste pour un calendrier de futures, le dimanche n'étant pas une séance.
   * Mais tout ce qui s'y passe, essais du bot compris, ressortait le lendemain
   * matin dans le fil. Le fil dit ce qui s'est passé DEPUIS L'OUVERTURE, donc
   * depuis 17h Chicago, et rien d'avant.
   */
  const rows = await prisma.planEvent.findMany({
    where: { day, at: { gte: new Date(debutDeSeance(day)) } },
    orderBy: { at: "desc" },
    take: 60,
  });
  return rows.map((r) => ({ ...r, kind: r.kind as GenreEvenement }));
}

/**
 * Les lignes de plus d'une semaine, effacées.
 *
 * Appelé par le passage des rappels, à l'heure ronde, comme pour les
 * notifications déjà envoyées : c'est un fil de séance, pas un historique.
 */
export async function purgerVieuxEvenements(avant: Date): Promise<void> {
  try {
    await prisma.planEvent.deleteMany({ where: { at: { lt: avant } } });
  } catch {
    // Sans conséquence : le ménage reprendra à l'heure suivante.
  }
}
