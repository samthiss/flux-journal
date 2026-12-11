/**
 * Le plan tient-il sur trois ans, ou seulement sur l'année qui l'a choisi ?
 *
 *   npx tsx scripts/essai-trois-ans.ts
 *   SRC=-ohlcv-1m-2023-11-01 npx tsx scripts/essai-trois-ans.ts
 *
 * LA QUESTION QUI A RENDU CE SCRIPT NÉCESSAIRE, le 10.12.2026 : 6E affiche
 * 1 221 $/mois nets sur l'année du backtest et **281 sur trois ans**. Les
 * niveaux et les réglages ont été choisis sur cette année-là ; les deux années
 * d'avant n'ont jamais été regardées, et elles ne peuvent pas avoir influencé le
 * choix. Si les six autres paires font la même chose, le carnet ne vaut pas les
 * 4 655 $/mois annoncés.
 *
 * CE QUE L'ÉCART MESURE VRAIMENT, et il faut le dire parce que les deux causes
 * se mélangent :
 *
 *   - LE SUR-MESURE. Les réglages (SL, TP1, TP2, horaires) ont été cherchés sur
 *     l'année ; ils en épousent les accidents.
 *   - LA COUVERTURE. Les lignes sont tracées là où le prix était. Sur 6E elles
 *     tiennent dans 555 ticks, tout en territoire 2025-2026 : en 2023-2024 elles
 *     n'avaient presque rien à jouer, ce qui écrase la moyenne sans rien dire de
 *     leur qualité.
 *
 * La colonne « trades/mois » sépare les deux : une paire qui garde son rythme de
 * trades et perd son argent est sur-mesurée ; une paire qui perd ses trades
 * manque de lignes là où le prix est passé.
 *
 * Mesure chaque paire SEULE, sans le plafond de contrats : ce qu'on compare est
 * la qualité des réglages, pas ce que le compte en laisse passer.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, trailingDrawdown, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { LOTS_BASE, LOTS_PAR_PAIRE } from "@/lib/planSize";
import { PAIRS } from "./pairs-table";

const FRAIS: Record<string, number> = { "6A": 3.22, "6S": 3.22, MES: 1.24, "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

/** Le suffixe des téléchargements : `6E` + ceci = le dossier de la paire. */
const SRC = process.env.SRC ?? "-ohlcv-1m-2023-11-01";
/** La fenêtre qui a servi à choisir les réglages. */
const AN_DE = process.env.AN_DE ?? "2025-11-13";
const AN_A = process.env.AN_A ?? "2026-11-12";

function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0;
  let i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  const n = Math.max(0, i1 - i0 + 1);
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n, from: d.t[i0], to: d.t[i1] };
}

type Mesure = { n: number; part: number; mois: number; tradesMois: number; dd: number; ans: number };

(async () => {
  const lignes: { sym: string; an: Mesure; trois: Mesure; avant: Mesure }[] = [];

  for (const sym of Object.keys(PAIRS)) {
    const pair = PAIRS[sym];
    const spec = CONTRACTS[sym];
    const lots = LOTS_PAR_PAIRE[sym] ?? LOTS_BASE;
    const frais = FRAIS[sym] * 2 * lots;
    let tout: Dataset;
    try {
      tout = bars(sym, `${sym}${SRC}`);
    } catch {
      console.log(`${sym} : pas de téléchargement « ${sym}${SRC} », passée`);
      continue;
    }
    const dev = newsCurrencies(sym);
    const settings: Settings = {
      lots, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
      rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
      flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
    };
    const grid: Grid = {
      offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1],
      tp2s: pair.pick.tp2 ? [pair.pick.tp2] : [], acts: [], dists: [],
      kinds: ["tp1trail"], newsModes: ["all"],
      trailFromTp1: (pair.pick.trail ?? pair.pick.tp1) / pair.pick.tp1,
    };
    const mes = async (d: Dataset): Promise<Mesure> => {
      if (d.n < 1000) return { n: 0, part: 0, mois: 0, tradesMois: 0, dd: 0, ans: 0 };
      const ev = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), dev);
      if (!ev) throw new Error("calendrier illisible");
      const r = await analyse(sym, d, pair.levels, spec.tickSize, spec.tickValue, grid, settings, () => {}, { events: ev, currencies: dev });
      const tr = r.top[0]?.trades ?? [];
      const net = tr.reduce((s, x) => s + (x[1] * spec.tickValue * lots - frais), 0);
      const ans = (d.to - d.from) / (365 * 864e5);
      const dd = trailingDrawdown(
        tr.map((x) => ({ start: x[0], end: x[2], final: x[1] * spec.tickValue * lots - frais, mfe: x[3] * spec.tickValue * lots, mae: x[4] * spec.tickValue * lots, give: x[5] * spec.tickValue * lots })),
        2000,
        "eod"
      ).dd;
      return { n: tr.length, part: tr.length ? (100 * tr.filter((x) => x[1] > 0).length) / tr.length : 0, mois: net / (12 * ans), tradesMois: tr.length / (12 * ans), dd, ans };
    };

    const an = tranche(tout, Date.parse(`${AN_DE}T00:00:00Z`), Date.parse(`${AN_A}T23:59:00Z`));
    /* Les deux années AVANT la fenêtre de choix : le seul vrai hors échantillon. */
    const avant = tranche(tout, tout.from, Date.parse(`${AN_DE}T00:00:00Z`) - 1);
    lignes.push({ sym, an: await mes(an), trois: await mes(tout), avant: await mes(avant) });
    process.stdout.write(`${sym} `);
  }
  console.log("\n");

  const col = (m: Mesure) => `${m.mois.toFixed(0).padStart(6)} │ ${m.tradesMois.toFixed(1).padStart(5)} │ ${(m.n ? `${Math.round(m.part)}` : "—").padStart(4)} %`;
  console.log("      │   L'ANNÉE DU PLAN      │      TROIS ANS         │  AVANT LE PLAN (hors éch.)");
  console.log("paire │ $/mois │ tr/m │ gagn. │ $/mois │ tr/m │ gagn. │ $/mois │ tr/m │ gagn.");
  console.log("──────┼────────┼──────┼───────┼────────┼──────┼───────┼────────┼──────┼───────");
  for (const l of lignes) console.log(`${l.sym.padEnd(5)} │ ${col(l.an)} │ ${col(l.trois)} │ ${col(l.avant)}`);

  const somme = (f: (l: (typeof lignes)[number]) => Mesure) => lignes.reduce((s, l) => s + f(l).mois, 0);
  console.log("──────┼────────┴──────┴───────┼────────┴──────┴───────┼────────┴──────┴───────");
  console.log(`somme │ ${somme((l) => l.an).toFixed(0).padStart(6)} $/mois        │ ${somme((l) => l.trois).toFixed(0).padStart(6)} $/mois        │ ${somme((l) => l.avant).toFixed(0).padStart(6)} $/mois`);

  console.log(`
Somme des paires, sans le plafond de 5 contrats : ce qu'on compare est la qualité
des réglages, pas ce que le compte laisse passer.

« AVANT LE PLAN » est la seule colonne qui n'a pas pu influencer le choix des
niveaux et des réglages. L'écart avec « l'année du plan » mélange deux causes, et
la colonne « tr/m » les sépare : une paire qui garde son rythme de trades et perd
son argent est sur-mesurée ; une paire qui perd ses trades manque de lignes là où
le prix est passé.`);
})();
