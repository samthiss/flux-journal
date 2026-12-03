/**
 * Les 30 ticks de réarmement sont-ils le bon chiffre ?
 *
 *   npx tsx scripts/essai-rearm.ts
 *   npx tsx scripts/essai-rearm.ts 6E ZS
 *
 * `REARME_TICKS = 30` est dans le plan depuis le début et n'a jamais été
 * mesuré. C'est pourtant le réglage qui décide de TOUT le reste : il dit quand
 * une zone devient jouable, donc combien de trades existent, et de quel côté.
 *
 * Plus il est grand, plus l'éloignement exigé est net — moins de trades, mais
 * chacun après un vrai aller-retour. Plus il est petit, plus la moindre
 * respiration rouvre la zone.
 *
 * Rien d'autre ne bouge : niveaux, stops, TP, horaires, news, 2 lots, un trade
 * par jour, les mêmes frais que le carnet.
 *
 * Comment lire : le chiffre du CARNET sur les DEUX MOITIÉS de l'année. Les
 * colonnes par paire sont là pour comprendre, pas pour choisir — un réarmement
 * par paire, ce sont 8 × 7 = 56 essais, et le meilleur de 56 est ce que le
 * hasard donne.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, type Grid, type Settings } from "@/lib/databento/engine";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { priseApresTraversee, type Barres } from "@/lib/databento/traversee";
import { sessionDay } from "@/lib/databento/engine";
import { PAIRS } from "./pairs-table";

/** Les réarmements essayés, en ticks. 30 est celui du plan. */
const REARMS = [10, 15, 20, 25, 30, 40, 50, 60];

/** Les commissions aller-retour, par contrat, comme le carnet les compte. */
const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

type Resultat = {
  symbol: string; n: number; net: number; dd: number; h1: number; h2: number;
  /** La part des trades pris sur une ligne déjà traversée dans la séance. */
  tn: number; tnet: number; th1: number; th2: number; tgag: number;
};

(async () => {
  const symboles = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());
  /** réarmement → paire → résultat. */
  const tout = new Map<number, Map<string, Resultat>>();

  for (const symbol of symboles) {
    const pair = PAIRS[symbol];
    const spec = CONTRACTS[symbol];
    const d = bars(symbol, pair.source);
    const devises = newsCurrencies(symbol);
    const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), devises);
    if (!events) throw new Error("calendrier illisible");
    const milieu = (d.from + d.to) / 2;
    const frais = FRAIS[symbol] * 2;
    // Les bornes de chaque séance, pour le test de traversée.
    const bb = d as unknown as Barres;
    const bornes = new Map<number, { de: number; a: number }>();
    for (let i = 0; i < bb.t.length; i++) {
      const j = sessionDay(bb.t[i]);
      const e = bornes.get(j);
      if (e) e.a = i;
      else bornes.set(j, { de: i, a: i });
    }

    const reglages = (rearm: number): Settings => ({
      lots: 2, rearm, maxHours: 4, minTrades: 1, newsWindow: 30,
      rules: {
        ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours,
        blackout: { before: 10, after: 10, all: true }, minApproach: 15,
      },
      flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500,
      fill: { through: 1 },
    });
    const grid: Grid = {
      offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1], tp2s: [], acts: [], dists: [],
      kinds: ["tp1trail"], trailFromTp1: 1, newsModes: ["all"],
    };

    for (const rearm of REARMS) {
      const r = await analyse(symbol, d, pair.levels, spec.tickSize, spec.tickValue, grid, reglages(rearm), () => {}, { events, currencies: devises });
      const t = r.top[0];
      const trades = t.trades ?? [];
      const dollars = (l: number[][]) => l.reduce((a, x) => a + (x[1] * spec.tickValue * 2 - frais), 0);
      /*
        Les trades pris sur une ligne déjà traversée, à CE réarmement. La
        question du trader : un réarmement plus net vaut-il mieux pour ces
        rejeux-là, puisqu'une ligne cassée demande peut-être un retour plus
        franc ?
      */
      const apres = trades.filter((x) => {
        const b2 = bornes.get(sessionDay(x[0] * 60000));
        return b2 ? priseApresTraversee(bb, b2.de, b2.a, x[0] * 60000, x[6], x[7], pair.pick.sl, spec.tickSize) : false;
      });
      if (!tout.has(rearm)) tout.set(rearm, new Map());
      tout.get(rearm)!.set(symbol, {
        symbol,
        n: trades.length,
        net: dollars(trades),
        dd: t.propDD ?? 0,
        h1: dollars(trades.filter((x) => x[0] * 60000 < milieu)),
        h2: dollars(trades.filter((x) => x[0] * 60000 >= milieu)),
        tn: apres.length,
        tnet: dollars(apres),
        th1: dollars(apres.filter((x) => x[0] * 60000 < milieu)),
        th2: dollars(apres.filter((x) => x[0] * 60000 >= milieu)),
        tgag: apres.filter((x) => x[1] > 0).length,
      });
    }
    process.stdout.write(`${symbol} `);
  }
  console.log("\n");

  console.log("réarm │ trades │  carnet $/mois │ 1ʳᵉ moitié │ 2ᵈᵉ moitié │ pire DD d'une paire");
  console.log("──────┼────────┼────────────────┼────────────┼────────────┼────────────────────");
  for (const rearm of REARMS) {
    const m = tout.get(rearm);
    if (!m) continue;
    let n = 0, net = 0, h1 = 0, h2 = 0, ddMax = 0;
    for (const r of m.values()) {
      n += r.n;
      net += r.net;
      h1 += r.h1;
      h2 += r.h2;
      ddMax = Math.max(ddMax, r.dd);
    }
    console.log(
      `${String(rearm).padStart(5)} │ ${String(n).padStart(6)} │ ${(net / 12).toFixed(0).padStart(9)} $/mois │ ` +
        `${(h1 / 6).toFixed(0).padStart(7)} $/m │ ${(h2 / 6).toFixed(0).padStart(7)} $/m │ ${ddMax.toFixed(0).padStart(8)} $` +
        (rearm === 30 ? "   ← le plan" : "")
    );
  }

  console.log("\nEt les seuls trades pris APRÈS une traversée de la ligne :");
  console.log("réarm │ trades │        $/mois │ 1ʳᵉ moitié │ 2ᵈᵉ moitié │ gagnants │ $/trade");
  console.log("──────┼────────┼───────────────┼────────────┼────────────┼──────────┼────────");
  for (const rearm of REARMS) {
    const m = tout.get(rearm);
    if (!m) continue;
    let n = 0, net = 0, h1 = 0, h2 = 0, g = 0;
    for (const r of m.values()) {
      n += r.tn;
      net += r.tnet;
      h1 += r.th1;
      h2 += r.th2;
      g += r.tgag;
    }
    console.log(
      `${String(rearm).padStart(5)} │ ${String(n).padStart(6)} │ ${(net / 12).toFixed(0).padStart(8)} $/mois │ ` +
        `${(h1 / 6).toFixed(0).padStart(7)} $/m │ ${(h2 / 6).toFixed(0).padStart(7)} $/m │ ` +
        `${((100 * g) / Math.max(n, 1)).toFixed(0).padStart(6)} % │ ${(net / Math.max(n, 1)).toFixed(0).padStart(6)} $` +
        (rearm === 30 ? "   ← le plan" : "")
    );
  }

  console.log("\nPar paire, en $/mois nets — pour comprendre, pas pour choisir :");
  const entete = ["paire", ...REARMS.map((r) => String(r).padStart(6))].join(" │ ");
  console.log(`  ${entete}`);
  for (const symbol of symboles) {
    const l = REARMS.map((r) => {
      const x = tout.get(r)?.get(symbol);
      return x ? (x.net / 12).toFixed(0).padStart(6) : "     —";
    });
    console.log(`  ${symbol.padEnd(5)} │ ${l.join(" │ ")}`);
  }

  console.log(`
Un réarmement par paire, ce sont 8 × ${symboles.length} essais : le meilleur de
cette grille est à peu près ce que le hasard donne, et le choisir reviendrait à
régler 7 nombres sur un an de données. Le seul chiffre qui décide est celui du
carnet, et il doit tenir sur les deux moitiés.`);
})();
