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
 * VALIDES=1 et MIN_GAGNANTS (70), CHOISIR=1 (avec MAX_ZONES 7 et PROCHE, SL + TP2 ticks par défaut), DEPUIS (AAAA-MM-JJ), EXCLURE (heures exclues, Chicago), SLS, TP1S et TP2S (listes séparées par des virgules ; 0 dans TP2S = pas de TP2),
 * REF (un réglage à afficher à part, écrit comme dans le tableau).
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, trailingDrawdown, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { PAIRS, fraisParDefaut } from "./pairs-table";

const FRAIS: Record<string, number> = { "6A": 3.22, "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, "6S": 3.22, MES: 1.24, ZN: 1.52, ZS: 4.12, ZW: 4.12, ZC: 4.12 };

const SYMBOL = (process.env.SYMBOL ?? "6E").toUpperCase();
const SRC = process.env.SRC ?? "";
const COUPE = process.env.COUPE ?? "";
/** Le début de la mesure (AAAA-MM-JJ). La règle du trader : ses zones se jugent sur les 12 derniers mois. */
const DEPUIS = process.env.DEPUIS ?? "";
/** Les trades qu'il faut à une zone pour compter : 5 sur douze mois, moins sur une période plus courte (MIN_TRADES). */
const MIN_TRADES_ZONE = Number(process.env.MIN_TRADES ?? 5);
/** VALIDES=1 : juger chaque réglage sur les zones qu'il rend valides (méthode du trader, 11.12.2026). */
const CHOISIR = process.env.CHOISIR === "1";
const VALIDES = process.env.VALIDES === "1" || CHOISIR;
/** CHOISIR=1 : au plus MAX_ZONES zones, deux zones à moins de PROCHE ticks (SL + TP2 par défaut) comptant pour une. */
const MAX_ZONES = Number(process.env.MAX_ZONES ?? 7);
const PROCHE = Number(process.env.PROCHE ?? 0);
const MIN_GAGNANTS = Number(process.env.MIN_GAGNANTS ?? 70);
const LEVELS = (process.env.LEVELS ?? "").split(",").filter(Boolean).map(Number);
/**
 * Les lots au PLUS (LOTS) : 2 par défaut, ceux du tableau des marchés du
 * trader sinon (11.12.2026). Chaque réglage en prend autant que 500 $ de risque
 * le permettent : MES, 5 au plus, n'en prend que 4 avec un SL de 100 ticks.
 */
const LOTS_MAX = Number(process.env.LOTS ?? 2);
/** Les listes de la grille, réglables : ZW joue un TP1 de 5 que la grille des devises ne contient pas. */
const liste = (v: string | undefined, def: number[]) => (v ? v.split(",").map(Number) : def);
const SLS = liste(process.env.SLS, [15, 20, 25, 30, 40, 50]);
const TP1S = liste(process.env.TP1S, [10, 15, 20, 25, 30, 40]);
const TP2S = liste(process.env.TP2S, [0, 40, 55, 80, 120]);
/** Heures exclues, en heure de Chicago : remplace celles de la table des paires. EXCLURE=8,9,10,11,12,13 = sans la séance américaine. */
const EXCLURE = process.env.EXCLURE !== undefined ? liste(process.env.EXCLURE, []) : null;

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
  const fraisLot = (FRAIS[SYMBOL] ?? fraisParDefaut(SYMBOL)) * 2;
  /*
    Les lots d'un réglage : au plus LOTS, et autant que le risque par trade le
    permet. RISQUE (500 par défaut, la règle du compte) ; à 250, deux stops font
    les 500 $ du jour. Un lot reste permis tant que son stop tient sous 500.
  */
  const RISQUE = Number(process.env.RISQUE ?? 500);
  const lotsPour = (sl: number) => Math.min(LOTS_MAX, Math.floor(RISQUE / (sl * spec.tickValue))) || (sl * spec.tickValue <= 500 ? 1 : 0);
  const brut = bars(SYMBOL, source);
  // JUSQUA (AAAA-MM-JJ) arrête la période, comme dans les deux autres outils.
  const tout = DEPUIS || process.env.JUSQUA ? tranche(brut, DEPUIS ? Date.parse(`${DEPUIS}T00:00:00Z`) : brut.from, process.env.JUSQUA ? Date.parse(`${process.env.JUSQUA}T23:59:00Z`) : brut.to) : brut;
  const dev = newsCurrencies(SYMBOL);
  const events = await getHighImpactBetween(new Date(tout.from - 864e5), new Date(tout.to + 864e5), dev);
  if (!events) throw new Error("calendrier illisible");
  const settings: Settings = {
    lots: LOTS_MAX, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
    rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: EXCLURE ?? pair?.excludeHours ?? [], blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
    flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
  };
  const coupe = COUPE ? Date.parse(`${COUPE}T00:00:00Z`) : tout.from + (tout.to - tout.from) / 2;
  const moities = [tranche(tout, tout.from, coupe - 1), tranche(tout, coupe, tout.to)];
  const mois = (d: Dataset) => (d.to - d.from) / (30.44 * 864e5);

  const mesurer = async (d: Dataset, sl: number, tp1: number, tp2: number, trail: number, lv: number[] = levels) => {
    if (!lv.length) return { n: 0, win: 0, m: 0, dd: 0 };
    const lots = lotsPour(sl);
    const frais = fraisLot * lots;
    /* Un seul lot (tableau des marchés : SI, ZN, ZT, ZF, TN) : il ne se coupe pas en deux, une seule sortie au TP1. */
    const g: Grid = lots === 1
      ? { offsets: [pair?.offset ?? 1], sls: [sl], tp1s: [tp1], tp2s: [], acts: [], dists: [], kinds: ["fixed"], singleExit: true, newsModes: ["all"] }
      : { offsets: [pair?.offset ?? 1], sls: [sl], tp1s: [tp1], tp2s: tp2 ? [tp2] : [], acts: [], dists: [], kinds: ["tp1trail"], trailFromTp1: trail / tp1, newsModes: ["all"] };
    const r = await analyse(SYMBOL, d, lv, spec.tickSize, spec.tickValue, g, { ...settings, lots }, () => {}, { events, currencies: dev });
    const tr = [...(r.top[0]?.trades ?? [])].sort((x, y) => x[0] - y[0]);
    const net = tr.reduce((s, x) => s + x[1] * spec.tickValue * lots - frais, 0);
    const dd = trailingDrawdown(tr.map((x) => ({ start: x[0], end: x[2], final: x[1] * spec.tickValue * lots - frais, mfe: x[3] * spec.tickValue * lots, mae: x[4] * spec.tickValue * lots, give: x[5] * spec.tickValue * lots })), 2000, "eod").dd;
    return { n: tr.length, win: tr.length ? tr.filter((x) => x[1] > 0).length / tr.length : 0, m: net / mois(d), dd };
  };

  const res: { k: string; a: number; b: number; all: number; n: number; win: number; dd: number; zones: number[]; sl: number; tp1: number; tp2: number; trail: number; lots: number; wa: number; wb: number; na: number; nb: number }[] = [];
  for (const sl of SLS) {
    const lots = lotsPour(sl);
    if (lots < 1) continue;
    for (const tp1 of TP1S)
      for (const tp2 of TP2S)
        for (const runner of ["0.5", "1", "BE"]) {
          if (lots === 1 && (tp2 !== TP2S[0] || runner !== "1")) continue;
          if (lots > 1 && tp2 && tp2 <= tp1) continue;
          // « BE posé » : un trail plus large que tout mouvement, le stop reste à l'entrée.
          if (runner === "BE" && !tp2) continue;
          const trail = runner === "BE" ? 1000 : Math.max(1, Math.round(tp1 * Number(runner)));
          /*
            VALIDES=1 : le réglage est jugé sur les zones qu'il rend VALIDES, pas
            sur toutes les candidates. Chaque ligne seule, sur la période : au
            moins 5 trades, MIN_GAGNANTS % de gagnants, un gain. Classer sur les
            dollars de toutes les candidates choisissait pour 6A un TP1 30 à
            61 % de gagnants, qui ne laissait qu'une zone valide sur neuf.
            La bande de ±10 ticks n'est pas vérifiée ici : c'est le test de ligne
            qui le fait ensuite.
          */
          let zones = levels;
          if (VALIDES) {
            const valides: { l: number; m: number }[] = [];
            for (const l of levels) {
              const x = await mesurer(tout, sl, tp1, tp2, trail, [l]);
              if (x.n >= MIN_TRADES_ZONE && 100 * x.win >= MIN_GAGNANTS && x.m > 0) valides.push({ l, m: x.m });
            }
            zones = valides.map((v) => v.l);
            /*
              CHOISIR=1 : le tri du trader (11.12.2026), après les 70 %.
              1. Deux zones à moins de SL + TP2 ticks l'une de l'autre sont la
                 même zone : un trade pris sur l'une va jusqu'à l'autre avant
                 son stop ou son TP2. On garde celle qui rapporte le plus.
              2. Au plus MAX_ZONES zones (7, sa règle de tracé : 3 à 7 grandes
                 zones par paire), les plus rentables.
              Sur MES (SL 100, TP2 160 : 65 points), quatorze zones valides
              donnent les six qu'il a gardées à la main, à ceci près que 7316
              passe devant 7327 (la même zone, 11 points), puis 7428.25 en
              septième.
            */
            if (CHOISIR) {
              const proche = (PROCHE || sl + (tp2 || tp1)) * spec.tickSize;
              const pris: number[] = [];
              for (const v of [...valides].sort((x, y) => y.m - x.m)) {
                if (pris.length >= MAX_ZONES) break;
                if (pris.every((p) => Math.abs(p - v.l) >= proche - spec.tickSize / 2)) pris.push(v.l);
              }
              zones = pris.sort((x, y) => x - y);
            }
          }
          const a = await mesurer(moities[0], sl, tp1, tp2, trail, zones);
          const b = await mesurer(moities[1], sl, tp1, tp2, trail, zones);
          const t = await mesurer(tout, sl, tp1, tp2, trail, zones);
          const k = lots === 1 ? `SL ${sl} / TP ${tp1} (1 lot, sortie unique)` : `SL ${sl} / TP1 ${tp1} / TP2 ${tp2 || "—"} / runner ${runner === "BE" ? "BE posé" : `trail ${runner}×TP1`}${LOTS_MAX !== 2 ? ` · ${lots} lots` : ""}`;
          res.push({ k, a: a.m, b: b.m, all: t.m, n: t.n, win: t.win, dd: t.dd, zones, sl, tp1, tp2, trail, lots, wa: a.win, wb: b.win, na: a.n, nb: b.n });
        }
  }
  res.sort((x, y) => Math.min(y.a, y.b) - Math.min(x.a, x.b));
  const jj = (t: number) => new Date(t).toISOString().slice(0, 10);
  console.log(`\n${SYMBOL} · lignes : ${levels.join(" · ")}\n1re moitié ${jj(moities[0].from)} → ${jj(moities[0].to)} · 2e moitié ${jj(moities[1].from)} → ${jj(moities[1].to)}\n`);
  console.log("réglage                                              │ 1re moitié │ 2e moitié │ tout $/mois │ trades │ gagn. │  DD");
  const ligne = (x: (typeof res)[number]) =>
    console.log(`${x.k.padEnd(52)} │ ${x.a.toFixed(0).padStart(10)} │ ${x.b.toFixed(0).padStart(9)} │ ${x.all.toFixed(0).padStart(11)} │ ${String(x.n).padStart(6)} │ ${(100 * x.win).toFixed(0).padStart(4)} % │ ${x.dd.toFixed(0).padStart(4)}${VALIDES ? ` │ ${x.zones.length} ${CHOISIR ? "choisies" : "valides"} : ${x.zones.join(" · ")}` : ""}`);
  res.slice(0, Number(process.env.TOP ?? 25)).forEach(ligne);
  // Pour `methode-marche.ts` : les réglages classés, en une ligne lisible par programme.
  console.log(`JSON ${JSON.stringify(res)}`);
  const ref = process.env.REF && res.find((x) => x.k === process.env.REF);
  if (ref) { console.log("\nréférence :"); ligne(ref); }
  console.log(`\npositifs sur les deux moitiés : ${res.filter((x) => x.a > 0 && x.b > 0).length}/${res.length}`);
})();
