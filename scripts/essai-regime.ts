/**
 * Qu'est-ce qui tue le plan : le temps, ou le régime de marché ?
 *
 *   npx tsx scripts/essai-regime.ts
 *   SRC=-ohlcv-1m-2023-11-01 SEUIL_T=0.40 SEUIL_R=0.25 npx tsx scripts/essai-regime.ts
 *
 * LA QUESTION, posée le 10.12.2026. Les réglages du plan rendent +5 087 $/mois
 * sur l'année qui les a choisis, +1 165 sur trois ans et **−827 sur les deux
 * années d'avant**, les sept paires négatives. Le rythme de trades, lui, tient
 * presque (6E 7,8 → 6,1 par mois) : les lignes étaient bien touchées, c'est le
 * taux de réussite qui s'effondre (6E 72 % → 47 %).
 *
 * Deux explications tiennent, et elles ne demandent pas la même réponse :
 *
 *   - LE SUR-MESURE. Les réglages épousent les accidents de l'année choisie, et
 *     ne valent rien ailleurs. Il n'y a alors rien à sauver.
 *   - LE RÉGIME. Une méthode de retour à la moyenne sur niveaux perd par
 *     construction dans une tendance soutenue — et 2023-2024, c'est 6E qui
 *     descend de 1,12 à 1,03 sans s'arrêter. La méthode serait bonne, mais
 *     seulement dans un marché qui revient sur ses pas.
 *
 * Ce script tranche en classant chaque trade par le régime qui le précède, et
 * non par sa date. Si le range gagne et la tendance perd DANS LES TROIS ANS,
 * alors ce que le trader prend pour « seules les données récentes valent » est
 * en réalité « seul ce régime me va » — et ça se guette au lieu de se subir.
 *
 * COMMENT LE RÉGIME EST MESURÉ : le ratio d'efficience de Kaufman sur les 20
 * séances précédant le trade — le déplacement net divisé par le chemin
 * parcouru. Proche de 1, le marché va droit ; proche de 0, il fait du
 * sur-place. Deux seuils, et la zone entre les deux est laissée de côté : un
 * classement binaire sur une frontière arbitraire mettrait les cas ambigus du
 * côté qui arrange.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, sessionDay, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { LOTS_BASE, LOTS_PAR_PAIRE } from "@/lib/planSize";
import { PAIRS } from "./pairs-table";

const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

const SRC = process.env.SRC ?? "-ohlcv-1m-2023-11-01";
/** Au-dessus, le marché va droit : tendance. */
const SEUIL_T = Number(process.env.SEUIL_T ?? 0.4);
/** En dessous, il fait du sur-place : range. */
const SEUIL_R = Number(process.env.SEUIL_R ?? 0.25);
/** Le nombre de séances sur lequel l'efficience est lue. */
const FENETRE = Number(process.env.FENETRE ?? 20);

type Bloc = { n: number; gagnants: number; net: number; jours: number };
const vide = (): Bloc => ({ n: 0, gagnants: 0, net: 0, jours: 0 });

(async () => {
  const resultats: { sym: string; tendance: Bloc; range: Bloc; entre: Bloc }[] = [];

  for (const sym of Object.keys(PAIRS)) {
    const pair = PAIRS[sym];
    const spec = CONTRACTS[sym];
    const lots = LOTS_PAR_PAIRE[sym] ?? LOTS_BASE;
    const frais = FRAIS[sym] * 2 * lots;
    let d: Dataset;
    try {
      d = bars(sym, `${sym}${SRC}`);
    } catch {
      console.log(`${sym} : pas de téléchargement « ${sym}${SRC} », passée`);
      continue;
    }

    /*
      Une clôture par séance, pour l'efficience. La séance du moteur commence à
      17h Chicago, donc `sessionDay` et pas la date UTC : un régime lu sur des
      journées qui ne sont pas celles des trades mélangerait les deux.
    */
    const clotures = new Map<number, number>();
    for (let i = 0; i < d.n; i++) clotures.set(sessionDay(d.t[i]), d.c[i]);
    const jours = [...clotures.keys()].sort((a, b) => a - b);
    /** jour → efficience des `FENETRE` séances qui le précèdent. */
    const eff = new Map<number, number>();
    for (let k = FENETRE; k < jours.length; k++) {
      const a = clotures.get(jours[k - FENETRE])!;
      const b = clotures.get(jours[k])!;
      let chemin = 0;
      for (let m = k - FENETRE + 1; m <= k; m++) chemin += Math.abs(clotures.get(jours[m])! - clotures.get(jours[m - 1])!);
      if (chemin > 0) eff.set(jours[k], Math.abs(b - a) / chemin);
    }

    const dev = newsCurrencies(sym);
    const ev = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), dev);
    if (!ev) throw new Error("calendrier illisible");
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
    const r = await analyse(sym, d, pair.levels, spec.tickSize, spec.tickValue, grid, settings, () => {}, { events: ev, currencies: dev });
    const tr = r.top[0]?.trades ?? [];

    const b = { tendance: vide(), range: vide(), entre: vide() };
    /** Les séances de chaque régime, pour ramener les gains à des mois. */
    const joursPar = { tendance: 0, range: 0, entre: 0 };
    for (const j of jours) {
      const e = eff.get(j);
      if (e === undefined) continue;
      joursPar[e >= SEUIL_T ? "tendance" : e <= SEUIL_R ? "range" : "entre"]++;
    }
    for (const x of tr) {
      const e = eff.get(sessionDay(x[0] * 60000));
      if (e === undefined) continue;
      const q = b[e >= SEUIL_T ? "tendance" : e <= SEUIL_R ? "range" : "entre"];
      q.n++;
      if (x[1] > 0) q.gagnants++;
      q.net += x[1] * spec.tickValue * lots - frais;
    }
    b.tendance.jours = joursPar.tendance;
    b.range.jours = joursPar.range;
    b.entre.jours = joursPar.entre;
    resultats.push({ sym, ...b });
    process.stdout.write(`${sym} `);
  }
  console.log("\n");

  /* Les mois comptés sur les séances du régime : 21 séances ouvrées par mois. */
  const parMois = (x: Bloc) => (x.jours ? x.net / (x.jours / 21) : 0);
  const col = (x: Bloc) =>
    `${parMois(x).toFixed(0).padStart(6)} │ ${String(x.n).padStart(4)} │ ${(x.n ? `${Math.round((100 * x.gagnants) / x.n)}` : "—").padStart(4)} %`;

  console.log(`Régime lu sur l'efficience des ${FENETRE} séances précédentes : tendance ≥ ${SEUIL_T}, range ≤ ${SEUIL_R}.\n`);
  console.log("      │      TENDANCE        │        RANGE         │      ENTRE LES DEUX");
  console.log("paire │ $/mois │  tr │ gagn. │ $/mois │  tr │ gagn. │ $/mois │  tr │ gagn.");
  console.log("──────┼────────┼─────┼───────┼────────┼─────┼───────┼────────┼─────┼───────");
  for (const x of resultats) console.log(`${x.sym.padEnd(5)} │ ${col(x.tendance)} │ ${col(x.range)} │ ${col(x.entre)}`);

  const somme = (f: (x: (typeof resultats)[number]) => Bloc) => resultats.reduce((s, x) => s + parMois(f(x)), 0);
  console.log("──────┼────────┴─────┴───────┼────────┴─────┴───────┼────────┴─────┴───────");
  console.log(
    `somme │ ${somme((x) => x.tendance).toFixed(0).padStart(6)} $/mois       │ ${somme((x) => x.range).toFixed(0).padStart(6)} $/mois       │ ${somme((x) => x.entre).toFixed(0).padStart(6)} $/mois`
  );

  const jT = resultats.reduce((s, x) => s + x.tendance.jours, 0);
  const jR = resultats.reduce((s, x) => s + x.range.jours, 0);
  const jE = resultats.reduce((s, x) => s + x.entre.jours, 0);
  console.log(`
Séances classées, toutes paires : ${jT} en tendance, ${jR} en range, ${jE} entre les deux.

Les $/mois sont ramenés aux SÉANCES DE CHAQUE RÉGIME (21 par mois), pas au
calendrier : sinon un régime rare paraîtrait faible pour la seule raison qu'il
est rare.

Si le range gagne et la tendance perd, ce que le plan subit n'est pas le temps
qui passe mais le régime — et un régime se guette, alors qu'une année perdue ne
se rattrape pas.`);
})();
