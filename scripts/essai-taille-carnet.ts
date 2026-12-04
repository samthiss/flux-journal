/**
 * De combien peut-on monter la taille, et qu'est-ce qui bride vraiment ?
 *
 *   npx tsx scripts/essai-taille-carnet.ts
 *
 * La question du trader, le 04.12.2026 : optimiser les lots, puisqu'il n'a
 * souvent qu'un ou deux trades par jour.
 *
 * Ce que les faits disent avant toute optimisation :
 *
 *   - 194 journées tradées, 1,89 trade par journée, dont 45 % à un seul trade.
 *   - **Le premier trade de la journée est le PIRE** : 114 $ contre 153 $ pour
 *     les suivants. Son idée de ne garder que le premier en taille maximale
 *     jette donc les meilleurs trades.
 *   - Le plafond de 5 contrats ne gêne presque pas : 31 % des journées
 *     seulement ont deux trades qui se chevauchent.
 *   - Le carnet n'utilise que 824 $ des 2 000 $ de drawdown autorisés, mais sa
 *     pire journée est déjà à −638 $, au-dessus de la règle des 500 $/jour.
 *
 * La taille est un LEVIER, pas un edge : elle multiplie le résultat et le
 * drawdown ensemble. La seule chose qu'on peut optimiser est donc de savoir
 * jusqu'où monter sans casser une limite — et laquelle casse en premier.
 *
 * Ce script prend les trades du carnet et les rejoue à différentes tailles, en
 * appliquant les deux limites comme le compte les applique :
 *
 *   LA LIMITE DU JOUR est une interruption, pas une soustraction : une fois
 *   atteinte, on ne trade plus ce jour-là. Les trades suivants de la journée
 *   disparaissent, ils ne sont pas tronqués.
 *   LE DRAWDOWN est lu à la clôture de chaque séance, comme la firme le lit.
 *
 * Deux limites journalières sont montrées : 500 $, sa propre règle, et 1 000 $,
 * celle de la prop firm. L'écart entre les deux colonnes est le prix qu'il paie
 * pour sa prudence — et c'est une décision, pas une mesure.
 */
import { readFileSync } from "node:fs";
import { sessionDay } from "@/lib/databento/engine";
import { MAX_CONTRATS } from "@/lib/planSize";

const FRAIS: Record<string, number> = { "6B": 3.22, "6E": 3.22, "6N": 3.22, "6C": 3.22, ZN: 1.52, ZS: 4.12, ZW: 4.12 };
const DD_LIMITE = 2000;
const RISQUE_TRADE = 500;

type Ligne = { de: number; a: number; ticks: number; vt: number; frais: number; sl: number; sym: string };

(async () => {
  const { PAIRS } = await import("./pairs-table");
  const pairs = JSON.parse(readFileSync("prisma/databento-results.json", "utf8")) as {
    symbol: string;
    result: { tickValue: number; settings?: { lots?: number }; top: { trades: number[][] }[] };
  }[];

  const lignes: Ligne[] = [];
  for (const p of pairs) {
    const t = p.result.top[0];
    if (!t?.trades?.length) continue;
    const sl = PAIRS[p.symbol]?.pick.sl ?? 25;
    for (const tr of t.trades) {
      lignes.push({
        de: tr[0] * 60000,
        a: Math.max(tr[2] ?? tr[0], tr[0]) * 60000,
        // Les ticks sont PAR CONTRAT dans le moteur : la taille se multiplie.
        ticks: tr[1],
        vt: p.result.tickValue,
        frais: FRAIS[p.symbol] ?? 4.5,
        sl,
        sym: p.symbol,
      });
    }
  }
  lignes.sort((a, b) => a.de - b.de);

  /** Les lots que le risque par trade autorise sur cette paire. */
  const lotsMax = (l: Ligne) => Math.max(1, Math.min(MAX_CONTRATS, Math.floor(RISQUE_TRADE / (l.sl * l.vt))));

  /**
   * Rejoue le carnet avec une règle de taille donnée, les deux limites
   * appliquées.
   *
   * `taille` reçoit le trade et le nombre de contrats déjà ouverts, et rend les
   * lots voulus — c'est le seul point qui change d'une règle à l'autre.
   */
  const rejouer = (nom: string, taille: (l: Ligne, ouverts: number) => number, limiteJour: number) => {
    const ouvertes: { a: number; lots: number }[] = [];
    const parJour = new Map<number, number>();
    const arretes = new Set<number>();
    let n = 0;
    let lotsTotal = 0;
    for (const l of lignes) {
      const jour = sessionDay(l.de);
      // La limite du jour INTERROMPT : plus rien ne se prend ce jour-là.
      if (arretes.has(jour)) continue;
      for (let i = ouvertes.length - 1; i >= 0; i--) if (ouvertes[i].a <= l.de) ouvertes.splice(i, 1);
      const ouverts = ouvertes.reduce((a, x) => a + x.lots, 0);
      const libres = MAX_CONTRATS - ouverts;
      if (libres <= 0) continue;
      const lots = Math.min(taille(l, ouverts), libres);
      if (lots < 1) continue;
      ouvertes.push({ a: l.a, lots });
      const g = l.ticks * l.vt * lots - l.frais * lots;
      const avant = parJour.get(jour) ?? 0;
      parJour.set(jour, avant + g);
      n++;
      lotsTotal += lots;
      if (avant + g <= -limiteJour) arretes.add(jour);
    }
    let eq = 0;
    let haut = 0;
    let dd = 0;
    let pire = 0;
    for (const j of [...parJour.keys()].sort((a, b) => a - b)) {
      const p = parJour.get(j)!;
      if (p < pire) pire = p;
      eq += p;
      haut = Math.max(haut, eq);
      dd = Math.max(dd, haut - eq);
    }
    return { nom, n, mois: eq / 12, dd, pire, arretes: arretes.size, lots: lotsTotal / Math.max(n, 1) };
  };

  const lignesSortie: ReturnType<typeof rejouer>[] = [];
  for (const limiteJour of [500, 1000]) {
    lignesSortie.push(rejouer(`2 lots partout (le plan)`, () => 2, limiteJour));
    lignesSortie.push(rejouer(`3 lots partout`, () => 3, limiteJour));
    lignesSortie.push(rejouer(`le maximum du risque par paire`, (l) => lotsMax(l), limiteJour));
    /*
      Le pas intermédiaire : le maximum du risque, mais plafonné à 3 lots. Le
      drawdown mesuré est un ÉCHANTILLON d'une seule année, pas un plafond —
      monter jusqu'à 1 441 $ ne laisse que 559 $ de marge sur les 2 000 du
      compte, et chez une prop firm dépasser ne coûte pas une perte, ça coûte
      le compte.
    */
    lignesSortie.push(rejouer(`le maximum, plafonné à 3 lots`, (l) => Math.min(lotsMax(l), 3), limiteJour));
    lignesSortie.push(
      rejouer(`le maximum SI seul en position, 2 sinon`, (l, ouverts) => (ouverts === 0 ? lotsMax(l) : 2), limiteJour)
    );
    lignesSortie.push(
      rejouer(`SON IDÉE : le premier du jour seulement, au max`, (l, ouverts) => (ouverts === 0 ? lotsMax(l) : 0), limiteJour)
    );
  }

  /*
    La montée PAIRE PAR PAIRE. Monter les sept d'un coup, c'est passer de 824 à
    1 441 $ de drawdown sur une seule décision prise sur une seule année.
    Monter une paire est un pas plus petit : l'erreur d'estimation compte moins,
    et le vrai drawdown s'observe en réel avant le pas suivant.

    L'ordre dans lequel les monter n'est PAS choisi sur le drawdown de cette
    année-là — ce serait du sur-mesure sur un échantillon. Le tableau est trié
    par ce que chaque paire apporte, et c'est au trader de choisir en sachant
    laquelle il connaît le mieux.
  */
  const base = rejouer("base", () => 2, 500);
  const seules: { sym: string; mois: number; dd: number; pire: number; lots: number }[] = [];
  for (const sym of [...new Set(lignes.map((l) => l.sym))]) {
    const r = rejouer(sym, (l) => (l.sym === sym ? lotsMax(l) : 2), 500);
    seules.push({
      sym,
      mois: r.mois - base.mois,
      dd: r.dd,
      pire: r.pire,
      lots: lotsMax(lignes.find((l) => l.sym === sym)!),
    });
  }
  seules.sort((a, b) => b.mois - a.mois);
  console.log("\n=== Monter UNE SEULE paire à sa taille maximale ===\n");
  console.log("  paire │ lots max │ ce que ça ajoute │ drawdown du carnet │ pire journée");
  console.log("  ──────┼──────────┼──────────────────┼────────────────────┼─────────────");
  for (const x of seules) {
    console.log(
      `  ${x.sym.padEnd(5)} │ ${String(x.lots).padStart(8)} │ ${(x.mois >= 0 ? "+" : "") + x.mois.toFixed(0).padStart(7)} $/mois │ ` +
        `${x.dd.toFixed(0).padStart(11)} $ (${base.dd.toFixed(0)} avant) │ ${x.pire.toFixed(0).padStart(8)} $`
    );
  }

  /*
    Les combinaisons, dans l'ordre où les paires apportent sans bouger le
    drawdown de cet échantillon. À lire avec prudence : « le drawdown ne bouge
    pas » dit que les mauvais jours de ces paires ne tombent pas dans la
    mauvaise série du carnet CETTE année-là. C'est une propriété de
    l'alignement, pas une garantie — mais le fait que la pire journée ne bouge
    pas non plus est un second contrôle, indépendant du premier.
  */
  console.log("\n=== Monter plusieurs paires, par paliers ===\n");
  console.log("  paires montées                │  $/mois │ drawdown │ pire jour");
  console.log("  ──────────────────────────────┼─────────┼──────────┼──────────");
  const paliers: string[][] = [
    [],
    ["6N"],
    ["6N", "6C"],
    ["6N", "6C", "ZS"],
    ["6N", "6C", "ZS", "6B"],
    ["6N", "6C", "ZS", "6B", "6E"],
  ];
  for (const set of paliers) {
    const dans = new Set(set);
    const r = rejouer("x", (l) => (dans.has(l.sym) ? lotsMax(l) : 2), 500);
    console.log(
      `  ${(set.length ? set.join(" + ") : "aucune (le plan)").padEnd(29)} │ ${r.mois.toFixed(0).padStart(7)} │ ` +
        `${r.dd.toFixed(0).padStart(7)} $ │ ${r.pire.toFixed(0).padStart(7)} $`
    );
  }

  console.log("\n=== Ce que la taille change, les deux limites appliquées ===\n");
  for (const [k, limiteJour] of [500, 1000].entries()) {
    console.log(`── limite du jour ${limiteJour} $ ${limiteJour === 500 ? "(sa règle)" : "(celle de la prop firm)"} ──`);
    console.log("  règle de taille                              │ trades │ lots moy │  $/mois │ drawdown │ pire jour │ jours arrêtés");
    for (const r of lignesSortie.slice(k * 6, k * 6 + 6)) {
      console.log(
        `  ${r.nom.padEnd(44)} │ ${String(r.n).padStart(6)} │ ${r.lots.toFixed(1).padStart(8)} │ ` +
          `${r.mois.toFixed(0).padStart(7)} │ ${r.dd.toFixed(0).padStart(7)} $${r.dd > DD_LIMITE ? "!" : " "}│ ` +
          `${r.pire.toFixed(0).padStart(8)} $ │ ${String(r.arretes).padStart(10)}`
      );
    }
    console.log("");
  }

  console.log(`« ! » marque un drawdown au-dessus de ${DD_LIMITE} $, la limite du compte.

La taille est un levier : elle multiplie le résultat ET le drawdown. Ce qui se
décide ici n'est donc pas « quelle taille rapporte le plus » — la plus grosse,
toujours — mais « jusqu'où avant qu'une limite casse ». Et la colonne « jours
arrêtés » dit ce que la limite journalière coûte : chaque journée arrêtée est
une journée dont les trades suivants n'existent plus.`);
})();
