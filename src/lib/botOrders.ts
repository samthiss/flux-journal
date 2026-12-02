/**
 * Ce que le bot d'exécution a le droit de lire et d'écrire.
 *
 * Le bot est un script Python qui tourne sur la machine du trader, donc
 * derrière sa box : le serveur ne peut pas l'appeler, c'est lui qui interroge
 * le journal. Il demande les ordres à poser et ceux à retirer, les exécute,
 * puis accuse réception — et c'est cet accusé qui marque la ligne et déclenche
 * la notification sur le téléphone.
 *
 * Tant qu'il n'a pas confirmé, `botSentAt` reste vide et la ligne le dit : un
 * ordre que le bot n'a pas passé n'existe pas chez le courtier, et le silence
 * ne doit pas ressembler à un succès.
 */
import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { pushAll } from "@/lib/push";
import { pushPrefs } from "@/lib/planData";
import { sessionDate } from "@/lib/databento/clock";
import { dayKey, blocksFor, afterMs, BLACKOUT_MS, type Blocking } from "@/lib/tradingPlan";
import { exitAt } from "@/lib/exitTime";
import { noterEvenement } from "@/lib/planEvents";
import { botActif } from "@/lib/botMode";

/** La clé partagée, posée sur Railway. Sans elle la porte est fermée, pas ouverte. */
const CLE = () => process.env.BOT_API_KEY ?? "";

/**
 * Le porteur de la clé, ou null.
 *
 * Comparaison à temps constant : une comparaison ordinaire s'arrête au
 * premier caractère faux et laisse deviner la clé un caractère à la fois.
 */
export function cleValide(req: Request): boolean {
  const attendue = CLE();
  if (!attendue) return false;
  const donnee = req.headers.get("x-bot-key") ?? "";
  const a = Buffer.from(donnee);
  const b = Buffer.from(attendue);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Pourquoi la porte refuse, dans les termes d'une API. */
export function refus(req: Request): Response | null {
  if (!CLE()) return Response.json({ error: "BOT_API_KEY n'est pas configurée sur le serveur." }, { status: 503 });
  if (!cleValide(req)) return Response.json({ error: "Clé invalide." }, { status: 401 });
  return null;
}

export type OrdreBot = {
  id: string;
  symbol: string;
  /** "long" ou "short", en minuscules : un script n'a pas à gérer la casse du journal. */
  side: "long" | "short";
  entry: number;
  sl: number;
  tp1: number;
  tp2: number | null;
  level: number;
  /**
   * Les contrats à poser. 2 la plupart du temps, la taille de toujours ; plus
   * quand l'ordre a été posé alors que rien n'était ouvert ni en attente
   * (voir `planSize`). **Le script doit le lire** : poser 2 lots sur un ordre
   * qui en demande 3 ou 4 fait un trade d'un tiers de la taille prévue, sans
   * que rien ne le signale.
   */
  lots: number;
  /** Le jour de séance de Chicago, YYYY-MM-DD. */
  day: string;
  /** Depuis quand l'ordre attend, en ISO. */
  createdAt: string;
  /**
   * La couleur du trait à suivre sur la chart, ou null.
   *
   * Le bot pose l'ordre SUR cette ligne : elle est le niveau. Null quand
   * aucune couleur n'était libre — il posera alors à distance fixe du prix,
   * et le trader ajustera à la main comme avant.
   */
  couleur: string | null;
};

const vue = (o: {
  id: string;
  symbol: string;
  side: string;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number | null;
  level: number;
  day: string;
  createdAt: Date;
  lineColor: string | null;
  lots: number;
}): OrdreBot => ({
  id: o.id,
  symbol: o.symbol,
  side: o.side === "Long" ? "long" : "short",
  entry: o.entry,
  sl: o.sl,
  tp1: o.tp1,
  tp2: o.tp2,
  level: o.level,
  lots: o.lots,
  day: o.day,
  createdAt: o.createdAt.toISOString(),
  couleur: o.lineColor,
});

/**
 * Le travail qui attend le bot.
 *
 * À poser : les ordres de **la séance en cours** qu'il n'a pas confirmés. La
 * date compte : un ordre posé le 18 novembre et oublié en base ne doit pas
 * devenir un ordre réel dix jours plus tard — c'est pourtant ce qui se
 * passait, et trois lignes mortes attendaient en production. À retirer :
 * ceux qu'il a passés et que le journal a depuis annulés — parce qu'une autre
 * paire a été remplie, ou parce que le trader les a retirés à la main — et
 * dont le retrait n'est pas confirmé. À sortir : les positions dont l'heure de
 * sortie du plan est passée — quatre heures après le remplissage, et jamais
 * après 16h Chicago. Les trois listes sont vides la plupart du temps ; c'est
 * normal, le script peut interroger toutes les vingt secondes sans rien
 * coûter.
 *
 * Sortir n'est pas annuler, et les deux listes ne se recoupent jamais : on
 * annule un ordre qui n'a pas été rempli, on sort d'une position qui l'est.
 *
 * Automatisation sur « off », les trois listes sont vides : le journal
 * continue de proposer et de tenir les comptes, mais plus rien ne descend vers
 * VolFix. C'est ici qu'on coupe plutôt que dans le script : le trader n'a pas
 * à aller éteindre quelque chose sur sa machine, et un bot qui tourne encore
 * ne trouve simplement rien à faire.
 */
export async function travailDuBot(): Promise<{
  aPoser: OrdreBot[];
  aRetirer: (OrdreBot & { raison: string })[];
  aSortir: (OrdreBot & { raison: string })[];
}> {
  if (!botActif((await pushPrefs()).botMode)) return { aPoser: [], aRetirer: [], aSortir: [] };
  const [poser, retirer, sortir] = await Promise.all([
    prisma.planOrder.findMany({ where: { day: dayKey(sessionDate(Date.now())), status: "pending", botSentAt: null }, orderBy: { createdAt: "asc" } }),
    prisma.planOrder.findMany({ where: { status: "cancelled", botSentAt: { not: null }, botCancelAt: null }, orderBy: { createdAt: "asc" } }),
    prisma.planOrder.findMany({ where: { status: "filled", exitAskedAt: { not: null }, botExitAt: null }, orderBy: { createdAt: "asc" } }),
  ]);
  return {
    aPoser: poser.map(vue),
    aRetirer: retirer.map((o) => ({ ...vue(o), raison: o.cancelReason ?? "Annulé." })),
    aSortir: sortir.map((o) => ({ ...vue(o), raison: o.exitReason === "news" ? "News imminente." : "Durée maximale atteinte." })),
  };
}

/**
 * Pose la demande de sortie sur les positions dont l'heure est venue.
 *
 * Appelée par le passage des rappels, chaque minute. Automatique parce que ce
 * sont des règles du plan et non des décisions :
 *
 * La seule règle de sortie du plan : quatre heures après le remplissage, et
 * jamais après 16h Chicago.
 *
 * Une news ne fait PAS sortir d'une position. Elle interdit d'entrer, et elle
 * fait retirer un ordre qui n'est pas rempli — c'est tout. Sortir en plus des
 * positions ouvertes a été mesuré le 29.11.2026 : **−381 $/mois sur le
 * carnet, 10 %, sans que le drawdown baisse d'un dollar** (§5 de
 * docs/backtesting.md). Le plan traverse les news une fois rempli, et c'est
 * ce que mesurent ses chiffres.
 *
 * Rend ce qui a été demandé, pour le journal du serveur.
 */
export async function demanderLesSorties(maintenant: number): Promise<string[]> {
  const enCours = await prisma.planOrder.findMany({ where: { status: "filled", filledAt: { not: null }, exitAskedAt: null } });
  const faites: string[] = [];

  for (const o of enCours) {
    if (!o.filledAt || exitAt(o.filledAt.getTime()) > maintenant) continue;
    await prisma.planOrder.update({ where: { id: o.id }, data: { exitAskedAt: new Date(maintenant), exitReason: "duree" } });
    await noterEvenement({
      day: o.day,
      symbol: o.symbol,
      kind: "bot",
      message: "Durée maximale atteinte : sortie demandée au bot.",
    });
    faites.push(`${o.symbol} ${o.side}`);
  }
  return faites;
}

/** Un prix lisible dans une notification, sans dépendre du tick de la paire. */
const joli = (p: number) => p.toFixed(5).replace(/0+$/, "").replace(/\.$/, "");

/**
 * Ce que le bot répond : fait, ou échoué.
 *
 * Un échec est écrit sur la ligne plutôt que renvoyé au script seul, pour que
 * le trader le voie dans Ordres du jour sans aller lire un log.
 */
export async function reponseDuBot(id: string, quoi: "pose" | "retrait" | "sortie", erreur?: string) {
  const o = await prisma.planOrder.findUnique({ where: { id } });
  if (!o) return { status: 404 as const, corps: { error: "Ordre inconnu." } };

  const verbe = quoi === "pose" ? "poser" : quoi === "retrait" ? "retirer" : "sortir de";

  if (erreur) {
    await prisma.planOrder.update({ where: { id }, data: { botError: String(erreur).slice(0, 300) } });
    await noterEvenement({
      day: o.day,
      symbol: o.symbol,
      kind: "echec",
      message: `Le bot n'a pas pu ${verbe} l'ordre.`,
      warn: String(erreur).slice(0, 300),
    });
    return { status: 200 as const, corps: { ok: true, note: "Échec enregistré sur la ligne." } };
  }

  const maintenant = new Date();
  await prisma.planOrder.update({
    where: { id },
    data:
      quoi === "pose"
        ? { botSentAt: maintenant, botError: null }
        : quoi === "retrait"
          ? { botCancelAt: maintenant, botError: null }
          : { botExitAt: maintenant, botError: null },
  });

  const pourquoi = o.exitReason === "news" ? "avant la news" : "durée maximale";
  await noterEvenement({
    day: o.day,
    symbol: o.symbol,
    kind: "bot",
    message:
      quoi === "pose"
        ? `Le bot a posé l'ordre dans VolFix : entrée ${joli(o.entry)}.`
        : quoi === "retrait"
          ? "Le bot a retiré l'ordre dans VolFix."
          : `Le bot est sorti de la position dans VolFix (${pourquoi}).`,
    // La sortie laisse le résultat à saisir : le bot sort au marché, il ne
    // connaît pas le prix obtenu.
    warn: quoi === "sortie" ? "Saisis le résultat sur la carte." : null,
  });

  const prefs = await pushPrefs();
  if (prefs.bot) {
    const sens = o.side === "Long" ? "LONG" : "SHORT";
    await pushAll(
      quoi === "pose"
        ? { title: `Ordre passé · ${o.symbol} ${sens}`, body: `entrée ${joli(o.entry)} · SL ${joli(o.sl)} · TP1 ${joli(o.tp1)}`, url: "/trading-plan", tag: `bot-${id}` }
        : quoi === "retrait"
          ? { title: `Ordre retiré · ${o.symbol} ${sens}`, body: o.cancelReason ?? `entrée ${joli(o.entry)}`, url: "/trading-plan", tag: `bot-annul-${id}` }
          : { title: `Position soldée · ${o.symbol} ${sens}`, body: `${pourquoi} · saisis le résultat`, url: "/trading-plan", tag: `bot-sortie-${id}` }
    );
  }
  return { status: 200 as const, corps: { ok: true } };
}
