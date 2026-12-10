/**
 * Une ligne candidate vaut-elle quelque chose, et à quel tick exactement ?
 *
 *   NIVEAU=1.096 npx tsx scripts/essai-ligne.ts
 *   NIVEAU=1.096 SYMBOL=6E BANDE=10 npx tsx scripts/essai-ligne.ts
 *   NIVEAU=1.096 COUPE=2025-01-01 npx tsx scripts/essai-ligne.ts
 *
 * Trois choses, et la troisième est la seule qui décide :
 *
 *   1. LA LIGNE AU PRIX DONNÉ : trades, gagnants, dollars, drawdown.
 *   2. LE BALAYAGE, la ligne déplacée tick par tick dans une bande autour du
 *      prix donné. Mesuré le 20.11.2026 sur les zones du trader, **environ
 *      deux tiers du résultat affiché vient du tick exact**, qui n'est pas
 *      défini par sa méthode — il trace une bande d'une vingtaine de ticks.
 *      Une ligne qui ne gagne qu'à son tick ne vaut donc rien : c'est du
 *      hasard qu'on ne saura pas reproduire à la main.
 *   3. LA COUPE EN DEUX. Une ligne se trace EN REGARDANT le passé, donc la
 *      mesurer sur ce même passé ne dit que « tu as bien repéré les
 *      retournements que tu regardais ». La période est coupée en deux : la
 *      première moitié est celle qu'il a pu regarder, la seconde est le seul
 *      chiffre auquel croire.
 *
 * « SKIP » n'est pas une opinion : la ligne est écartée si elle perd sur la
 * seconde moitié, ou si elle ne tient pas sur la bande — les deux cas où le
 * chiffre du prix donné est un accident.
 *
 * Mesure la ligne SEULE, et pas ajoutée aux autres : ce qu'on veut savoir est
 * ce qu'elle apporte, pas ce que le carnet devient. L'effet sur le carnet se
 * mesure après, quand la ligne a été retenue.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, trailingDrawdown, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { LOTS_BASE, LOTS_PAR_PAIRE } from "@/lib/planSize";
import { PAIRS } from "./pairs-table";

const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

const SYMBOL = (process.env.SYMBOL ?? "6E").toUpperCase();
const NIVEAU = Number(process.env.NIVEAU ?? 0);
/** La demi-largeur du balayage, en ticks. 10 de chaque côté = la bande tracée. */
const BANDE = Number(process.env.BANDE ?? 10);
/** La source des barres. Par défaut celle de la table des paires. */
const SRC = process.env.SRC ?? "";
/** Où couper entre « ce qu'il a pu regarder » et « le vrai chiffre ». */
const COUPE = process.env.COUPE ?? "";

if (!(NIVEAU > 0)) {
  console.error(`Il faut un niveau.\n\n  NIVEAU=1.096 npx tsx scripts/essai-ligne.ts\n\nOptions : SYMBOL (6E), BANDE (10 ticks), SRC (source des barres), COUPE (AAAA-MM-JJ).`);
  process.exit(1);
}

/** Une tranche de barres, pour mesurer une moitié de période. */
function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0;
  let i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  const n = Math.max(0, i1 - i0 + 1);
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n, from: d.t[i0], to: d.t[i1] };
}

(async () => {
  const pair = PAIRS[SYMBOL];
  const spec = CONTRACTS[SYMBOL];
  if (!pair || !spec) throw new Error(`paire inconnue : ${SYMBOL}`);
  const lots = LOTS_PAR_PAIRE[SYMBOL] ?? LOTS_BASE;
  const frais = FRAIS[SYMBOL] * 2 * lots;
  const tout = bars(SYMBOL, SRC || pair.source);
  const dev = newsCurrencies(SYMBOL);
  const events = await getHighImpactBetween(new Date(tout.from - 864e5), new Date(tout.to + 864e5), dev);
  if (!events) throw new Error("calendrier illisible");

  const settings: Settings = {
    lots, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
    rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
    flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
  };
  const grille = (niveau: number): Grid => ({
    offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1],
    tp2s: pair.pick.tp2 ? [pair.pick.tp2] : [], acts: [], dists: [],
    kinds: ["tp1trail"], trailFromTp1: 1, newsModes: ["all"],
    ...(niveau ? {} : {}),
  });

  /** Ce qu'une position de la ligne donne sur un jeu de barres. */
  const mesurer = async (d: Dataset, niveau: number) => {
    const r = await analyse(SYMBOL, d, [niveau], spec.tickSize, spec.tickValue, grille(niveau), settings, () => {}, { events, currencies: dev });
    const tr = r.top[0]?.trades ?? [];
    const net = tr.reduce((s, x) => s + (x[1] * spec.tickValue * lots - frais), 0);
    const ans = (d.to - d.from) / (365 * 864e5);
    const dd = trailingDrawdown(
      tr.map((x) => ({ start: x[0], end: x[2], final: x[1] * spec.tickValue * lots - frais, mfe: x[3] * spec.tickValue * lots, mae: x[4] * spec.tickValue * lots, give: x[5] * spec.tickValue * lots })),
      2000,
      "eod"
    ).dd;
    return { n: tr.length, gagnants: tr.filter((x) => x[1] > 0).length, net, mois: net / (12 * ans), dd };
  };

  const coupeMs = COUPE ? Date.parse(`${COUPE}T00:00:00Z`) : tout.from + (tout.to - tout.from) / 2;
  const h1 = tranche(tout, tout.from, coupeMs - 1);
  const h2 = tranche(tout, coupeMs, tout.to);
  const jj = (t: number) => new Date(t).toISOString().slice(0, 10);

  console.log(`\n=== ${SYMBOL} · ligne ${NIVEAU} · réglage du plan (SL ${pair.pick.sl} / TP1 ${pair.pick.tp1}${pair.pick.tp2 ? ` / TP2 ${pair.pick.tp2}` : ""}) · ${lots} lots ===`);
  console.log(`barres : ${jj(tout.from)} → ${jj(tout.to)}`);
  console.log(`coupe  : regardée ${jj(h1.from)} → ${jj(h1.to)} · JUGÉE ${jj(h2.from)} → ${jj(h2.to)}\n`);

  const total = await mesurer(tout, NIVEAU);
  const a = await mesurer(h1, NIVEAU);
  const b = await mesurer(h2, NIVEAU);
  console.log("période          │ trades │ gagnants │    total │  $/mois │ drawdown");
  console.log("─────────────────┼────────┼──────────┼──────────┼─────────┼─────────");
  const ligne = (nom: string, x: Awaited<ReturnType<typeof mesurer>>) =>
    console.log(
      `${nom.padEnd(16)} │ ${String(x.n).padStart(6)} │ ${(x.n ? `${Math.round((100 * x.gagnants) / x.n)}` : "—").padStart(7)} % │ ${x.net.toFixed(0).padStart(7)} $ │ ${x.mois.toFixed(0).padStart(6)} │ ${x.dd.toFixed(0).padStart(6)} $`
    );
  ligne("tout", total);
  ligne("regardée", a);
  ligne("JUGÉE", b);

  console.log(`\nBalayage : la ligne déplacée de −${BANDE} à +${BANDE} ticks (1 tick = ${spec.tickSize})\n`);
  console.log("  écart │     prix │ trades │  $/mois │ dont JUGÉE │ gagnants");
  console.log("  ──────┼──────────┼────────┼─────────┼────────────┼─────────");
  const bande: { ecart: number; prix: number; mois: number; moisJuge: number; n: number; part: number }[] = [];
  for (let k = -BANDE; k <= BANDE; k++) {
    const prix = Number((NIVEAU + k * spec.tickSize).toFixed(8));
    const x = await mesurer(tout, prix);
    const y = await mesurer(h2, prix);
    bande.push({ ecart: k, prix, mois: x.mois, moisJuge: y.mois, n: x.n, part: x.n ? (100 * x.gagnants) / x.n : 0 });
    console.log(
      `  ${(k >= 0 ? `+${k}` : `${k}`).padStart(5)} │ ${prix.toFixed(5).padStart(8)} │ ${String(x.n).padStart(6)} │ ${x.mois.toFixed(0).padStart(6)} │ ${y.mois.toFixed(0).padStart(10)} │ ${(x.n ? `${Math.round((100 * x.gagnants) / x.n)}` : "—").padStart(6)} %${k === 0 ? "   ← ton prix" : ""}`
    );
  }

  /*
    L'optimum ROBUSTE : le centre des cinq ticks voisins qui gagnent le plus en
    MOYENNE, et pas le meilleur tick. Le meilleur tick d'une bande de 21 est à
    peu près ce que le hasard donne, et il ne se repose pas à la main.
  */
  let meilleur = { centre: NIVEAU, ecart: 0, moyenne: -Infinity };
  for (let i = 2; i < bande.length - 2; i++) {
    const m = (bande[i - 2].mois + bande[i - 1].mois + bande[i].mois + bande[i + 1].mois + bande[i + 2].mois) / 5;
    if (m > meilleur.moyenne) meilleur = { centre: bande[i].prix, ecart: bande[i].ecart, moyenne: m };
  }
  const moyenneBande = bande.reduce((s, x) => s + x.mois, 0) / bande.length;
  const positifs = bande.filter((x) => x.mois > 0).length;
  const positifsJuges = bande.filter((x) => x.moisJuge > 0).length;

  console.log(`\nLa bande entière : ${moyenneBande.toFixed(0)} $/mois en moyenne · ${positifs}/${bande.length} positions gagnantes · ${positifsJuges}/${bande.length} gagnantes sur la moitié JUGÉE`);
  console.log(`Optimum robuste : ${meilleur.centre.toFixed(5)} (${meilleur.ecart >= 0 ? "+" : ""}${meilleur.ecart} ticks), ${meilleur.moyenne.toFixed(0)} $/mois en moyenne sur ses 5 ticks`);

  /*
    Le verdict. Trois conditions, et il faut les trois : du volume, un gain sur
    la moitié jugée, et une bande qui tient. Chacune écarte un accident
    différent — trop peu de trades, une ligne ajustée au passé regardé, un tick
    chanceux.
  */
  const raisons: string[] = [];
  if (b.n < 8) raisons.push(`seulement ${b.n} trades sur la moitié jugée : rien à conclure`);
  if (b.mois <= 0) raisons.push(`perd sur la moitié jugée (${b.mois.toFixed(0)} $/mois)`);
  if (positifsJuges < bande.length * 0.6) raisons.push(`ne tient pas sur la bande : ${positifsJuges}/${bande.length} positions gagnantes sur la moitié jugée`);
  if (moyenneBande <= 0) raisons.push(`la bande entière perd (${moyenneBande.toFixed(0)} $/mois) : le prix exact fait tout`);

  console.log(
    raisons.length
      ? `\n✗ SKIP — ${raisons.join(" ; ")}.`
      : `\n✓ À GARDER — ${b.mois.toFixed(0)} $/mois sur la moitié jugée, ${positifsJuges}/${bande.length} positions de la bande gagnantes. Prix conseillé : ${meilleur.centre.toFixed(5)}.`
  );
})();
