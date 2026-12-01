/**
 * Chaque niveau candidat ajouté SEUL à une paire, jugé sur les règles du plan.
 *
 *   npx tsx scripts/essai-niveaux.ts ZS 1228 1242
 *   npx tsx scripts/essai-niveaux.ts 6E 1.1200 1.1300 0.0005
 *
 * Ajouter une ligne à la fois et rejouer l'année entière, plutôt que de juger
 * la ligne sur ses propres trades : une zone peut très bien gagner de l'argent
 * seule et n'en rapporter aucun au carnet, parce qu'elle prend les journées de
 * sa voisine — le plafond d'un trade par jour et par paire les met en
 * concurrence. C'est l'écart au carnet qui décide, pas le total de la ligne.
 *
 * Donne aussi les dates de ses trades : trois gagnants espacés de trois mois
 * ne valent pas trois gagnants dans la même semaine.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, type Grid, type Settings } from "@/lib/databento/engine";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

(async () => {
  const [symbole, deRaw, aRaw, pasRaw] = process.argv.slice(2);
  if (!symbole || !deRaw || !aRaw) {
    console.log("Usage : npx tsx scripts/essai-niveaux.ts <PAIRE> <de> <à> [pas]");
    process.exit(1);
  }
  const pair = PAIRS[symbole.toUpperCase()];
  if (!pair) {
    console.log(`${symbole} inconnue. Les paires : ${Object.keys(PAIRS).join(", ")}`);
    process.exit(1);
  }
  const d = bars(symbole.toUpperCase(), pair.source);
  const spec = CONTRACTS[symbole.toUpperCase()];
  const devises = newsCurrencies(symbole.toUpperCase());
  const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), devises);
  if (!events) throw new Error("calendrier illisible");
  const settings: Settings = {
    lots: 2, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
    rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
    flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
  };
  const grid: Grid = { offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1], tp2s: [], acts: [], dists: [], kinds: ["tp1trail"], trailFromTp1: 1, newsModes: ["all"] };
  const mois = (d.to - d.from) / (30.44 * 864e5);
    const jour = (ms: number) => new Date(ms).toLocaleDateString("fr-FR", { timeZone: "America/Chicago", day: "2-digit", month: "2-digit" });
  const dec = Math.max(0, Math.ceil(-Math.log10(spec.tickSize)));

  const base = await analyse(symbole.toUpperCase(), d, pair.levels, spec.tickSize, spec.tickValue, grid, settings, () => {}, { events, currencies: devises });
  const b0 = base.top[0];
  console.log(`${symbole.toUpperCase()} · référence ${b0.n} trades · ${(b0.pnl / mois).toFixed(0)} $/mois · DD ${b0.maxDD.toFixed(0)} $\n`);

  // Le pas par défaut est le tick de la paire : plus fin ne veut rien dire.
  const pas = Number(pasRaw) || spec.tickSize;
  for (let L = Number(deRaw); L <= Number(aRaw) + pas / 1000; L += pas) {
    const niveau = Math.round(L / spec.tickSize) * spec.tickSize;
    const r = await analyse(symbole.toUpperCase(), d, [...pair.levels, niveau].sort((a, b) => a - b), spec.tickSize, spec.tickValue, grid, settings, () => {}, { events, currencies: devises });
    const t = r.top[0];
    if (!t) continue;
    const siens = t.trades.filter((x) => Math.abs(x[6] - niveau) < 1e-9);
    if (!siens.length) continue;
    const g = siens.reduce((a, x) => a + x[1] * spec.tickValue * 2, 0);
    console.log(
      `${niveau.toFixed(dec).padStart(9)} · ${String(siens.length).padStart(2)} trades à lui · ${g.toFixed(0).padStart(5)} $ · ` +
        `carnet ${t.n} trades ${(t.pnl / mois).toFixed(0)} $/mois (${t.pnl / mois - b0.pnl / mois >= 0 ? "+" : ""}${(t.pnl / mois - b0.pnl / mois).toFixed(0)}) · DD ${t.maxDD.toFixed(0)} $ · ` +
        siens.map((x) => jour(x[0] * 60000)).join(", ")
    );
  }

})();