"use server";

import { prisma } from "@/lib/prisma";
import { exigeProprietaire, monJournal } from "@/lib/session";
import { revalidatePath } from "next/cache";
import { loadPairPlans, couleursDesNiveaux } from "@/lib/planData";
import { orderPrices, pnlOf, type Outcome } from "@/lib/tradingPlan";
import { YEARLY_LEVELS } from "@/lib/strategies";
import { fmtPrice } from "@/lib/databento/format";
import { pushAll } from "@/lib/push";
import { pushPrefs } from "@/lib/planData";
import { noterEvenement } from "@/lib/planEvents";
import { COULEURS, couleurDuNiveau } from "@/lib/lineColors";
import { modeBot } from "@/lib/botMode";
import { MAX_CONTRATS, lotsPour } from "@/lib/planSize";

const done = () => revalidatePath("/trading-plan");

/**
 * Change la couleur du trait d'un niveau.
 *
 * Le trait existe déjà sur la chart du trader : il doit pouvoir dire « celui-là
 * est brun chez moi » au lieu de redessiner ses niveaux pour suivre le tour de
 * rôle du journal.
 *
 * Ne touche pas aux ordres déjà posés : leur couleur a été écrite à leur
 * création, et le bot la suit. Changer la leur ferait chercher un trait que le
 * trader n'a pas encore déplacé.
 */
export async function setLevelColor(symbol: string, level: number, color: string) {
  await exigeProprietaire();
  if (!(COULEURS as readonly string[]).includes(color)) throw new Error("Couleur inconnue.");
  const p = (await loadPairPlans(await monJournal())).find((x) => x.symbol === symbol);
  if (!p || !p.levels.some((l) => Math.abs(l - level) < p.tick / 2)) throw new Error("Niveau inconnu.");
  await prisma.planLevelColor.upsert({
    where: { symbol_level: { symbol, level } },
    create: { symbol, level, color },
    update: { color },
  });
  done();
}

/** Ce qu'un ordre est, en une ligne, pour le fil du jour. */
const dit = (o: { symbol: string; side: string; entry: number; level: number }, tick: number) =>
  `${o.side === "Long" ? "achat" : "vente"} ${fmtPrice(o.level, o.symbol, tick)} · entrée ${fmtPrice(o.entry, o.symbol, tick)}`;

/**
 * Prévenir que des ordres annulés ici dorment encore chez le courtier.
 *
 * Le bot sait les retirer depuis le 29.11.2026 : ils passent par `aRetirer` et
 * il clique CANCEL ALL sur la paire. La notification reste, parce qu'elle ne
 * prévient pas d'une corvée mais d'un RISQUE : tant que le retrait n'est pas
 * confirmé, l'ordre peut être rempli chez le courtier, et ce serait un second
 * trade sur la paire — ce que le plan interdit et que le backtest n'a jamais
 * compté. Les relances de `remindersTick` s'arrêtent dès que c'est confirmé.
 */
async function aRetirerAlaMain(orders: { symbol: string; side: string; entry: number }[], raison: string) {
  if (!orders.length) return;
  if (!(await pushPrefs()).bot) return;
  const quoi = orders.map((o) => `${o.symbol} ${o.side === "Long" ? "achat" : "vente"} à ${o.entry}`).join(" · ");
  await pushAll({
    title: orders.length > 1 ? `${orders.length} ordres à retirer dans VolFix` : `Ordre ${orders[0].symbol} à retirer dans VolFix`,
    body: `${quoi}. ${raison} Le bot s'en charge dans les 20 s ; Ordres du jour dira s'il a échoué.`,
    url: "/trading-plan",
    tag: "bot-retrait",
  });
}

/**
 * Le bot d'exécution ne reçoit rien d'ici : c'est lui qui interroge
 * `/api/bot/orders` depuis la machine du trader, puis accuse réception. Ces
 * actions ne font donc que tenir l'état que le bot lira — `botSentAt` vide
 * veut dire « à poser », un ordre annulé qu'il avait posé veut dire « à
 * retirer » — et c'est son accusé qui marque la ligne.
 */

/** An order on a level of the plan, priced from the pair's setting rather than from the page. */
export async function addPlanOrder(day: string, symbol: string, level: number, side: "Long" | "Short") {
  await exigeProprietaire();
  const p = (await loadPairPlans(await monJournal())).find((x) => x.symbol === symbol);
  if (!p || !p.levels.some((l) => Math.abs(l - level) < p.tick / 2)) throw new Error("Niveau inconnu.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Jour invalide.");
  const already = await prisma.planOrder.findFirst({ where: { day, symbol, level, side, status: { not: "cancelled" } } });
  if (already) return;
  const px = orderPrices(p, level)[side === "Long" ? "buy" : "sell"];
  const lineColor = couleurDuNiveau(p.levels, level, (await couleursDesNiveaux())[symbol]);
  // La même règle de taille que la pose automatique : voir src/lib/planSize.ts.
  const duJour = await prisma.planOrder.findMany({ where: { day } });
  // Les positions ouvertes ET les contrats réservés par les ordres en attente.
  const contratsPris = duJour
    .filter((o) => (o.status === "filled" && !o.closedAt) || o.status === "pending" || o.status === "proposed")
    .reduce((a, o) => a + o.lots, 0);
  const lots = lotsPour(p, contratsPris, (await pushPrefs()).challenge);
  if (lots <= 0) throw new Error("Plus de contrats disponibles : 5 au maximum chez la firme.");
  const cree = await prisma.planOrder.create({ data: { day, symbol, side, level, entry: px.entry, sl: px.sl, tp1: px.tp1, tp2: px.tp2, lineColor, lots } });
  await noterEvenement({ day, symbol, kind: "pose", message: `Ordre posé à la main : ${dit(cree, p.tick)}.` });
  done();
}

/**
 * Filled: the four hours start. The pair's other orders still posed are
 * cancelled — one trade a day and a pair.
 */
export async function fillPlanOrder(id: string, filledAt: string, lots?: number) {
  await exigeProprietaire();
  const t = new Date(filledAt);
  if (Number.isNaN(t.getTime())) throw new Error("Heure invalide.");
  /*
    La taille réellement remplie, corrigeable ici.

    Le journal la décide à la pose, mais c'est le template VolFix qui exécute :
    tant que le bot ne lit pas le champ du signal, il posera sa taille à lui.
    Enregistrer un résultat pour une taille qui n'a pas été tradée serait pire
    que de ne rien calculer, donc le chiffre se corrige au remplissage.
  */
  const taille = lots !== undefined && Number.isFinite(lots) && lots > 0 ? Math.min(lots, MAX_CONTRATS) : undefined;
  /*
    Un ordre annulé peut être rempli : annulé ici, tradé dans VolFix. La raison
    de l'annulation s'efface, sinon la ligne porterait deux états
    contradictoires ; l'histoire reste dans les Événements du jour.
  */
  const avant = await prisma.planOrder.findUniqueOrThrow({ where: { id } });
  const o = await prisma.planOrder.update({
    where: { id },
    data: {
      status: "filled",
      filledAt: t,
      ...(avant.status === "cancelled" ? { cancelReason: null } : {}),
      ...(taille !== undefined ? { lots: taille } : {}),
    },
  });
  const hhmm = t.toLocaleTimeString("fr-FR", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
  const raison = `Annulé : ${o.symbol} rempli à ${hhmm} Berlin (un trade par jour et par paire).`;
  // Relevés avant la bascule : ceux que le bot avait posés sont à retirer à la main.
  const posesParLeBot = await prisma.planOrder.findMany({
    where: { day: o.day, symbol: o.symbol, status: "pending", id: { not: id }, botSentAt: { not: null } },
  });
  await prisma.planOrder.updateMany({
    where: { day: o.day, symbol: o.symbol, status: "pending", id: { not: id } },
    data: { status: "cancelled", cancelReason: raison },
  });
  await aRetirerAlaMain(posesParLeBot, `${o.symbol} a été rempli à ${hhmm} Berlin.`);
  await noterEvenement({
    day: o.day,
    symbol: o.symbol,
    kind: "remplissage",
    message:
      (avant.status === "cancelled" ? `Ordre annulé rempli quand même, à ${hhmm} Berlin. ` : `Rempli à ${hhmm} Berlin. `) +
      "Sortie au plus tard 4 h après, et jamais après 16h Chicago.",
    ...(avant.status === "cancelled" ? { warn: `Il avait été annulé : ${avant.cancelReason ?? "sans raison notée"}` } : {}),
  });
  if (posesParLeBot.length)
    await noterEvenement({
      day: o.day,
      symbol: o.symbol,
      kind: "retrait",
      message: `${posesParLeBot.length} ordre${posesParLeBot.length > 1 ? "s" : ""} de la paire annulé${posesParLeBot.length > 1 ? "s" : ""} : un trade par jour et par paire.`,
      warn: "Le bot les retire dans les 20 s ; si ça échoue, c'est écrit sur la carte.",
    });
  done();
}

/**
 * Gone from the list: posed by mistake, or a cancelled one cleared away.
 *
 * Un ordre que le bot a posé n'est pas effacé : il passe en annulé, pour
 * ressortir dans sa liste « à retirer ». L'effacer le laisserait dormir chez
 * le courtier sans que personne ne le sache.
 */
export async function removePlanOrder(id: string) {
  await exigeProprietaire();
  const o = await prisma.planOrder.findUnique({ where: { id } });
  if (o?.botSentAt && !o.botCancelAt) {
    await prisma.planOrder.update({ where: { id }, data: { status: "cancelled", cancelReason: "Retiré depuis le journal : à retirer dans VolFix." } });
    await noterEvenement({ day: o.day, symbol: o.symbol, kind: "retrait", message: "Retiré du journal, mais le bot l'avait posé.", warn: "Le bot le retire dans les 20 s ; sans confirmation, les relances reprendront." });
    await aRetirerAlaMain([o], "Tu l'as retiré du journal.");
    done();
    return;
  }
  await prisma.planOrder.delete({ where: { id } });
  done();
}

/**
 * Confirmé : l'ordre préparé devient un ordre posé.
 *
 * Le journal prépare l'ordre quand le prix arrive sur une ligne — sens et prix
 * compris — mais n'engage rien : seul un `pending` est visible du bot. C'est ce
 * clic qui transforme une proposition en ordre réel.
 */
export async function confirmPlanOrder(id: string) {
  await exigeProprietaire();
  const o = await prisma.planOrder.findUniqueOrThrow({ where: { id } });
  if (o.status !== "proposed") throw new Error("Cet ordre n'est pas une proposition.");
  // Un trade par jour et par paire : si la paire a tradé entre-temps, non.
  const fini = await prisma.planOrder.findFirst({ where: { day: o.day, symbol: o.symbol, status: { in: ["filled", "closed"] } } });
  if (fini) throw new Error(`${o.symbol} a déjà tradé aujourd'hui.`);
  await prisma.planOrder.update({ where: { id }, data: { status: "pending" } });
  done();
}

/**
 * Refusé : la proposition est écartée pour la journée.
 *
 * Marquée annulée plutôt que supprimée, sinon le tour suivant la recréerait
 * aussitôt — la ligne est toujours à portée du prix. Un refus vaut donc pour
 * la séance, sur cette ligne-là.
 */
export async function refusePlanOrder(id: string) {
  await exigeProprietaire();
  const o = await prisma.planOrder.findUniqueOrThrow({ where: { id } });
  if (o.status !== "proposed") throw new Error("Cet ordre n'est pas une proposition.");
  await prisma.planOrder.update({ where: { id }, data: { status: "cancelled", cancelReason: "Proposition refusée." } });
  await noterEvenement({ day: o.day, symbol: o.symbol, kind: "annule", message: "Proposition refusée : pas d'ordre sur cette zone aujourd'hui." });
  done();
}

/** Retiré dans VolFix, à la main : les relances s'arrêtent. */
export async function markPlanOrderPulled(id: string) {
  await exigeProprietaire();
  const o = await prisma.planOrder.update({ where: { id }, data: { botCancelAt: new Date(), botError: null } });
  await noterEvenement({ day: o.day, symbol: o.symbol, kind: "bot", message: "Retrait confirmé à la main dans VolFix : les relances s'arrêtent." });
  done();
}

/**
 * Posé à la main : le bot a échoué, le trader l'a fait lui-même dans VolFix.
 *
 * Le besoin vient du 04.12.2026 : quand le bot renvoie une erreur — « image
 * index out of range », la chart pas à l'endroit attendu — il n'y avait que
 * « À REPRENDRE », qui le renvoie au bot. Rien pour dire que l'ordre existe
 * bel et bien chez le courtier parce qu'on l'a posé soi-même.
 *
 * On écrit donc `botSentAt` comme si le bot avait réussi, et on efface
 * l'erreur : l'ordre est chez le courtier, peu importe la main qui l'y a mis.
 * Le bot ne le reprendra pas — sa liste à poser ne garde que ceux sans
 * `botSentAt` — et l'écran arrête d'afficher une erreur qui n'a plus d'objet.
 */
export async function markPlanOrderPlaced(id: string) {
  await exigeProprietaire();
  const o = await prisma.planOrder.update({ where: { id }, data: { botSentAt: new Date(), botError: null } });
  await noterEvenement({
    day: o.day,
    symbol: o.symbol,
    kind: "bot",
    message: "Posé à la main dans VolFix après l'échec du bot : il ne le reprendra pas.",
  });
  done();
}

/**
 * À reprendre : l'ordre repart dans la liste du bot.
 *
 * Sert après un échec de son côté — marge refusée, plateforme déconnectée :
 * on efface ce qu'il a dit pour qu'il le reprenne à sa prochaine
 * interrogation, sans avoir à retoucher la base à la main.
 */
export async function resendPlanOrder(id: string) {
  await exigeProprietaire();
  const o = await prisma.planOrder.findUniqueOrThrow({ where: { id } });
  const retrait = o.status === "cancelled";
  await prisma.planOrder.update({
    where: { id },
    data: retrait ? { botCancelAt: null, botError: null } : { botSentAt: null, botError: null },
  });
  // Une ligne dans le fil, sinon le bouton semble ne rien faire : le bot
  // reprend l'ordre en vingt secondes et la carte redevient « posé » avant
  // qu'on ait vu le moindre changement.
  await noterEvenement({
    day: o.day,
    symbol: o.symbol,
    kind: "bot",
    message: retrait ? "Retrait renvoyé au bot." : "Ordre renvoyé au bot : il le reprendra à sa prochaine interrogation.",
  });
  done();
}

/** Back to posed, if REMPLI was pressed by mistake. */
export async function unfillPlanOrder(id: string) {
  await exigeProprietaire();
  // La demande de sortie part aussi : elle était calculée depuis une heure de
  // remplissage qui n'a pas eu lieu. Sans ça, un ordre rempli de nouveau plus
  // tard serait soldé dans la minute, l'heure de sortie étant déjà passée.
  await prisma.planOrder.update({
    where: { id },
    data: { status: "pending", filledAt: null, exitAskedAt: null, exitReason: null, botExitAt: null },
  });
  done();
}

/**
 * Closed: the trade goes into the journal, under the yearly levels, with its
 * prices and how it ended. `extra` is the runner's ticks on a trail, or the
 * dollars of an exit at market.
 */
export async function closePlanOrder(id: string, outcome: Outcome, extra: number) {
  await exigeProprietaire();
  const ownerId = await monJournal();
  if (!["SL", "BE", "TP1", "TRAIL", "TP2", "TIME"].includes(outcome)) throw new Error("Résultat invalide.");
  const o = await prisma.planOrder.findUniqueOrThrow({ where: { id } });
  if (o.status !== "filled" || !o.filledAt) throw new Error("Ordre pas rempli.");
  const p = (await loadPairPlans(ownerId)).find((x) => x.symbol === o.symbol);
  if (!p) throw new Error("Paire inconnue.");
  // Les lots de CET ordre, pas ceux du plan : depuis le 02.12.2026 un ordre
  // posé alors que rien n'était ouvert prend plus que 2 lots.
  const pnl = Math.round(pnlOf(p, outcome, Number(extra) || 0, o.lots) * 100) / 100;
  const dir = o.side === "Long" ? 1 : -1;
  const now = new Date();
  // The journal keeps the trader's own date and hour: Berlin's, at the fill.
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(o.filledAt);
  const time = o.filledAt.toLocaleTimeString("fr-FR", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
  const trade = await prisma.trade.create({
    data: {
      ownerId,
      date: new Date(date),
      time,
      symbol: o.symbol,
      side: o.side,
      size: o.lots,
      pnl,
      risk: p.sl * p.tickValue * o.lots,
      rr: Number((pnl / (p.sl * p.tickValue * o.lots)).toFixed(2)),
      tpReached: outcome === "TP2" ? 2 : outcome === "SL" ? null : 1,
      setup: "Backtest reverse",
      strategy: YEARLY_LEVELS,
      level: o.level,
      slPrice: o.sl,
      tp1Price: o.tp1,
      tp2Price: o.tp2,
      trailPrice: outcome === "TRAIL" ? o.entry + dir * (Number(extra) || 0) * p.tick : null,
      outcome,
      postTradeNotes: `Depuis le Trading Plan : entrée ${fmtPrice(o.entry, o.symbol, p.tick)}, ${outcome}.`,
    },
  });
  await prisma.planOrder.update({ where: { id }, data: { status: "closed", closedAt: now, outcome, pnl, tradeId: trade.id } });
  await noterEvenement({ day: o.day, symbol: o.symbol, kind: "clos", message: `Clos en ${outcome} · ${pnl >= 0 ? "+" : ""}${pnl.toFixed(0)} $. Enregistré dans le journal.` });
  revalidatePath("/");
  revalidatePath("/trades");
  done();
}

export async function setPushPrefs(prefs: { exit: boolean; news: boolean; pull: boolean; bot: boolean; approche: boolean; botMode: string; challenge: boolean }) {
  await exigeProprietaire();
  // `modeBot` plutôt que la valeur reçue : un mode inconnu vaut « semi », pas
  // la pose automatique.
  const data = { exit: !!prefs.exit, news: !!prefs.news, pull: !!prefs.pull, bot: !!prefs.bot, approche: !!prefs.approche, botMode: modeBot(prefs.botMode), challenge: !!prefs.challenge };
  await prisma.pushPrefs.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
  done();
}
