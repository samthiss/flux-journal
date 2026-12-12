/**
 * Balayer une plage de prix EN DOLLARS, une ligne à la fois.
 *
 *   SYMBOL=ZS DE=1150 A=1340 npx tsx scripts/balayer-dollars.ts
 *   SYMBOL=ZS DE=1150 A=1340 PAS=10 SRC=ZS-ohlcv-1m-2023-11-01 npx tsx scripts/balayer-dollars.ts
 *
 * POURQUOI CE SCRIPT EXISTE À CÔTÉ DE `balayer-zones.ts`. Celui-là compte les
 * rebonds — combien de fois le prix repart de TP1 ticks avant de casser de SL —
 * et c'est la bonne mesure sur 6E, où il retrouve les meilleures lignes du plan.
 * **Sur ZS il s'est révélé inutile**, mesuré le 10.12.2026 : il notait mal les
 * six niveaux du plan, qui gagnent, et bien 1173,75, qui perd 43 $/mois. Deux
 * raisons tiennent : les horaires de ZS (8h-14h seulement) laissent 6 à 25
 * touches par niveau, et l'argent de ZS vient de son TP2 à 45 ticks, c'est-à-dire
 * de l'AMPLEUR des courses, que compter des rebonds de 10 ticks ignore.
 *
 * Alors ici on ne compte rien : on fait tourner le moteur complet, réglage du
 * plan compris, sur un seul niveau à la fois, et on lit les dollars.
 *
 * LES DEUX GARDE-FOUS, les mêmes qu'ailleurs parce que le piège est le même :
 *
 *   - LE PALIER. Un prix rentable dont les voisins perdent est un tick chanceux
 *     que la main ne reposera pas. Seules les suites de prix voisins tous
 *     rentables sont retenues.
 *   - LA SECONDE MOITIÉ DES PASSAGES. Le prix est jugé sur la seconde moitié de
 *     ses propres trades, parce que balayer une plage et garder le meilleur est
 *     du sur-mesure : avec 77 essais, le meilleur gagne par construction.
 *
 * Ce script ne pose pas de niveaux à la place du trader. Il dit où regarder, et
 * une zone qui ne correspond à rien sur sa chart doit être jetée — des niveaux
 * posés par une règle ont été mesurés le 28.11.2026 et valaient huit fois moins
 * que les siens.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { LOTS_BASE, LOTS_PAR_PAIRE } from "@/lib/planSize";
import { fmtPrice } from "@/lib/databento/format";
import { PAIRS, paire, fraisParDefaut } from "./pairs-table";

const FRAIS: Record<string, number> = { "6A": 3.22, "6S": 3.22, MES: 1.24, "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12, ZC: 4.12 };

const SYMBOL = (process.env.SYMBOL ?? "ZS").toUpperCase();
const DE = Number(process.env.DE ?? 0);
const A = Number(process.env.A ?? 0);
const SRC = process.env.SRC ?? "";
const DEPUIS = process.env.DEPUIS ?? "";
/** Le pas de la grille, en ticks. */
const PAS = Number(process.env.PAS ?? 10);
/** En dessous de ce nombre de trades, le prix n'est pas noté. */
/**
 * En dessous de ce nombre de trades, le prix n'est pas noté. 5 sur une fenêtre
 * de douze mois (DEPUIS), la méthode du trader ; 8 sur plus long.
 */
const MIN_TRADES = Number(process.env.MIN_TRADES ?? (process.env.DEPUIS ? 5 : 8));
/**
 * Le minimum de gagnants d'un prix, en % : la règle des 70 % du trader
 * (11.12.2026), appliquée dès le balayage. Sans elle, l'outil retient des zones
 * qui gagnent sur deux gros trades et que le test de ligne écarte ensuite.
 * MIN_GAGNANTS=0 pour ne regarder que les dollars.
 */
const MIN_GAGNANTS = Number(process.env.MIN_GAGNANTS ?? 70);

if (!(DE > 0) || !(A > DE)) {
  console.error(`Il faut une plage.\n\n  SYMBOL=ZS DE=1150 A=1340 npx tsx scripts/balayer-dollars.ts\n\nOptions : SRC, DEPUIS, PAS (10 ticks), MIN_TRADES (8, ou 5 avec DEPUIS), MIN_GAGNANTS (70 %).`);
  process.exit(1);
}

function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0;
  let i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  const n = Math.max(0, i1 - i0 + 1);
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n, from: d.t[i0], to: d.t[i1] };
}

(async () => {
  const pair = paire(SYMBOL);
  const spec = CONTRACTS[SYMBOL];
  if (!pair || !spec) throw new Error(`paire inconnue : ${SYMBOL}`);
  /* Les lots au plus (LOTS, ceux du tableau des marchés), réduits pour que le SL ne risque pas plus de 500 $. */
  const lots = Math.max(1, Math.min(Number(process.env.LOTS ?? 0) || (LOTS_PAR_PAIRE[SYMBOL] ?? LOTS_BASE), Math.floor(500 / (pair.pick.sl * spec.tickValue))));
  const frais = (FRAIS[SYMBOL] ?? fraisParDefaut(SYMBOL)) * 2 * lots;
  const brut = bars(SYMBOL, SRC || pair.source);
  // JUSQUA (AAAA-MM-JJ) arrête la période : la méthode jouée sur une moitié d'année, pour la juger sur l'autre.
  const d = DEPUIS || process.env.JUSQUA ? tranche(brut, DEPUIS ? Date.parse(`${DEPUIS}T00:00:00Z`) : brut.from, process.env.JUSQUA ? Date.parse(`${process.env.JUSQUA}T23:59:00Z`) : brut.to) : brut;
  const dev = newsCurrencies(SYMBOL);
  const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), dev);
  if (!events) throw new Error("calendrier illisible");

  const settings: Settings = {
    lots, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
    rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
    flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
  };
  /* Un seul lot (tableau des marchés : SI, ZN, ZT, ZF, TN) : il ne se coupe pas en deux, une seule sortie au TP1. */
  const grid: Grid = lots === 1 ? {
    offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1], tp2s: [], acts: [], dists: [],
    kinds: ["fixed"], singleExit: true, newsModes: ["all"],
  } : {
    offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1],
    tp2s: pair.pick.tp2 ? [pair.pick.tp2] : [], acts: [], dists: [],
    kinds: ["tp1trail"], newsModes: ["all"],
    trailFromTp1: (pair.pick.trail ?? pair.pick.tp1) / pair.pick.tp1,
  };

  const ans = (d.to - d.from) / (365 * 864e5);
  const jj = (t: number) => new Date(t).toISOString().slice(0, 10);
  const dejaLa = (p: number) => pair.levels.some((l) => Math.abs(l - p) < spec.tickSize / 2);

  const points: { prix: number; n: number; part: number; mois: number; moisJuge: number }[] = [];
  const total = Math.floor((A - DE) / (PAS * spec.tickSize)) + 1;
  console.log(`\n=== ${SYMBOL} · balayage EN DOLLARS de ${DE} à ${A} · pas de ${PAS} ticks (${total} prix) ===`);
  console.log(`${jj(d.from)} → ${jj(d.to)} · ${lots} lots · SL ${pair.pick.sl} / TP1 ${pair.pick.tp1}${pair.pick.tp2 ? ` / TP2 ${pair.pick.tp2}` : ""}\n`);

  for (let p = DE; p <= A + spec.tickSize / 2; p += PAS * spec.tickSize) {
    const prix = Number(p.toFixed(8));
    const r = await analyse(SYMBOL, d, [prix], spec.tickSize, spec.tickValue, grid, settings, () => {}, { events, currencies: dev });
    const tr = [...(r.top[0]?.trades ?? [])].sort((x, y) => x[0] - y[0]);
    const dollars = (l: number[][]) => l.reduce((s, x) => s + (x[1] * spec.tickValue * lots - frais), 0);
    /*
      La seconde moitié des passages, et ses mois comptés sur la durée qu'elle
      couvre : rapporter six mois de trades à trois ans de calendrier
      diviserait le résultat par six sans que rien ne le dise.
    */
    const m = Math.floor(tr.length / 2);
    const fin = tr.slice(m);
    const ansFin = fin.length ? Math.max(1 / 12, (fin[fin.length - 1][2] * 60000 - fin[0][0] * 60000) / (365 * 864e5)) : ans;
    points.push({
      prix,
      n: tr.length,
      part: tr.length ? (100 * tr.filter((x) => x[1] > 0).length) / tr.length : 0,
      mois: dollars(tr) / (12 * ans),
      moisJuge: fin.length ? dollars(fin) / (12 * ansFin) : 0,
    });
    process.stdout.write(points.length % 10 === 0 ? `${points.length}` : ".");
  }
  console.log("\n");

  console.log("  prix      │ trades │ gagnants │  $/mois │ 2ᵈᵉ moitié │");
  console.log("  ──────────┼────────┼──────────┼─────────┼────────────┼");
  for (const x of points)
    console.log(
      `  ${fmtPrice(x.prix, SYMBOL, spec.tickSize).padStart(9)} │ ${String(x.n).padStart(6)} │ ${(x.n ? `${Math.round(x.part)}` : "—").padStart(7)} % │ ${x.mois.toFixed(0).padStart(7)} │ ${x.moisJuge.toFixed(0).padStart(10)} │${dejaLa(x.prix) ? " ← à toi" : x.n >= MIN_TRADES && x.part >= MIN_GAGNANTS && x.mois > 0 && x.moisJuge > 0 ? " ·" : ""}`
    );

  /* Un prix « bon » : assez de trades, et rentable sur l'ensemble ET sur la seconde moitié. */
  const bon = (x: (typeof points)[number]) => x.n >= MIN_TRADES && x.part >= MIN_GAGNANTS && x.mois > 0 && x.moisJuge > 0;
  const paliers: { de: number; a: number; mois: number; n: number; trades: number }[] = [];
  let i = 0;
  while (i < points.length) {
    if (!bon(points[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < points.length && bon(points[j + 1])) j++;
    const bloc = points.slice(i, j + 1);
    if (bloc.length >= 2)
      paliers.push({
        de: bloc[0].prix,
        a: bloc[bloc.length - 1].prix,
        mois: bloc.reduce((s, x) => s + x.mois, 0) / bloc.length,
        n: bloc.length,
        trades: Math.round(bloc.reduce((s, x) => s + x.n, 0) / bloc.length),
      });
    i = j + 1;
  }

  console.log("");
  if (!paliers.length) {
    console.log("Aucun palier : aucune suite de prix voisins n'est rentable sur les deux moitiés.");
  } else {
    console.log(`${paliers.length} zone(s) rentable(s) sur plusieurs prix d'affilée, de la plus forte à la moins forte :\n`);
    for (const z of [...paliers].sort((a, b) => b.mois - a.mois)) {
      const mid = (z.de + z.a) / 2;
      const chezToi = pair.levels.some((l) => l >= z.de - PAS * spec.tickSize && l <= z.a + PAS * spec.tickSize);
      console.log(
        `  ${fmtPrice(z.de, SYMBOL, spec.tickSize)} → ${fmtPrice(z.a, SYMBOL, spec.tickSize)}  ·  milieu ${fmtPrice(mid, SYMBOL, spec.tickSize)}  ·  ${z.mois.toFixed(0)} $/mois en moyenne sur ${z.n * PAS} ticks  ·  ${z.trades} trades${chezToi ? "  (tu y as déjà une ligne)" : ""}`
      );
    }
  }
  // Pour `methode-marche.ts` : les zones en une ligne lisible par programme.
  console.log(`JSON ${JSON.stringify([...paliers].sort((a, b) => b.mois - a.mois).map((z) => ({ de: z.de, a: z.a, milieu: Math.round((z.de + z.a) / 2 / spec.tickSize) * spec.tickSize, largeur: z.n, mois: z.mois, trades: z.trades })))}`);
  console.log(`
${points.length} prix essayés : le meilleur de ${points.length} gagne par construction, d'où les
deux garde-fous — un PALIER de prix voisins tous rentables, et la rentabilité
tenue sur la SECONDE MOITIÉ des passages de chaque prix.

Ces zones sont des endroits à confronter à ta lecture, pas des niveaux à poser.`);
})();
