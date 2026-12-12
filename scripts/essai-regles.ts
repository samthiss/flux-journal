/**
 * Des RÈGLES décidées à l'avance, mesurées sur une année qu'elles n'ont pas
 * vue (11.12.2026, décidé avec le trader).
 *
 *   SYMBOL=6E SRC=6E-ohlcv-1m-2022-01-01 LOTS=4 npx tsx scripts/essai-regles.ts
 *
 * Pourquoi ce script : les zones trouvées en cherchant les prix qui ont gagné
 * (balayer-dollars, methode-marche) ne tiennent pas l'année suivante — sur
 * 21 marchés, +17 526 $/mois l'année de recherche, −825 l'année d'après. Ici,
 * rien n'est cherché dans les résultats. Les règles :
 *
 *  1. LA STRUCTURE. Chaque trimestre, les zones sont redessinées sur les douze
 *     mois d'avant : les plus hauts et plus bas marqués du graphique journalier
 *     (un jour plus haut, ou plus bas, que les N=5 jours de chaque côté).
 *     Deux zones à moins d'un quart de journée comptent pour une (la plus
 *     récente reste).
 *  2. LA PREMIÈRE TOUCHE. Une zone n'est gardée que si le prix n'y est pas
 *     revenu depuis qu'elle s'est formée, et elle ne se trade qu'une fois.
 *  5. UN SEUL RÉGLAGE pour tous les marchés, en part du range médian d'une
 *     journée sur les douze mois d'avant : SL 25 %, TP1 25 %, TP2 75 %, le stop
 *     du runner à l'entrée au TP1. Lots : 250 $ de risque par trade, au plus
 *     LOTS ; à un lot, une seule sortie au TP1.
 *
 * Et, une à la fois, à ajouter :
 *  3. TENDANCE=1 : un achat seulement si la clôture de la veille est au-dessus
 *     de sa moyenne des 20 jours, une vente seulement en dessous.
 *  4. ANORMAL=1 : pas de trade si la séance a déjà parcouru plus de 1,5 fois
 *     le range médian d'une journée avant l'entrée.
 *
 * ZONES=hasard remplace la structure par autant de lignes tirées au hasard
 * dans la plage des douze mois d'avant (moyenne de 5 tirages), avec les mêmes
 * règles pour tout le reste : le niveau de base que la structure doit battre.
 *
 * Les filtres 2, 3 et 4 s'appliquent aux trades rendus par le moteur ; un
 * trade écarté ne laisse pas sa place à un autre le même jour. L'effet est
 * faible et joue contre les règles, pas pour elles.
 *
 * CONFIRMATION (11.12.2026, l'idée du trader : attendre une confirmation
 * quand le prix arrive dans la zone), en part du range médian d'une journée :
 *   rebond : le prix touche, repart de 15 %, revient : l'ordre limite se
 *            remplit à ce deuxième contact ;
 *   tenue  : le prix reste à 10 % de la zone pendant 15 minutes, entrée au
 *            marché ;
 *   rejet  : après la touche, une minute clôture à 10 % de la zone du bon
 *            côté (dans l'heure, sans cassure de plus de 10 %), entrée au
 *            marché à cette clôture.
 * Le SL et les TP se comptent depuis l'entrée.
 *
 * Options : DEBUT (2025-12-10), FIN (2026-12-10), RISQUE (250), EXCLURE.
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
const RISQUE = Number(process.env.RISQUE ?? 250);
const DEBUT = Date.parse(`${process.env.DEBUT ?? "2025-12-10"}T00:00:00Z`);
const FIN = Date.parse(`${process.env.FIN ?? "2026-12-10"}T23:59:00Z`);
const HASARD = process.env.ZONES === "hasard";
const TENDANCE = process.env.TENDANCE === "1";
const ANORMAL = process.env.ANORMAL === "1";
const CONFIRMATION = process.env.CONFIRMATION ?? "";
/** TOUTES=1 : toutes les touches d'une zone, pas seulement la première (plus de trades, pour mesurer une confirmation). */
const TOUTES = process.env.TOUTES === "1";
/**
 * Le rapport gain/risque, en part du range médian d'une journée (11.12.2026) :
 * SL_PART, TP1_PART, TP2_PART. TP2_PART=0 : une seule sortie, au TP1.
 */
const SL_PART = Number(process.env.SL_PART ?? 0.25);
const TP1_PART = Number(process.env.TP1_PART ?? 0.25);
const TP2_PART = Number(process.env.TP2_PART ?? 0.75);
const GRAINS = new Set(["ZS", "ZC", "ZM", "ZL"]);
const EXCLURE = (process.env.EXCLURE ?? (GRAINS.has(SYMBOL) ? "2,3,4,5,6,7" : SYMBOL === "ZW" ? "8" : "")).split(",").filter(Boolean).map(Number);
const N = 5;

function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0, i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n: Math.max(0, i1 - i0 + 1), from: d.t[i0], to: d.t[i1] };
}

type Jour = { s: number; h: number; l: number; c: number };
/** Les séances (17h Chicago → 16h), de la minute `de` à la minute `a`. */
function journees(d: Dataset, de: number, a: number): Jour[] {
  const m = new Map<number, Jour>();
  for (let i = 0; i < d.n; i++) {
    const t = d.t[i];
    if (t < de || t >= a) continue;
    const s = sessionDay(t);
    const j = m.get(s);
    if (!j) m.set(s, { s, h: d.h[i], l: d.l[i], c: d.c[i] });
    else { if (d.h[i] > j.h) j.h = d.h[i]; if (d.l[i] < j.l) j.l = d.l[i]; j.c = d.c[i]; }
  }
  return [...m.values()].sort((x, y) => x.s - y.s);
}

/** Un générateur pseudo-aléatoire à graine : le hasard se rejoue à l'identique. */
function graine(n: number) {
  let x = n * 2654435761 % 4294967296 || 1;
  return () => ((x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

(async () => {
  const spec = CONTRACTS[SYMBOL];
  if (!spec || !SRC) throw new Error("SYMBOL=6E SRC=6E-ohlcv-1m-2022-01-01 LOTS=4 npx tsx scripts/essai-regles.ts");
  const tick = spec.tickSize;
  const d = bars(SYMBOL, SRC);
  if (d.t[0] > DEBUT - 360 * 864e5) throw new Error(`${SYMBOL} : pas douze mois de barres avant le début`);
  const dev = newsCurrencies(SYMBOL);
  const events = await getHighImpactBetween(new Date(DEBUT - 864e5), new Date(FIN + 864e5), dev);
  if (!events) throw new Error("calendrier illisible");
  const fraisLot = fraisParDefaut(SYMBOL) * 2;

  // Toutes les séances, pour la tendance (moyenne des 20 dernières clôtures).
  const toutes = journees(d, DEBUT - 400 * 864e5, FIN);
  const clotures = new Map(toutes.map((j, k) => [j.s, k]));

  const total = { net: 0, r: 0, n: 0, g: 0, zones: 0, mois: (FIN - DEBUT) / (30.44 * 864e5) };
  const trimestres: unknown[] = [];

  for (let q0 = DEBUT; q0 < FIN; ) {
    const q1d = new Date(q0); q1d.setUTCMonth(q1d.getUTCMonth() + 3);
    const q1 = Math.min(q1d.getTime(), FIN);
    const hist = journees(d, q0 - 365 * 864e5, q0);
    const ranges = hist.map((j) => (j.h - j.l) / tick).sort((a, b) => a - b);
    const jour = ranges[Math.floor(ranges.length / 2)];
    const lo = Math.min(...hist.map((j) => j.l)), hi = Math.max(...hist.map((j) => j.h));

    // 1 + 2. Les plus hauts et plus bas marqués, encore frais au début du trimestre.
    const pivots: { p: number; k: number }[] = [];
    for (let k = N; k < hist.length - N; k++) {
      const v = hist.slice(k - N, k + N + 1);
      if (v.every((x, i) => i === N || x.h < hist[k].h)) pivots.push({ p: hist[k].h, k });
      if (v.every((x, i) => i === N || x.l > hist[k].l)) pivots.push({ p: hist[k].l, k });
    }
    const frais = pivots.filter(({ p, k }) => hist.slice(k + N + 1).every((x) => x.l > p || x.h < p));
    const proche = 0.25 * jour * tick;
    const structure: number[] = [];
    for (const z of frais.sort((a, b) => b.k - a.k)) if (structure.every((p) => Math.abs(p - z.p) >= proche)) structure.push(Math.round(z.p / tick) * tick);

    // 5. Le réglage unique.
    const sl = Math.max(1, Math.round(SL_PART * jour)), tp1 = Math.max(1, Math.round(TP1_PART * jour)), tp2 = Math.round(TP2_PART * jour);
    const lots = Math.min(LOTS_MAX, Math.floor(RISQUE / (sl * spec.tickValue))) || (sl * spec.tickValue <= 500 ? 1 : 0);
    if (!lots) throw new Error(`${SYMBOL} : un lot dépasse 500 $ de risque`);
    const risque = lots * sl * spec.tickValue;
    const g: Grid = lots === 1 || !tp2
      ? { offsets: [1], sls: [sl], tp1s: [tp1], tp2s: [], acts: [], dists: [], kinds: ["fixed"], singleExit: true, newsModes: ["all"] }
      : { offsets: [1], sls: [sl], tp1s: [tp1], tp2s: [tp2], acts: [], dists: [], kinds: ["tp1trail"], trailFromTp1: 1000 / tp1, newsModes: ["all"] };
    const dixieme = Math.max(1, Math.round(0.1 * jour));
    if (CONFIRMATION === "tenue") g.confirms = [{ min: 15, band: dixieme }];
    if (CONFIRMATION === "rejet") g.confirms = [{ min: 60, band: dixieme, rejet: dixieme }];
    const settings: Settings = {
      lots, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
      rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: EXCLURE, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
      flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
      rebond: CONFIRMATION === "rebond" ? Math.max(1, Math.round(0.15 * jour)) : 0,
    };
    const dq = tranche(d, q0, q1 - 1);

    const jouer = async (niveaux: number[]) => {
      if (!niveaux.length) return { net: 0, n: 0, g: 0 };
      const r = await analyse(SYMBOL, dq, niveaux, tick, spec.tickValue, g, settings, () => {}, { events, currencies: dev });
      const tr = [...(r.top[0]?.trades ?? [])].sort((x, y) => x[0] - y[0]);
      const vues = new Set<number>();
      let net = 0, n = 0, gg = 0;
      for (const x of tr) {
        const [minute, ticks, , , , , zone, dir] = x as number[];
        // 2. Une seule fois par zone.
        if (!TOUTES && vues.has(zone)) continue;
        vues.add(zone);
        const t = minute * 60000, s = sessionDay(t);
        // 3. Dans le sens de la tendance de fond.
        if (TENDANCE) {
          const k = clotures.get(s);
          if (k === undefined || k < 21) continue;
          const veille = toutes[k - 1].c;
          const moy = toutes.slice(k - 20, k).reduce((a, j) => a + j.c, 0) / 20;
          if ((dir === 1 && veille <= moy) || (dir === -1 && veille >= moy)) continue;
        }
        // 4. Pas les séances déjà emballées.
        if (ANORMAL) {
          let h = -Infinity, l = Infinity;
          for (let i = 0; i < dq.n && dq.t[i] <= t; i++) if (sessionDay(dq.t[i]) === s) { if (dq.h[i] > h) h = dq.h[i]; if (dq.l[i] < l) l = dq.l[i]; }
          if ((h - l) / tick > 1.5 * jour) continue;
        }
        net += ticks * spec.tickValue * lots - fraisLot * lots;
        n++;
        if (ticks > 0) gg++;
      }
      return { net, n, g: gg };
    };

    let res: { net: number; n: number; g: number };
    if (HASARD) {
      const k = Math.max(1, structure.length);
      const somme = { net: 0, n: 0, g: 0 };
      for (let s = 1; s <= 5; s++) {
        const rnd = graine(s + q0 / 864e5);
        const niveaux = Array.from({ length: k }, () => Math.round((lo + rnd() * (hi - lo)) / tick) * tick);
        const x = await jouer(niveaux);
        somme.net += x.net / 5; somme.n += x.n / 5; somme.g += x.g / 5;
      }
      res = somme;
    } else res = await jouer(structure);

    total.net += res.net; total.r += res.net / risque; total.n += res.n; total.g += res.g; total.zones += structure.length;
    trimestres.push({ debut: new Date(q0).toISOString().slice(0, 10), jour, sl, tp1, tp2, lots, zones: structure.length, ...res });
    q0 = q1;
  }

  const sortie = {
    symbol: SYMBOL, zones: HASARD ? "hasard" : "structure", tendance: TENDANCE, anormal: ANORMAL, confirmation: CONFIRMATION,
    mois: total.net / total.mois, rMois: total.r / total.mois, n: Math.round(total.n), win: total.n ? total.g / total.n : 0, trimestres,
  };
  console.log(`${SYMBOL} · ${sortie.zones}${TENDANCE ? " + tendance" : ""}${ANORMAL ? " + anormal" : ""}${CONFIRMATION ? ` + ${CONFIRMATION}` : ""} · ${sortie.mois.toFixed(0)} $/mois · ${sortie.rMois.toFixed(2)} R/mois · ${sortie.n} trades · ${(100 * sortie.win).toFixed(0)} %`);
  console.log(`JSON ${JSON.stringify(sortie)}`);
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
