/**
 * La VWAP de séance comme filtre de sélection sur la stratégie des zones.
 *
 *   npx tsx scripts/essai-vwap.ts            # les 7 paires
 *   npx tsx scripts/essai-vwap.ts 6E 6B
 *
 * La question : « un prix qui traîne sur un niveau depuis des heures ne
 * rebondit plus » est dans le plan depuis le début, appliquée à l'œil et
 * jamais mesurée. La VWAP de la séance en donne une mesure — posée sur le
 * niveau, ou de l'autre côté, elle dit que le niveau est le centre de gravité
 * de la journée : le prix n'y est pas tombé, il y vit.
 *
 * Deux conditions, ajoutées une à une au plan :
 *
 *   `rules.vwapFar`  écarter le trade si la VWAP n'est pas au moins à k × stop
 *                    du niveau dans le sens du trade. Mesuré le 03.12.2026 :
 *                    perdant à tous les k.
 *   `rules.vwapSens` le CÔTÉ seul, sans distance, dans les deux sens. Le sens
 *                    « on achète au-dessus de la valeur » est celui qui, dans
 *                    l'étude ORB du 28.11, ajoutait 200 à 400 $/mois sur les
 *                    huit réglages — le seul filtre de toute la série à avoir
 *                    produit un effet constant. Il n'avait jamais été essayé
 *                    sur les niveaux tracés à la main, et c'est la seule
 *                    raison de ce second passage.
 * Rien d'autre ne bouge — niveaux, stops, TP, horaires, news, 2 lots, un
 * trade par jour. Et parce que le filtre passe par `allowed()`, un trade
 * écarté ne consomme pas la journée : un autre niveau de la paire peut la
 * prendre, comme dans la vraie vie.
 *
 * À ne pas confondre avec le TP1 posé devant la VWAP, mesuré le 16.11 et
 * perdant : là on déplaçait une cible, ici on choisit un trade.
 *
 * Les critères d'abandon, fixés avant de lancer :
 *   - le témoin (ne garder QUE les trades que le filtre écarte) gagne aussi
 *     → bruit ;
 *   - une seule moitié de l'année gagne → bruit ;
 *   - les k voisins ne tiennent pas → réglage trouvé par hasard ;
 *   - plus de 30 % des trades coupés → il ne reste rien à juger.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, type Grid, type Settings } from "@/lib/databento/engine";
import { vwapSeance } from "@/lib/databento/vwap";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

/** Les distances exigées, en multiples du stop de la paire. */
const KS = [0.5, 1, 1.5];

/** Les commissions aller-retour, par contrat. */
const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

/** Un trade du rapport : [minute, ticks, …, niveau]. */
type Tr = number[];
type Resultat = { symbol: string; n: number; brut: number; net: number; dd: number; h1: number; h2: number; trades: Tr[] };

(async () => {
  const symboles = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PAIRS)).map((s) => s.toUpperCase());
  /** « ref » | « k0.5 » | « inv0.5 » → paire → résultat. */
  const tout = new Map<string, Map<string, Resultat>>();
  const mis = (cle: string, r: Resultat) => {
    if (!tout.has(cle)) tout.set(cle, new Map());
    tout.get(cle)!.set(r.symbol, r);
  };

  for (const symbol of symboles) {
    const pair = PAIRS[symbol];
    const spec = CONTRACTS[symbol];
    const d = bars(symbol, pair.source);
    const vwap = vwapSeance(symbol, d);
    if (!vwap) {
      console.log(`${symbol} : pas de volume lu — npx tsx scripts/databento-volume.ts ${symbol}`);
      continue;
    }
    const devises = newsCurrencies(symbol);
    const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), devises);
    if (!events) throw new Error("calendrier illisible");

    /** Le milieu de l'historique : les deux moitiés se jugent séparément. */
    const milieu = (d.from + d.to) / 2;
    const dollars = (t: Tr[]) => t.reduce((s, x) => s + x[1] * spec.tickValue * 2, 0);
    const avant = (t: Tr[]) => t.filter((x) => x[0] * 60000 < milieu);
    const apres = (t: Tr[]) => t.filter((x) => x[0] * 60000 >= milieu);
    const resultat = (trades: Tr[], dd: number): Resultat => ({
      symbol, trades, n: trades.length, dd,
      brut: dollars(trades),
      net: dollars(trades) - trades.length * FRAIS[symbol] * 2,
      h1: dollars(avant(trades)),
      h2: dollars(apres(trades)),
    });

    const reglages = (vwapFar: number | null, vwapSens: 1 | -1 | null = null): Settings => ({
      lots: 2, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
      rules: {
        ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours,
        blackout: { before: 10, after: 10, all: true }, minApproach: 15, vwapFar, vwapSens,
      },
      flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500,
      fill: { through: 1 }, vwap,
    });
    const grid: Grid = {
      offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1], tp2s: [], acts: [], dists: [],
      kinds: ["tp1trail"], trailFromTp1: 1, newsModes: ["all"],
    };
    const mesure = async (vwapFar: number | null, vwapSens: 1 | -1 | null = null) => {
      const r = await analyse(symbol, d, pair.levels, spec.tickSize, spec.tickValue, grid, reglages(vwapFar, vwapSens), () => {}, { events, currencies: devises });
      const t = r.top[0];
      return resultat(t.trades, t.propDD ?? 0);
    };

    const ref = await mesure(null);
    mis("ref", ref);
    /*
      Les deux côtés, et le témoin de chacun. Les deux comptent : si « sous la
      valeur » gagne et « au-dessus » perd, c'est un vrai côté ; si les deux
      gagnent, c'est que le filtre coupe des trades au hasard et que le compte
      du jour fait le reste.
    */
    for (const sens of [1, -1] as const) {
      const r = await mesure(null, sens);
      mis(`sens${sens}`, r);
      const gardes = new Set(r.trades.map((x) => `${x[0]}|${x[6]}`));
      mis(`sensInv${sens}`, resultat(ref.trades.filter((x) => !gardes.has(`${x[0]}|${x[6]}`)), 0));
    }
    for (const k of KS) {
      const r = await mesure(k * pair.pick.sl);
      mis(`k${k}`, r);
      // Le témoin : les trades que le filtre écarte, et eux seuls. Pas une
      // stratégie — on ne recompte ni le cap du jour ni le drawdown, juste
      // le signe de ce qui a été jeté.
      const gardes = new Set(r.trades.map((x) => `${x[0]}|${x[6]}`));
      mis(`inv${k}`, resultat(ref.trades.filter((x) => !gardes.has(`${x[0]}|${x[6]}`)), 0));
    }
    process.stdout.write(`${symbol} `);
  }
  console.log("\n");

  /** Le carnet : la somme des paires, frais déduits, par mois. */
  const carnet = (m: Map<string, Resultat>) => {
    let n = 0, net = 0, h1 = 0, h2 = 0;
    for (const r of m.values()) {
      n += r.n;
      net += r.net;
      h1 += r.h1;
      h2 += r.h2;
    }
    return { n, mois: net / 12, h1, h2 };
  };

  const ref = carnet(tout.get("ref")!);
  console.log(`RÉFÉRENCE · ${ref.n} trades · ${ref.mois.toFixed(0)} $/mois net · moitiés ${ref.h1.toFixed(0)} / ${ref.h2.toFixed(0)} $ brut\n`);
  for (const sens of [1, -1] as const) {
    const c = carnet(tout.get(`sens${sens}`)!);
    const i = carnet(tout.get(`sensInv${sens}`)!);
    console.log(
      `côté ${sens === 1 ? "VWAP du côté de la cible (on achète SOUS la valeur)" : "VWAP de l'autre côté (on achète AU-DESSUS de la valeur)"}\n` +
        `   ${c.n} trades (−${(((ref.n - c.n) / ref.n) * 100).toFixed(0)} %) · ${c.mois.toFixed(0)} $/mois ` +
        `(${c.mois - ref.mois >= 0 ? "+" : ""}${(c.mois - ref.mois).toFixed(0)}) · moitiés ${c.h1.toFixed(0)} / ${c.h2.toFixed(0)} $\n` +
        `   témoin, les trades écartés seuls : ${i.n} trades · ${i.mois.toFixed(0)} $/mois · moitiés ${i.h1.toFixed(0)} / ${i.h2.toFixed(0)} $`
    );
  }
  console.log("");
  for (const k of KS) {
    const c = carnet(tout.get(`k${k}`)!);
    const i = carnet(tout.get(`inv${k}`)!);
    console.log(
      `k=${k} · VWAP à ${k} × le stop · ${c.n} trades (−${(((ref.n - c.n) / ref.n) * 100).toFixed(0)} %) · ` +
        `${c.mois.toFixed(0)} $/mois (${c.mois - ref.mois >= 0 ? "+" : ""}${(c.mois - ref.mois).toFixed(0)}) · ` +
        `moitiés ${c.h1.toFixed(0)} / ${c.h2.toFixed(0)}`
    );
    console.log(`     TÉMOIN (les écartés seuls) · ${i.n} trades · ${i.mois.toFixed(0)} $/mois · moitiés ${i.h1.toFixed(0)} / ${i.h2.toFixed(0)}`);
    for (const s of symboles) {
      const a = tout.get("ref")!.get(s);
      const b = tout.get(`k${k}`)!.get(s);
      if (!a || !b) continue;
      console.log(
        `     ${s.padEnd(3)} ${String(b.n).padStart(3)}/${String(a.n).padStart(3)} tr · ${(b.net / 12).toFixed(0).padStart(5)} $/mois ` +
          `(${b.net - a.net >= 0 ? "+" : ""}${((b.net - a.net) / 12).toFixed(0)}) · DD ${b.dd.toFixed(0)} (${a.dd.toFixed(0)}) · ` +
          `moitiés ${b.h1.toFixed(0)} / ${b.h2.toFixed(0)}`
      );
    }
    console.log("");
  }
})();
