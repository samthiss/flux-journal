/**
 * Quel réglage pour un jeu de lignes, et tient-il des deux côtés d'une coupe ?
 *
 *   SYMBOL=6E SRC=6E-ohlcv-1m-2022-01-01 COUPE=2025-11-13 LEVELS=1.08175,1.1303,1.1759 npx tsx scripts/essai-reglages.ts
 *   SYMBOL=6A SRC=6A-ohlcv-1m-2023-11-01 LEVELS=0.7125,0.7014,0.6671 npx tsx scripts/essai-reglages.ts
 *
 * La grille : SL × TP1 × TP2 × runner (trail à 0,5 ou 1 TP1, ou « BE posé » :
 * le stop va à l'entrée au TP1 et y reste, le réglage de ZW). Toutes les lignes
 * tournent ENSEMBLE, sous la règle d'un trade par jour, comme dans le carnet.
 *
 * Le classement est fait sur la PIRE des deux moitiés, pas sur le total : un
 * réglage qui ne gagne que sur l'année où les lignes ont été tracées est
 * exactement ce qu'on cherche à écarter. Mesuré le 11.12.2026 sur les dix lignes
 * 6E du plan : aucun des 486 réglages n'était positif sur 2022-2025. Quand les
 * lignes ne tiennent pas, aucun SL ni TP ne les sauve.
 *
 * Une paire hors du plan (6A) se mesure en donnant SRC et LEVELS : elle prend
 * alors les horaires 2h-14h sans heure exclue.
 *
 * Options : COUPE (AAAA-MM-JJ, milieu du fichier par défaut), TOP (25),
 * REF (un réglage à afficher à part, écrit comme dans le tableau).
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, trailingDrawdown, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

const FRAIS: Record<string, number> = { "6A": 3.22, "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, "6S": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

const SYMBOL = (process.env.SYMBOL ?? "6E").toUpperCase();
const SRC = process.env.SRC ?? "";
const COUPE = process.env.COUPE ?? "";
const LEVELS = (process.env.LEVELS ?? "").split(",").filter(Boolean).map(Number);
const lots = 2;

function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0, i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n: Math.max(0, i1 - i0 + 1), from: d.t[i0], to: d.t[i1] };
}

(async () => {
  const pair = PAIRS[SYMBOL];
  const spec = CONTRACTS[SYMBOL];
  if (!spec) throw new Error(`contrat inconnu : ${SYMBOL}`);
  const levels = LEVELS.length ? LEVELS : pair?.levels;
  const source = SRC || pair?.source;
  if (!levels?.length || !source) throw new Error(`${SYMBOL} n'est pas dans la table des paires : donner SRC et LEVELS`);
  const frais = (FRAIS[SYMBOL] ?? 3.22) * 2 * lots;
  const tout = bars(SYMBOL, source);
  const dev = newsCurrencies(SYMBOL);
  const events = await getHighImpactBetween(new Date(tout.from - 864e5), new Date(tout.to + 864e5), dev);
  if (!events) throw new Error("calendrier illisible");
  const settings: Settings = {
    lots, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
    rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair?.excludeHours ?? [], blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
    flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
  };
  const coupe = COUPE ? Date.parse(`${COUPE}T00:00:00Z`) : tout.from + (tout.to - tout.from) / 2;
  const moities = [tranche(tout, tout.from, coupe - 1), tranche(tout, coupe, tout.to)];
  const mois = (d: Dataset) => (d.to - d.from) / (30.44 * 864e5);

  const mesurer = async (d: Dataset, sl: number, tp1: number, tp2: number, trail: number) => {
    const g: Grid = { offsets: [pair?.offset ?? 1], sls: [sl], tp1s: [tp1], tp2s: tp2 ? [tp2] : [], acts: [], dists: [], kinds: ["tp1trail"], trailFromTp1: trail / tp1, newsModes: ["all"] };
    const r = await analyse(SYMBOL, d, levels, spec.tickSize, spec.tickValue, g, settings, () => {}, { events, currencies: dev });
    const tr = [...(r.top[0]?.trades ?? [])].sort((x, y) => x[0] - y[0]);
    const net = tr.reduce((s, x) => s + x[1] * spec.tickValue * lots - frais, 0);
    const dd = trailingDrawdown(tr.map((x) => ({ start: x[0], end: x[2], final: x[1] * spec.tickValue * lots - frais, mfe: x[3] * spec.tickValue * lots, mae: x[4] * spec.tickValue * lots, give: x[5] * spec.tickValue * lots })), 2000, "eod").dd;
    return { n: tr.length, win: tr.length ? tr.filter((x) => x[1] > 0).length / tr.length : 0, m: net / mois(d), dd };
  };

  const res: { k: string; a: number; b: number; all: number; n: number; win: number; dd: number }[] = [];
  for (const sl of [15, 20, 25, 30, 40, 50]) {
    if (sl * spec.tickValue * lots > 500) continue;
    for (const tp1 of [10, 15, 20, 25, 30, 40])
      for (const tp2 of [0, 40, 55, 80, 120])
        for (const runner of ["0.5", "1", "BE"]) {
          if (tp2 && tp2 <= tp1) continue;
          // « BE posé » : un trail plus large que tout mouvement, le stop reste à l'entrée.
          if (runner === "BE" && !tp2) continue;
          const trail = runner === "BE" ? 1000 : Math.max(1, Math.round(tp1 * Number(runner)));
          const a = await mesurer(moities[0], sl, tp1, tp2, trail);
          const b = await mesurer(moities[1], sl, tp1, tp2, trail);
          const t = await mesurer(tout, sl, tp1, tp2, trail);
          const k = `SL ${sl} / TP1 ${tp1} / TP2 ${tp2 || "—"} / runner ${runner === "BE" ? "BE posé" : `trail ${runner}×TP1`}`;
          res.push({ k, a: a.m, b: b.m, all: t.m, n: t.n, win: t.win, dd: t.dd });
        }
  }
  res.sort((x, y) => Math.min(y.a, y.b) - Math.min(x.a, x.b));
  const jj = (t: number) => new Date(t).toISOString().slice(0, 10);
  console.log(`\n${SYMBOL} · lignes : ${levels.join(" · ")}\n1re moitié ${jj(moities[0].from)} → ${jj(moities[0].to)} · 2e moitié ${jj(moities[1].from)} → ${jj(moities[1].to)}\n`);
  console.log("réglage                                              │ 1re moitié │ 2e moitié │ tout $/mois │ trades │ gagn. │  DD");
  const ligne = (x: (typeof res)[number]) =>
    console.log(`${x.k.padEnd(52)} │ ${x.a.toFixed(0).padStart(10)} │ ${x.b.toFixed(0).padStart(9)} │ ${x.all.toFixed(0).padStart(11)} │ ${String(x.n).padStart(6)} │ ${(100 * x.win).toFixed(0).padStart(4)} % │ ${x.dd.toFixed(0).padStart(4)}`);
  res.slice(0, Number(process.env.TOP ?? 25)).forEach(ligne);
  const ref = process.env.REF && res.find((x) => x.k === process.env.REF);
  if (ref) { console.log("\nréférence :"); ligne(ref); }
  console.log(`\npositifs sur les deux moitiés : ${res.filter((x) => x.a > 0 && x.b > 0).length}/${res.length}`);
})();
