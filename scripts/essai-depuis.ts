/**
 * Ce que le plan aurait fait sur une fenêtre récente, paire par paire.
 *
 *   DEPUIS=2026-11-19 npx tsx scripts/essai-depuis.ts
 *   DEPUIS=2026-11-19 SRC=-ohlcv-1m-2026-09-01 npx tsx scripts/essai-depuis.ts
 *
 * POURQUOI CE SCRIPT EST LE SEUL VRAI HORS ÉCHANTILLON. Tous les autres essais
 * du dépôt mesurent sur l'année qui a servi à choisir les niveaux et les
 * réglages : leurs chiffres disent ce que le plan aurait fait sur les données
 * qui l'ont décidé. Une fenêtre postérieure au choix ne peut pas avoir
 * influencé ce choix. C'est aussi la seule mesure comparable à son résultat
 * réel, et c'est pour ça qu'elle existe : 855 $ sur trois semaines à 2 lots
 * partout, relevés le 10.12.2026.
 *
 * CE QU'IL NE FAUT PAS EN ATTENDRE. Trois semaines, c'est une cinquantaine de
 * trades sur sept paires : de quoi voir un écart de rapport de trois, pas un
 * écart de dix pour cent. Un seul trade à 3 000 $ déplace tout le tableau.
 *
 * `SRC` est un SUFFIXE collé au symbole : les téléchargements de
 * `databento-fetch.ts` s'appellent `6E-ohlcv-1m-2026-09-01`, donc
 * `SRC=-ohlcv-1m-2026-09-01` les désigne tous les sept d'un coup. Vide, ce sont
 * les sources de `pairs-table.ts`.
 */
import { bars } from "@/lib/databento/load";
import { analyse, DEFAULT_RULES, sessionDay, type Grid, type Settings } from "@/lib/databento/engine";
import type { Dataset } from "@/lib/databento/parse";
import { getHighImpactBetween } from "@/lib/economicCalendar";
import { CONTRACTS, newsCurrencies } from "@/lib/contracts";
import { LOTS_BASE, LOTS_PAR_PAIRE, MAX_CONTRATS } from "@/lib/planSize";
import { PAIRS } from "./pairs-table";

const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };

const DEPUIS = process.env.DEPUIS ?? new Date(Date.now() - 21 * 864e5).toISOString().slice(0, 10);
const JUSQUA = process.env.JUSQUA ?? "";
const SRC = process.env.SRC ?? "";
/** La perte journalière qui arrête la journée, comme le compte l'applique. */
const PERTE_JOUR = Number(process.env.PERTE_JOUR ?? 1000);
/**
 * La taille imposée à toutes les paires, pour comparer à taille égale.
 *
 * Existe parce que la comparaison la plus utile — le plan contre son résultat
 * réel — n'a de sens qu'à taille identique : il a tradé 2 lots partout en
 * novembre 2026, là où le plan en met 4 sur 6N et 6C. Vide, ce sont les tailles
 * du plan.
 */
const LOTS = Number(process.env.LOTS ?? 0);

function tranche(d: Dataset, de: number, a: number): Dataset {
  let i0 = 0;
  let i1 = d.n - 1;
  while (i0 < d.n && d.t[i0] < de) i0++;
  while (i1 > 0 && d.t[i1] > a) i1--;
  const n = Math.max(0, i1 - i0 + 1);
  return { ...d, t: d.t.slice(i0, i1 + 1), o: d.o.slice(i0, i1 + 1), h: d.h.slice(i0, i1 + 1), l: d.l.slice(i0, i1 + 1), c: d.c.slice(i0, i1 + 1), n, from: d.t[i0], to: d.t[i1] };
}

type Trade = { sym: string; de: number; a: number; ticks: number; vt: number; frais1: number; lots: number };

(async () => {
  const de = Date.parse(`${DEPUIS}T00:00:00Z`);
  const a = JUSQUA ? Date.parse(`${JUSQUA}T23:59:00Z`) : Date.now();
  const tous: Trade[] = [];
  const parPaire: { sym: string; n: number; g: number; net: number; lots: number; sorties: string }[] = [];
  const OUT = ["SL", "TP1", "TP2", "TR", "TO"];

  for (const sym of Object.keys(PAIRS)) {
    const pair = PAIRS[sym];
    const spec = CONTRACTS[sym];
    const lots = LOTS > 0 ? LOTS : (LOTS_PAR_PAIRE[sym] ?? LOTS_BASE);
    const d0 = bars(sym, SRC ? `${sym}${SRC}` : pair.source);
    const d = tranche(d0, de, a);
    if (d.n < 100) {
      console.log(`${sym} : pas de barres dans la fenêtre (le fichier va du ${new Date(d0.from).toISOString().slice(0, 10)} au ${new Date(d0.to).toISOString().slice(0, 10)})`);
      continue;
    }
    const dev = newsCurrencies(sym);
    const events = await getHighImpactBetween(new Date(d.from - 864e5), new Date(d.to + 864e5), dev);
    if (!events) throw new Error("calendrier illisible");

    const settings: Settings = {
      lots, rearm: 30, maxHours: 4, minTrades: 1, newsWindow: 30,
      rules: { ...DEFAULT_RULES, hours: [2, 14], excludeHours: pair.excludeHours, blackout: { before: 10, after: 10, all: true }, minApproach: 15 },
      flatBeforeNews: false, ddLimit: 2000, ddMode: "eod", objective: "pnl", maxLossPerTrade: 500, fill: { through: 1 },
    };
    /*
      `pick.trail` dit à combien de ticks derrière le meilleur prix le stop du
      runner suit ; absent, c'est le TP1 lui-même. Plus large que le TP2, le
      stop ne se relève jamais — le réglage de ZW. Exprimé en multiple du TP1
      parce que c'est le seul levier de la grille (voir databento-analyse.ts).
    */
    const grid: Grid = {
      offsets: [pair.offset ?? 1], sls: [pair.pick.sl], tp1s: [pair.pick.tp1],
      tp2s: pair.pick.tp2 ? [pair.pick.tp2] : [], acts: [], dists: [],
      kinds: ["tp1trail"], newsModes: ["all"],
      trailFromTp1: (pair.pick.trail ?? pair.pick.tp1) / pair.pick.tp1,
    };
    const r = await analyse(sym, d, pair.levels, spec.tickSize, spec.tickValue, grid, settings, () => {}, { events, currencies: dev });
    const tr = r.top[0]?.trades ?? [];
    const frais1 = FRAIS[sym] * 2;
    const net = tr.reduce((s, x) => s + (x[1] * spec.tickValue * lots - frais1 * lots), 0);
    parPaire.push({
      sym, n: tr.length, g: tr.filter((x) => x[1] > 0).length, net, lots,
      sorties: OUT.map((o, i) => `${o} ${tr.filter((x) => x[8] === i).length}`).filter((s) => !s.endsWith(" 0")).join(" "),
    });
    for (const x of tr) tous.push({ sym, de: x[0] * 60000, a: Math.max(x[2] ?? x[0], x[0]) * 60000, ticks: x[1], vt: spec.tickValue, frais1, lots });
    process.stdout.write(`${sym} `);
  }
  console.log("\n");

  const jj = (t: number) => new Date(t).toISOString().slice(0, 10);
  console.log(`=== Le plan rejoué du ${jj(de)} au ${jj(a)} — niveaux et réglages ACTUELS ===\n`);
  console.log("paire │ lots │ trades │ gagnants │    net │ sorties");
  console.log("──────┼──────┼────────┼──────────┼────────┼────────");
  for (const p of parPaire)
    console.log(
      `${p.sym.padEnd(5)} │ ${String(p.lots).padStart(4)} │ ${String(p.n).padStart(6)} │ ${(p.n ? `${Math.round((100 * p.g) / p.n)}` : "—").padStart(7)} % │ ${p.net.toFixed(0).padStart(5)} $ │ ${p.sorties}`
    );
  const brut = parPaire.reduce((s, p) => s + p.net, 0);
  const nTot = parPaire.reduce((s, p) => s + p.n, 0);
  console.log(`\nsomme des paires, sans contrainte de compte : ${nTot} trades · ${brut.toFixed(0)} $`);

  /*
    Le carnet tel que le COMPTE l'aurait vécu : 5 contrats au plus en même
    temps, les ordres remplis réservant leur taille, et la journée qui s'arrête
    à la perte limite. Sans ça, la somme des paires compte des contrats que la
    firme n'autorise pas.
  */
  tous.sort((x, y) => x.de - y.de);
  const ouvertes: { a: number; lots: number }[] = [];
  const parJour = new Map<number, number>();
  const arretes = new Set<number>();
  let n = 0, refuses = 0, reduits = 0;
  for (const t of tous) {
    const j = sessionDay(t.de);
    if (arretes.has(j)) { refuses++; continue; }
    for (let i = ouvertes.length - 1; i >= 0; i--) if (ouvertes[i].a <= t.de) ouvertes.splice(i, 1);
    const pris = ouvertes.reduce((s, x) => s + x.lots, 0);
    const lots = Math.min(t.lots, MAX_CONTRATS - pris);
    if (lots < 1) { refuses++; continue; }
    if (lots < t.lots) reduits++;
    ouvertes.push({ a: t.a, lots });
    const g = t.ticks * t.vt * lots - t.frais1 * lots;
    const avant = parJour.get(j) ?? 0;
    parJour.set(j, avant + g);
    n++;
    if (avant + g <= -PERTE_JOUR) arretes.add(j);
  }
  const jours = [...parJour.keys()].sort((x, y) => x - y);
  let eq = 0, haut = 0, dd = 0, pire = 0;
  for (const j of jours) {
    const p = parJour.get(j)!;
    if (p < pire) pire = p;
    eq += p;
    haut = Math.max(haut, eq);
    dd = Math.max(dd, haut - eq);
  }
  console.log(`\n=== Le même, contraintes du compte appliquées ===\n`);
  console.log(`${n} trades (${refuses} refusés, ${reduits} réduits par le plafond de ${MAX_CONTRATS} contrats)`);
  console.log(`${jours.length} journées tradées · ${eq.toFixed(0)} $ · drawdown EOD ${dd.toFixed(0)} $ · pire journée ${pire.toFixed(0)} $`);
  const semaines = (a - de) / (7 * 864e5);
  console.log(`soit ${(eq / semaines).toFixed(0)} $ par semaine sur ${semaines.toFixed(1)} semaines\n`);

  console.log("journée par journée :");
  for (const j of jours) {
    const p = parJour.get(j)!;
    console.log(`  ${new Date(j * 864e5 - 2 * 36e5).toISOString().slice(0, 10)} │ ${p >= 0 ? "+" : ""}${p.toFixed(0).padStart(6)} $${arretes.has(j) ? "  ← limite du jour atteinte" : ""}`);
  }
})();
