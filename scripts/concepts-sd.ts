/**
 * Quatre concepts de supply/demand, mesurés sur les trades du plan.
 *
 *   npx tsx scripts/concepts-sd.ts            # toutes les paires
 *   npx tsx scripts/concepts-sd.ts 6E ZN      # seulement celles-là
 *
 * On ne construit aucun filtre ici : on **découpe les trades existants** selon
 * quatre variables que le S&D dit décisives, et on regarde si l'une sépare les
 * gagnants des perdants. Un filtre bâti avant la mesure se trouve toujours une
 * bonne raison d'exister.
 *
 *   1. le RANG de la touche — la 1re visite de l'année vaut-elle mieux ?
 *   2. le TEMPS passé sur le niveau avant l'entrée — la règle que le trader
 *      applique à l'œil : « un prix qui traîne ne rebondit plus » ;
 *   3. la FORCE du départ précédent — de combien le prix s'était éloigné ;
 *   4. le SENS du marché — acheter un support dans une tendance qui monte.
 *
 * Les trades viennent de `analyse`, avec les réglages du plan : mêmes
 * horaires, mêmes news, même stop, même TP, même cap d'un trade par jour.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, type Grid, type Settings } from "@/lib/databento/engine";
import type { Bars } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { PAIRS } from "./pairs-table";

/** À moins de ça du niveau, le prix est « dessus ». */
const COLLE_TICKS = 5;
/** La fenêtre regardée avant l'entrée, en minutes. */
const AVANT_MIN = 240;
/** La tendance se lit sur ce nombre de jours. */
const TENDANCE_JOURS = 5;

type Trade = { t: number; ticks: number; zone: number; dir: number };
type Seau = { n: number; gagnants: number; dollars: number };

const seau = (): Seau => ({ n: 0, gagnants: 0, dollars: 0 });

/**
 * Un trade dans son seau, converti en dollars tout de suite.
 *
 * Les ticks de paires différentes ne s'additionnent pas : un tick de ZN vaut
 * 15,625 $, un de 6E 6,25 $. Les cumuler donnerait un total qui ne veut rien
 * dire — c'est la conversion par paire qui rend les seaux comparables.
 */
const ajoute = (s: Seau, t: Trade, valeurDuTick: number, lots: number) => {
  s.n++;
  if (t.ticks > 0) s.gagnants++;
  s.dollars += t.ticks * valeurDuTick * lots;
};

/** L'index de la première barre au temps t ou après. */
function index(b: Bars, t: number): number {
  let lo = 0, hi = b.t.length - 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (b.t[m] < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** Les minutes passées à moins de `COLLE_TICKS` du niveau, avant l'entrée. */
function tempsSurLeNiveau(b: Bars, t: number, zone: number, tick: number): number {
  const fin = index(b, t);
  const debut = index(b, t - AVANT_MIN * 60000);
  let n = 0;
  for (let i = debut; i < fin; i++) if (Math.min(Math.abs(b.h[i] - zone), Math.abs(b.l[i] - zone)) / tick <= COLLE_TICKS || (b.l[i] <= zone && zone <= b.h[i])) n++;
  return n;
}

/** De combien le prix s'était éloigné du niveau depuis son dernier passage dessus. */
function forceDuDepart(b: Bars, t: number, zone: number, tick: number): number {
  const fin = index(b, t);
  // On remonte jusqu'au passage précédent sur le niveau, au plus dix jours.
  const borne = index(b, t - 10 * 1440 * 60000);
  let loin = 0;
  for (let i = fin - 1; i >= borne; i--) {
    if (b.l[i] <= zone && zone <= b.h[i]) break;
    loin = Math.max(loin, Math.abs(b.h[i] - zone) / tick, Math.abs(b.l[i] - zone) / tick);
  }
  return loin;
}

/** La variation du prix sur les derniers jours, en ticks : le sens du marché. */
function tendance(b: Bars, t: number, tick: number): number {
  const fin = index(b, t);
  const debut = index(b, t - TENDANCE_JOURS * 1440 * 60000);
  return (b.c[Math.max(fin - 1, 0)] - b.c[debut]) / tick;
}

/** Un tableau de seaux, imprimé. */
function montre(titre: string, seaux: Map<string, Seau>) {
  console.log(`\n  ${titre}`);
  const ordre = [...seaux.entries()];
  for (const [nom, s] of ordre) {
    if (!s.n) continue;
    const dollars = s.dollars;
    console.log(
      `    ${nom.padEnd(22)} ${String(s.n).padStart(4)} trades · ${((100 * s.gagnants) / s.n).toFixed(0).padStart(3)} % gagnants · ` +
        `${dollars.toFixed(0).padStart(7)} $ · ${(dollars / s.n).toFixed(0).padStart(5)} $/trade`
    );
  }
}

(async () => {
  const seuls = process.argv.slice(2).map((s) => s.toUpperCase());
  const tous: { rang: Map<string, Seau>; temps: Map<string, Seau>; force: Map<string, Seau>; sens: Map<string, Seau> } = {
    rang: new Map(), temps: new Map(), force: new Map(), sens: new Map(),
  };
  const prends = (m: Map<string, Seau>, k: string) => m.get(k) ?? (m.set(k, seau()), m.get(k)!);

  for (const [symbol, pair] of Object.entries(PAIRS)) {
    if (seuls.length && !seuls.includes(symbol)) continue;
    const d = bars(symbol, pair.source);
    const spec = CONTRACTS[symbol];
    const currencies = newsCurrencies(symbol);
    const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), currencies);
    if (!events) throw new Error(`${symbol} : le calendrier des news n'a pas pu être lu.`);

    const settings: Settings = {
      lots: 2, rearm: 30, maxHours: 4, minTrades: 20, newsWindow: 30,
      rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
      flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
    };
    const grid: Grid = {
      offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1], tp2s: [], acts: [], dists: [],
      kinds: ["tp1trail"], trailFromTp1: 1, newsModes: ["all"],
    };
    const r = await analyse(symbol, d, pair.levels, spec.tickSize, spec.tickValue, grid, settings, () => {}, { events, currencies });
    const top = r.top[0];
    if (!top) { console.log(`${symbol} : aucune configuration`); continue; }

    const ajoute2 = (b: Seau, t: Trade) => ajoute(b, t, spec.tickValue, settings.lots);
    const trades: Trade[] = top.trades.map((x) => ({ t: x[0] * 60000, ticks: x[1], zone: x[6], dir: x[7] }));
    // Le rang : les trades d'un même niveau, dans l'ordre du temps.
    const parZone = new Map<number, number>();
    for (const t of [...trades].sort((a, b) => a.t - b.t)) {
      const k = (parZone.get(t.zone) ?? 0) + 1;
      parZone.set(t.zone, k);
      ajoute2(prends(tous.rang, k === 1 ? "1re visite" : k === 2 ? "2e" : k <= 4 ? "3e–4e" : "5e et plus"), t);

      const min = tempsSurLeNiveau(d, t.t, t.zone, spec.tickSize);
      ajoute2(prends(tous.temps, min < 15 ? "moins de 15 min" : min < 60 ? "15–60 min" : min < 150 ? "1–2,5 h" : "plus de 2,5 h"), t);

      const f = forceDuDepart(d, t.t, t.zone, spec.tickSize);
      ajoute2(prends(tous.force, f < 60 ? "éloigné 30–60 ticks" : f < 120 ? "60–120" : f < 250 ? "120–250" : "plus de 250"), t);

      const tend = tendance(d, t.t, spec.tickSize);
      const avec = (t.dir === 1 && tend > 0) || (t.dir === -1 && tend < 0);
      ajoute2(prends(tous.sens, Math.abs(tend) < 20 ? "marché plat" : avec ? "dans le sens" : "contre le sens"), t);
    }
    console.log(`${symbol} : ${trades.length} trades lus`);
  }

  console.log("\n=== Les quatre concepts, sur tous les trades, hors commissions ===");
  montre("1 · RANG DE LA TOUCHE", tous.rang);
  montre("2 · TEMPS PASSÉ SUR LE NIVEAU AVANT L'ENTRÉE", tous.temps);
  montre("3 · FORCE DU DÉPART PRÉCÉDENT", tous.force);
  montre("4 · SENS DU MARCHÉ", tous.sens);
})();
