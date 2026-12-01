/**
 * Les zones supply/demand, tracées par la machine, jugées par les règles du plan.
 *
 *   npx tsx scripts/supply-demand.ts            # toutes les paires
 *   npx tsx scripts/supply-demand.ts 6E ZN      # seulement celles-là
 *
 * La question posée : **le trader trace ses niveaux à la main ; une méthode
 * classique ferait-elle mieux ?** Pour que la réponse veuille dire quelque
 * chose, seules les lignes changent — mêmes barres, mêmes horaires, mêmes
 * news, même stop, même TP, même « un trade par jour et par paire », même
 * approche de 15 ticks et même réarmement de 30. Tout passe par `analyse`,
 * le moteur qui produit les chiffres publiés.
 *
 * **La définition retenue**, celle qu'on enseigne partout : une BASE — une à
 * trois bougies à petit corps, le marché qui hésite — puis un DÉPART franc,
 * un mouvement qui vaut plusieurs fois la hauteur de la base. Le bord de la
 * base du côté du départ est la zone. Base puis montée = demande, on y
 * achète ; base puis chute = offre, on y vend.
 *
 * Les deux réglages qui décident de tout sont balayés plutôt que choisis :
 * l'unité de temps où la base se lit, et la force exigée du départ.
 *
 * Résultat du 30.11.2026, sept paires, douze mois : les lignes du trader font
 * 4 111 $/mois pour 3 038 $ de drawdown cumulé ; la meilleure variante S&D
 * (journalier, départ ×3) 382 $/mois pour 9 481 $. Les unités courtes perdent
 * de l'argent sur toutes les paires.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, type Grid, type Settings } from "@/lib/databento/engine";
import type { Bars } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

/** Une base d'une à trois bougies : le corps ne fait pas plus que ça du range. */
const CORPS_MAX = 0.5;
/** Le départ doit valoir au moins ça de fois la hauteur de la base. */
const FORCES = [2, 3];
/** L'unité de temps où la base se lit, en minutes. */
const UNITES = [60, 240, 1440];
/** Deux zones plus proches que ça fusionnent : un même niveau tracé deux fois. */
const FUSION_TICKS = 10;

type Bougie = { t: number; o: number; h: number; l: number; c: number };

/** Les barres d'une minute regroupées en bougies de `min` minutes. */
function regrouper(b: Bars, min: number): Bougie[] {
  const pas = min * 60000;
  const out: Bougie[] = [];
  let cur: Bougie | null = null;
  for (let i = 0; i < b.t.length; i++) {
    const seau = Math.floor(b.t[i] / pas) * pas;
    if (!cur || cur.t !== seau) {
      if (cur) out.push(cur);
      cur = { t: seau, o: b.o[i], h: b.h[i], l: b.l[i], c: b.c[i] };
      continue;
    }
    cur.h = Math.max(cur.h, b.h[i]);
    cur.l = Math.min(cur.l, b.l[i]);
    cur.c = b.c[i];
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Les zones d'une série : le bord de chaque base suivie d'un départ franc.
 *
 * Rend le prix du bord — le moteur travaille sur un prix par zone, pas sur
 * une épaisseur. C'est le bord « proximal » du vocabulaire S&D : le haut de
 * la base pour une demande, le bas pour une offre, donc celui que le prix
 * retrouve en premier en revenant.
 */
function zonesDe(c: Bougie[], force: number, tick: number): number[] {
  const petite = (x: Bougie) => Math.abs(x.c - x.o) <= CORPS_MAX * Math.max(x.h - x.l, tick);
  const out: number[] = [];
  for (let i = 0; i < c.length - 4; i++) {
    if (!petite(c[i])) continue;
    // La base court tant que les bougies hésitent, trois au plus.
    let fin = i;
    while (fin + 1 < c.length && fin - i < 2 && petite(c[fin + 1])) fin++;
    const haut = Math.max(...c.slice(i, fin + 1).map((x) => x.h));
    const bas = Math.min(...c.slice(i, fin + 1).map((x) => x.l));
    const hauteur = Math.max(haut - bas, tick);

    // Le départ : les trois bougies qui suivent la base.
    const suite = c.slice(fin + 1, fin + 4);
    if (suite.length < 2) continue;
    const plusHaut = Math.max(...suite.map((x) => x.h));
    const plusBas = Math.min(...suite.map((x) => x.l));

    if (plusHaut - haut >= force * hauteur && bas - plusBas < hauteur) out.push(haut); // demande
    else if (bas - plusBas >= force * hauteur && plusHaut - haut < hauteur) out.push(bas); // offre
    i = fin;
  }
  // Deux zones à quelques ticks l'une de l'autre sont la même : on garde une
  // ligne, sinon la paire se retrouve avec des grappes qui comptent double.
  const triees = [...out].sort((a, b) => a - b);
  const gardees: number[] = [];
  for (const z of triees) if (!gardees.length || (z - gardees[gardees.length - 1]) / tick > FUSION_TICKS) gardees.push(z);
  return gardees;
}

(async () => {
  const seuls = process.argv.slice(2).map((s) => s.toUpperCase());
  for (const [symbol, pair] of Object.entries(PAIRS)) {
    if (seuls.length && !seuls.includes(symbol)) continue;
    const d = bars(symbol, pair.source);
    const spec = CONTRACTS[symbol];
    const currencies = newsCurrencies(symbol);
    const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), currencies);
    if (!events) throw new Error(`${symbol} : le calendrier des news n'a pas pu être lu.`);

    const settings: Settings = {
      lots: 2,
      rearm: 30,
      maxHours: 4,
      minTrades: 20,
      newsWindow: 30,
      rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
      flatBeforeNews: false,
      ddLimit: 2000,
      ddMode: "eod",
      objective: "pnl",
      maxLossPerTrade: 500,
      fill: { through: 1 },
    };
    const grid: Grid = {
      offsets: [pair.offset ?? 1],
      sls: [pair.pick.sl],
      tp1s: [pair.pick.tp1],
      tp2s: [],
      acts: [],
      dists: [],
      kinds: ["tp1trail"],
      trailFromTp1: 1,
      newsModes: ["all"],
    };

    const mois = Math.max(1, (d.to - d.from) / (30.44 * 864e5));
    const essai = async (nom: string, zones: number[]) => {
      if (!zones.length) return console.log(`  ${nom.padEnd(26)} aucune zone`);
      const r = await analyse(symbol, d, zones, spec.tickSize, spec.tickValue, grid, settings, () => {}, { events, currencies });
      const t = r.top[0];
      if (!t) return console.log(`  ${nom.padEnd(26)} ${zones.length} zones · aucune configuration retenue`);
      console.log(
        `  ${nom.padEnd(26)} ${String(zones.length).padStart(4)} zones · ${String(t.n).padStart(4)} trades · ` +
          `${(t.pnl / mois).toFixed(0).padStart(6)} $/mois · DD ${t.maxDD.toFixed(0).padStart(5)} $ · ${(100 * t.winRate).toFixed(0)} % gagnants`
      );
    };

    console.log(`\n=== ${symbol} · ${mois.toFixed(1)} mois de données ===`);
    await essai("ses lignes à la main", pair.levels);
    for (const u of UNITES)
      for (const f of FORCES) {
        const c = regrouper(d, u);
        await essai(`S&D ${u} min, départ ×${f}`, zonesDe(c, f, spec.tickSize));
      }
  }
})();
