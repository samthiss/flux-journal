import { prisma } from "@/lib/prisma";
import { monJournal } from "@/lib/session";
import { getEconomicEvents } from "@/lib/economicCalendar";
import { COTATION_PERIMEE_MIN, ageMin, cotations, ligneLaPlusProche } from "@/lib/quotes";
import { evenementsDuJour } from "@/lib/planEvents";
import { newsCurrencies } from "@/lib/contracts";
import { chicagoInstant, sessionDate } from "@/lib/databento/clock";
import { couleursDesNiveaux, loadPairPlans, pushPrefs } from "@/lib/planData";
import { ouvertures } from "@/lib/sessionOpen";
import { zonesTouchees } from "@/lib/zoneTouch";
import { pnlParJour } from "@/lib/realizedPnl";
import { dayKey, isNightBerlin } from "@/lib/tradingPlan";
import TradingPlan, { type DayNews } from "@/components/TradingPlan";

export const dynamic = "force-dynamic";

/** When the page is read, outside the render. */
const readNow = () => Date.now();

/**
 * The day's trading plan: each pair's order windows and prices, the day's
 * releases, the orders posed and filled, and the reminders on the phone.
 */
export default async function TradingPlanPage() {
  const ownerId = await monJournal();
  const now = readNow();
  const session = sessionDate(now);
  const day = dayKey(session);
  const [devices, recent] = await Promise.all([prisma.pushDevice.count(), prisma.pushSent.findMany({ orderBy: { sentAt: "desc" }, take: 5 })]);
  /*
    Le P&L réalisé par jour, sur deux ans. Il sert aux comptes prop firm : leur
    profit est la somme des trades depuis leur date de début, pour qu'il n'ait
    pas à recopier un chiffre que le journal connaît déjà. Deux ans parce qu'un
    compte peut durer, et que la carte reste légère — une entrée par jour tradé.
  */
  const depuis = new Date(now - 730 * 864e5);
  const [pairs, calendar, prefs, orders, couleurs, ouv, touchees, pnlJours] = await Promise.all([
    loadPairPlans(ownerId),
    getEconomicEvents(),
    pushPrefs(),
    prisma.planOrder.findMany({
      // The day's orders, and a trade still on from an earlier one.
      where: { OR: [{ day }, { status: "filled" }] },
      orderBy: { createdAt: "asc" },
    }),
    couleursDesNiveaux(),
    ouvertures(day),
    zonesTouchees(day),
    pnlParJour(ownerId, depuis),
  ]);
  /**
   * Où est le marché, pour chaque paire : le prix différé, son âge, et la
   * ligne la plus proche. Calculé ici parce que la page est servie par le
   * serveur et que le composant, lui, tourne dans le navigateur.
   */
  const quotes: Record<string, { price: number; age: number; niveau: number; ticks: number; perimee: boolean }> = {};
  for (const q of await cotations()) {
    const p = pairs.find((x) => x.symbol === q.symbol);
    if (!p) continue;
    const proche = ligneLaPlusProche(q.price, p.levels, p.tick);
    if (!proche) continue;
    const age = ageMin(q);
    quotes[q.symbol] = { price: q.price, age, niveau: proche.niveau, ticks: proche.ticks, perimee: age > COTATION_PERIMEE_MIN };
  }

  // Le fil de la séance, le plus récent d'abord.
  const fil = (await evenementsDuJour(day)).map((e) => ({ at: e.at.toISOString(), symbol: e.symbol, kind: e.kind, message: e.message, warn: e.warn }));

  const followed = new Set(pairs.flatMap((p) => newsCurrencies(p.symbol)));
  const from = chicagoInstant(session.y, session.m, session.d, 0);
  const to = chicagoInstant(session.y, session.m, session.d, 23, 59);
  const news: DayNews[] = calendar.events
    .filter((e) => followed.has(e.currency) && e.at && new Date(e.at).getTime() >= from && new Date(e.at).getTime() <= to && !isNightBerlin(new Date(e.at).getTime()))
    .map((e) => ({ at: e.at, currency: e.currency, title: e.title, impact: e.impact, kind: e.kind }));

  return (
    <TradingPlan
      day={day}
      serverNow={now}
      pnlJours={pnlJours}
      pairs={pairs}
      news={news}
      newsOk={calendar.ok}
      quotes={quotes}
      fil={fil}
      couleurs={couleurs}
      ouvertures={Object.fromEntries(Object.entries(ouv).map(([k, v]) => [k, v.price]))}
      amplitudes={Object.fromEntries(Object.entries(ouv).filter(([, v]) => v.rangeTicks !== null).map(([k, v]) => [k, v.rangeTicks as number]))}
      touchees={Object.fromEntries(
        Object.entries(touchees).map(([sym, zones]) => [
          sym,
          Object.fromEntries(Object.entries(zones).map(([L, z]) => [L, { ecart: z.awayTicks, at: z.lastTouchAt.toISOString(), arme: z.arme, coteTouche: z.coteTouche }])),
        ]),
      )}
      prefs={{ exit: prefs.exit, news: prefs.news, pull: prefs.pull, bot: prefs.bot, approche: prefs.approche, botMode: prefs.botMode, challenge: prefs.challenge }}
      pushInfo={{ devices, recent: recent.map((r) => ({ key: r.key, at: r.sentAt.toISOString() })) }}
      orders={orders.map((o) => ({
        id: o.id,
        day: o.day,
        symbol: o.symbol,
        side: o.side,
        lots: o.lots,
        level: o.level,
        entry: o.entry,
        sl: o.sl,
        tp1: o.tp1,
        tp2: o.tp2,
        status: o.status,
        filledAt: o.filledAt?.toISOString() ?? null,
        outcome: o.outcome,
        pnl: o.pnl,
        tradeId: o.tradeId,
        cancelReason: o.cancelReason,
        botSentAt: o.botSentAt?.toISOString() ?? null,
        botCancelAt: o.botCancelAt?.toISOString() ?? null,
        botError: o.botError,
        lineColor: o.lineColor,
      }))}
    />
  );
}
