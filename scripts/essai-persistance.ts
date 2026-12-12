/**
 * Une ligne qui a bien marché une année marche-t-elle l'année d'après ?
 * (11.12.2026, avec le trader.)
 *
 *   SYMBOL=6E SRC=6E-ohlcv-1m-2022-01-01 LOTS=4 A=2024-12-10 B=2025-12-10 npx tsx scripts/essai-persistance.ts
 *
 * Chaque prix de la plage de l'année A (un tous les 4 % d'une journée) est
 * joué SEUL, sur l'année A puis sur l'année B qui la suit, avec un réglage
 * fixé d'avance : SL 25 % du range médian d'une journée de l'année A, TP1
 * 25 %, TP2 75 %, le stop du runner à l'entrée au TP1 ; 250 $ de risque par
 * trade, au plus LOTS ; à un lot, une seule sortie. Les règles du plan : 2h-14h
 * Chicago, les news, 15 ticks d'approche, 30 ticks avant de retrader une zone.
 *
 * La sortie (JSON) donne, pour chaque prix, ses trades, ses gagnants et ses
 * dollars sur A et sur B. C'est le matériau pour voir quels traits de l'année
 * A (nombre de touches, part de gagnants, gain) annoncent l'année B.
 *
 * Options : FIN (la fin de B, un an après son début par défaut), EXCLURE.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, sessionDay, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { fraisParDefaut } from "./pairs-table";

const SYMBOL = (process.env.SYMBOL ?? "").toUpperCase();
const SRC = process.env.SRC ?? "";
const LOTS_MAX = Number(process.env.LOTS ?? 2);
const A0 = Date.parse(`${process.env.A ?? "2024-12-10"}T00:00:00Z`);
const B0 = Date.parse(`${process.env.B ?? "2025-12-10"}T00:00:00Z`);
const B1 = process.env.FIN ? Date.parse(`${process.env.FIN}T23:59:00Z`) : B0 + 365 * 864e5;
const GRAINS = new Set(["ZS", "ZC", "ZM", "ZL"]);
const EXCLURE = (process.env.EXCLURE ?? (GRAINS.has(SYMBOL) ? "2,3,4,5,6,7" : SYMBOL === "ZW" ? "8" : "")).split(",").filter(Boolean).map(Number);

function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0, i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n: Math.max(0, i1 - i0 + 1), from: d.t[i0], to: d.t[i1] };
}

(async () => {
  const spec = CONTRACTS[SYMBOL];
  if (!spec || !SRC) throw new Error("SYMBOL=6E SRC=… LOTS=4 A=2024-12-10 B=2025-12-10 npx tsx scripts/essai-persistance.ts");
  const tick = spec.tickSize;
  const d = bars(SYMBOL, SRC);
  if (d.t[0] > A0 + 7 * 864e5) throw new Error(`${SYMBOL} : pas de barres au début de l'année A`);
  const dA = tranche(d, A0, B0 - 1), dB = tranche(d, B0, B1);
  const dev = newsCurrencies(SYMBOL);
  const events = await getHighImpactBetween(new Date(A0 - 864e5), new Date(B1 + 864e5), dev);
  if (!events) throw new Error("calendrier illisible");

  // Le range médian d'une séance, et la plage des prix, sur l'année A.
  const jours = new Map<number, [number, number]>();
  for (let i = 0; i < dA.n; i++) {
    const k = sessionDay(dA.t[i]);
    const j = jours.get(k);
    if (!j) jours.set(k, [dA.h[i], dA.l[i]]);
    else { j[0] = Math.max(j[0], dA.h[i]); j[1] = Math.min(j[1], dA.l[i]); }
  }
  const ranges = [...jours.values()].map(([h, l]) => (h - l) / tick).sort((a, b) => a - b);
  const jour = ranges[Math.floor(ranges.length / 2)];
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < dA.n; i++) { lo = Math.min(lo, dA.l[i]); hi = Math.max(hi, dA.h[i]); }

  const sl = Math.max(1, Math.round(0.25 * jour)), tp1 = sl, tp2 = Math.round(0.75 * jour);
  const lots = Math.min(LOTS_MAX, Math.floor(250 / (sl * spec.tickValue))) || (sl * spec.tickValue <= 500 ? 1 : 0);
  if (!lots) throw new Error(`${SYMBOL} : un lot dépasse 500 $ de risque`);
  const risque = lots * sl * spec.tickValue;
  const frais = fraisParDefaut(SYMBOL) * 2 * lots;
  const g: Grid = lots === 1
    ? { offsets: [1], sls: [sl], tp1s: [tp1], tp2s: [], acts: [], dists: [], kinds: ["fixed"], singleExit: true, newsModes: ["all"] }
    : { offsets: [1], sls: [sl], tp1s: [tp1], tp2s: [tp2], acts: [], dists: [], kinds: ["tp1trail"], trailFromTp1: 1000 / tp1, newsModes: ["all"] };
  const settings: Settings = {
    lots, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
    rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: EXCLURE, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
    flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
  };

  const jouer = async (ds: Dataset, prix: number) => {
    const r = await analyse(SYMBOL, ds, [prix], tick, spec.tickValue, g, settings, () => {}, { events, currencies: dev });
    const tr = r.top[0]?.trades ?? [];
    const net = tr.reduce((s, x) => s + x[1] * spec.tickValue * lots - frais, 0);
    return { n: tr.length, g: tr.filter((x) => x[1] > 0).length, r: net / risque };
  };

  const PAS = Math.max(1, Math.round(jour / 25));
  const prix: unknown[] = [];
  for (let p = Math.ceil(lo / tick / PAS) * PAS * tick; p <= hi; p += PAS * tick) {
    const x = Number(p.toFixed(8));
    const a = await jouer(dA, x);
    if (!a.n) continue;
    const b = await jouer(dB, x);
    prix.push({ prix: x, a, b });
  }
  console.log(`${SYMBOL} · ${prix.length} prix · jour ${jour} ticks · SL ${sl} · ${lots} lots · risque ${risque.toFixed(0)} $`);
  console.log(`JSON ${JSON.stringify({ symbol: SYMBOL, jour, sl, lots, risque, prix })}`);
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
