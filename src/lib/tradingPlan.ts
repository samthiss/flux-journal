/**
 * The day's plan, worked out the same way on the server (the reminders) and
 * in the page: each pair's order windows, its order prices, and what a trade
 * made. Pure: no database, no clock of its own.
 */
import { chicago, chicagoInstant } from "@/lib/databento/clock";
import { newsCurrencies } from "@/lib/contracts";
import { SOURCE_COTATION } from "@/lib/quoteSource";

/** A pair as the plan trades it: its levels and its backtested setting. */
export type PairPlan = {
  symbol: string;
  /** Highest first. */
  levels: number[];
  tick: number;
  tickValue: number;
  lots: number;
  /** Ticks before (+) or beyond (−) the level the order sits. */
  offset: number;
  sl: number;
  tp1: number;
  tp2: number | null;
  /** Order hours, Chicago, [from, to). */
  hours: [number, number];
  /** Chicago hours with no new order. */
  exclude: number[];
  /** Why those hours. */
  why?: string;
};

/** A release that blocks orders: the source's three stars. */
export type Blocking = { at: number; currency: string; title: string };

/** No order this long before a blocking release, and after it for most. */
export const BLACKOUT_MS = 10 * 60000;
/** After the biggest releases — inflation or any other year-on-year figure — the trader waits half an hour (2026-11-18). */
export const BIG_AFTER_MS = 30 * 60000;
/** A year-on-year figure: "Inflation Rate YoY", "GDP Growth Rate YoY"… */
export const isBigRelease = (title: string) => /\byoy\b|y\/y/i.test(title);
/** How long a release keeps orders out after it. */
export const afterMs = (n: { title: string }) => (isBigRelease(n.title) ? BIG_AFTER_MS : BLACKOUT_MS);
/** A release in the night, Berlin (22h to 7h): not shown — no order is working then. */
export const isNightBerlin = (t: number) => {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" }).format(t));
  return h >= 22 || h < 7;
};
/** The account's limits the page watches. */
export const MAX_POSITIONS = 2;
export const MAX_CONTRACTS = 5;
export const DAY_LIMIT = -500;

/** YYYY-MM-DD of a Chicago date. */
export const dayKey = (d: { y: number; m: number; d: number }) => `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
export const parseDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return { y, m, d };
};

/** The releases a pair's orders must stand clear of. */
export const blocksFor = (symbol: string, news: Blocking[]) => news.filter((n) => newsCurrencies(symbol).includes(n.currency));

/**
 * A pair's order windows on a Chicago date, as instants: its hours, less its
 * excluded hours, less ten minutes before each blocking release and ten
 * after it — thirty after a year-on-year figure.
 */
export function orderWindows(p: PairPlan, day: string, news: Blocking[]): [number, number][] {
  const { y, m, d } = parseDay(day);
  let segs: [number, number][] = [];
  for (let h = p.hours[0]; h < p.hours[1]; h++) {
    if (p.exclude.includes(h)) continue;
    const a = chicagoInstant(y, m, d, h);
    const b = chicagoInstant(y, m, d, h + 1);
    const last = segs[segs.length - 1];
    if (last && last[1] === a) last[1] = b;
    else segs.push([a, b]);
  }
  for (const n of blocksFor(p.symbol, news)) {
    const a = n.at - BLACKOUT_MS;
    const b = n.at + afterMs(n);
    segs = segs.flatMap(([s, e]): [number, number][] => (b <= s || a >= e ? [[s, e]] : ([[s, a], [b, e]] as [number, number][]).filter(([x, z]) => z > x)));
  }
  return segs;
}

/** Why a window ends where it does: a release, an excluded hour, or the end of the orders. */
export function windowEndReason(p: PairPlan, end: number, day: string, news: Blocking[]) {
  const n = blocksFor(p.symbol, news).find((x) => Math.abs(x.at - BLACKOUT_MS - end) < 60000);
  if (n) return `news ${n.currency} ${n.title}`;
  const { y, m, d } = parseDay(day);
  if (Math.abs(chicagoInstant(y, m, d, p.hours[1]) - end) < 60000) return "fin des ordres";
  return `heures exclues ${p.symbol}`;
}

/**
 * Les réglages de la pose automatique.
 *
 * Ici plutôt que dans `autoOrders`, qui touche la base et les notifications :
 * la page les affiche, et un composant de navigateur ne doit pas embarquer le
 * serveur pour lire trois nombres.
 *
 * LES DEUX PREMIERS VIENNENT DU RETARD DE LA SOURCE, et donc de
 * `src/lib/quoteSource.ts`. Sur Yahoo, la marge de vingt ticks couvre le chemin
 * que le prix a pu faire depuis le relevé — 4 ticks en médiane et 11 au 90e
 * centile en dix minutes sur 6E, moins ailleurs, soit 98 à 99 % des cas. Sur un
 * flux live il n'y a plus de chemin à couvrir, et la marge tombe. Les noms
 * restent les mêmes : ce qui change est la source, pas ce que le plan en fait.
 */
export const MARGE_TICKS = SOURCE_COTATION.margeTicks;
/** L'âge maximal d'une cotation pour agir dessus, et non seulement prévenir. */
export const COTATION_MAX_MIN = SOURCE_COTATION.maxMinPourAgir;
/** Le temps qui doit rester dans la fenêtre pour qu'un ordre vaille d'être posé. */
export const RESTE_MIN = 10;

/**
 * Les deux règles qui écartent une zone pour la journée.
 *
 * Elles étaient tenues à la main, dans la checklist, faute de voir le chemin
 * du prix. Les bougies d'une minute le donnent — voir `sessionOpen` et
 * `zoneTouch`, qui les relèvent. Ici ne vivent que les seuils et le jugement,
 * sans base de données : l'affichage en a besoin et tourne dans le navigateur.
 *
 * Dans les deux cas, **ne rien savoir n'écarte rien**. Rater une exclusion ne
 * pose qu'un ordre que le trader voit ; en inventer une ferait manquer un
 * trade du plan sans que rien ne le dise.
 */

/** Une zone à moins de 15 ticks de l'ouverture de 17h ne se trade pas : pas d'approche. */
export const ECART_OUVERTURE_TICKS = 15;

/** Une zone déjà touchée ne redevient jouable qu'après 30 ticks d'éloignement. */
export const REARME_TICKS = 30;

/** La séance a-t-elle ouvert sur cette zone ? */
export function ecarteeParLOuverture(ouverture: number | undefined, niveau: number, tick: number): boolean {
  if (ouverture === undefined) return false;
  return Math.abs(ouverture - niveau) / tick < ECART_OUVERTURE_TICKS;
}

/**
 * La zone a-t-elle été travaillée sans réarmer depuis ?
 *
 * `arme` est le côté armé relevé dans les bougies : 1 achat, −1 vente, 0 pas
 * armé (voir `zoneArm`). **`undefined` veut dire « pas de relevé »**, et alors
 * rien n'est écarté — c'est la règle du journal : rater une exclusion ne pose
 * qu'un ordre que le trader voit, l'inventer ferait manquer un trade en
 * silence.
 *
 * Avant le 03.12.2026 la décision se prenait sur une distance maximale sans
 * mémoire du côté, et déclarait jouable une ligne qui venait d'être
 * traversée : 452 séances par an où l'appli aurait posé un ordre que le
 * backtest refuse.
 */
export function consommee(arme: number | undefined): boolean {
  return arme !== undefined && arme === 0;
}

/**
 * Ce que porte `cancelReason` d'un ordre retiré pour une news.
 *
 * Elle sert de PAUSE : la ligne n'a rien rendu, et la pose automatique la
 * repose quand la fenêtre rouvre.
 */
export const RAISON_NEWS = "News : ordre retiré, il sera reposé après.";
/**
 * Ce que porte `cancelReason` d'un ordre retiré parce que le prix a traversé
 * sa zone et dépassé le stop. Définitif pour la journée, contrairement à la
 * pause des news.
 */
export const RAISON_ZONE = "Zone traversée : l'ordre ne vaut plus.";

/**
 * Cette LIGNE a-t-elle déjà été travaillée aujourd'hui ?
 *
 * Un trade par jour et par paire, et une ligne qui a eu un ordre ne se repose
 * pas — **quel que soit le sens**. C'est ce qui empêche de vendre une zone
 * qu'on vient d'acheter : après une traversée, l'armement passe bien du côté
 * vente, mais la ligne est finie pour la journée.
 *
 * Seule exception, le retrait pour news : c'est une pause imposée par le plan,
 * pas un renoncement.
 *
 * Ici et pas seulement dans `autoOrders` parce que PAIRES et LIVE doivent dire
 * la même chose que la pose automatique. L'oubli de ce matin était exactement
 * ça : une règle appliquée à un endroit et pas aux trois autres.
 */
export function ligneFinie(
  ordres: { symbol: string; level: number; status: string; cancelReason: string | null }[],
  symbol: string,
  niveau: number,
  tick: number
): boolean {
  const pause = (o: { status: string; cancelReason: string | null }) => o.status === "cancelled" && o.cancelReason === RAISON_NEWS;
  return ordres.some((o) => o.symbol === symbol && Math.abs(o.level - niveau) < tick / 2 && !pause(o));
}

/** The order prices on a level: entry, stop and targets, for a buy and a sell. */
export function orderPrices(p: PairPlan, level: number) {
  const side = (dir: 1 | -1) => {
    const entry = level + dir * p.offset * p.tick;
    return {
      entry,
      sl: entry - dir * p.sl * p.tick,
      tp1: entry + dir * p.tp1 * p.tick,
      tp2: p.tp2 ? entry + dir * p.tp2 * p.tick : null,
    };
  };
  return { buy: side(1), sell: side(-1) };
}

export type Outcome = "SL" | "BE" | "TP1" | "TRAIL" | "TP2" | "TIME";
export const OUTCOME_TEXT: Record<Outcome, string> = {
  SL: "Stop touché",
  // Le stop déjà remonté à l'entrée, et le prix qui revient le chercher : la
  // position sort pour rien. Ni un stop — la perte n'a pas été prise — ni un
  // TP1, qui n'a pas payé.
  BE: "Sorti à l'entrée (break even)",
  TP1: "TP1, runner sorti à l'entrée",
  TRAIL: "TP1 + trailing",
  TP2: "TP1 + TP2",
  TIME: "Clôturé (durée max) / autre",
};

/**
 * What a trade made, in dollars: half the lots out at TP1, the other half on
 * the runner. `extra` is the runner's ticks on a trail, or the dollars typed
 * for an exit the plan cannot price.
 *
 * `lots` vaut la taille du plan quand on ne la donne pas — le tableau des
 * résultats de la page s'en sert ainsi. Un ordre réel passe la sienne : depuis
 * le 02.12.2026 elle n'est plus toujours de 2 (voir `planSize`).
 */
export function pnlOf(p: PairPlan, outcome: Outcome, extra = 0, lots = p.lots) {
  const half = (lots / 2) * p.tickValue;
  switch (outcome) {
    case "SL":
      return -p.sl * p.tickValue * lots;
    // Toute la position sortie à l'entrée : rien, aux commissions près.
    case "BE":
      return 0;
    case "TP1":
      return p.tp1 * half;
    case "TP2":
      return (p.tp1 + (p.tp2 ?? p.tp1)) * half;
    case "TRAIL":
      return (p.tp1 + extra) * half;
    case "TIME":
      return extra;
  }
}

/** Chicago hours and minutes of an instant, as "07:52". */
export const ctClock = (t: number) => {
  const c = chicago(t);
  return `${String(c.h).padStart(2, "0")}:${String(c.min).padStart(2, "0")}`;
};
export const berClock = (t: number) => new Date(t).toLocaleTimeString("fr-FR", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
